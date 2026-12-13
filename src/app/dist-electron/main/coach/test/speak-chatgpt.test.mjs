// 口语「贴回 ChatGPT 反馈」：前端把一次 ChatGPT 练习存成 ui:speaking-history 里的一条
// { source: "chatgpt", band: 总分, grade: { overallBand, scores: 四项 } }，并把练到的题写进 ui:speaking-practiced。
// 主进程不改代码，这里验证这条记录确实进了：分数走势的口语线、诊断的口语估分和分项、今天口语任务的完成状态；
// 以及与应用内 AI 记录（没有 source 字段的旧记录）混在一起时照常计算。
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { initLearningDb, LearningCore } from "../../learningCore.js";
import { initVocabDb } from "../../vocabStore.js";
import { CoachService } from "../service.js";
import { buildAnalysis } from "../analysis.js";
import { loadRecords, refreshProgress } from "../progress.js";

const at = (day, time = "12:00:00") => new Date(`${day}T${time}`).toISOString();
const TODAY = "2026-12-09";
const NOW = new Date(at(TODAY, "20:00:00"));

function fixture(t) {
  const backend = new LearningCore("test");
  backend.db = new DatabaseSync(":memory:");
  t.after(() => backend.db.close());
  initLearningDb(backend.db);
  initVocabDb(backend.db);
  backend.ai = {};
  backend.packs = { enabled: [] };
  backend.contentSource = () => ({ kind: "fixtures" });
  const coach = new CoachService(backend, { clock: () => NOW });
  return { backend, coach };
}
const gpt = (day, band, scores = {}) => ({
  at: at(day, "19:00:00"), part: 0, question: "整套模考 · Hometown / Work / A park", transcript: "", band, source: "chatgpt",
  feedback: "SCORES: …", grade: { overallBand: band, scores: { fluencyAndCoherence: band, lexicalResource: band, grammaticalRangeAndAccuracy: band, pronunciation: band, ...scores } },
  scope: { kind: "mock", keys: ["p1:a", "p1:b", "t2:cue"] }
});

test("ChatGPT 记录算进分数走势的口语线，与应用内 AI 记录一起平均", (t) => {
  const { backend, coach } = fixture(t);
  backend.kvSet("ui:speaking-history", [
    gpt(TODAY, 6.5),
    { at: at("2026-12-08"), part: 1, question: "Q1", transcript: "x", band: 5.5, grade: { overallBand: 5.5 } },
    { at: at("2026-12-07"), part: 1, question: "Q2", transcript: "x", band: 6, grade: { overallBand: 6 }, source: "app-ai" }
  ]);
  const [row] = coach.scoreHistory({ from: TODAY, to: TODAY, bucket: "week" }).weeks;
  // (6.5 + 5.5 + 6) / 3 = 6.0；三条样本，不再标样本少
  assert.deepEqual(row.speaking, { band: 6, n: 3, lowSample: false });
});

test("只有 ChatGPT 记录时也出口语点；非法分（9.5、0）不计", (t) => {
  const { backend, coach } = fixture(t);
  backend.kvSet("ui:speaking-history", [gpt(TODAY, 7), { ...gpt(TODAY, 9.5) }, { ...gpt(TODAY, 0) }]);
  const [row] = coach.scoreHistory({ from: TODAY, to: TODAY, bucket: "week" }).weeks;
  assert.deepEqual(row.speaking, { band: 7, n: 1, lowSample: true });
});

test("诊断的口语估分和分项读 ChatGPT 记录的四项分", (t) => {
  const { backend } = fixture(t);
  backend.kvSet("ui:speaking-history", [gpt(TODAY, 6, { pronunciation: 5 }), gpt("2026-12-08", 6.5, { pronunciation: 5.5 }), gpt("2026-12-07", 6, { grammaticalRangeAndAccuracy: null })]);
  const a = buildAnalysis(backend, NOW);
  assert.equal(a.bands.speaking.band, 6); // (6 + 6.5 + 6) / 3 = 6.17 → 6.0
  assert.equal(a.bands.speaking.sampleSize, 3);
  const weakest = a.bands.speaking.dimensions[0];
  assert.equal(weakest.dimension, "pronunciation"); // (5 + 5.5 + 6) / 3 = 5.5，最低
  assert.equal(weakest.band, 5.5);
  const gra = a.bands.speaking.dimensions.find((d) => d.dimension === "grammaticalRangeAndAccuracy");
  assert.equal(gra.total, 2); // 缺项（null）不计
});

test("贴回时写入的练过记录让今天的口语任务自动完成", (t) => {
  const { backend } = fixture(t);
  const plan = { id: "p", createdAt: at(TODAY, "08:00:00"), startDate: TODAY, endDate: TODAY, days: [{ date: TODAY, tasks: [
    { id: "s1", kind: "speaking", titleZh: "口语 · 整套", minutes: 15, status: "todo", plannedAt: at(TODAY, "08:00:00"),
      target: { speakingMock: true, speakingQuestions: [{ key: "p1:a", text: "Qa" }, { key: "p1:b", text: "Qb" }, { key: "t2:cue", text: "Describe a park" }] } },
    { id: "s2", kind: "speaking", titleZh: "口语 · 别的话题", minutes: 10, status: "todo", plannedAt: at(TODAY, "08:00:00"),
      target: { speakingTopicId: "t9", speakingQuestions: [{ key: "t9:q1", text: "Other" }] } }
  ] }] };
  backend.kvSet("ui:speaking-history", [gpt(TODAY, 6)]);
  backend.kvSet("ui:speaking-practiced", { "p1:a": { at: at(TODAY, "19:00:00"), band: null }, "p1:b": { at: at(TODAY, "19:00:00"), band: null }, "t2:cue": { at: at(TODAY, "19:00:00"), band: null } });
  const records = loadRecords(backend, { from: TODAY, today: TODAY, now: NOW, plan });
  refreshProgress(plan, records, TODAY);
  const [s1, s2] = plan.days[0].tasks;
  assert.equal(s1.status, "done");
  assert.deepEqual(s1.progress, { done: 3, total: 3 });
  assert.equal(s2.status, "todo");
  // 口语当前估分（计划页）也算上这条
  assert.equal(records.currentBand.speaking, 6);
});
