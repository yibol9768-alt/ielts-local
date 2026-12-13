import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { initLearningDb, LearningCore } from "../../learningCore.js";
import { initSpeakingDb, readSpeakingAudio, saveSpeakingAnswer, speakingState, writeSpeakingKv } from "../../speakingStore.js";
import { initVocabDb } from "../../vocabStore.js";
import { loadRecords, practiceSummary, refreshProgress } from "../progress.js";

const today = "2026-12-08";
const yesterday = "2026-12-07";
const at = (date, hour) => new Date(`${date}T${hour}:00:00`).toISOString();
const now = new Date(at(today, "20"));
const id = (n) => `fd644fc1-527f-4000-8000-${String(n).padStart(12, "0")}`;
const question = (q, text = q) => ({ key: q, text, part: 1 });
const answer = (n, q, extra = {}) => ({
  id: id(n), questionId: q.key, question: q.text, part: q.part, transcript: "", ...extra
});
const audio = { mime: "audio/webm;codecs=opus", data: Buffer.alloc(4000, 65).toString("base64") };
const topics = [
  { id: "topic", part: 1, questions: [
    { id: "first", text: "What do you like to do?" }, { id: "second", text: "Tell me about your home." },
    { id: "p1x-art-q4", text: "Did you study art at school?" }
  ] },
  { id: "other", part: 1, questions: [{ id: "different", text: "What do you like to do?" }] }
];
function backend(t, file = ":memory:") {
  const b = new LearningCore("test");
  b.db = new DatabaseSync(file);
  b.db.transaction = (fn) => () => {
    b.db.exec("BEGIN");
    try {
      const value = fn();
      b.db.exec("COMMIT");
      return value;
    } catch (error) {
      b.db.exec("ROLLBACK");
      throw error;
    }
  };
  t.after(() => b.db.close());
  initLearningDb(b.db);
  initSpeakingDb(b.db);
  initVocabDb(b.db);
  b.packs = { enabled: [], speakingTopics: () => topics };
  b.ai = {};
  return b;
}
const task = (id, keys, scope = {}) => ({ id, kind: "speaking", status: "todo", target: { speakingQuestions: keys, ...scope } });
const planFor = (tasks, date = today) => ({ createdAt: at(date, "08"), days: [{ date, tasks }] });
const actual = (b, plan) => {
  const records = loadRecords(b, { from: yesterday, today, now, plan });
  refreshProgress(plan, records, today);
  return records;
};

test("unscored recording and text count toward the set; score updates the same committed answer", (t) => {
  const b = backend(t);
  const setId = "starter-mock-1:set-1";
  const qs = Array.from({ length: 10 }, (_, i) => question(`${setId}:Q${i + 1}`, `Q${i + 1}`));
  const target = task("mock", qs, { speakingSetId: setId, speakingTopicId: setId });
  const plan = planFor([target]);
  const time = new Date(at(today, "09"));
  assert.ok(saveSpeakingAnswer(b, answer(0, qs[0], { audio, setId }), time));
  assert.equal(saveSpeakingAnswer(b, answer(1, qs[1], { transcript: "  \n " }), time), null);
  assert.equal(saveSpeakingAnswer(b, answer(1, qs[1], { audio: { mime: "text/html", data: audio.data } }), time), null);
  assert.equal(saveSpeakingAnswer(b, answer(1, qs[1], { transcript: "Here is my spoken answer.", setId }), time).band, null);
  actual(b, plan);
  assert.equal(target.status, "partial");
  assert.deepEqual(target.progress, { done: 2, total: 10 });

  for (const [i, q] of qs.entries()) {
    saveSpeakingAnswer(b, answer(i, q, { transcript: "Here is my spoken answer.", setId }), time);
  }
  saveSpeakingAnswer(b, answer(0, qs[0], { transcript: "Here is my spoken answer.", setId, grade: { overallBand: 6 } }), now);
  const records = actual(b, plan);
  assert.equal(target.status, "done");
  assert.deepEqual(target.progress, { done: 10, total: 10 });
  assert.equal(target.doneAt, time.toISOString());
  assert.equal(records.currentBand.speaking, 6);
  assert.equal(practiceSummary(b, records, today, 1, false).days[0].speaking, 10);
  const { history, practiced } = speakingState(b, plan);
  assert.equal(history.length, 10);
  assert.equal(practiced[qs[0].key].band, 6);
  const graded = history.find((row) => row.id === id(0));
  assert.equal(graded.audioRef, id(0));
  assert.equal(graded.at, time.toISOString());
  assert.equal(readSpeakingAudio(b, graded.audioRef).data.length, 4000);
});

