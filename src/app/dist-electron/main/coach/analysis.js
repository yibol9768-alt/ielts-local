import { createHash } from "node:crypto";
import { readJson } from "./catalog.js";
import { classifyQuestion, wrongCause, QUESTION_LABELS, CAUSE_LABELS } from "./questionTypes.js";
import { addDays, LABELS, localDate } from "./strategy.js";

const SKILLS = ["listening", "reading", "writing", "speaking"];
const BAND_TABLE = {
  listening: [[39, 9], [37, 8.5], [35, 8], [32, 7.5], [30, 7], [26, 6.5], [23, 6], [18, 5.5], [16, 5], [13, 4.5], [11, 4]],
  reading: [[39, 9], [37, 8.5], [35, 8], [33, 7.5], [30, 7], [27, 6.5], [23, 6], [19, 5.5], [15, 5], [13, 4.5], [10, 4]]
};
const DIMENSIONS = {
  taskAchievement: "任务完成", taskResponse: "任务回应", coherenceAndCohesion: "连贯与衔接",
  fluencyAndCoherence: "流利度与连贯性", lexicalResource: "词汇资源",
  grammaticalRangeAndAccuracy: "语法多样性与准确性", pronunciation: "发音"
};
const half = (n) => Math.round(n * 2) / 2;
const pct = (a, b) => b > 0 ? Math.round(a / b * 1000) / 10 : null;
const oneDecimal = (n) => Math.round(n * 10) / 10;
const mean = (values) => values.reduce((sum, n) => sum + n, 0) / values.length;
const confidence = (n) => n >= 25 ? "high" : n >= 8 ? "medium" : "low";
const usableBand = (n) => Number.isFinite(n) && n >= 0 && n <= 9;
const dayOf = (s) => localDate(new Date(s));
const epoch = (value) => Number.isFinite(Date.parse(value)) ? Date.parse(value) : 0;
const blank = () => ({ total: 0, correct: 0, examples: [], elapsed: 0, timedQuestions: 0, timed: 0, overtime: 0 });

// 交卷时一题都没作答（空卷）：成绩照常保留，但不当作估分、弱项、错因、趋势和诊断完成的证据
export function answeredCount(payload) {
  let n = 0;
  for (const part of payload?.parts ?? []) for (const group of part.groups ?? []) for (const q of group.questions ?? []) {
    const a = q?.userAnswer;
    if (Array.isArray(a) ? a.some((x) => String(x ?? "").trim()) : String(a ?? "").trim()) n++;
  }
  return n;
}
function isBlankAttempt(row) {
  const payload = readJson(row.payload);
  return Array.isArray(payload?.parts) && payload.parts.length > 0 && answeredCount(payload) === 0;
}

function get(map, key, value) {
  if (!map.has(key)) map.set(key, value);
  return map.get(key);
}

export function analysisStamp(backend, cutoff) {
  const data = backend.db.prepare(`
    SELECT COUNT(*) count, MAX(rowid) last, SUM(correct) correct, SUM(total) total FROM attempts
    WHERE kind IN ('exam','mixed','writing') AND created_at <= ?
  `).get(cutoff);
  const grades = backend.db.prepare(`
    SELECT k, updated_at, CASE WHEN k GLOB 'ui:writing-grade:*' AND json_valid(v)
      THEN json_extract(v, '$.scores') ELSE NULL END AS scores
    FROM kv WHERE k IN ('ui:writing-history','ui:speaking-history','coach:profile') OR k GLOB 'ui:writing-grade:*' ORDER BY k
  `).all();
  const source = backend.contentSource();
  const packs = backend.packs.enabled.map((pack) => [pack.packId, pack.version]);
  // 旧诊断可能引用改名前的专辑。题包版本不变时也要重新生成。
  return createHash("sha256").update(JSON.stringify([data, grades, source, packs, 2])).digest("hex");
}

