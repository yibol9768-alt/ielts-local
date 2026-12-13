import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { buildRoutes, fail, initLearningDb, LearningCore, ok } from "../../learningCore.js";
import { initSpeakingDb } from "../../speakingStore.js";
import { initVocabDb } from "../../vocabStore.js";
import { examReviewRoutes } from "../examReview.js";
import { CoachService } from "../service.js";

const TODAY = "2026-12-08";
const YESTERDAY = "2026-12-07";
const at = (day, hour) => new Date(`${day}T${hour}:00:00`).toISOString();
const clockAt = (t, day, hour) => t.mock.timers.setTime(Date.parse(at(day, hour)));
const spokenId = (n) => `fd644fc1-527f-4000-8000-${String(n).padStart(12, "0")}`;
const writingRoute = "/practice/v1/units/writing/attempts/submit";
const recordsRoute = "/local/speaking/records";
const reviewRoute = (id) => `/local/coach/exam-reviews/${id}`;
const topic = { id: "home", part: 1, title: "Home", questions: [{ id: "q1", text: "Where do you live?" }, { id: "q2", text: "Do you like it?" }] };
const writingTarget = { writingUnitId: "essay", albumId: "writing" };
const speakingTarget = {
  speakingTopicId: topic.id, speakingQuestions: topic.questions.map(({ id, text }) => ({ key: id, text, part: 1 }))
};
const task = (id, kind, target, extra) => ({ id, kind, target, minutes: 15, titleZh: id, status: "todo", ...extra });
const focus = { reading: 0, listening: 0, writing: .5, speaking: .5, vocab: 0 };

function fixture(t) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(at(TODAY, "08")) });
  const backend = new LearningCore("test");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.transaction = (fn) => () => {
    db.exec("BEGIN");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  backend.db = db;
  initLearningDb(db);
  initVocabDb(db);
  initSpeakingDb(db);
  backend.ai = {};
  backend.packs = { enabled: [], speakingTopics: () => [topic] };
  backend.content = { albumUnitRows: () => [{ albumId: "writing", row: { id: "essay", channel: "writing", title: "Essay" } }] };
  backend.contentEnvelope = () => ({ data: {} });
  backend.contentSource = () => ({ kind: "fixtures" });
  backend.replayData = () => null;
  const parts = new Map(["reading", "listening", "mock-1", "mock-2", "mock-3"].map((id) => [id, {
    id: `part-${id}`, groups: [{ id: `group-${id}`, questions: [{ id: `question-${id}`, qNumber: "1", rightAnswer: "A" }] }]
  }]));
  backend.getExam = (id) => parts.has(id) ? { id, channel: id === "listening" ? "listening" : "reading", parts: [parts.get(id)] } : null;
  backend.getAnswers = () => ({ byQuestionId: {}, byNumber: {} });
  const coach = new CoachService(backend);
  const routes = buildRoutes(backend, { auth() {}, policy() {}, packs(on) { examReviewRoutes(backend, on, ok, fail); } });
  function request(method, path, body, query = {}) {
    const route = routes.find((row) => row.method === method && row.re.test(path));
    assert.ok(route, `${method} ${path}`);
    const match = route.re.exec(path);
    const params = Object.fromEntries(route.keys.map((key, i) => [key, match[i + 1]]));
    return route.fn({ params, body, query });
  }
  function data(...args) {
    const response = request(...args);
    assert.equal(response.code, "200", response.msg);
    return response.data;
  }
  function savePlan(tasks) {
    backend.kvSet("coach:plan", { startDate: TODAY, endDate: TODAY, createdAt: at(TODAY, "08"),
      strategy: { phases: [{ from: TODAY, to: TODAY, focus }] }, days: [{ date: TODAY, budgetMinutes: 60, tasks }] });
  }
  const write = () => data("POST", writingRoute, { unitId: "essay", answerText: "A draft submitted for review." }).attemptId;
  function speak(id, question) {
    return data("PUT", `/local/speaking/answers/${id}`, {
      questionId: question.id, question: question.text, part: 1, topicId: topic.id, transcript: "A spoken answer."
    });
  }
  return { backend, coach, parts, request, data, savePlan, write, speak };
}

