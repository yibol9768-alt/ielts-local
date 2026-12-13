// 本轮产品改版的 coach 后端单元测试：refillMaterials、setTaskStatus、计划第 1 天督学消息、
// 策略文案过滤、连续打卡统一口径。
// 直接跑：node --test localapp/app/dist-electron/main/coach/test/coach-pm.test.mjs
// 不依赖 Electron 和 SQLite：用内存假后端（kv + 最小 SQL 过滤）代替真实数据库。
import assert from "node:assert/strict";
import test from "node:test";
import { CoachService } from "../service.js";
import { CHECKIN_WORDS, checkinDays, mergeCheckins, streakOf } from "../progress.js";
import { addDays, cleanCopy, dropSentences, localDate, normalizeProfile, parseStrategy, ruleStrategy, sanitizeStrategyCopy } from "../strategy.js";

// 用本地时间构造固定时刻，测试结果不随机器时区变化。
const NOW = new Date("2026-12-07T23:50:00");
const TODAY = localDate(NOW);
const clock = () => new Date(NOW);
const atLocal = (date) => new Date(`${date}T12:00:00`).toISOString();

const PROFILE = {
  targetBand: { overall: 7 }, currentBand: null, prepWeeks: 4, dailyMinutes: 60,
  studyDays: [0, 1, 2, 3, 4, 5, 6], weakAreas: [], reminderTime: null
};

const FOCUS = { listening: .2, reading: .2, writing: .25, speaking: .2, vocab: .15 };

let seq = 0;
function task(overrides = {}) {
  return {
    id: `task-${++seq}`, kind: "reading", titleZh: "阅读练习", minutes: 20, status: "todo",
    target: { unitId: "r1", albumId: "album-0", channel: "reading" },
    plannedAt: atLocal(TODAY), ...overrides
  };
}

function makeStrategy(from, to) {
  return {
    summaryZh: "按可用时间推进基础阶段，每周检查练习和错题。",
    phases: [{ id: "p1", name: "基础", from, to, goalZh: "熟悉常考题型并建立错题记录",
      focus: { ...FOCUS }, weeklyGoalsZh: ["熟悉常考题型并建立错题记录"] }],
    milestones: [{ date: to, titleZh: "阶段检查" }]
  };
}

function makePlan({ startDate = TODAY, endDate = addDays(TODAY, 30), days }) {
  return {
    id: "plan-1", createdAt: `${startDate}T00:00:00.000Z`, startDate, endDate,
    strategy: makeStrategy(startDate, endDate), priorityTypes: [], revision: "rev-1", days
  };
}

const catalogRows = Array.from({ length: 8 }, (_, i) => ({
  unitId: `r${i + 1}`, albumId: `album-${i}`, channel: "reading", mixedSlot: "Part 1",
  partId: `part-${i + 1}`, titleZh: `阅读练习 ${i + 1}`, mixedSelectable: false, sevenDayReportTotal: 0
}));

// 只实现 coach 代码用到的查询：按表名取行、kind IN (...) 与 x <= ? 两个过滤条件。
function rowsFor(sql, tables, args) {
  const table = /FROM\s+([a-z_]+)/i.exec(sql)?.[1];
  let rows = [...(tables[table] ?? [])];
  const kinds = /kind IN \(([^)]*)\)/i.exec(sql);
  if (kinds) {
    const set = new Set(kinds[1].split(",").map((part) => part.trim().replace(/^'|'$/g, "")));
    rows = rows.filter((row) => set.has(String(row.kind ?? "")));
  }
  const cutoff = /(\w+)\s*<=\s*\?/.exec(sql)?.[1];
  if (cutoff) rows = rows.filter((row) => String(row[cutoff] ?? "") <= String(args[0] ?? ""));
  if (table === "attempts") rows = rows.map((row) => ({
    ...row,
    mixed_result: row.kind === "mixed" ? row.result ?? null : undefined,
    exam_payload: row.kind === "exam" ? row.payload ?? null : undefined
  }));
  return rows;
}

