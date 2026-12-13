import { speakingState } from "../speakingStore.js";
import { reconcileWritingRecords, usableWritingBand, WRITING_ATTEMPT_META_SQL } from "./writingRecords.js";
import { addDays, dates, localDate } from "./strategy.js";
import { readJson } from "./catalog.js";
import { answeredCount, isBlankExamPayload } from "./examAttempts.js";
import { EXAM_SKILLS, reviewMarks, reviewReceipts, reviewRevocations, saveReviewReceipts, taskReviewId } from "./examReview.js";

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
const dayRecord = () => ({ units: new Map(), reviews: new Map(), mocks: [], speaking: new Map(), words: new Map() });
const examKinds = new Set(EXAM_SKILLS);
const validBand = (n) => typeof n === "number" && n >= 0 && n <= 9;

export function loadRecords(backend, { from, today, now, plan }) {
  const byDay = new Map();
  const units = new Map();
  const examPractice = new Map();
  const pendingReviews = new Map();
  const practiceReviews = { writing: new Map(), speaking: new Map() };
  const completedReviews = new Map();
  const accuracy = new Map();
  const recentAttempts = [];
  const vocabKnownSets = new Map();
  const vocabDue = new Map();
  const speaking = speakingState(backend, plan);
  const cutoff = now.toISOString();
  const rows = backend.db.prepare(`
    SELECT id, kind, unit_id, channel, created_at, correct, total, graded,
      CASE WHEN kind='mixed' THEN result END AS mixed_result,
      CASE WHEN kind='exam' THEN payload END AS exam_payload,
      ${WRITING_ATTEMPT_META_SQL}
    FROM attempts WHERE kind IN ('exam', 'mixed', 'writing') AND created_at <= ?
    ORDER BY created_at, rowid
  `).all(cutoff);
  const writingAttemptRows = [];
  for (const row of rows) {
    if (row.kind === "writing") {
      writingAttemptRows.push(row);
      continue;
    }
    const date = dated(row.created_at);
    if (!date || date > today) continue;
    const record = { key: `a:${row.id}`, id: row.id, at: row.created_at, date, kind: row.kind };
    if (row.kind === "mixed") {
      if (date < from) continue;
      const children = readJson(row.mixed_result)?.children ?? [];
      const ids = children.map((child) => String(child.originalUnitId ?? "")).filter(Boolean);
      if (ids.length) bucket(byDay, date, dayRecord).mocks.push({
        ...record, compositionId: row.unit_id, channel: row.channel, ids, children
      });
      continue;
    }
    if (row.kind === "exam" && !examKinds.has(row.channel)) continue;
    // 空卷（一题没答）照样算“做过这篇”，但不当正确率证据：不估分，也不派生错题复盘
    const payload = row.kind === "exam" ? readJson(row.exam_payload) : null;
    const blankSheet = isBlankExamPayload(payload);
    const acc = row.graded && row.total > 0 && Number.isFinite(row.correct) && !blankSheet ? row.correct / row.total * 100 : null;
    units.set(row.unit_id, { ...record, accuracy: acc });
    const meaningful = row.kind === "exam" && (acc != null || (!blankSheet && Array.isArray(payload?.parts) && answeredCount(payload) > 0));
    if (meaningful) {
      const practice = examPractice.get(row.unit_id);
      examPractice.set(row.unit_id, { ...record, accuracy: acc, repeated: !!practice && (practice.repeated || record.at > practice.at) });
    }
    if (date >= from) {
      bucket(bucket(byDay, date, dayRecord).units, row.unit_id, () => []).push({ ...record, meaningful });
      recentAttempts.push({ id: row.id, date, skill: row.channel, correct: acc == null ? 0 : row.correct, total: acc == null ? 0 : row.total });
    }
    if (acc != null) {
      const latest = bucket(accuracy, row.channel, () => new Map());
      latest.delete(row.unit_id);
      latest.set(row.unit_id, acc);
    }
  }
  for (const { tasks } of plan?.days ?? []) for (const task of tasks) {
    const since = task.plannedAt ?? plan.createdAt;
    if (task.kind === "review" && task.status === "done" && task.target?.reviewResultId &&
      task.doneAt && task.doneAt <= cutoff && (!since || task.doneAt >= since)) {
      const previous = completedReviews.get(task.target.reviewResultId);
      const at = task.doneAt;
      const matched = byDay.get(dated(at))?.units.get(task.target.unitId)?.find((entry) => entry.at === at);
      if ((task.manual || matched?.meaningful !== false) && (!previous || previous < at)) completedReviews.set(task.target.reviewResultId, at);
    }
  }
  const marks = reviewMarks(backend, cutoff);
  const revoked = reviewRevocations(backend);
  function recordReview(id, at) {
    const date = dated(at);
    if (date && date >= from) bucket(byDay, date, dayRecord).reviews.set(id, { key: `r:${id}`, at });
  }
  const receiptAt = reviewReceipts(backend, cutoff, marks, revoked);
  const confirmed = new Map();
  for (const [id, attempt] of examPractice) {
    if (attempt.accuracy == null || attempt.accuracy >= 100) continue;
    const at = receiptAt(attempt);
    recordReview(attempt.id, at);
    const doneAt = revoked.has(attempt.id) ? null : completedReviews.get(attempt.id);
    if (at || doneAt > attempt.at) confirmed.set(attempt.id, at ?? doneAt);
    else if (!attempt.repeated) pendingReviews.set(id, attempt);
  }
  saveReviewReceipts(backend, confirmed);

  const learned = { speaking: [], writing: [] };
  const speakingTargets = new Map((plan?.days ?? []).flatMap(({ tasks }) => tasks)
    .filter(({ kind }) => kind === "speaking").map(({ id, target }) => [id, target]));
  function recordAnswer(questionId, date, at, recordId, taskId) {
    if (!questionId || date < from) return;
    const questions = bucket(byDay, date, dayRecord).speaking;
    bucket(questions, questionId, () => []).push({ key: `s:${questionId}:${date}`, at, recordId, taskId });
  }
  for (const item of speaking.marks) {
    const date = dated(item.at);
    if (date && date <= today && item.at <= cutoff) recordAnswer(item.questionId, date, item.at);
  }
  for (const item of speaking.history) {
    const date = dated(item.at);
    if (!date || date > today || item.at > cutoff) continue;
    if (validBand(item.band)) learned.speaking.push(item.band);
    const scope = item.scope;
    const target = speakingTargets.get(scope?.taskId);
    const topicIds = new Set([item.topicId, item.setId, scope?.topicId, target?.speakingTopicId, target?.speakingSetId,
      ...(Array.isArray(scope?.topicIds) ? scope.topicIds : [])].filter(Boolean));
    const keys = new Set(item.questionId ? [item.questionId] : []);
    for (const key of Array.isArray(scope?.keys) ? scope.keys : []) {
      if (typeof key !== "string") continue;
      const question = speaking.questions.get(key);
      keys.add(question?.key ?? key);
      if (question?.topicId) topicIds.add(question.topicId);
      if (question?.setId) topicIds.add(question.setId);
    }
    for (const key of keys) recordAnswer(key, date, item.at, item.id, scope?.taskId);
    for (const id of topicIds) {
      if ((practiceReviews.speaking.get(id)?.at ?? "") < item.at) {
        practiceReviews.speaking.set(id, { id: item.id, at: item.at, date });
      }
    }
    const markedAt = marks.get(item.id);
    if (markedAt >= item.at) recordReview(item.id, markedAt);
  }
  for (const day of byDay.values()) for (const [key, entries] of day.speaking) {
    // Paste-back also writes a legacy practice marker at the same timestamp.
    // The marker must not allow another task to claim a scoped answer.
    const recordedAt = new Set(entries.filter(({ recordId }) => recordId).map(({ at }) => at));
    day.speaking.set(key, entries.filter(({ recordId, at }) => recordId || !recordedAt.has(at))
      .sort((a, b) => a.at.localeCompare(b.at)));
  }
  const { records: writingRecords, deletedIds: deletedWritingIds } = reconcileWritingRecords(backend, {
    cutoff,
    attemptRows: writingAttemptRows,
    includeScores: false
  });
  for (const item of writingRecords) {
    const date = dated(item.at);
    if (!date || date > today) continue;
    const band = usableWritingBand(item.band);
    if (band != null) learned.writing.push(band);
  }
  for (const item of [...writingRecords].reverse()) {
    const date = dated(item.at);
    if (!date || date > today) continue;
    const hasAttempt = Boolean(item.hasAttempt && item.attemptId);
    const record = {
      key: hasAttempt ? `a:${item.attemptId}` : `wkv:${item.key}`,
      id: hasAttempt ? item.attemptId : null,
      at: item.at,
      date,
      kind: "writing",
      hasAttempt
    };
    if (item.unitId) {
      if (hasAttempt) practiceReviews.writing.set(item.unitId, record);
      units.set(item.unitId, { ...record, accuracy: null });
    }
    if (date >= from) {
      if (item.unitId) {
        bucket(bucket(byDay, date, dayRecord).units, item.unitId, () => []).push({ ...record, meaningful: false });
      }
      recentAttempts.push({
        id: hasAttempt ? item.attemptId : record.key,
        date,
        skill: "writing",
        correct: 0,
        total: 0
      });
    }
    if (hasAttempt) {
      const markedAt = marks.get(item.attemptId);
      if (markedAt >= item.at) recordReview(item.attemptId, markedAt);
    }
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
    byDay, units, pendingReviews, practiceReviews, recentAttempts, currentBand, marks, revoked, deletedWritingIds,
    vocabKnown: new Map([...vocabKnownSets].map(([id, words]) => [id, words.size])),
    vocabDue,
    speakingQuestions: speaking.questions,
    speakingPracticed: speaking.practiced,
    spoken: (topic) => topic.questions.some(({ key }) => Object.hasOwn(speaking.practiced, key))
  };
}

