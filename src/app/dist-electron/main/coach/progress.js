import { addDays, dates, localDate } from "./strategy.js";
import { readJson } from "./catalog.js";
import { answeredCount } from "./analysis.js";

const clamp = (value, max) => Math.min(max, Math.max(0, value));
const percent = (fraction) => Math.round(fraction * 1000) / 10;
const bucket = (map, key, make) => {
  if (!map.has(key)) map.set(key, make());
  return map.get(key);
};
function dated(at) {
  const date = new Date(at);
  return at && Number.isFinite(date.getTime()) ? localDate(date) : null;
}
const dayRecord = () => ({ units: new Map(), mocks: [], speaking: new Map(), questions: new Map(), words: new Map() });
const examKinds = new Set(["reading", "listening"]);
const validBand = (n) => typeof n === "number" && n >= 0 && n <= 9;

export function loadRecords(backend, { from, today, now }) {
  const byDay = new Map();
  const units = new Map();
  const accuracy = new Map();
  const recentAttempts = [];
  const vocabKnownSets = new Map();
  const vocabDue = new Map();
  const speakingHistory = backend.kvGet("ui:speaking-history", []);
  const speakingPracticed = backend.kvGet("ui:speaking-practiced", {});
  const writingHistory = backend.kvGet("ui:writing-history", []);
  const cutoff = now.toISOString();
  const rows = backend.db.prepare(`
    SELECT id, kind, unit_id, channel, created_at, correct, total, graded,
      CASE WHEN kind='mixed' THEN result END AS mixed_result, CASE WHEN kind='exam' THEN payload END AS exam_payload
    FROM attempts WHERE kind IN ('exam', 'mixed', 'writing') AND created_at <= ?
    ORDER BY created_at, rowid
  `).all(cutoff);
  for (const row of rows) {
    const date = dated(row.created_at);
    if (!date || date > today) continue;
    const record = { key: `a:${row.id}`, id: row.id, at: row.created_at };
    if (row.kind === "mixed") {
      if (date < from) continue;
      const children = readJson(row.mixed_result)?.children ?? [];
      const ids = children.map((child) => String(child.originalUnitId ?? "")).filter(Boolean);
      if (ids.length) bucket(byDay, date, dayRecord).mocks.push({ ...record, channel: row.channel, ids, children });
      continue;
    }
    if (row.kind === "exam" && !examKinds.has(row.channel)) continue;
    // 空卷（一题没答）照样算“做过这篇”，但不当正确率证据：不估分，也不派生错题复盘
    const payload = row.kind === "exam" ? readJson(row.exam_payload) : null;
    const blankSheet = Array.isArray(payload?.parts) && payload.parts.length > 0 && answeredCount(payload) === 0;
    const acc = row.graded && row.total > 0 && !blankSheet ? row.correct / row.total * 100 : null;
    units.set(row.unit_id, { ...record, accuracy: acc });
    if (date >= from) {
      bucket(bucket(byDay, date, dayRecord).units, row.unit_id, () => []).push(record);
      recentAttempts.push({ id: row.id, date, skill: row.channel, correct: acc == null ? 0 : row.correct, total: acc == null ? 0 : row.total });
    }
    if (acc != null) {
      const latest = bucket(accuracy, row.channel, () => new Map());
      latest.delete(row.unit_id);
      latest.set(row.unit_id, acc);
    }
  }

  const learned = { speaking: [], writing: [] };
  for (const [key, value] of Object.entries(speakingPracticed || {})) {
    const date = dated(value?.at);
    if (date && value.at <= cutoff && date >= from) {
      bucket(byDay, date, dayRecord).speaking.set(key, { key: `s:${key}:${date}`, at: value.at });
    }
  }
  for (const item of Array.isArray(speakingHistory) ? speakingHistory : []) {
    const date = dated(item?.at);
    if (!date || item.at > cutoff) continue;
    if (validBand(item.band)) learned.speaking.push(item.band);
    if (date >= from && item.question) {
      bucket(byDay, date, dayRecord).questions.set(item.question, { key: `sq:${item.question}:${date}`, at: item.at });
    }
  }
  for (const item of Array.isArray(writingHistory) ? writingHistory : []) {
    if (validBand(item?.band)) learned.writing.push(item.band);
  }

  const vocabRows = backend.db.prepare(`
    SELECT entry_id, book, at, kind, correct
    FROM vocab_log WHERE kind IN ('new', 'review', 'kill') AND at <= ? ORDER BY at, seq
  `).all(cutoff);
  for (const row of vocabRows) {
    if (!row.entry_id || !row.book) continue;
    const date = dated(row.at);
    if (!date) continue;
    bucket(vocabKnownSets, row.book, () => new Set()).add(row.entry_id);
    if (date < from) continue;
    const word = bucket(bucket(byDay, date, dayRecord).words, row.book, () => ({ new: new Map(), review: new Map() }));
    const kind = row.kind === "review" ? "review" : "new";
    word[kind].set(row.entry_id, { key: `v:${row.book}:${date}:${kind}:${row.entry_id}`, at: row.at, correct: row.correct });
  }
  for (const row of backend.db.prepare("SELECT data FROM vocab_cards").all()) {
    const card = readJson(row.data);
    if (!card?.book || card.mastered || !card.state) continue;
    const date = dated(card.due);
    if (date) bucket(vocabDue, card.book, () => []).push(date);
  }

  const currentBand = {};
  // 普通单篇的正确率可粗估，实际换算随卷型和难度变化。
  const bands = [[.9, 8.5], [.85, 8], [.8, 7.5], [.75, 7], [.65, 6.5], [.575, 6], [.475, 5.5], [.375, 5], [.25, 4.5], [0, 4]];
  for (const skill of examKinds) {
    const samples = [...(accuracy.get(skill)?.values() || [])].slice(-12);
    if (samples.length) {
      const rate = samples.reduce((sum, n) => sum + n, 0) / samples.length / 100;
      currentBand[skill] = bands.find(([minimum]) => rate >= minimum)[1];
    }
  }
  for (const [skill, results] of Object.entries(learned)) if (results.length) {
    const samples = results.slice(0, 5);
    currentBand[skill] = Math.round(samples.reduce((sum, band) => sum + band, 0) / samples.length * 2) / 2;
  }
  if (Object.keys(currentBand).length === 4) {
    currentBand.overall = Math.round(Object.values(currentBand).reduce((sum, band) => sum + band, 0) / 2) / 2;
  }

  return {
    byDay, units, recentAttempts, currentBand,
    vocabKnown: new Map([...vocabKnownSets].map(([id, words]) => [id, words.size])),
    vocabDue,
    spoken: (topic) => topic.questions.some(({ key }) => speakingPracticed?.[key]) ||
      (Array.isArray(speakingHistory) && speakingHistory.some((x) => topic.questions.some((q) => q.text === x?.question)))
  };
}