function displayStat(item) {
  return {
    total: item.total, correct: item.correct, accuracy: pct(item.correct, item.total),
    confidence: confidence(item.total), sampleLabelZh: item.total < 8 ? "样本少" : item.total < 25 ? "样本适中" : "样本较充分",
    ...(item.timedQuestions > 0 ? { secondsPerQuestion: oneDecimal(item.elapsed / item.timedQuestions) } : {}),
    ...(item.timed > 0 ? { timedCount: item.timed, overtimeCount: item.overtime } : {})
  };
}

// 采用 IELTS / IDP 公布的典型分档。低于表末档时给出保守的近似分。
function asBand(skill, raw) {
  const table = BAND_TABLE[skill];
  const rounded = Math.round(raw);
  return table.find(([minimum]) => rounded >= minimum)?.[1]
    ?? Math.min(3.5, half(1 + Math.max(0, raw) * 3 / table.at(-1)[0]));
}

function gradeSummary(skill, samples) {
  const scores = samples.map((x) => x.band).filter(usableBand);
  const dimensions = new Map();
  for (const event of samples) {
    for (const [key, band] of Object.entries(event.scores ?? {})) {
      if (!Object.hasOwn(DIMENSIONS, key) || !usableBand(band)) continue;
      const item = get(dimensions, key, { bands: [], examples: [] });
      item.bands.push(band);
      if (event.resultId && item.examples.length < 3) item.examples.push({ resultId: event.resultId, href: `#/write/review/${event.resultId}` });
    }
  }
  const byDimension = [...dimensions.entries()].map(([dimension, item]) => ({
    skill, dimension, labelZh: DIMENSIONS[dimension], band: half(mean(item.bands)), total: item.bands.length,
    confidence: item.bands.length < 3 ? "low" : "medium", examples: item.examples
  })).sort((a, b) => a.band - b.band || b.total - a.total);
  const estimate = scores.length ? half(mean(scores)) : null;
  return { skill, channel: skill, band: estimate, low: estimate == null ? null : Math.min(...scores),
    high: estimate == null ? null : Math.max(...scores), source: scores.length ? "ai-grade" : null,
    sampleSize: scores.length, confidence: scores.length < 3 ? "low" : "medium", dimensions: byDimension };
}

function scoreHistory(backend, cutoff) {
  const writing = backend.kvGet("ui:writing-history", []);
  const speaking = backend.kvGet("ui:speaking-history", []);
  const writingScores = (Array.isArray(writing) ? writing : []).filter((item) => item?.at <= cutoff).slice(0, 20).map((item) => {
    const grade = item.attemptId && backend.kvGet(`ui:writing-grade:${item.attemptId}`);
    return { resultId: item.attemptId, band: grade?.overallBand ?? item.band, scores: grade?.scores };
  });
  const speakingScores = (Array.isArray(speaking) ? speaking : []).filter((item) => item?.at <= cutoff).slice(0, 20)
    .map((item) => ({ band: item.grade?.overallBand ?? item.band, scores: item.grade?.scores }));
  return [gradeSummary("writing", writingScores), gradeSummary("speaking", speakingScores)];
}

function addTiming(item, elapsed, questions, budget) {
  if (!Number.isFinite(elapsed) || elapsed <= 0 || !questions) return;
  item.elapsed += elapsed;
  item.timedQuestions += questions;
  if (budget > 0) {
    item.timed++;
    item.overtime += Number(elapsed > budget * 60);
  }
}

function recentSets(backend, cutoff, blankIds = new Set()) {
  const sets = backend.db.prepare(`
    SELECT id, channel, created_at, elapsed_seconds, result, payload FROM attempts
    WHERE kind='mixed' AND created_at<=? ORDER BY created_at DESC, rowid DESC LIMIT 120
  `).all(cutoff);
  const exam = backend.db.prepare("SELECT total FROM attempts WHERE id=? AND kind='exam'");
  return sets.flatMap((set) => {
    const slots = set.channel === "listening" ? 4 : set.channel === "reading" ? 3 : 0;
    const children = readJson(set.result)?.children;
    if (!slots || !Array.isArray(children) || new Set(children.map((child) => child.originalUnitId).filter(Boolean)).size !== slots) return [];
    return [{ ...set, children, blank: children.every((child) => blankIds.has(child.resultId)),
      questions: children.reduce((sum, child) => sum + (exam.get(child.resultId)?.total || 0), 0) }];
  });
}