export function speakingItemId(target) {
  return target?.speakingSetId ?? target?.speakingTopicId ?? null;
}

export function speakingTaskKeys(target, questions) {
  const scope = target?.speakingSetId ? { setId: target.speakingSetId } : { topicId: target?.speakingTopicId };
  return (target?.speakingQuestions ?? []).map(({ key, text, part }) => questions?.resolve(key, text, part, scope)?.key ?? key);
}

function taskEvidence(task, record, claimed, planSince, speakingQuestions, until, deletedWritingIds) {
  const result = (entries, total, done = entries.length) => ({ entries, progress: { done, total } });
  if (!record) return result([], 0);
  const target = task.target;
  if (task.kind === "writing" && target?.reviewRecordId && deletedWritingIds?.has(target.reviewRecordId)) {
    return result([], 0);
  }
  // 只认任务排进计划之后的练习：生成计划前做过的（如诊断卷、派生复盘的原记录）不能直接完成新任务
  // 旧计划的任务没有 plannedAt，用计划生成时间兜底
  const since = task.plannedAt ?? planSince;
  const unused = (entry) => entry && !claimed.has(entry.key) && (!since || !entry.at || entry.at >= since) &&
    (!until || entry.at <= until);
  const unit = (id, kind) => record.units.get(id)?.find((entry) => (entry.kind ?? kind) === kind && unused(entry) &&
    entry.id !== target.reviewRecordId);
  if (task.kind === "mock") {
    const ids = [...new Set(target.unitIds || [])];
    const mock = record.mocks.find((m) => unused(m) && m.channel === target.compose?.channel &&
      m.ids.length === ids.length && ids.every((id) => m.ids.includes(id)) &&
      m.children.every((child) => !claimed.has(`a:${child.resultId}`)));
    if (mock) return result([mock, ...mock.children.map((child) => ({ key: `a:${child.resultId}`, at: mock.at }))], ids.length + 1);
    return result(ids.map((id) => unit(id, "exam")).filter(Boolean), ids.length + 1);
  }
  if (task.kind === "vocab") {
    const words = record.words.get(target.vocabBook);
    if (!words) return result([], 0);
    const take = (kind, n) => [...words[kind].values()].filter(unused).slice(0, n);
    return result([...take("new", target.newWords), ...take("review", target.reviewWords)], target.newWords + target.reviewWords);
  }
  if (target.reviewRecordId && taskReviewId(task)) {
    const reviewed = record.reviews?.get(target.reviewRecordId);
    if (unused(reviewed)) return result([reviewed], 1);
  }
  if (task.kind === "speaking") {
    const keys = speakingTaskKeys(target, speakingQuestions);
    const entries = keys.flatMap((key) => {
      const entry = record.speaking.get(key)?.find((entry) => unused(entry) &&
        (!target.reviewRecordId || entry.recordId !== target.reviewRecordId) && (!entry.taskId || entry.taskId === task.id));
      return entry ? [entry] : [];
    });
    return result([...new Map(entries.map((entry) => [entry.key, entry])).values()], keys.length);
  }
  if (task.kind === "review" && target.reviewResultId) {
    // 错题复盘：只认原记录之后的重做，派生出这个任务的那次练习本身不算
    const list = record.units.get(target.unitId) ?? [];
    const origin = list.find((entry) => entry.id === target.reviewResultId);
    const redo = list.find((entry) => entry.meaningful !== false && unused(entry) &&
      entry.id !== target.reviewResultId && (!origin || entry.at > origin.at));
    const reviewed = record.reviews?.get(target.reviewResultId);
    const evidence = redo ?? (unused(reviewed) ? reviewed : null);
    return result(evidence ? [evidence] : [], 1);
  }
  const practice = unit(target.writingUnitId ?? target.unitId, task.kind === "writing" ? "writing" : "exam");
  return result(practice ? [practice] : [], 1);
}

