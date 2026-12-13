import assert from "node:assert/strict";
import test from "node:test";
import { expandSchedule } from "../schedule.js";
import { addDays } from "../strategy.js";

const from = "2026-07-28";
const item = (id, part = 1) => ({ id, title: id, albumId: "reading", part, mix: true, partId: `part-${id}` });
const previousAttempt = (id, accuracy, date) => ({ id: `attempt-${id}`, accuracy, date });

function schedule(reading, { units = new Map(), pendingReviews = new Map(), to = from, dailyMinutes = 40,
  priorities = [], previous = [], listening = [] } = {}) {
  const focus = { reading: 1, listening: 0, writing: 0, speaking: 0, vocab: 0 };
  const strategy = { phases: [{ id: "phase", from, to, name: "打基础", focus }] };
  const catalog = { reading, listening, writing: [], speaking: [], vocab: [] };
  const profile = { studyDays: [0, 1, 2, 3, 4, 5, 6], dailyMinutes };
  return expandSchedule({ from, to, profile, strategy, catalog, records: { units, pendingReviews }, priorities, previous });
}

test("昨天排过但没交卷的篇目可重新分配，标题保持普通练习", () => {
  const days = schedule([item("only")], { to: addDays(from, 1) });
  assert.deepEqual(days.map(({ tasks }) => tasks.map(({ titleZh }) => titleZh)), [["only"], ["only"]]);
});

test("专项池全是满分或已复盘的旧题时退回同科新题", () => {
  const units = new Map([
    ["perfect", previousAttempt("perfect", 100, addDays(from, -15))],
    ["reviewed", previousAttempt("reviewed", 70, addDays(from, -5))]
  ]);
  const priorities = [{ skill: "reading", questionType: "reading:match", labelZh: "阅读配对", units: new Set(units.keys()) }];
  const [day] = schedule([item("perfect"), item("reviewed"), item("new-1"), item("new-2")], { units, priorities });
  assert.deepEqual(day.tasks.map(({ titleZh }) => titleZh), ["new-1", "new-2"]);
});

test("题库已做完时留下补题缺口，满分超过 14 天也不安排", () => {
  const units = new Map([
    ["recent", previousAttempt("recent", 100, addDays(from, -2))],
    ["old", previousAttempt("old", 100, addDays(from, -14))]
  ]);
  const [day] = schedule([item("recent"), item("old")], { units });
  assert.deepEqual(day.tasks, []);
  assert.deepEqual(day.missingExamSkills, ["reading"]);
  assert.equal(day.needsMaterials, true);
  assert.equal(day.unallocatedMinutes, 40);
});

test("保留未复盘的错题任务，同一次成绩只派发一项并解释上次日期", () => {
  const date = addDays(from, -3);
  const wrong = previousAttempt("wrong", 70, date);
  const units = new Map([["wrong", wrong], ["reviewed", previousAttempt("reviewed", 70, date)]]);
  const days = schedule([item("wrong"), item("reviewed"), item("new")], {
    units, pendingReviews: new Map([["wrong", wrong]]), to: addDays(from, 2)
  });
  const reviews = days.flatMap(({ tasks }) => tasks.filter(({ kind }) => kind === "review"));
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].target.reviewResultId, wrong.id);
  assert.equal(reviews[0].titleZh, "错题复盘并重做 · wrong");
  assert.match(reviews[0].detailZh, /7\/25.*还没有复盘/);
});

test("重排保留今日完成项，不将今天交过的其他错题排成重做", () => {
  const done = { id: "done", kind: "reading", titleZh: "done", minutes: 20, status: "done", target: { unitId: "done" } };
  const wrong = previousAttempt("wrong", 70, from);
  const [day] = schedule([item("done"), item("wrong"), item("new")], {
    units: new Map([["done", previousAttempt("done", 100, from)], ["wrong", wrong]]),
    pendingReviews: new Map([["wrong", wrong]]), previous: [{ date: from, tasks: [done] }]
  });
  assert.equal(day.tasks[0], done);
  assert.deepEqual(day.tasks.map(({ titleZh }) => titleZh), ["done", "new"]);
});

test("模考不借用全对或未复盘的旧篇凑齐 Part", () => {
  const reading = [item("fresh-p1"), item("perfect-p2", 2), item("wrong-p3", 3)];
  const wrong = previousAttempt("wrong-p3", 70, addDays(from, -2));
  const units = new Map([["perfect-p2", previousAttempt("perfect-p2", 100, addDays(from, -30))], ["wrong-p3", wrong]]);
  const options = { units, pendingReviews: new Map([["wrong-p3", wrong]]), dailyMinutes: 60 };
  const [day] = schedule(reading, options);
  assert.deepEqual(day.tasks.map(({ kind }) => kind), ["reading", "review"]);
  const [withFreshParts] = schedule([...reading, item("fresh-p2", 2), item("fresh-p3", 3)], options);
  assert.deepEqual(withFreshParts.tasks[0].target.unitIds, ["fresh-p1", "fresh-p2", "fresh-p3"]);
});

// qa-1208-A：减到 45 分钟后不能把 40 分钟的大作文压成 3 分钟（剩余不足一项的六成就不排这一科）
test("剩余时间不够一项的六成时不排碎片任务", () => {
  const focus = { reading: 1, listening: 0, writing: 1, speaking: 0, vocab: 0 };
  const strategy = { phases: [{ id: "phase", from, to: addDays(from, 6), name: "打基础", focus }] };
  const writing = [1, 2, 3, 4].map((n) => ({ id: `w${n}`, title: `w${n}`, albumId: "w", part: 2 }));
  const reading = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => item(`r${n}`));
  const catalog = { reading, listening: [], writing, speaking: [], vocab: [] };
  const profile = { studyDays: [0, 1, 2, 3, 4, 5, 6], dailyMinutes: 45 };
  const days = expandSchedule({ from, to: addDays(from, 6), profile, strategy, catalog, records: { units: new Map(), pendingReviews: new Map() }, priorities: [], previous: [] });
  for (const day of days) for (const task of day.tasks) {
    const natural = task.kind === "writing" ? 40 : 20;
    assert.ok(task.minutes >= Math.ceil(natural * .6), `${day.date} ${task.kind} 只给了 ${task.minutes} 分钟`);
  }
  assert.ok(days.some((d) => d.tasks.some((t) => t.kind === "writing" && t.minutes >= 40)), "仍会安排完整的大作文");
  // 零头并进当天的练习，不留未分配的时间
  for (const day of days) {
    assert.equal(day.unallocatedMinutes, 0, `${day.date} 留了 ${day.unallocatedMinutes} 分钟没排`);
    assert.equal(day.tasks.reduce((a, t) => a + t.minutes, 0), day.budgetMinutes);
  }
});

test("当天还没有任务时，时间再短也照样排一项", () => {
  const focus = { reading: 0, listening: 0, writing: 1, speaking: 0, vocab: 0 };
  const strategy = { phases: [{ id: "phase", from, to: from, name: "打基础", focus }] };
  const writing = [{ id: "w1", title: "w1", albumId: "w", part: 2 }];
  const catalog = { reading: [], listening: [], writing, speaking: [], vocab: [] };
  const profile = { studyDays: [0, 1, 2, 3, 4, 5, 6], dailyMinutes: 15 };
  const [day] = expandSchedule({ from, to: from, profile, strategy, catalog, records: { units: new Map(), pendingReviews: new Map() }, priorities: [], previous: [] });
  assert.equal(day.tasks.length, 1);
  assert.equal(day.tasks[0].minutes, 15);
});
