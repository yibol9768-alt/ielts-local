import { AiError } from "../ai/store.js";
import { readJson } from "./catalog.js";
import { isBlankExamPayload } from "./examAttempts.js";
import { addDays, localDate, weekday } from "./strategy.js";
import { reconcileWritingRecords, usableWritingBand } from "./writingRecords.js";

const EXAMS = ["listening", "reading"];
const AI_SKILLS = ["writing", "speaking"];
const SKILLS = [...EXAMS, ...AI_SKILLS];
const EXAM_DAYS = 14;
const AI_DAYS = 28;
const MIN_SAMPLES = { listening: 2, reading: 2, writing: 2, speaking: 3 };
const BAND_TABLE = {
  listening: [[39, 9], [37, 8.5], [35, 8], [32, 7.5], [30, 7], [26, 6.5], [23, 6], [18, 5.5], [16, 5], [13, 4.5], [10, 4]],
  reading: [[39, 9], [37, 8.5], [35, 8], [33, 7.5], [30, 7], [27, 6.5], [23, 6], [19, 5.5], [15, 5], [13, 4.5], [10, 4]]
};

const localMidnight = (day) => new Date(day + "T00:00:00");
const windowStart = (day, days) => localMidnight(addDays(day, 1 - days));
const monday = (day) => addDays(day, -((weekday(day) + 6) % 7));
const validDay = (day) => typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day)
  && Number.isFinite(Date.parse(day)) && addDays(day, 0) === day;
const half = (n) => Math.round(n * 2) / 2;
const mean = (values) => values.reduce((sum, n) => sum + n, 0) / values.length;

// 采用 IELTS / IDP 公布的典型分档。低于表末档时给出保守的近似分。
function asBand(skill, raw) {
  const table = BAND_TABLE[skill];
  const rounded = Math.round(raw);
  return table.find(([minimum]) => rounded >= minimum)?.[1]
    ?? Math.min(3.5, half(1 + Math.max(0, raw) * 3 / table.at(-1)[0]));
}

export function loadScoreSamples(backend, firstDay, cutoff, { includeWritingScores = true } = {}) {
  const samples = Object.fromEntries(SKILLS.map((skill) => [skill, []]));
  const examStart = windowStart(firstDay, EXAM_DAYS);
  const rows = backend.db.prepare(`
    SELECT id, channel, unit_id, created_at, correct, total, payload FROM attempts
    WHERE kind='exam' AND channel IN ('listening','reading') AND graded=1
      AND correct>0 AND correct<=total AND created_at BETWEEN ? AND ?
    ORDER BY created_at DESC, rowid DESC
  `).all(examStart.toISOString(), cutoff.toISOString());
  for (const row of rows) {
    const at = Date.parse(row.created_at);
    if (!Number.isFinite(at) || isBlankExamPayload(readJson(row.payload))) continue;
    samples[row.channel].push({ at, unit: row.unit_id || row.id, correct: row.correct, total: row.total });
  }

  const aiStart = windowStart(firstDay, AI_DAYS);
  const aiStartMs = aiStart.getTime();
  const cutoffMs = cutoff.getTime();
  const { records: writingRecords } = reconcileWritingRecords(backend, {
    cutoff: cutoff.toISOString(),
    includeScores: includeWritingScores
  });
  for (const item of writingRecords) {
    const at = item.at ? Date.parse(item.at) : NaN;
    if (!Number.isFinite(at) || at < aiStartMs || at > cutoffMs) continue;
    const band = usableWritingBand(item.band);
    if (band == null) continue;
    samples.writing.push({ at, band, scores: item.scores ?? undefined, resultId: item.attemptId || null });
  }

  const speakingHistory = backend.kvGet("ui:speaking-history", []);
  for (const item of Array.isArray(speakingHistory) ? speakingHistory : []) {
    const at = Date.parse(item?.at);
    if (!Number.isFinite(at) || at < aiStart || at > cutoff) continue;
    const grade = item.grade;
    const band = grade?.overallBand ?? item.band;
    if (!Number.isFinite(band) || band <= 0 || band > 9) continue;
    samples.speaking.push({ at, band, scores: grade?.scores, resultId: null });
  }
  return samples;
}