function completionRef(task, entries) {
  const [first] = entries;
  if (!first || first.key === `r:${taskReviewId(task)}`) return null;
  if (task.kind === "mock") return { kind: "mock", compositionId: first.compositionId,
    attemptId: first.id, resultIds: first.children.map(({ resultId }) => resultId) };
  if (task.kind === "writing") return first.hasAttempt && first.id ? { kind: "writing", attemptId: first.id } : null;
  if (examKinds.has(task.kind) || task.kind === "review") return { kind: "exam", resultId: first.id };
  if (task.kind === "speaking") {
    const recordIds = [...new Set(entries.map(({ recordId }) => recordId).filter(Boolean))];
    if (recordIds.length) return { kind: "speaking", recordIds };
  }
  return null;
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
  const evidenceOf = (task, record, until) => taskEvidence(task, record, claimed, planSince, records.speakingQuestions, until, records.deletedWritingIds);
  const tasks = plan.days.flatMap((day) => [...day.tasks]
    .sort((a, b) => Number(b.kind === "mock") - Number(a.kind === "mock"))
    .map((task) => ({ task, date: day.date })));
  let changed = false;

  const complete = ({ progress }) => progress.total > 0 && progress.done === progress.total;
  function update(task, status, progress, doneAt, reviewedAt, doneRef) {
    if (task.status === status && (task.progress?.done ?? 0) === progress.done &&
      (task.progress?.total ?? 0) === progress.total && task.doneAt === doneAt && task.reviewedAt === reviewedAt &&
      !task.doneRef && !doneRef) return;
    task.status = status;
    if (progress.done) task.progress = progress;
    else delete task.progress;
    if (doneAt) task.doneAt = doneAt;
    else delete task.doneAt;
    if (reviewedAt) task.reviewedAt = reviewedAt;
    else delete task.reviewedAt;
    if (doneRef) task.doneRef = doneRef;
    else delete task.doneRef;
    changed = true;
  }
  function finish(task, { progress, entries }) {
    const receipt = entries.find(({ key }) => key === `r:${taskReviewId(task)}`);
    update(task, "done", progress, entries.map(({ at }) => at).sort().at(-1), receipt?.at, completionRef(task, entries));
  }
  function claim(entries) {
    for (const entry of entries) claimed.add(entry.key);
  }

  // 先保留已确认的证据，再按日期匹配；一次练习只能归给一个任务。
  // 手动打勾的任务以用户为准，自动核对不再改写它的状态。
  const speakingFirstDate = new Map();
  const speakingOnOrBeforeToday = new Set();
  for (const { task, date } of tasks) {
    if (task.kind !== "speaking" || task.target?.reviewRecordId) continue;
    const spId = speakingItemId(task.target);
    if (!spId) continue;
    if (!speakingFirstDate.has(spId) || date < speakingFirstDate.get(spId)) speakingFirstDate.set(spId, date);
    if (date <= today) speakingOnOrBeforeToday.add(spId);
  }
  for (const { task, date: taskDate } of tasks) {
    const id = taskReviewId(task);
    if (!task.manual && id && task.status === "done" && task.doneAt) {
      const invalidReceipt = task.reviewedAt && task.reviewedAt !== records.marks?.get(id);
      if (invalidReceipt || records.revoked?.get(id) === task.doneAt) update(task, "todo", { done: 0, total: 1 });
    }
    if (!task.manual && task.status === "done" && claimedByOrigin(task, records)) update(task, "todo", { done: 0, total: 1 });
    if (!task.manual && task.status === "done" && task.kind === "writing") {
      const deletedWriting = records.deletedWritingIds;
      const refDeleted = task.doneRef?.kind === "writing" && deletedWriting?.has(task.doneRef.attemptId);
      const reviewDeleted = task.target?.reviewRecordId && deletedWriting?.has(task.target.reviewRecordId);
      if (refDeleted || reviewDeleted) update(task, "todo", { done: 0, total: 1 });
    }
    // 旧版把排进计划之前的练习（如诊断卷）认成完成的，撤回
    const since = task.plannedAt ?? planSince;
    if (!task.manual && task.status === "done" && task.doneAt && since && task.doneAt < since) update(task, "todo", { done: 0, total: 1 });
    // 跨天重复排了同一套/同一话题口语，且被更早一天的练习误判成完成的，仅撤回今天及以后的误判（不动历史）
    if (!task.manual && taskDate >= today && task.kind === "speaking" && !task.target?.reviewRecordId &&
      task.status === "done" && task.doneAt) {
      const doneDate = dated(task.doneAt);
      const spId = speakingItemId(task.target);
      const firstDate = spId ? speakingFirstDate.get(spId) : null;
      if (doneDate && doneDate < taskDate && firstDate && firstDate < taskDate) {
        update(task, "todo", { done: 0, total: 1 });
      }
    }
    if (task.status !== "done" || !task.doneAt) continue;
    const ref = task.doneRef;
    if (ref?.kind === "exam" || ref?.kind === "writing" || ref?.kind === "mock") {
      for (const id of ref.kind === "mock" ? [ref.attemptId, ...ref.resultIds] : [ref.attemptId ?? ref.resultId]) claimed.add(`a:${id}`);
      continue;
    }
    const date = dated(task.doneAt);
    if (task.kind === "speaking" && !task.reviewedAt) {
      for (const key of speakingTaskKeys(task.target, records.speakingQuestions)) {
        if (date) claimed.add(`s:${key}:${date}`);
        if (taskDate && taskDate !== date) claimed.add(`s:${key}:${taskDate}`);
      }
      continue;
    }
    if (task.manual && !ref) continue;
    const evidence = evidenceOf(task, records.byDay.get(date), task.doneAt);
    claim(evidence.entries);
  }
  for (const { task, date } of tasks) {
    if (task.manual || date > today || task.status === "done") continue;
    const evidence = evidenceOf(task, records.byDay.get(date));
    const { progress, entries } = evidence;
    claim(entries);
    if (complete(evidence)) finish(task, evidence);
    else if (progress.done || (date === today && task.status === "partial")) update(task, progress.done ? "partial" : "todo", progress);
  }
  for (const { task, date } of tasks) {
    if (task.manual || date <= today || task.status === "done" || task.kind === "vocab") continue;
    if (task.kind === "speaking" && !task.target?.reviewRecordId) {
      const spId = speakingItemId(task.target);
      if (spId && speakingOnOrBeforeToday.has(spId)) continue;
    }
    const evidence = evidenceOf(task, records.byDay.get(today));
    if (!complete(evidence)) continue;
    claim(evidence.entries);
    finish(task, evidence);
  }
  return changed;
}