test("today and plan pin the exact single-exam, writing and speaking evidence across same-day retakes", (t) => {
  const { coach, parts, data, savePlan, write, speak, backend } = fixture(t);
  savePlan([
    ...["reading", "listening"].map((id) => task(id, id, { channel: id, unitId: id })),
    task("essay", "writing", writingTarget), task("oral", "speaking", speakingTarget),
    task("old", "writing", writingTarget, { status: "done", doneAt: at(TODAY, "08"), manual: { status: "done" } })
  ]);
  function exam(id) {
    return data("POST", "/practice/v1/attempts", { unitId: id, channel: id, parts: [parts.get(id)] }).resultId;
  }
  clockAt(t, TODAY, "09");
  const reading = exam("reading"), listening = exam("listening"), essay = write();
  speak(spokenId(1), topic.questions[0]);
  assert.equal(coach.today().tasks.find(({ id }) => id === "oral").doneRef, null);
  clockAt(t, TODAY, "10");
  speak(spokenId(2), topic.questions[1]);
  clockAt(t, TODAY, "11");
  exam("reading");
  exam("listening");
  write();
  speak(spokenId(3), topic.questions[0]);
  speak(spokenId(4), topic.questions[1]);
  const expected = [
    { kind: "exam", resultId: reading }, { kind: "exam", resultId: listening }, { kind: "writing", attemptId: essay },
    { kind: "speaking", recordIds: [spokenId(1), spokenId(2)] }, null
  ];
  assert.deepEqual(coach.today().tasks.map(({ doneRef }) => doneRef), expected);
  assert.deepEqual(new CoachService(backend).getPlan().days[0].tasks.map(({ doneRef }) => doneRef), expected);
  assert.equal(coach.setTaskStatus({ id: "oral", status: "todo" }).task.doneRef, null);
});

test("a scoped paste-back pins one stable ID for all its questions and a marker-only completion has no ID", (t) => {
  const { backend, coach, data, savePlan } = fixture(t);
  savePlan([task("other", "speaking", speakingTarget), task("paste", "speaking", speakingTarget),
    task("marker", "speaking", { speakingQuestions: [{ key: "marker-only" }] })]);
  clockAt(t, TODAY, "09");
  const legacy = { at: new Date().toISOString(), part: 0, question: "Feedback", source: "chatgpt",
    scope: { taskId: "paste", keys: ["q1", "q2"] } };
  data("PUT", "/local/kv/speaking-history", { value: [legacy] });
  backend.kvSet("ui:speaking-practiced", { q1: { at: legacy.at }, q2: { at: legacy.at }, "marker-only": { at: legacy.at } });
  const { history } = data("GET", recordsRoute);
  const record = history.find(({ source }) => source === "chatgpt");
  assert.match(record.id, /^spk-legacy-[\da-f]{64}$/);
  assert.equal(backend.kvGet("ui:speaking-history")[0].id, undefined);
  assert.equal(data("GET", recordsRoute).history.find(({ source }) => source === "chatgpt").id, record.id);
  const tasks = coach.today().tasks;
  assert.equal(tasks[0].status, "todo");
  assert.deepEqual(tasks[1].doneRef, { kind: "speaking", recordIds: [record.id] });
  assert.equal(tasks[2].status, "done");
  assert.equal(tasks[2].doneRef, null);
  assert.equal(data("GET", reviewRoute(record.id)).reviewedAt, null);
});