function estimateExam(skill, samples) {
  const seen = new Set();
  let correct = 0;
  let questions = 0;
  // 同一单元只取窗口内最后一份可估分的作答。
  for (const sample of samples) {
    if (seen.has(sample.unit)) continue;
    seen.add(sample.unit);
    correct += sample.correct;
    questions += sample.total;
  }
  if (!questions) return null;
  const raw40 = correct * 40 / questions;
  const band = asBand(skill, raw40);
  const p = correct / questions;
  // Wilson 区间映射到分数区间。
  const denom = 1 + 1 / questions;
  const center = (p + .5 / questions) / denom;
  const radius = Math.sqrt((p * (1 - p) + .25 / questions) / questions) / denom;
  return {
    band, low: Math.min(band, asBand(skill, (center - radius) * 40)),
    high: Math.max(band, asBand(skill, (center + radius) * 40)),
    questions, attempts: seen.size, lowSample: seen.size < MIN_SAMPLES[skill],
    raw40: Math.round(raw40 * 10) / 10, belowTable: Math.round(raw40) < BAND_TABLE[skill].at(-1)[0]
  };
}

export function estimateScores(samples, cutoff) {
  const day = localDate(cutoff);
  const examStart = windowStart(day, EXAM_DAYS);
  const aiStart = windowStart(day, AI_DAYS);
  const within = (skill, start) => samples[skill].filter(({ at }) => at >= start && at <= cutoff);
  const scores = {};
  for (const skill of EXAMS) scores[skill] = estimateExam(skill, within(skill, examStart));
  for (const skill of AI_SKILLS) {
    const grades = within(skill, aiStart);
    const n = grades.length;
    scores[skill] = n ? { band: half(mean(grades.map(({ band }) => band))), n,
      lowSample: n < MIN_SAMPLES[skill], grades } : null;
  }
  const bands = SKILLS.map((skill) => scores[skill]?.band);
  scores.overall = bands.every((band) => band != null) ? half(mean(bands)) : null;
  return scores;
}

function weekCutoff(to, now, today) {
  return to >= today ? now : new Date(localMidnight(addDays(to, 1)).getTime() - 1);
}

export function buildScoreHistory(backend, input, now) {
  const { from, to, bucket } = input ?? {};
  if (bucket !== "week" || !validDay(from) || !validDay(to) || from > to) {
    throw new AiError(400, "COACH_INVALID_SCORE_HISTORY", "请提供有效的起止日期，按周查询分数走势");
  }
  const today = localDate(now);
  const first = monday(from);
  const last = monday(to);
  const lastDay = to < today ? to : today;
  const firstEnd = addDays(first, 6);
  const firstAsOf = firstEnd < lastDay ? firstEnd : lastDay;
  const samples = first > today ? null : loadScoreSamples(backend, firstAsOf, weekCutoff(lastDay, now, today), { includeWritingScores: false });
  const weeks = [];
  for (let start = first; start <= last; start = addDays(start, 7)) {
    const end = addDays(start, 6);
    const asOf = end < lastDay ? end : lastDay;
    const scores = !samples || start > today ? null : estimateScores(samples, weekCutoff(asOf, now, today));
    const row = { from: start, to: end, asOf, listening: null, reading: null, writing: null, speaking: null,
      overall: scores?.overall ?? null };
    for (const skill of SKILLS) {
      if (!scores?.[skill]) continue;
      const { raw40: _raw40, belowTable: _belowTable, grades: _grades, ...point } = scores[skill];
      row[skill] = point;
    }
    weeks.push(row);
  }
  return { weeks };
}