function taskEvidence(task, record, claimed, planSince) {
  const result = (entries, total, done = entries.length) => ({ entries, progress: { done, total } });
  if (!record) return result([], 0);
  const target = task.target;
  // 只认任务排进计划之后的练习：生成计划前做过的（如诊断卷、派生复盘的原记录）不能直接完成新任务
  // 旧计划的任务没有 plannedAt，用计划生成时间兜底
  const since = task.plannedAt ?? planSince;
  const unused = (entry) => entry && !claimed.has(entry.key) && (!since || !entry.at || entry.at >= since);
  const unit = (id) => record.units.get(id)?.find(unused);
  if (task.kind === "mock") {
    const ids = [...new Set(target.unitIds || [])];
    const mock = record.mocks.find((m) => unused(m) && m.channel === target.compose?.channel &&
      m.ids.length === ids.length && ids.every((id) => m.ids.includes(id)) &&
      m.children.every((child) => !claimed.has(`a:${child.resultId}`)));
    if (mock) return result([mock, ...mock.children.map((child) => ({ key: `a:${child.resultId}`, at: mock.at }))], ids.length + 1);
    return result(ids.map(unit).filter(Boolean), ids.length + 1);
  }
  if (task.kind === "vocab") {
    const words = record.words.get(target.vocabBook);
    if (!words) return result([], 0);
    const take = (kind, n) => [...words[kind].values()].filter(unused).slice(0, n);
    return result([...take("new", target.newWords), ...take("review", target.reviewWords)], target.newWords + target.reviewWords);
  }
  if (task.kind === "speaking") {
    const questions = target.speakingQuestions || [];
    const entries = questions.flatMap(({ key, text }) => {
      const direct = record.speaking.get(key);
      const graded = record.questions.get(text);
      if (!unused(direct ?? graded)) return [];
      return [{ ...(direct ?? graded), alias: direct && graded ? graded.key : undefined }];
    });
    return result([...new Map(entries.map((entry) => [entry.key, entry])).values()], questions.length);
  }
  if (task.kind === "review" && target.reviewResultId) {
    // 错题复盘：只认原记录之后的重做，派生出这个任务的那次练习本身不算
    const list = record.units.get(target.unitId) ?? [];
    const origin = list.find((entry) => entry.id === target.reviewResultId);
    const redo = list.find((entry) => unused(entry) && entry.id !== target.reviewResultId && (!origin || entry.at > origin.at));
    return result(redo ? [redo] : [], 1);
  }
  const practice = unit(target.writingUnitId ?? target.unitId);
  return result(practice ? [practice] : [], 1);
}
// 旧版按题目 ID 认领，会把派生复盘任务的原记录当成完成证据；这类误判的完成状态要撤回
function claimedByOrigin(task, records) {
  if (task.kind !== "review" || !task.target?.reviewResultId || !task.doneAt) return false;
  const list = records.byDay.get(dated(task.doneAt))?.units.get(task.target.unitId) ?? [];
  return list.some((entry) => entry.id === task.target.reviewResultId && entry.at === task.doneAt);
}