test("writing and speaking reviews are scheduled once, complete on mark, and return on undo", async (t) => {
  const { backend, coach, data, request, write, speak } = fixture(t);
  clockAt(t, YESTERDAY, "10");
  const writing = write();
  const speaking = speak(spokenId(1), topic.questions[0]).id;
  const schema = () => backend.db.prepare("SELECT name, sql FROM sqlite_schema ORDER BY name").all();
  const before = schema();
  clockAt(t, TODAY, "08");
  coach.saveProfile({ targetBand: { overall: 7 }, prepWeeks: 1, dailyMinutes: 60, studyDays: [0, 1, 2, 3, 4, 5, 6] });
  const original = await coach.generatePlan();
  const reviews = original.days.flatMap(({ tasks }) => tasks).filter(({ target }) => target.reviewRecordId);
  assert.deepEqual(new Set(reviews.map(({ target }) => target.reviewRecordId)), new Set([writing, speaking]));
  assert.equal(reviews.length, 2);
  for (const id of [writing, speaking]) {
    assert.deepEqual(data("GET", reviewRoute(id)), { attemptId: id, reviewedAt: null });
    const marked = data("PUT", reviewRoute(id), {});
    assert.ok(marked.reviewedAt);
    assert.deepEqual(data("PUT", reviewRoute(id), {}), marked);
  }
  assert.equal(request("PUT", reviewRoute("missing"), {}).code, "40404");
  assert.ok(coach.today().tasks.every(({ target }) => !target.reviewRecordId));
  const kept = coach.getPlan().days.flatMap(({ tasks }) => tasks).filter(({ target }) => target.reviewRecordId);
  assert.ok(kept.every(({ status }) => status === "done"));
  for (const id of [writing, speaking]) {
    assert.deepEqual(data("DELETE", reviewRoute(id)), { attemptId: id, reviewedAt: null });
    assert.equal(data("DELETE", reviewRoute(id)).reviewedAt, null);
  }
  const restored = coach.getPlan().days.flatMap(({ tasks }) => tasks).filter(({ target }) => target.reviewRecordId);
  assert.deepEqual(restored.map(({ id, status }) => [id, status]), reviews.map(({ id }) => [id, "todo"]));
  data("PUT", reviewRoute(writing), {});
  data("PUT", reviewRoute(speaking), {});
  const regenerated = await coach.generatePlan();
  assert.ok(regenerated.days.flatMap(({ tasks }) => tasks).every(({ target, status }) => !target.reviewRecordId || status === "done"));
  assert.deepEqual(schema(), before);
});

test("the mock reference opens the original complete review after another submission of the same composition", (t) => {
  const { backend, coach, parts, data, savePlan } = fixture(t);
  const unitIds = ["mock-1", "mock-2", "mock-3"];
  const mixed = "/practice/v1/mixed-practice/compositions/composition";
  backend.kvSet("composition:composition", {
    compositionId: "composition", channel: "reading",
    slots: unitIds.map((unitId, i) => ({ unitId, slot: `P${i + 1}`, partId: parts.get(unitId).id }))
  });
  savePlan([task("mock", "mock", { unitIds, compose: { channel: "reading" } })]);
  clockAt(t, TODAY, "09");
  const first = data("POST", `${mixed}/attempts`, { parts: unitIds.map((id) => parts.get(id)) });
  clockAt(t, TODAY, "10");
  const second = data("POST", `${mixed}/attempts`, { parts: [] });
  assert.notEqual(second.attemptId, first.attemptId);
  const ref = coach.today().tasks[0].doneRef;
  assert.deepEqual(ref, { kind: "mock", compositionId: first.compositionId, attemptId: first.attemptId,
    resultIds: first.children.map(({ resultId }) => resultId) });
  const review = data("GET", `${mixed}/review`, undefined, { attemptId: ref.attemptId });
  assert.equal(review.attemptId, first.attemptId);
  assert.deepEqual(review.children.map(({ resultId }) => resultId), ref.resultIds);
  assert.equal(data("GET", `${mixed}/review`).attemptId, second.attemptId);
  assert.deepEqual(coach.getPlan().days[0].tasks[0].doneRef, ref);

  const exam = backend.getExam.bind(backend);
  t.mock.method(backend, "getExam", (id) => {
    if (id === "mock-2") throw new Error("simulated second-part failure");
    return exam(id);
  });
  assert.throws(() => data("POST", `${mixed}/attempts`, { parts: [] }), /second-part failure/);
  assert.equal(backend.db.prepare("SELECT count(*) AS count FROM attempts").get().count, 8);
  assert.equal(backend.kvGet("composition:composition").latestAttemptId, second.attemptId);
});