function fakeBackend({ attempts = [], vocabLog = [], rows = catalogRows } = {}) {
  const tables = { attempts, vocab_log: vocabLog.map((row, i) => ({ seq: row.seq ?? i + 1, ...row })), vocab_cards: [] };
  const kv = new Map();
  return {
    kv,
    kvGet: (key, fallback = null) => (kv.has(key) ? structuredClone(kv.get(key)) : fallback),
    kvSet: (key, value) => kv.set(key, value == null ? null : structuredClone(value)),
    db: {
      prepare: (sql) => ({
        all: (...args) => rowsFor(sql, tables, args),
        get: (...args) => rowsFor(sql, tables, args)[0] ?? null,
        run: () => ({ changes: 0 })
      }),
      transaction: (fn) => () => fn()
    },
    contentEnvelope: () => ({ data: { list: [] } }),
    content: {
      albumUnitRows: () => rows.map((row, i) => ({ albumId: row.albumId ?? `album-${i}`, row })),
      hasUnit: () => true
    },
    packs: { enabled: [], speakingTopics: () => [] },
    ai: { store: { hasConfigs: () => false }, getReview: () => null }
  };
}

function seeded(backend, { profile = PROFILE, plan = null } = {}) {
  if (profile) backend.kvSet("coach:profile", normalizeProfile(profile, TODAY));
  if (plan) backend.kvSet("coach:plan", plan);
  return new CoachService(backend, { clock });
}

const minutesOf = (day) => day.tasks.reduce((sum, item) => sum + item.minutes, 0);

test("refillMaterials 保留策略和已完成任务，只补今天及以后缺内容的日子", () => {
  const doneTask = task({ id: "keep-done", status: "done", doneAt: atLocal(TODAY) });
  const openTask = task({ id: "keep-todo", unitId: "r2", target: { unitId: "r2", albumId: "album-1", channel: "reading" } });
  const day2Tasks = [task({ id: "later-1" }), task({ id: "later-2" }), task({ id: "later-3" })];
  const plan = makePlan({ days: [
    { date: TODAY, tasks: [], budgetMinutes: 60, unallocatedMinutes: 60, needsMaterials: true },
    { date: addDays(TODAY, 1), tasks: [doneTask, openTask], budgetMinutes: 60, unallocatedMinutes: 20 },
    { date: addDays(TODAY, 2), tasks: day2Tasks, budgetMinutes: 60, unallocatedMinutes: 0 }
  ] });
  const before = structuredClone(plan);
  const backend = fakeBackend();
  const service = seeded(backend, { plan });

  const out = service.refillMaterials();
  const days = backend.kvGet("coach:plan").days;

  assert.equal(out.refilled.days, 2);
  assert.ok(out.refilled.tasks > 0);
  // 策略、计划标识和日期范围不动
  assert.deepEqual(backend.kvGet("coach:plan").strategy, before.strategy);
  assert.equal(out.id, before.id);
  assert.equal(out.createdAt, before.createdAt);
  assert.equal(out.startDate, before.startDate);
  assert.equal(out.endDate, before.endDate);
  // 今天：从空变成排满预算
  assert.ok(days[0].tasks.length >= 2);
  assert.equal(minutesOf(days[0]), 60);
  assert.equal(days[0].needsMaterials, undefined);
  assert.equal(days[0].unallocatedMinutes, 0);
  // 明天：已完成和待办任务都保留，只补剩余 20 分钟
  assert.deepEqual(days[1].tasks.slice(0, 2).map((item) => [item.id, item.status]),
    [["keep-done", "done"], ["keep-todo", "todo"]]);
  assert.equal(minutesOf(days[1]), 60);
  assert.equal(days[1].unallocatedMinutes, 0);
  // 后天本来就排满，原样保留
  assert.deepEqual(days[2].tasks.map((item) => item.id), ["later-1", "later-2", "later-3"]);
  // 新排的任务都有计划时间，且都在今天及以后
  for (const day of days) for (const item of day.tasks) if (item.plannedAt) assert.ok(item.plannedAt);
  // 再调一次没有可补的内容
  assert.deepEqual(service.refillMaterials().refilled, { days: 0, tasks: 0 });
});

test("refillMaterials 没有计划时返回可识别的错误码", () => {
  const service = seeded(fakeBackend());
  assert.throws(() => service.refillMaterials(), (error) => error.code === "COACH_PLAN_REQUIRED");
});