export function refreshProgress(plan, records, today) {
  if (!plan) return null;
  const claimed = new Set();
  const planSince = plan.createdAt;
  const evidenceOf = (task, record) => taskEvidence(task, record, claimed, planSince);
  const tasks = plan.days.flatMap((day) => [...day.tasks]
    .sort((a, b) => Number(b.kind === "mock") - Number(a.kind === "mock"))
    .map((task) => ({ task, date: day.date })));
  let changed = false;

  const complete = ({ progress }) => progress.total > 0 && progress.done === progress.total;
  function update(task, status, progress, doneAt) {
    if (task.status === status && (task.progress?.done ?? 0) === progress.done &&
      (task.progress?.total ?? 0) === progress.total && task.doneAt === doneAt) return;
    task.status = status;
    if (progress.done) task.progress = progress;
    else delete task.progress;
    if (doneAt) task.doneAt = doneAt;
    else delete task.doneAt;
    changed = true;
  }
  function claim(entries) {
    for (const entry of entries) {
      claimed.add(entry.key);
      if (entry.alias) claimed.add(entry.alias);
    }
  }

  // 先保留已确认的证据，再按日期匹配；一次练习只能归给一个任务。
  for (const { task } of tasks) {
    if (task.status === "done" && claimedByOrigin(task, records)) update(task, "todo", { done: 0, total: 1 });
    // 旧版把排进计划之前的练习（如诊断卷）认成完成的，撤回
    const since = task.plannedAt ?? planSince;
    if (task.status === "done" && task.doneAt && since && task.doneAt < since) update(task, "todo", { done: 0, total: 1 });
    if (task.status !== "done" || !task.doneAt) continue;
    const evidence = evidenceOf(task, records.byDay.get(dated(task.doneAt)));
    claim(evidence.entries);
  }
  for (const { task, date } of tasks) {
    if (date > today || task.status === "done") continue;
    const evidence = evidenceOf(task, records.byDay.get(date));
    const { progress, entries } = evidence;
    claim(entries);
    if (complete(evidence)) update(task, "done", progress, entries.map((entry) => entry.at).sort().at(-1));
    else if (progress.done || (date === today && task.status === "partial")) update(task, progress.done ? "partial" : "todo", progress);
  }
  for (const { task, date } of tasks) {
    if (date <= today || task.status === "done" || task.kind === "vocab") continue;
    const evidence = evidenceOf(task, records.byDay.get(today));
    if (!complete(evidence)) continue;
    claim(evidence.entries);
    update(task, "done", evidence.progress, evidence.entries.map((entry) => entry.at).sort().at(-1));
  }
  return changed;
}