test("answers are stable across database reopen and stale paste-back KV writes", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "jfxz-speaking-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "localapp-user.db");
  const b = backend(t, file);
  const q = question("first");
  const row = answer(1, q, { transcript: "I live near the sea.", audio, topicId: "topic" });
  saveSpeakingAnswer(b, row, now);
  const pasted = { part: 0, question: "ChatGPT", at: now.toISOString(), band: 6, scope: { keys: ["second"] } };
  writeSpeakingKv(b, "ui:speaking-history", [pasted]);
  writeSpeakingKv(b, "ui:speaking-practiced", { second: { at: now.toISOString() } });
  const reopened = backend(t, file);
  assert.equal(readSpeakingAudio(reopened, id(1)).mime, "audio/webm");
  const state = speakingState(reopened);
  assert.equal(state.history.length, 2);
  assert.equal(state.visibleHistory.filter(({ id }) => id === row.id).length, 1);
  assert.equal(state.history.find((r) => r.id === row.id).transcript, row.transcript);
  assert.deepEqual(Object.keys(state.practiced).sort(), ["first", "second"]);
});

test("legacy prompt-only grades match uniquely, preserve marks and can reconcile a renamed plan question", (t) => {
  const b = backend(t);
  const stamp = at(today, "10");
  b.kvSet("ui:speaking-history", [
    { at: stamp, question: "What do you like to do?", transcript: "I paint", part: 1, band: 7 },
    { at: stamp, question: "Should schools teach art?", transcript: "Yes", part: 1, band: 6 },
    { at: stamp, question: " tell me about your home ", transcript: "I live in a flat", part: 1, band: 6 }
  ]);
  b.kvSet("ui:speaking-practiced", { second: { at: stamp }, departed: { at: stamp } });
  const target = task("topic", [question("old-second", "Tell me about your home."), question("p1x-art-q4", "Did you study art at school?")], { speakingTopicId: "topic" });
  const collision = task("different", [question("different", "What do you like to do?")], { speakingTopicId: "other" });
  const plan = planFor([target, collision]);
  actual(b, plan);
  assert.equal(target.status, "done");
  assert.equal(collision.status, "todo");
  const state = speakingState(b, plan);
  assert.ok(state.practiced["p1x-art-q4"]);
  assert.equal(state.visibleHistory.filter((row) => row.questionId === "second").length, 1);
  assert.ok(state.visibleHistory.some((row) => row.questionId === "departed" && row.legacy));
});

test("same prompt in different sets stays separate and a question cannot claim two tasks on one day", (t) => {
  const b = backend(t);
  const p = "What do you like to do?";
  const [one, two] = ["set-a:1", "set-b:1"].map((set) => question(`${set}:${p}`, p));
  const first = task("first", [one], { speakingSetId: "set-a:1" });
  const second = task("second", [two], { speakingSetId: "set-b:1" });
  const again = task("again", [one], { speakingSetId: "set-a:1" });
  const topic = task("topic", [question("first", p)], { speakingTopicId: "topic" });
  const plan = planFor([first, second, again, topic]);
  saveSpeakingAnswer(b, answer(1, one, { transcript: "I'm learning to paint.", setId: "set-a:1" }), now);
  actual(b, plan);
  assert.equal(first.status, "done");
  assert.equal(second.status, "todo");
  assert.equal(again.status, "todo");
  assert.equal(topic.status, "todo");
});

test("local plan-day and planned-after windows keep old or future activity from completing today's task", (t) => {
  const b = backend(t);
  const q = question("first");
  const planned = task("today", [q]);
  planned.plannedAt = at(today, "12");
  const plan = planFor([planned]);
  saveSpeakingAnswer(b, answer(1, q, { transcript: "Yesterday's response." }), new Date(at(yesterday, "23")));
  saveSpeakingAnswer(b, answer(2, q, { transcript: "Before this task." }), new Date(at(today, "11")));
  saveSpeakingAnswer(b, answer(3, q, { transcript: "Future response." }), new Date(at(today, "22")));
  actual(b, plan);
  assert.equal(planned.status, "todo");
  saveSpeakingAnswer(b, answer(4, q, { transcript: "After the plan starts." }), new Date(at(today, "15")));
  actual(b, plan);
  assert.equal(planned.status, "done");
  assert.equal(planned.doneAt, at(today, "15"));
});

test("a failed practice-marker write rolls back the recording and history together", (t) => {
  const b = backend(t);
  const q = question("first");
  const row = answer(1, q, { audio });
  const realWrite = b.kvSet.bind(b);
  const fault = t.mock.method(b, "kvSet", (key, value) => {
    if (key === "ui:speaking-practiced") throw new Error("simulated write failure");
    return realWrite(key, value);
  });
  assert.throws(() => saveSpeakingAnswer(b, row, now), /simulated write failure/);
  assert.equal(readSpeakingAudio(b, row.id), undefined);
  assert.equal(b.kvGet("ui:speaking-history"), null);
  fault.mock.restore();
  assert.ok(saveSpeakingAnswer(b, row, now));
  assert.equal(readSpeakingAudio(b, row.id).data.length, 4000);
});

test("legacy grade and same-day practice marker identify a shared prompt only once", (t) => {
  const b = backend(t);
  const at = now.toISOString();
  b.kvSet("ui:speaking-history", [{ at, part: 1, question: "What do you like to do?", transcript: "I paint.", band: 6 }]);
  b.kvSet("ui:speaking-practiced", { first: { at } });
  const { visibleHistory } = speakingState(b);
  assert.equal(visibleHistory.length, 1);
  assert.equal(visibleHistory[0].questionId, "first");
  assert.equal(visibleHistory[0].band, 6);
});
