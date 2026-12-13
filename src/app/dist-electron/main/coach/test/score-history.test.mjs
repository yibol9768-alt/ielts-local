import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { initLearningDb, LearningCore } from "../../learningCore.js";
import { CoachService } from "../service.js";

const at = (day, time = "12:00:00") => new Date(`${day}T${time}`).toISOString();
const TODAY = "2026-12-09";
const NOW = new Date(at(TODAY));
const submit = JSON.stringify({ parts: [{ groups: [{ questions: [{ userAnswer: "A" }] }] }] });
const blank = JSON.stringify({ parts: [{ groups: [{ questions: [{ userAnswer: "  " }] }] }] });

function fixture(t) {
  const backend = new LearningCore("test");
  backend.db = new DatabaseSync(":memory:");
  t.after(() => backend.db.close());
  initLearningDb(backend.db);
  backend.ai = {};
  backend.packs = { enabled: [] };
  backend.contentSource = () => ({ kind: "fixtures" });
  const coach = new CoachService(backend, { clock: () => NOW });
  const insert = backend.db.prepare(`
    INSERT INTO attempts (id, kind, unit_id, channel, created_at, correct, total, graded, payload)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  let seq = 0;
  return {
    backend, coach,
    attempt({ day = TODAY, time = "11:00:00", unit, kind = "exam", skill = "listening",
      correct = 30, total = 40, graded = 1, payload = submit } = {}) {
      const id = `attempt-${++seq}`;
      insert.run(id, kind, unit ?? id, skill, at(day, time), correct, total, graded, payload);
    },
    history(from = TODAY, to = TODAY) { return coach.scoreHistory({ from, to, bucket: "week" }).weeks; }
  };
}

test("听读将正答数除以题量，不对各卷正确率取平均", (t) => {
  const { attempt, history } = fixture(t);
  for (const skill of ["listening", "reading"]) {
    attempt({ skill, correct: 28, total: 40 });
    attempt({ skill, correct: 10, total: 10 });
  }
  const [row] = history();
  for (const skill of ["listening", "reading"]) {
    const point = row[skill];
    // (28 + 10) / (40 + 10) 折合 30.4 题，两科都是 7 分。
    assert.equal(point.band, 7);
    assert.equal(point.questions, 50);
    assert.equal(point.attempts, 2);
    assert.equal(point.lowSample, false);
    assert.ok(point.low <= point.band && point.high >= point.band);
  }
});

test("缺一科时总分为空，四科齐全后按雅思规则取整", (t) => {
  const { backend, attempt, history } = fixture(t);
  attempt({ correct: 26 });
  attempt({ skill: "reading", correct: 27 });
  backend.kvSet("ui:writing-history", [{ at: at(TODAY), band: 5 }]);
  const [partial] = history();
  assert.equal(partial.speaking, null);
  assert.equal(partial.overall, null);
  assert.equal(partial.reading.lowSample, true);
  assert.deepEqual(partial.writing, { band: 5, n: 1, lowSample: true });

  backend.kvSet("ui:speaking-history", [
    { at: at(TODAY), band: 6.5 }, { at: at(TODAY), band: 7 }, { at: at(TODAY), band: 7.5 }
  ]);
  const [full] = history();
  assert.deepEqual(full.speaking, { band: 7, n: 3, lowSample: false });
  assert.equal(full.overall, 6.5);
});

test("窗口内无样本的周及未来周无分数点，只有旧样本仍在窗口时延续", (t) => {
  const { attempt, history } = fixture(t);
  attempt({ day: "2026-11-01" });
  const rows = history("2026-10-27", "2026-12-22");
  assert.equal(rows.length, 9);
  assert.equal(rows[0].from, "2026-10-26");
  assert.equal(rows[0].to, "2026-11-01");
  assert.equal(rows[0].listening.band, 7);
  assert.equal(rows[1].listening.band, 7);
  for (const row of rows.slice(2)) {
    assert.deepEqual([row.listening, row.reading, row.writing, row.speaking, row.overall], Array(5).fill(null));
  }
  assert.equal(rows.at(-1).asOf, TODAY);
});

test("相同截止时刻的四科和总分对齐诊断，使用本地日期过滤窗口内有效样本", (t) => {
  const { backend, coach, attempt, history } = fixture(t);
  attempt({ day: "2026-11-26", time: "00:00:00", correct: 9, total: 10, unit: "repeated" });
  attempt({ day: "2026-11-26", time: "00:00:00", correct: 7, total: 10 });
  attempt({ day: "2026-11-25", time: "23:59:59", correct: 1, total: 40 });
  attempt({ unit: "repeated", correct: 7, total: 10 });
  attempt({ time: "11:30:00", unit: "repeated", correct: 0, total: 10 });
  attempt({ skill: "reading", correct: 27 });
  attempt({ skill: "reading", correct: 10, total: 13 });
  attempt({ skill: "reading", graded: 0, correct: 1 });
  attempt({ skill: "reading", payload: blank, correct: 1 });
  attempt({ kind: "spelling", correct: 40 });
  attempt({ kind: "dictation", correct: 40 });
  attempt({ kind: "mixed", correct: 40 });
  attempt({ time: "12:00:01", correct: 40 });
  backend.kvSet("ui:writing-history", [
    { at: at("2026-11-12", "00:00:00"), band: 4, attemptId: "essay" },
    { at: at("2026-11-11", "23:59:59"), band: 1 },
    { at: at(TODAY, "12:00:00"), band: 6.5 },
    { at: at(TODAY, "12:00:01"), band: 1 },
    { at: at(TODAY), band: 0 }, { at: at(TODAY), band: null }, null
  ]);
  backend.kvSet("ui:writing-grade:essay", { overallBand: 6, scores: { taskResponse: 6 } });
  backend.kvSet("ui:speaking-history", [
    { at: at(TODAY), band: 6 }, { at: at(TODAY), grade: { overallBand: 6.5 } },
    { at: at(TODAY), band: "9" }, { at: "unknown", band: 9 }
  ]);

  const [row] = history("2026-12-07", "2026-12-20");
  assert.equal(row.asOf, TODAY);
  assert.equal(row.listening.band, 6.5);
  assert.equal(row.listening.questions, 20);
  assert.equal(row.listening.attempts, 2);
  assert.equal(row.reading.questions, 53);
  assert.deepEqual(row.writing, { band: 6.5, n: 2, lowSample: false });
  assert.deepEqual(row.speaking, { band: 6.5, n: 2, lowSample: true });

  const diagnosis = coach.diagnostic.profileAnalysis();
  for (const skill of ["listening", "reading", "writing", "speaking"]) {
    const diag = diagnosis.bandDetails[skill];
    assert.equal(row[skill].band, diag.band, skill);
    assert.equal(row[skill].questions ?? row[skill].n, diag.sampleSize, skill);
    if (row[skill].questions) {
      assert.equal(row[skill].low, diag.low, skill);
      assert.equal(row[skill].high, diag.high, skill);
    }
  }
  assert.equal(row.overall, diagnosis.overall.band);
});

test("历史按日期读取，在 300 条记录之前仍能回溯，并尊重过去的截止日期", (t) => {
  const { attempt, history } = fixture(t);
  attempt({ day: "2026-11-02", time: "23:59:59", correct: 30, unit: "same" });
  attempt({ day: "2026-11-03", time: "00:00:00", correct: 40, unit: "same" });
  for (let i = 0; i < 301; i++) attempt({ day: "2026-12-07", correct: 20 });
  const [early] = history("2026-11-02", "2026-11-02");
  assert.equal(early.asOf, "2026-11-02");
  assert.equal(early.listening.band, 7);
  const weeks = history("2026-11-02", TODAY);
  assert.equal(weeks[0].listening.band, 9);
  assert.equal(weeks.at(-1).listening.attempts, 301);
});

test("输入日期和星期粒度必须有效", (t) => {
  const { coach } = fixture(t);
  for (const input of [null, { from: "2026-02-30", to: TODAY, bucket: "week" },
    { from: TODAY, to: "2026-12-01", bucket: "week" }, { from: TODAY, to: TODAY, bucket: "day" }]) {
    assert.throws(() => coach.scoreHistory(input), { status: 400, code: "COACH_INVALID_SCORE_HISTORY" });
  }
});