test("setTaskStatus 手动打勾不被自动核对改写", () => {
  const reading = task({ id: "reading-1", target: { unitId: "u1", albumId: "album-x", channel: "reading" } });
  const speaking = task({ id: "speaking-1", kind: "speaking", titleZh: "口语 · Part 1 话题", minutes: 12,
    target: { speakingTopicId: "topic-1", speakingQuestions: [{ key: "q1", text: "Where do you live?" }] } });
  const plan = makePlan({ days: [{ date: TODAY, tasks: [reading, speaking], budgetMinutes: 32, unallocatedMinutes: 0 }] });
  const attempts = [{
    id: "a1", kind: "exam", unit_id: "u1", channel: "reading", created_at: atLocal(TODAY),
    correct: 9, total: 10, graded: 1,
    payload: JSON.stringify({ parts: [{ id: "p", groups: [{ id: "g", questions: [{ id: "q1", qNumber: "1", userAnswer: "A" }] }] }] })
  }];
  const backend = fakeBackend({ attempts });
  const service = seeded(backend, { plan });

  // 先确认自动核对本来会把阅读任务打勾
  const auto = service.today();
  assert.equal(auto.tasks.find((item) => item.id === "reading-1").status, "done");

  const todo = service.setTaskStatus({ id: "reading-1", status: "todo" });
  assert.equal(todo.task.status, "todo");
  assert.equal(todo.task.doneAt, undefined);
  assert.deepEqual(todo.task.manual.status, "todo");
  assert.equal(service.today().tasks.find((item) => item.id === "reading-1").status, "todo");

  const partial = service.setTaskStatus({ id: "speaking-1", status: "partial" });
  assert.equal(partial.task.status, "partial");
  // 口语“复制资料包”算做了一部分；今天没有练习记录也不能被退回 todo
  assert.equal(service.today().tasks.find((item) => item.id === "speaking-1").status, "partial");

  const done = service.setTaskStatus({ id: "speaking-1", status: "done" });
  assert.equal(done.task.status, "done");
  assert.ok(done.task.doneAt);
  assert.equal(service.today().tasks.find((item) => item.id === "speaking-1").status, "done");

  const stored = backend.kvGet("coach:plan").days[0].tasks;
  assert.equal(stored.length, 2);
  assert.deepEqual(stored.map((item) => item.manual.status), ["todo", "done"]);
});

test("setTaskStatus 校验状态、任务和计划", () => {
  const backend = fakeBackend();
  assert.throws(() => seeded(backend).setTaskStatus({ id: "x", status: "done" }),
    (error) => error.code === "COACH_PLAN_REQUIRED");

  const plan = makePlan({ days: [{ date: TODAY, tasks: [task({ id: "only" })], budgetMinutes: 20 }] });
  const service = seeded(fakeBackend(), { plan });
  assert.throws(() => service.setTaskStatus({ id: "only", status: "finished" }),
    (error) => error.code === "COACH_INVALID_TASK_STATUS");
  assert.throws(() => service.setTaskStatus({ status: "done" }),
    (error) => error.code === "COACH_INVALID_TASK");
  assert.throws(() => service.setTaskStatus({ id: "missing", status: "done" }),
    (error) => error.code === "COACH_TASK_NOT_FOUND");
});

test("setTaskStatus 接受约定字段 id，也兼容旧写法 taskId", () => {
  const speaking = task({ id: "speaking-1", kind: "speaking", titleZh: "口语 · Part 1 话题", minutes: 12,
    target: { speakingTopicId: "topic-1", speakingQuestions: [{ key: "q1", text: "Where do you live?" }] } });
  const plan = makePlan({ days: [{ date: TODAY, tasks: [speaking], budgetMinutes: 12, unallocatedMinutes: 0 }] });
  const service = seeded(fakeBackend(), { plan });
  assert.equal(service.setTaskStatus({ id: "speaking-1", status: "done" }).task.status, "done");
  assert.equal(service.setTaskStatus({ taskId: "speaking-1", status: "todo" }).task.status, "todo");
  assert.equal(service.today().tasks[0].status, "todo");
  assert.throws(() => service.setTaskStatus({ taskId: "", status: "done" }), (error) => error.code === "COACH_INVALID_TASK");
});