export function paceAndStreak(plan, today) {
  const active = (plan?.days || []).filter((day) => day.tasks.length);
  let total = 0, expected = 0, actual = 0, streak = 0, expectedDays = 0;
  const loads = [];
  for (const day of active) {
    const minutes = day.tasks.reduce((sum, task) => sum + task.minutes, 0);
    total += minutes;
    loads.push(minutes);
    actual += day.tasks.reduce((sum, task) => sum + task.minutes * (task.status === "done" ? 1
      : task.status === "partial" && task.progress?.total ? task.progress.done / task.progress.total : 0), 0);
    if (day.date > today) continue;
    if (day.date < today) {
      expected += minutes;
      expectedDays++;
    }
    if (day.tasks.every((task) => task.status === "done")) streak++;
    else if (day.date < today) streak = 0;
  }
  let actualDays = 0;
  let balance = actual;
  for (const minutes of loads) {
    actualDays += clamp(balance, minutes) / minutes;
    balance -= minutes;
    if (balance <= 0) break;
  }
  const delta = actualDays - expectedDays;
  const status = Math.abs(delta) < .5 ? "on_track" : delta > 0 ? "ahead" : "behind";
  return { pace: { expectedPct: total ? percent(expected / total) : 0, actualPct: total ? percent(actual / total) : 0,
    status, deltaDays: status === "on_track" ? 0 : Math.sign(delta) * Math.round(Math.abs(delta)) }, streak };
}

export function practiceSummary(backend, records, today, length, includeTypes = true) {
  const from = addDays(today, 1 - length);
  const out = dates(from, today).map((date) => {
    const day = records.byDay.get(date);
    const row = { date, reading: { units: 0, correct: 0, total: 0 }, listening: { units: 0, correct: 0, total: 0 },
      writing: 0, speaking: 0, newWords: 0, reviewWords: 0 };
    if (day) {
      row.speaking = Math.max(day.speaking.size, day.questions.size);
      for (const words of day.words.values()) {
        row.newWords += words.new.size;
        row.reviewWords += words.review.size;
      }
    }
    return row;
  });
  const index = new Map(out.map((day) => [day.date, day]));
  const recent = records.recentAttempts.filter((a) => a.date >= from && a.date <= today);
  for (const item of recent) {
    const row = index.get(item.date);
    if (item.skill === "writing") row.writing++;
    if (!examKinds.has(item.skill)) continue;
    row[item.skill].units++;
    row[item.skill].correct += item.correct;
    row[item.skill].total += item.total;
  }
  const weak = new Map();
  if (includeTypes) for (const item of recent.filter((a) => a.total > 0 && a.correct < a.total).slice(-12)) {
    const review = backend.ai.getReview?.(item.id);
    const subtypes = new Map((review?.parts || []).flatMap((part) => (part.groups || [])
      .flatMap((group) => (group.questions || []).map((question) => [question.id, question.subtype ?? group.subtype]))));
    for (const detail of review?.details || []) {
      if (!["0", "1", "2"].includes(detail.state)) continue;
      const key = `${item.skill}:${subtypes.get(detail.questionId) || detail.type || "unknown"}`;
      const stat = bucket(weak, key, () => ({ questionType: key, total: 0, wrong: 0 }));
      stat.total++;
      stat.wrong += Number(detail.state !== "1");
    }
  }
  return { days: out, weakTypes: [...weak.values()].filter((x) => x.wrong)
    .sort((a, b) => b.wrong - a.wrong || b.wrong / b.total - a.wrong / a.total).slice(0, 8) };
}
