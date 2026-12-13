// 调整计划：减少每天时长（可同时暂停某科）时，调整范围内任何科目的任务数都不增加；
// 只暂停、不减时长时，暂停科目的时间转给其他科目，标出 pausedTransfer 供预览说明。
import assert from "node:assert/strict";
import test from "node:test";
import { expandSchedule } from "../schedule.js";
import { adjustmentOptions } from "../strategy.js";

const mk = (skill, n) => Array.from({ length: n }, (_, i) => ({ id: `${skill}${i}`, title: `${skill} ${i}`, part: (i % 2) + 1, albumId: "a", questions: [] }));
const catalog = { listening: mk("listening", 40), reading: mk("reading", 40), writing: mk("writing", 40), speaking: mk("speaking", 40), vocab: [{ id: "book", title: "核心", count: 3000 }] };
const records = { units: new Map(), spoken: () => false, vocabKnown: new Map(), vocabDue: new Map() };
const FROM = "2026-12-07";
const TO = "2026-12-27";
const inRange = (adj) => (d) => d.date >= adj.start && (!adj.end || d.date <= adj.end);
const subject = (t) => (t.kind === "review" ? t.target.channel : t.kind);
function counts(days, adj) {
  const c = {};
  for (const d of days.filter(inRange(adj))) for (const t of d.tasks) c[subject(t)] = (c[subject(t)] || 0) + 1;
  return c;
}
function scenario(daily, focus, reason) {
  const profile = { dailyMinutes: daily, studyDays: [0, 1, 2, 3, 4, 5, 6] };
  const strategy = { phases: [{ id: "p", name: "基础", from: "2026-12-01", to: "2027-01-31", focus }] };
  const adjustment = adjustmentOptions(reason, FROM, daily);
  const base = expandSchedule({ profile, strategy, from: FROM, to: TO, catalog, records });
  const after = expandSchedule({ profile, strategy, from: FROM, to: TO, catalog, records, previous: base, adjustment });
  return { adjustment, base, after };
}
const focusOf = (writing, speaking) => {
  const rest = (1 - writing - speaking) / 3;
  return { listening: rest, reading: rest, writing, speaking, vocab: rest };
};

test("复现：每天 60→45 分钟并暂停口语，写作不再从 3 项变多", () => {
  const { adjustment, base, after } = scenario(60, focusOf(.2, .25), "这周每天只有 45 分钟，暂停口语");
  assert.equal(adjustment.minutes, 45);
  assert.deepEqual(adjustment.pausedSkills, ["speaking"]);
  const a = counts(base, adjustment), b = counts(after, adjustment);
  assert.ok(a.speaking > 0 && !b.speaking, "口语已暂停");
  for (const [k, n] of Object.entries(b)) assert.ok(n <= (a[k] || 0), `${k}: ${a[k] || 0} → ${n}`);
  for (const d of after.filter(inRange(adjustment))) {
    assert.ok(d.tasks.reduce((s, t) => s + t.minutes, 0) <= 45, `${d.date} 不超过 45 分钟`);
    assert.equal(d.pausedTransfer, undefined, "减时长不做暂停科目的时间转移");
  }
});

test("减少时长（含暂停口语）的各种组合：调整范围内没有任何科目任务数增加", () => {
  let checked = 0;
  for (const daily of [60, 75, 90, 120]) for (const w of [.2, .25, .3, .35, .4]) for (const sp of [.15, .2, .25]) {
    for (const reason of ["这周每天只有 30 分钟，暂停口语", "这周每天只有 45 分钟，暂停口语", "这周每天只有 50 分钟",
      "这周比较忙，每天减到一半左右", "这周比较忙，每天减到一半左右，暂停口语"]) {
      const { adjustment, base, after } = scenario(daily, focusOf(w, sp), reason);
      if (adjustment.minutes == null || adjustment.minutes >= daily) continue;
      const a = counts(base, adjustment), b = counts(after, adjustment);
      for (const [k, n] of Object.entries(b)) assert.ok(n <= (a[k] || 0), `${daily}/${w}/${sp}/${reason} ${k}: ${a[k] || 0} → ${n}`);
      // 范围外的日子原样保留
      for (const d of base.filter((d) => !inRange(adjustment)(d))) {
        assert.deepEqual(after.find((x) => x.date === d.date).tasks, d.tasks);
      }
      checked++;
    }
  }
  assert.ok(checked >= 200, `组合数 ${checked}`);
});

test("只暂停口语、不减时长：时间转给其他科目，标出 pausedTransfer", () => {
  const { adjustment, base, after } = scenario(60, focusOf(.25, .2), "这周暂停口语");
  assert.equal(adjustment.minutes, null);
  const days = after.filter(inRange(adjustment));
  assert.ok(days.length > 0 && days.every((d) => d.pausedTransfer === true), "范围内每天都要标出");
  assert.ok(after.filter((d) => !inRange(adjustment)(d)).every((d) => !d.pausedTransfer), "范围外不标");
  const a = counts(base, adjustment), b = counts(after, adjustment);
  assert.ok(!b.speaking);
  const others = (c) => Object.entries(c).filter(([k]) => k !== "speaking").reduce((s, [, n]) => s + n, 0);
  assert.ok(others(b) > others(a), "口语的时间转给了其他科目");
});

test("没有暂停、时长不变的调整不标转移", () => {
  const { adjustment, after } = scenario(90, focusOf(.3, .2), "想加强写作，多排几篇");
  assert.equal(adjustment.minutes, null);
  assert.ok(after.every((d) => !d.pausedTransfer));
});