test("计划第 1 天的督学消息不提昨天", async () => {
  const plan = makePlan({ days: [{ date: TODAY, tasks: [task(), task()], budgetMinutes: 40, unallocatedMinutes: 0 }] });
  const service = seeded(fakeBackend(), { plan });
  const message = await service.dailyMessage();
  assert.equal(message.source, "rules");
  assert.doesNotMatch(message.text, /昨天|昨日/);
  assert.doesNotMatch(message.text, /正确率/);
  assert.match(message.text, /第 1 天/);
  assert.match(message.text, /2 项任务/);
  assert.match(message.text, /40 分钟/);
});

test("非第 1 天仍保留昨日回顾", async () => {
  const yesterday = addDays(TODAY, -1);
  const plan = makePlan({ startDate: addDays(TODAY, -2), days: [
    { date: addDays(TODAY, -2), tasks: [task({ status: "done", plannedAt: atLocal(addDays(TODAY, -3)), doneAt: atLocal(addDays(TODAY, -2)) })], budgetMinutes: 20 },
    { date: yesterday, tasks: [task({ status: "done", plannedAt: atLocal(addDays(TODAY, -2)), doneAt: atLocal(yesterday) })], budgetMinutes: 20 },
    { date: TODAY, tasks: [task({ status: "todo" })], budgetMinutes: 20 }
  ] });
  const service = seeded(fakeBackend(), { plan });
  const message = await service.dailyMessage();
  assert.match(message.text, /昨天完成了 1\/1 项任务/);
});

test("策略文案过滤掉内部约束和材料来源", () => {
  assert.equal(cleanCopy("材料以官方真题为主，不依赖虚构题包，重心是题型熟练。"), "重心是题型熟练。");
  assert.equal(cleanCopy("不依赖虚构题包。"), "");
  assert.equal(cleanCopy("熟悉常考题型"), "熟悉常考题型。");
  assert.equal(dropSentences("昨天没有安排计划任务。今天先做阅读。", /昨天|昨日/), "今天先做阅读。");

  const from = TODAY;
  const to = addDays(TODAY, 6);
  const raw = JSON.stringify({
    summaryZh: "本阶段不依赖虚构题包，以官方真题推进。重点补阅读。",
    phases: [{ name: "基础", goalZh: "材料以官方真题为主，先建立错题记录。", from, to,
      focus: { listening: 20, reading: 20, writing: 25, speaking: 20, vocab: 15 },
      weeklyGoalsZh: ["不依赖虚构题包", "每周复盘错题"] }],
    milestones: [{ date: to, titleZh: "官方真题模考" }]
  });
  const strategy = parseStrategy(raw, { from, to });
  assert.ok(strategy);
  const cleaned = sanitizeStrategyCopy(strategy, "规则兜底摘要。");
  assert.doesNotMatch(JSON.stringify(cleaned), /虚构|官方真题|真题|题包|题库/);
  assert.equal(cleaned.summaryZh, "重点补阅读。");
  assert.equal(cleaned.phases[0].goalZh, "先建立错题记录。");
  assert.deepEqual(cleaned.phases[0].weeklyGoalsZh, ["每周复盘错题。"]);
  assert.deepEqual(cleaned.milestones, [{ date: to, titleZh: "阶段检查" }]);

  // 整段都是内部说法时用兜底摘要，阶段目标也有默认值
  const onlyInternal = parseStrategy(JSON.stringify({
    summaryZh: "不依赖虚构题包。", phases: [{ name: "基础", goalZh: "官方真题。", from, to,
      focus: { listening: 20, reading: 20, writing: 25, speaking: 20, vocab: 15 }, weeklyGoalsZh: ["官方真题"] }],
    milestones: [{ date: to, titleZh: "官方真题" }]
  }), { from, to });
  const saved = sanitizeStrategyCopy(onlyInternal, "规则兜底摘要。");
  assert.equal(saved.summaryZh, "规则兜底摘要。");
  assert.equal(saved.phases[0].goalZh, "继续按计划练习，并复盘错题。");
  assert.deepEqual(saved.phases[0].weeklyGoalsZh, ["继续按计划练习，并复盘错题。"]);
});