export function buildAnalysis(backend, now) {
  const cutoff = now.toISOString();
  const today = localDate(now);
  const types = new Map();
  const parts = new Map();
  const causes = new Map();
  const timing = { reading: blank(), listening: blank() };
  const overall = { reading: blank(), listening: blank() };
  // 每篇取最近一次有作答的记录；只交过空卷的篇目单独计数（blankAttempts），提示重做
  const blankIds = new Set();
  const blankOnly = { reading: new Set(), listening: new Set() };
  const seen = new Set();
  const rows = [];
  for (const row of backend.db.prepare(`
    SELECT * FROM attempts WHERE kind='exam' AND channel IN ('reading','listening') AND created_at<=?
    ORDER BY created_at DESC, rowid DESC
  `).all(cutoff)) {
    const key = `${row.channel}\u0000${row.unit_id}`;
    if (isBlankAttempt(row)) { blankIds.add(row.id); if (!seen.has(key)) blankOnly[row.channel].add(key); continue; }
    if (seen.has(key)) continue;
    seen.add(key);
    blankOnly[row.channel].delete(key);
    if (rows.length < 120) rows.push(row);
  }
  const blankAttempts = { reading: blankOnly.reading.size, listening: blankOnly.listening.size };
  const sets = recentSets(backend, cutoff, blankIds);
  const setResults = new Map(sets.flatMap((set) => set.children.map((child) => [child.resultId, set])));
  const knownWrong = new Set();
  const practiceCount = backend.db.prepare("SELECT COUNT(*) n FROM attempts WHERE kind='exam' AND created_at<=?").get(cutoff).n - blankIds.size;
  const unitAccuracy = new Map(backend.db.prepare(`
    SELECT unit_id, (100.0 * correct / NULLIF(total,0)) accuracy FROM attempts
    WHERE kind='exam' AND created_at<=? ORDER BY created_at,rowid
  `).all(cutoff).map((row) => [row.unit_id, row.accuracy]));
  const unitState = new Set(unitAccuracy.keys());
  for (const row of rows) {
    const skill = row.channel;
    const merged = !!readJson(row.result)?.compositionId || setResults.has(row.id);
    const review = backend.ai.getReview?.(row.id);
    const scored = review?.details?.filter((detail) => detail.state != null) ?? [];
    const total = scored.length || (row.graded && row.total > 0 ? Number(row.total) : 0);
    if (total) {
      const correct = scored.length ? scored.filter((detail) => String(detail.state) === "1").length : Number(row.correct);
      overall[skill].total += total;
      overall[skill].correct += correct;
      if (!merged) addTiming(timing[skill], row.elapsed_seconds, total, readJson(row.payload)?.timer?.durationMinutes);
    }
    if (!review?.parts?.length) continue;
    const meta = backend.unitMeta(row.unit_id);
    for (const part of review.parts) {
      const partNo = Number(/([1-4])\s*$/.exec(String(part.partNum ?? part.partNo ?? meta?.partNo ?? ""))?.[1]);
      const isTitle = (value) => typeof value === "string" && value.trim() && value.trim() !== row.unit_id;
      const title = [review.unit?.title, meta?.title, part.title, review.unit?.titleZh, meta?.titleZh, part.titleZh]
        .find(isTitle)?.trim() ?? `${LABELS[skill]}篇目${partNo ? ` · Part ${partNo}` : ""}`;
      const partStat = get(parts, `${skill}:${partNo || 0}`, { skill, channel: skill, part: partNo || null, ...blank() });
      let partQuestions = 0;
      for (const group of part.groups ?? []) {
        for (const q of group.questions ?? []) {
          if (q.state == null) continue;
          const type = classifyQuestion(skill, group, q);
          const id = `${skill}:${type}`;
          const item = get(types, id, { id, skill, channel: skill, questionType: id, type, labelZh: QUESTION_LABELS[type], ...blank() });
          const right = String(q.state) === "1";
          item.total++;
          item.correct += Number(right);
          partQuestions++;
          partStat.total++;
          partStat.correct += Number(right);
          if (right) continue;
          knownWrong.add(String(q.id));
          const reason = wrongCause(type, group, q, part);
          causes.set(reason, (causes.get(reason) ?? 0) + 1);
          if (item.examples.length < 3) {
            const questionId = String(q.id);
            item.examples.push({ resultId: row.id, unitId: row.unit_id, partId: String(part.id), questionId,
              qNumber: String(q.qNumber ?? ""), title, titleZh: title,
              cause: reason, href: `#/review/${encodeURIComponent(row.id)}?questionId=${encodeURIComponent(questionId)}` });
          }
        }
      }
      if (!merged && review.parts.length === 1) addTiming(partStat, row.elapsed_seconds, partQuestions, readJson(row.payload)?.timer?.durationMinutes);
    }
  }
  for (const set of sets) {
    if (set.blank) continue;
    const budget = readJson(set.payload)?.timer?.durationMinutes ?? (set.channel === "reading" ? 60 : 40);
    addTiming(timing[set.channel], set.elapsed_seconds, set.questions, budget);
  }
  const questionTypes = [...types.values()].map((item) => ({
    id: item.id, skill: item.skill, channel: item.channel, questionType: item.questionType, type: item.type,
    labelZh: item.labelZh, ...displayStat(item), examples: item.examples
  })).sort((a, b) => b.total - a.total || a.id.localeCompare(b.id));
  const strong = questionTypes.filter((item) => item.total >= 8 && item.accuracy >= 75)
    .sort((a, b) => b.accuracy - a.accuracy || b.total - a.total).slice(0, 3);
  const weak = questionTypes.filter((item) => item.correct < item.total && item.accuracy < 75)
    .sort((a, b) => Number(b.total >= 8) - Number(a.total >= 8) || a.accuracy - b.accuracy || b.total - a.total).slice(0, 3);
  const bands = Object.fromEntries(["listening", "reading"].map((skill) => {
    const { correct, total } = overall[skill];
    const raw40 = total ? correct * 40 / total : null;
    // 样本越少，区间越宽。用 Wilson 区间表达样本波动，再按 40 题映射。
    const p = total ? correct / total : 0;
    const denom = 1 + 1 / Math.max(total, 1);
    const center = (p + .5 / Math.max(total, 1)) / denom;
    const radius = Math.sqrt((p * (1 - p) + .25 / Math.max(total, 1)) / Math.max(total, 1)) / denom;
    const estimate = raw40 == null ? null : asBand(skill, raw40);
    return [skill, { skill, channel: skill, band: estimate, low: raw40 == null ? null : Math.min(estimate, asBand(skill, (center - radius) * 40)),
      high: raw40 == null ? null : Math.max(estimate, asBand(skill, (center + radius) * 40)), sampleSize: total,
      raw40: raw40 == null ? null : oneDecimal(raw40), belowTable: raw40 != null && Math.round(raw40) < BAND_TABLE[skill].at(-1)[0],
      confidence: confidence(total), source: total ? "ielts-raw40" : null, blankAttempts: blankAttempts[skill] }];
  }));
  for (const summary of scoreHistory(backend, cutoff)) bands[summary.skill] = summary;
  const bandValues = SKILLS.map((skill) => bands[skill].band).filter(usableBand);
  const estimatedOverall = bandValues.length === 4 ? half(mean(bandValues)) : null;
  const trend = new Map();
  for (const row of backend.db.prepare(`
    SELECT id, channel, created_at, unit_id, total, correct FROM attempts
    WHERE kind='exam' AND graded=1 AND total>0 AND channel IN ('reading','listening') AND created_at BETWEEN ? AND ?
    ORDER BY created_at DESC, rowid DESC
  `).all(addDays(today, -29), cutoff)) {
    if (blankIds.has(row.id)) continue;
    const date = dayOf(row.created_at);
    const point = get(trend, `${date}:${row.channel}`, { date, skill: row.channel, total: 0, correct: 0, units: new Set() });
    if (point.units.has(row.unit_id)) continue;
    point.units.add(row.unit_id);
    point.total += row.total;
    point.correct += row.correct;
  }
  const points = [...trend.values()].sort((a, b) => a.date.localeCompare(b.date))
    .map(({ units: _units, ...row }) => ({ ...row, accuracy: pct(row.correct, row.total) }));
  const boundary = addDays(today, -6);
  const prior = addDays(today, -13);
  const trendComparison = Object.fromEntries(["reading", "listening"].map((skill) => {
    const period = (from, to) => {
      const selected = points.filter((row) => row.skill === skill && row.date >= from && row.date <= to);
      const totals = selected.reduce((agg, row) => ({ correct: agg.correct + row.correct, total: agg.total + row.total }), { correct: 0, total: 0 });
      return { ...totals, accuracy: pct(totals.correct, totals.total) };
    };
    const recent = period(boundary, today);
    const previous = period(prior, addDays(boundary, -1));
    return [skill, { recent, previous, delta: recent.accuracy != null && previous.accuracy != null
      ? oneDecimal(recent.accuracy - previous.accuracy) : null }];
  }));
  const wrongTotal = [...causes.values()].reduce((sum, n) => sum + n, 0);
  const wrongCauses = Object.entries(CAUSE_LABELS).map(([id, labelZh]) => ({
    id, labelZh, count: causes.get(id) ?? 0, percent: pct(causes.get(id) ?? 0, wrongTotal)
  })).filter((item) => item.count).sort((a, b) => b.count - a.count);
  return {
    bands, estimatedOverall, questionTypes, byPart: [...parts.values()].filter((item) => item.total)
      .map((item) => ({ skill: item.skill, channel: item.skill, part: item.part, ...displayStat(item) })),
    timing: Object.fromEntries(Object.entries(timing).map(([skill, item]) => [skill, {
      secondsPerQuestion: item.timedQuestions ? oneDecimal(item.elapsed / item.timedQuestions) : null,
      timedCount: item.timed, overtimeCount: item.overtime, timedQuestions: item.timedQuestions
    }])),
    trend: points.slice(-56), trendComparison, wrongCauses, strong, weak, practiceCount, gradedQuestions: overall.reading.total + overall.listening.total,
    blankAttempts,
    completedSets: sets.map(({ id, channel, created_at, children, blank: isBlank }) => ({ id, channel, at: created_at, blank: isBlank,
      unitIds: children.map((child) => child.originalUnitId), resultIds: children.map((child) => child.resultId) })),
    analyzedAt: cutoff, academicReading: true, knownWrong, unitState, unitAccuracy
  };
}

export function profileContext(analysis) {
  const summarize = (item) => ({ skill: item.skill, labelZh: item.labelZh, questionType: item.questionType,
    total: item.total, accuracy: item.accuracy, confidence: item.confidence });
  return {
    bands: Object.fromEntries(SKILLS.map((skill) => {
      const { band, low, high, confidence } = analysis.bands[skill];
      return [skill, { band, low, high, confidence }];
    })),
    strong: analysis.strong.map(summarize), weak: analysis.weak.map(summarize),
    writingWeak: analysis.bands.writing.dimensions?.slice(0, 2),
    speakingWeak: analysis.bands.speaking.dimensions?.slice(0, 2),
    wrongCauses: analysis.wrongCauses.slice(0, 4), trendComparison: analysis.trendComparison
  };
}

export function isoAfter(value, other) {
  return epoch(value) > epoch(other);
}