export function paceAndStreak(plan, today, days, rest = []) {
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
    if (days) continue;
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
    status, deltaDays: status === "on_track" ? 0 : Math.sign(delta) * Math.round(Math.abs(delta)) },
  streak: days ? streakOf(days, today, rest) : streak };
}

// 连续打卡：当天完成计划任务 ≥1 项，或背单词 ≥10 个（新学、复习、斩词按词条去重）。
export const CHECKIN_WORDS = 10;
export function checkinDays(backend, plan, today) {
  const days = new Set();
  for (const day of plan?.days || []) {
    if (day.date <= today && day.tasks.some((task) => task.status === "done")) days.add(day.date);
  }
  const words = new Map();
  for (const row of backend.db.prepare("SELECT entry_id, at FROM vocab_log WHERE kind IN ('new', 'review', 'kill')").all()) {
    if (!row.entry_id) continue;
    const date = dated(row.at);
    if (!date || date > today) continue;
    bucket(words, date, () => new Set()).add(row.entry_id);
  }
  for (const [date, entries] of words) if (entries.size >= CHECKIN_WORDS) days.add(date);
  return [...days].sort();
}

// 今天还没打卡时沿用截至昨天的天数；连续天数从今天或昨天往前数。计划里的休息日不计数，也不打断连续。
export function streakOf(days, today, rest = []) {
  const set = new Set(days);
  const skip = new Set(rest);
  let date = set.has(today) || skip.has(today) ? today : addDays(today, -1);
  let streak = 0;
  while (set.has(date) || skip.has(date)) {
    if (set.has(date)) streak++;
    date = addDays(date, -1);
  }
  return streak;
}

// 计划里不排练习的日子（预算 0 且没有任务）不算打卡日，也不打断连续。
export function restDays(plan) {
  return (plan?.days ?? []).filter((day) => !day.tasks.length && (day.budgetMinutes ?? 0) === 0).map((day) => day.date);
}

// 单词页的打卡日历读 vocab:checkins。把统一口径的打卡日并入，两处显示同一个连续天数；只增不减。
export function mergeCheckins(backend, days) {
  const key = "vocab:checkins";
  const stored = backend.kvGet(key, []);
  const existing = Array.isArray(stored) ? stored.filter((date) => typeof date === "string") : [];
  const merged = [...new Set([...existing, ...days])].sort();
  if (merged.length !== existing.length) backend.kvSet(key, merged);
  return merged;
}


export function practiceSummary(backend, records, today, length, includeTypes = true) {
  const from = addDays(today, 1 - length);
  const out = dates(from, today).map((date) => {
    const day = records.byDay.get(date);
    const row = { date, reading: { units: 0, correct: 0, total: 0 }, listening: { units: 0, correct: 0, total: 0 },
      writing: 0, speaking: 0, newWords: 0, reviewWords: 0 };
    if (day) {
      row.speaking = day.speaking.size;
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