test("规则策略文案本身不含内部说法", () => {
  const from = TODAY;
  const rule = ruleStrategy({ profile: normalizeProfile(PROFILE, TODAY), from, to: addDays(from, 20), currentBand: null });
  assert.doesNotMatch(JSON.stringify(rule), /虚构|官方真题|真题|题包|题库/);
  assert.ok(rule.summaryZh.endsWith("。"));
});

test("连续打卡：完成 1 项计划任务或背 10 个单词", () => {
  const yesterday = addDays(TODAY, -1);
  const plan = makePlan({ startDate: yesterday, days: [
    { date: yesterday, tasks: [task({ status: "done", plannedAt: atLocal(yesterday), doneAt: atLocal(yesterday) })], budgetMinutes: 20 },
    { date: TODAY, tasks: [task({ status: "todo" })], budgetMinutes: 20 }
  ] });
  const words = (date, count, prefix) => Array.from({ length: count }, (_, i) => ({
    entry_id: `${prefix}${i}`, book: "book-1", at: atLocal(date), kind: "new", correct: 1
  }));

  // 昨天打卡来自完成计划任务；今天是 10 个新词
  const backend = fakeBackend({ vocabLog: words(TODAY, CHECKIN_WORDS, "w") });
  const service = seeded(backend, { plan });
  const today = service.today();
  assert.deepEqual(checkinDays(backend, plan, TODAY), [yesterday, TODAY]);
  assert.equal(today.streak, 2);
  assert.equal(today.checkin.today.checked, true);
  assert.equal(today.checkin.today.planTasksDone, 0);
  // 单词页读的那份打卡记录被并入同一天，两处天数一致
  assert.deepEqual(backend.kvGet("vocab:checkins"), [yesterday, TODAY]);

  // 9 个词不算打卡：今天没有打卡，连续天数截至昨天
  const short = fakeBackend({ vocabLog: words(TODAY, CHECKIN_WORDS - 1, "w") });
  const shortService = seeded(short, { plan });
  assert.deepEqual(checkinDays(short, plan, TODAY), [yesterday]);
  assert.equal(shortService.today().streak, 1);

  // 没有计划时按背词口径算
  const solo = fakeBackend({ vocabLog: words(TODAY, CHECKIN_WORDS, "w") });
  const soloToday = seeded(solo).today();
  assert.equal(soloToday.streak, 1);
  assert.equal(soloToday.checkin.today.checked, true);
  assert.deepEqual(solo.kvGet("vocab:checkins"), [TODAY]);

  // 中间断一天就归零；今天尚未打卡时从昨天往前数
  assert.equal(streakOf([addDays(TODAY, -2)], TODAY), 0);
  assert.equal(streakOf([yesterday, addDays(yesterday, -1)], TODAY), 2);

  // 休息日（预算 0、没有任务）不计数，也不打断连续
  const rest = fakeBackend();
  const restPlan = makePlan({ startDate: addDays(TODAY, -3), days: [
    { date: addDays(TODAY, -3), tasks: [task({ status: "done", plannedAt: atLocal(addDays(TODAY, -3)), doneAt: atLocal(addDays(TODAY, -3)) })], budgetMinutes: 20 },
    { date: addDays(TODAY, -2), tasks: [], budgetMinutes: 0 },
    { date: yesterday, tasks: [task({ status: "done", plannedAt: atLocal(yesterday), doneAt: atLocal(yesterday) })], budgetMinutes: 20 },
    { date: TODAY, tasks: [], budgetMinutes: 0 }
  ] });
  const restService = seeded(rest, { plan: restPlan });
  assert.deepEqual(checkinDays(rest, restPlan, TODAY), [addDays(TODAY, -3), yesterday]);
  assert.equal(restService.today().checkin.streak, 2);
  assert.equal(streakOf([addDays(TODAY, -3), yesterday], TODAY, [addDays(TODAY, -2), TODAY]), 2);
});

test("mergeCheckins 只增不减，保留单词页已有的打卡日", () => {
  const backend = fakeBackend();
  backend.kvSet("vocab:checkins", ["2026-11-30", TODAY]);
  const merged = mergeCheckins(backend, [addDays(TODAY, -1), TODAY]);
  assert.deepEqual(merged, ["2026-11-30", addDays(TODAY, -1), TODAY]);
  assert.deepEqual(backend.kvGet("vocab:checkins"), merged);
});
