// 修复轮回归（C-03 空卷不当诊断证据、C-04 复盘不认原记录、C-10 临时调整只动范围内并说明超额）
// 运行：ELECTRON_RUN_AS_NODE=1 COACH_SQLITE_BINDING=… electron coach/test/fix-vocabcoach.mjs
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import Module from "node:module";
import { buildAnalysis } from "../analysis.js";
import { loadRecords, refreshProgress } from "../progress.js";
import { expandSchedule } from "../schedule.js";
import { adjustmentOptions, SKILLS } from "../strategy.js";

const require = createRequire(import.meta.url);
const native = process.env.COACH_SQLITE_BINDING;
if (native) {
  const original = Module._extensions[".node"];
  Module._extensions[".node"] = (module, filename) => original(module, filename.endsWith("better_sqlite3.node") ? native : filename);
}
const Database = require(process.env.COACH_SQLITE_MODULE || "better-sqlite3-multiple-ciphers");

function fakeBackend() {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE attempts (id TEXT PRIMARY KEY, kind TEXT, unit_id TEXT, channel TEXT, created_at TEXT, elapsed_seconds INTEGER,
      correct INTEGER, total INTEGER, graded INTEGER, payload TEXT, result TEXT);
    CREATE TABLE vocab_log (seq INTEGER PRIMARY KEY, entry_id TEXT, book TEXT, at TEXT, kind TEXT, correct INTEGER);
    CREATE TABLE vocab_cards (id TEXT, data TEXT);
    CREATE TABLE question_notes (scope TEXT, question_id TEXT, content TEXT, updated_at TEXT);`);
  const kv = new Map();
  return { db, kvGet: (k, d) => (kv.has(k) ? kv.get(k) : d), kvSet: (k, v) => kv.set(k, v), ai: {}, unitMeta: () => null };
}
const payload = (answers) => JSON.stringify({ parts: [{ id: "p", groups: [{ id: "g", type: "single-choice",
  questions: answers.map((a, i) => ({ id: `q${i}`, qNumber: String(i + 1), userAnswer: a })) }] }] });
const insert = (b, id, unit, channel, at, correct, total, answers) => b.db.prepare(`INSERT INTO attempts VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
  .run(id, "exam", unit, channel, at, 600, correct, total, 1, payload(answers), JSON.stringify({ correct, total }));

// ---------------------------------------------------------------- C-03
{
  const b = fakeBackend();
  const now = new Date(2026, 11, 7, 18, 0);
  const at = (h) => new Date(2026, 11, 7, h, 0).toISOString();
  insert(b, "L1-blank", "L1", "listening", at(9), 0, 10, Array(10).fill(""));
  insert(b, "L2-blank", "L2", "listening", at(9), 0, 10, Array(10).fill(""));
  insert(b, "R1", "R1", "reading", at(10), 13, 13, Array(13).fill("A"));
  let a = buildAnalysis(b, now);
  assert.equal(a.bands.listening.band, null, "空卷不估听力分");
  assert.equal(a.bands.listening.blankAttempts, 2);
  assert.equal(a.blankAttempts.listening, 2);
  assert.equal(a.bands.reading.sampleSize, 13);
  assert.equal(a.gradedQuestions, 13, "判分口径只计作答过的卷");
  assert.equal(a.practiceCount, 1);
  assert.ok(!a.trend.some((p) => p.skill === "listening"), "趋势不含空卷");
  // 同一篇后来认真做了：用作答那次，不再算空卷
  insert(b, "L1-real", "L1", "listening", at(11), 6, 10, ["a", "b", "c", "d", "e", "f", "g", "h", "", ""]);
  a = buildAnalysis(b, now);
  assert.equal(a.bands.listening.sampleSize, 10);
  assert.equal(a.blankAttempts.listening, 1);
  // 先作答、后又交空卷：仍按作答那次
  insert(b, "R1-blank", "R1", "reading", at(12), 0, 13, Array(13).fill(""));
  a = buildAnalysis(b, now);
  assert.equal(a.bands.reading.sampleSize, 13);
  assert.equal(a.blankAttempts.reading, 0);
  // 计划用的粗估：空卷不给正确率，不派生“错题复盘”
  const records = loadRecords(b, { from: "2026-12-01", today: "2026-12-07", now });
  assert.equal(records.units.get("L2").accuracy, null);
  assert.equal(records.currentBand.listening != null, true, "L1 作答过，听力仍可粗估");
  console.log("PASS C-03 空卷不计入估分/弱项/趋势", JSON.stringify(a.blankAttempts));
}

// ---------------------------------------------------------------- C-04
{
  const day = "2026-12-07";
  const entry = (id, h) => ({ key: `a:${id}`, id, at: new Date(2026, 11, 7, h, 0).toISOString() });
  const recordsWith = (entries) => ({ byDay: new Map([[day, { units: new Map([["U1", entries]]), mocks: [], speaking: new Map(), questions: new Map(), words: new Map() }]]) });
  const reviewTask = () => ({ id: "t", kind: "review", titleZh: "错题复盘并重做", minutes: 12, status: "todo", target: { unitId: "U1", channel: "listening", reviewResultId: "orig" } });
  const plan = (task) => ({ days: [{ date: day, tasks: [task] }] });
  let p = plan(reviewTask());
  refreshProgress(p, recordsWith([entry("orig", 9)]), day);
  assert.equal(p.days[0].tasks[0].status, "todo", "原记录不能完成由它派生的复盘");
  refreshProgress(p, recordsWith([entry("older", 8), entry("orig", 9)]), day);
  assert.equal(p.days[0].tasks[0].status, "todo", "原记录之前的练习也不算");
  refreshProgress(p, recordsWith([entry("orig", 9), entry("redo", 10)]), day);
  assert.equal(p.days[0].tasks[0].status, "done", "原记录之后重做算完成");
  // 旧版误判已完成的：撤回
  const wrong = { ...reviewTask(), status: "done", doneAt: entry("orig", 9).at, progress: { done: 1, total: 1 } };
  p = plan(wrong);
  refreshProgress(p, recordsWith([entry("orig", 9)]), day);
  assert.equal(p.days[0].tasks[0].status, "todo");
  assert.equal(p.days[0].tasks[0].doneAt, undefined);
  // 生成计划前做的练习不能完成计划里的任务（如“重做 ·”任务被诊断卷认领 → 显示超前）
  const redoTask = { id: "r", kind: "reading", titleZh: "重做 · U1", minutes: 20, status: "todo", plannedAt: new Date(2026, 11, 7, 9, 30).toISOString(), target: { unitId: "U1", channel: "reading" } };
  p = { days: [{ date: day, tasks: [redoTask] }, { date: "2026-12-09", tasks: [{ ...redoTask, id: "r2" }] }] };
  refreshProgress(p, recordsWith([entry("orig", 9)]), day);
  assert.ok(p.days.every((d) => d.tasks[0].status === "todo"), "计划之前的练习不算");
  refreshProgress(p, recordsWith([entry("orig", 9), entry("after", 10)]), day);
  assert.equal(p.days[0].tasks[0].status, "done", "计划之后的练习算");
  // 旧计划（任务没有 plannedAt）：用计划生成时间兜底；旧版已误判完成的撤回
  const oldTask = { id: "r", kind: "reading", titleZh: "重做 · U1", minutes: 20, status: "todo", target: { unitId: "U1", channel: "reading" } };
  const createdAt = new Date(2026, 11, 7, 9, 30).toISOString();
  p = { createdAt, days: [{ date: day, tasks: [{ ...oldTask }] }, { date: "2026-12-09", tasks: [{ ...oldTask, id: "r2", status: "done", doneAt: entry("orig", 9).at, progress: { done: 1, total: 1 } }] }] };
  refreshProgress(p, recordsWith([entry("orig", 9)]), day);
  assert.ok(p.days.every((d) => d.tasks[0].status === "todo"), "旧计划：生成前的练习不算，旧误判撤回");
  assert.equal(p.days[1].tasks[0].doneAt, undefined);
  refreshProgress(p, recordsWith([entry("orig", 9), entry("after", 10)]), day);
  assert.equal(p.days[0].tasks[0].status, "done", "旧计划：生成后的练习算");
  console.log("PASS C-04 复盘任务排除原记录，旧误判撤回；生成计划前的练习不计入（含没有 plannedAt 的旧计划）");
}

// ---------------------------------------------------------------- C-10
{
  const mk = (skill, n) => Array.from({ length: n }, (_, i) => ({ id: `${skill}${i}`, title: `${skill} ${i}`, part: (i % 3) + 1, albumId: "a", questions: [] }));
  const catalog = { listening: mk("listening", 30), reading: mk("reading", 30), writing: mk("writing", 30), speaking: mk("speaking", 30), vocab: [{ id: "book", title: "核心", count: 1000 }] };
  const records = { units: new Map(), spoken: () => false, vocabKnown: new Map(), vocabDue: new Map() };
  const profile = { dailyMinutes: 60, studyDays: [0, 1, 2, 3, 4, 5, 6] };
  const strategy = { phases: [{ id: "p", name: "基础", from: "2026-12-01", to: "2027-01-31", focus: Object.fromEntries(SKILLS.map((s) => [s, 1 / SKILLS.length])) }] };
  const from = "2026-12-06"; // 周日
  const sum = (d) => d.tasks.reduce((x, t) => x + t.minutes, 0);
  const byDate = (days) => Object.fromEntries(days.map((d) => [d.date, d]));
  const base = expandSchedule({ profile, strategy, from, to: "2026-12-27", catalog, records });
  for (const t of base[0].tasks.slice(0, 3)) t.status = "done"; // 当天已完成 3 项
  const doneMin = sum({ tasks: base[0].tasks.slice(0, 3) });
  // 本周减半：当天已完成超过新时长 → 保留并给出说明；之后的日子不变
  const busy = adjustmentOptions("这周比较忙，每天减到一半左右", from, 60);
  const d1 = expandSchedule({ profile, strategy, from, to: "2026-12-27", catalog, records, previous: base, adjustment: busy });
  const m1 = byDate(d1);
  assert.equal(m1[from].budgetMinutes, 36);
  assert.equal(sum(m1[from]), doneMin);
  assert.ok(doneMin > 36 && /超过调整后的 36 分钟/.test(m1[from].overBudgetZh), "超额要说明");
  assert.equal(JSON.stringify(m1["2026-12-07"].tasks), JSON.stringify(byDate(base)["2026-12-07"].tasks), "范围外原样保留");
  // 下周每天 30 分钟：本周日（范围外）不被重排，下周每天不超过 30
  const next = adjustmentOptions("下周每天 30 分钟", from, 60);
  const d2 = expandSchedule({ profile, strategy, from, to: "2026-12-27", catalog, records, previous: d1, adjustment: next });
  const m2 = byDate(d2);
  assert.equal(sum(m2[from]), sum(m1[from]), "范围外的今天不变");
  for (let i = 7; i <= 13; i++) { const d = m2[`2026-12-${String(i).padStart(2, "0")}`]; assert.ok(sum(d) <= 30 && d.adjusted, `12-${i} ≤ 30`); }
  assert.equal(JSON.stringify(m2["2026-12-14"].tasks), JSON.stringify(m1["2026-12-14"].tasks), "下下周不变");
  // 资源不重复：范围内新排的题不和范围外保留的题撞车
  const keys = d2.flatMap((d) => d.tasks.map((t) => t.target.unitId ?? t.target.writingUnitId ?? t.target.speakingTopicId)).filter(Boolean);
  const seen = new Map(); for (const k of keys) seen.set(k, (seen.get(k) || 0) + 1);
  assert.ok([...seen.values()].every((n) => n <= 2), "同一道题最多出现两次（与原排程一致）");
  console.log("PASS C-10 临时调整只动范围内，超额有说明", JSON.stringify({ doneMin, note: m1[from].overBudgetZh }));
}
console.log("PASS fix-vocabcoach backend");
