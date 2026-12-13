import assert from "node:assert/strict";
import { test } from "node:test";
import { adjustmentOptions, adjustmentRange, singaporeDate, SKILLS } from "../strategy.js";
import { CoachService } from "../service.js";
import { expandSchedule } from "../schedule.js";

test("新加坡跨日、周一到周日、周末及明确日期", () => {
  const monday = singaporeDate(new Date("2026-12-06T16:00:00Z"));
  assert.equal(monday, "2026-12-07");
  assert.equal(singaporeDate(new Date("2026-12-06T15:59:59Z")), "2026-12-06");
  const ranges = [
    ["下周很忙", "2026-12-14", "2026-12-20"],
    ["这周暂停写作", "2026-12-07", "2026-12-13"],
    ["周末每天 30 分钟", "2026-12-12", "2026-12-13"],
    ["下周末", "2026-12-19", "2026-12-20"],
    ["2026-12-16 暂停写作", "2026-12-16", "2026-12-16"],
    ["12月16日暂停写作", "2026-12-16", "2026-12-16"],
    ["2026-12-16 至 2026-12-18", "2026-12-16", "2026-12-18"],
    ["2026-12-16 起连续 3 天", "2026-12-16", "2026-12-18"]
  ];
  for (const [reason, start, end] of ranges) assert.deepEqual(adjustmentRange(reason, monday), { start, end });
  const currentWeek = adjustmentOptions("这周暂停写作", "2026-12-09", 60);
  assert.equal(currentWeek.start, "2026-12-09");
  assert.equal(currentWeek.end, "2026-12-13");
  assert.deepEqual(adjustmentRange("下周", "2026-12-13"), { start: "2026-12-14", end: "2026-12-20" });
});

test("暂停科目时保留已完成和范围外任务，并跳过对应模考", () => {
  const from = "2026-12-07";
  const to = "2026-12-22";
  const profile = { dailyMinutes: 120, studyDays: [0, 1, 2, 3, 4, 5, 6] };
  const catalog = Object.fromEntries(SKILLS.map((skill) => [skill, skill === "vocab" ? [] :
    Array.from({ length: skill === "speaking" ? 40 : 4 }, (_, i) => ({ id: `${skill}-${i}`, part: (i % 4) + 1, partId: (i % 4) + 1, mix: true, title: skill }))]));
  const records = { units: new Map(), spoken: () => null };
  const strategy = { phases: [{ id: "p1", from, to, name: "模考",
    focus: { listening: .2, reading: .2, writing: .3, speaking: .3, vocab: 0 } }] };
  const inputs = { from, to, profile, catalog, records, strategy };
  const previous = expandSchedule(inputs);
  const firstAffected = previous.find((day) => day.date === "2026-12-14");
  const done = firstAffected.tasks.find((task) => task.kind === "writing");
  assert.ok(done);
  done.status = "done";
  assert.ok(previous.some((day) => day.date >= "2026-12-14" && day.date <= "2026-12-20" &&
    day.tasks.some((task) => task.kind === "speaking")));
  const adjustment = adjustmentOptions("下周暂停写作口语、阅读，优先练听力", from, 120);
  assert.deepEqual(adjustment.pausedSkills, ["writing", "speaking", "reading"]);
  const result = expandSchedule({ ...inputs, previous, adjustment });
  for (const [index, day] of result.entries()) {
    if (day.date < adjustment.start || day.date > adjustment.end) {
      assert.deepEqual(day, previous[index]);
      continue;
    }
    assert.ok(day.tasks.some((task) => task.kind === "listening" || task.target.compose?.channel === "listening"));
    for (const task of day.tasks) {
      if (task.id === done.id) assert.deepEqual(task, done);
      else assert.ok(!adjustment.pausedSkills.includes(task.target.compose?.channel ?? task.target.channel ?? task.kind));
    }
  }
  assert.ok(result.find((day) => day.date === firstAffected.date).tasks.some((task) => task.id === done.id));
});

test("旧教练建议的错误绝对日期以原始消息的新加坡周历为准", async () => {
  const proposal = { reasonZh: "2026-12-08 至 2026-12-14，每日学习时长调整为 30 分钟，暂停写作",
    summaryZh: "暂停写作并减量" };
  const history = [
    { role: "user", text: "下周很忙，暂停写作口语", createdAt: "2026-12-06T16:00:00Z" },
    { role: "assistant", id: "previous-proposal", proposal }
  ];
  const service = { chatHistory: () => history, buildPlan: async (options) => options };
  for (const preview of [true, false]) {
    const options = await CoachService.prototype.adjustPlan.call(service, {
      reasonZh: `${proposal.summaryZh}（${proposal.reasonZh}）`
    }, () => {}, preview);
    assert.equal(options.suggestionId, "previous-proposal");
    assert.equal(options.preview, preview);
    const adjustment = adjustmentOptions(options.reasonZh, "2026-12-08", 60, options.constraints);
    assert.equal(adjustment.start, "2026-12-14");
    assert.equal(adjustment.end, "2026-12-20");
    assert.equal(adjustment.minutes, 30);
    assert.deepEqual(adjustment.pausedSkills, ["writing", "speaking"]);
  }
});
