import { randomUUID } from "node:crypto";
import { AiError } from "../ai/store.js";
import { analysisStamp, buildAnalysis, isoAfter, LOW_SAMPLE, profileContext } from "./analysis.js";
import { loadCatalog } from "./catalog.js";
import { aiConfigurationError, modelDiagnosis } from "./model.js";
import { classifyQuestion, normalizeType, QUESTION_LABELS } from "./questionTypes.js";
import { LABELS, localDate } from "./strategy.js";
import { reconcileWritingRecords } from "./writingRecords.js";

const SESSION = "coach:diagnostic";
const REPORT = "coach:diagnosis-report";
const REVIEW_EVERY = 3;
const SLOTS = { listening: 4, reading: 3 };

function skillLabel(skill, label) { return `${LABELS[skill]} · ${label}`; }
function practiceUrl(unitId, albumId, questionId) {
  return `#/exam/${encodeURIComponent(unitId)}?albumId=${encodeURIComponent(albumId)}&questionId=${encodeURIComponent(questionId)}`;
}

export class DiagnosticService {
  constructor(backend, clock) {
    this.backend = backend;
    this.clock = clock;
    this.cache = null;
    this.index = null;
    this.activeReport = new Map();
  }

  rawAnalysis() {
    const now = this.clock();
    const day = localDate(now);
    const revision = analysisStamp(this.backend, now.toISOString());
    if (this.cache?.revision !== revision || this.cache?.day !== day) this.cache = { revision, day, analysis: buildAnalysis(this.backend, now) };
    return this.cache;
  }

  profileAnalysis() {
    const { revision, analysis } = this.rawAnalysis();
    const { knownWrong: _wrong, unitState: _units, unitAccuracy: _accuracy, ...visible } = analysis;
    const session = this.session(analysis);
    const cached = this.backend.kvGet(REPORT);
    const baseline = cached?.report.generatedAt ?? session?.completedAt;
    const setsSince = analysis.completedSets.filter((set) => !set.blank && isoAfter(set.at, baseline)).length;
    const bandList = Object.values(analysis.bands).map((item) => ({ ...item, n: item.sampleSize,
      basisZh: item.band == null ? (item.blankAttempts ? `交了 ${item.blankAttempts} 篇空卷（没有作答），不计入估分，建议重做` : "还没有可估分的记录") : item.raw40 != null ? `${item.sampleSize} 题，折合 40 题约 ${Math.round(item.raw40)} 题${item.belowTable ? "，低分段粗估" : ""}`
        : `${item.sampleSize} 份 AI 评分` }));
    const totalBand = (key) => bandList.every((row) => row[key] != null)
      ? Math.round(bandList.reduce((sum, row) => sum + row[key], 0) / 2) / 2 : null;
    const fractions = (item) => item.accuracy == null ? null : item.accuracy / 100;
    const finding = (item) => ({ key: item.id, channel: item.skill, questionType: item.questionType,
      labelZh: skillLabel(item.skill, item.labelZh), acc: fractions(item), n: item.total, refs: item.examples,
      evidenceZh: `${item.correct}/${item.total} 题 · ${item.sampleLabelZh}`, practicable: true });
    const criteria = bandList.flatMap((item) => (item.dimensions || []).map((row) => ({
      ...row, key: row.dimension, avg: row.band, n: row.total
    })));
    const target = this.backend.kvGet("coach:profile")?.targetBand;
    const skillWeak = criteria.filter((item) => item.band < (target?.[item.skill] ?? target?.overall ?? 6.5)).slice(0, 2).map((row) => ({
      key: `${row.skill}:${row.key}`, channel: row.skill, labelZh: skillLabel(row.skill, row.labelZh), n: row.total,
      evidenceZh: `${row.total} 份评分，均分 ${row.band}`, refs: row.examples, practicable: false
    }));
    return { ...visible, revision, diagnostic: session && this.presentSession(session), source: "backend",
      generatedAt: analysis.analyzedAt, attempts: analysis.practiceCount, questions: analysis.gradedQuestions,
      bands: bandList, bandDetails: analysis.bands,
      overall: { band: analysis.estimatedOverall, low: totalBand("low"), high: totalBand("high"), partial: analysis.estimatedOverall == null },
      types: analysis.questionTypes.map((item) => ({ ...item, key: item.type, n: item.total, acc: fractions(item),
        lowSample: item.total < LOW_SAMPLE, wrongRefs: item.examples })),
      thinTypes: analysis.thinTypes.map(finding),
      parts: analysis.byPart.map((item) => ({ ...item, part: item.part ? `Part ${item.part}` : "Part 未知", n: item.total, acc: fractions(item) })),
      causes: analysis.wrongCauses.map((item) => ({ ...item, key: item.id, n: item.count, pct: item.percent / 100 })),
      timing: Object.entries(analysis.timing).map(([channel, item]) => ({ ...item, channel, secPerQ: item.secondsPerQuestion,
        overtime: item.overtimeCount, attempts: item.timedCount })),
      trends: Object.entries(analysis.trendComparison).map(([channel, item]) => ({ channel,
        recentAcc: fractions(item.recent), prevAcc: fractions(item.previous),
        points: analysis.trend.filter((point) => point.skill === channel).map((point) => ({ date: point.date, acc: fractions(point) })) })),
      criteria, strengths: analysis.strong.map(finding), weaknesses: [...analysis.weak.map(finding), ...skillWeak].slice(0, 3),
      update: { lastAt: baseline ?? null, setsSince, due: setsSince >= REVIEW_EVERY },
      updateDue: setsSince >= REVIEW_EVERY, completedSetsSinceReport: setsSince, updateEverySets: REVIEW_EVERY,
      ...(cached?.revision === revision ? { diagnosis: cached.report } : {}) };
  }

  presentSession(session) {
    return { ...session, steps: session.tasks.map((task) => ({
      ...task, key: task.channel || task.kind, kind: task.channel || task.kind, done: task.status === "done"
    })) };
  }

  session(analysis, { persist = true } = {}) {
    const session = this.backend.kvGet(SESSION);
    if (!session) return null;
    const started = session.startedAt;
    const current = this.clock().toISOString();
    const startedMs = Date.parse(started);
    const currentMs = Date.parse(current);
    const withinWindow = (at) => {
      const t = typeof at === "string" ? Date.parse(at) : NaN;
      if (Number.isFinite(t) && Number.isFinite(startedMs) && Number.isFinite(currentMs)) {
        return t >= startedMs && t <= currentMs;
      }
      return typeof at === "string" && at >= started && at <= current;
    };
    const hasWritingTask = session.tasks.some((task) => task.kind === "writing");
    const writingRecords = hasWritingTask
      ? reconcileWritingRecords(this.backend, { cutoff: current, includeScores: false, includeGrades: false }).records
        .filter((item) => item.unitId && withinWindow(item.at))
        .reverse()
      : [];
    const practiced = this.backend.kvGet("ui:speaking-practiced", {});
    const tasks = session.tasks.map((task) => {
      const target = task.target;
      if (task.kind === "writing") {
        const matches = writingRecords.filter((item) => item.unitId === target?.writingUnitId);
        if (task.status === "done") {
          const stillValid = task.resultId
            ? matches.some((item) => item.hasAttempt && item.attemptId === task.resultId)
            : matches.length > 0;
          if (stillValid) return task;
          if (matches.length) {
            const next = matches[0];
            const { resultId: _oldResultId, ...rest } = task;
            return next.hasAttempt && next.attemptId
              ? { ...rest, status: "done", doneAt: next.at, resultId: next.attemptId }
              : { ...rest, status: "done", doneAt: next.at };
          }
          const { doneAt: _doneAt, resultId: _resultId, ...rest } = task;
          return { ...rest, status: "todo" };
        }
        const match = matches[0];
        if (!match) return task;
        return match.hasAttempt && match.attemptId
          ? { ...task, status: "done", doneAt: match.at, resultId: match.attemptId }
          : { ...task, status: "done", doneAt: match.at };
      }
      if (task.status === "done") return task;
      if (task.kind === "mock") {
        const sets = analysis.completedSets.filter((set) => set.channel === target.compose.channel &&
          set.at >= started && target.unitIds.every((id) => set.unitIds.includes(id)));
        // 空卷交卷不算完成诊断：标出来，让用户重做
        const match = sets.find((set) => !set.blank);
        if (!match) return sets.length ? { ...task, blankAt: sets[0].at } : task;
        const { blankAt: _blank, ...rest } = task;
        return { ...rest, status: "done", doneAt: match.at, resultId: match.id };
      }
      const within = (at) => at >= started && at <= current;
      const times = target.speakingQuestions.map(({ key }) => practiced[key]?.at);
      if (times.length && times.every(within)) {
        return { ...task, status: "done", doneAt: times.toSorted().at(-1) };
      }
      if (target.speakingMock) {
        const completed = (target.speakingPool || []).filter(({ key }) => within(practiced[key]?.at));
        const required = [1, 2, 3].every((p) => completed.filter(({ part }) => p === part).length >= (p === 1 ? 3 : 1));
        if (required) return { ...task, status: "done", doneAt: completed.map(({ key }) => practiced[key].at).toSorted().at(-1) };
      }
      return task;
    });
    const required = tasks.filter((task) => task.kind === "mock");
    const ready = required.length === 2 && required.every((task) => task.status === "done");
    const completedAt = ready ? required.map((task) => task.doneAt).sort().at(-1) : null;
    const latest = { ...session, tasks, completedAt, status: ready ? "done" : required.length < 2 ? "needs_materials" : "todo" };
    if (persist && JSON.stringify(latest) !== JSON.stringify(session)) this.backend.kvSet(SESSION, latest);
    return latest;
  }

  startDiagnostic(options = {}) {
    const readOnly = options?.readOnly === true;
    if (readOnly && !this.backend.kvGet(SESSION)) return null;
    const { analysis } = this.rawAnalysis();
    const active = this.session(analysis, { persist: !readOnly });
    if (readOnly) return active && this.presentSession(active);
    if (active?.status === "todo" && !options?.restart) return this.presentSession(active);
    const catalog = loadCatalog(this.backend);
    const tasks = [];
    const missing = [];
    const used = analysis.unitState;
    const sorted = (pool) => [...pool].sort((a, b) => Number(used.has(a.id)) - Number(used.has(b.id)) ||
      (b.high || 0) - (a.high || 0) || a.id.localeCompare(b.id));
    const add = (kind, titleZh, target, extra = {}) => {
      tasks.push({ id: randomUUID(), kind, titleZh, target, status: "todo", ...extra });
    };
    for (const [channel, slots] of Object.entries(SLOTS)) {
      const pool = sorted(catalog[channel].filter((item) => item.mix && item.partId));
      const picked = Array.from({ length: slots }, (_, i) => pool.find((item) => item.part === i + 1));
      if (picked.some((item) => !item)) {
        missing.push({ channel, parts: picked.flatMap((item, i) => item ? [] : [i + 1]) });
        continue;
      }
      const selections = picked.map((item) => ({ unitId: item.id, albumId: item.albumId, partId: String(item.partId), slot: `P${item.part}` }));
      add("mock", `${LABELS[channel]}入门诊断 · 整套`, {
        unitIds: selections.map((item) => item.unitId), compose: { channel, parts: selections.map((item) => item.partId), selections }
      }, { channel, minutes: channel === "reading" ? 60 : 40, optional: false, unitIds: selections.map((item) => item.unitId), selections });
    }
    const writing = options?.writing !== false && sorted(catalog.writing).find((item) => item.part === 2);
    if (writing) add("writing", `写作 Task 2 · ${writing.title}`, { writingUnitId: writing.id, albumId: writing.albumId },
      { unitId: writing.id, title: writing.title, minutes: 40, optional: true });
    if (options?.speaking !== false) {
      const p1 = catalog.speaking.find((item) => item.part === 1);
      const p2 = catalog.speaking.find((item) => item.part === 2 && item.questions.length > 1);
      const legacy = catalog.speaking.find((item) => item.legacy);
      if (legacy) add("speaking", "口语入门诊断 · Part 1–3", {
        speakingSetId: legacy.id, speakingQuestions: legacy.questions
      }, { minutes: 18, optional: true, setId: legacy.id });
      else if (p1 && p2) add("speaking", "口语入门诊断 · Part 1–3", {
        speakingTopicId: p1.id, speakingTopicIds: [p1.id, p2.id], speakingMock: true, speakingQuestions: [...p1.questions, ...p2.questions],
        speakingPool: catalog.speaking.flatMap((item) => item.questions.filter((q) => q.part).map(({ key, part }) => ({ key, part })))
      }, { minutes: 18, optional: true, topicIds: [p1.id, p2.id] });
    }
    const result = { id: randomUUID(), startedAt: this.clock().toISOString(), completedAt: null, tasks, missing,
      status: missing.length ? "needs_materials" : "todo" };
    // 题包缺失时也给出可练部分；再次打开时按最新安装情况重建。
    if (tasks.length) this.backend.kvSet(SESSION, result);
    return this.presentSession(result);
  }

  questionIndex(catalog = loadCatalog(this.backend)) {
    const source = this.backend.content;
    const identity = source.ix ?? source;
    if (this.index?.identity === identity) return this.index.types;
    const types = new Map();
    for (const skill of ["reading", "listening"]) for (const unit of catalog[skill]) {
      const raw = this.backend.contentEnvelope("GET", `/practice/v1/units/${unit.id}/exam`, {})?.data;
      const parts = raw?.parts ?? raw?.data?.parts ?? raw?.result?.parts ?? [];
      for (const part of parts) for (const group of part.groups ?? []) for (const question of group.questions ?? []) {
        if (question.id == null) continue;
        const type = classifyQuestion(skill, group, question);
        const key = `${skill}:${type}`;
        if (!types.has(key)) types.set(key, []);
        const questionId = String(question.id);
        types.get(key).push({ id: questionId, questionId, unitId: unit.id, albumId: unit.albumId, partId: String(part.id),
          part: unit.part, qNumber: question.qNumber, channel: skill, skill, type, questionType: key,
          labelZh: QUESTION_LABELS[type], title: unit.title, titleZh: unit.title, high: unit.high,
          href: practiceUrl(unit.id, unit.albumId, questionId) });
      }
    }
    this.index = { identity, types };
    return types;
  }

  priorities(analysis, catalog) {
    const candidates = [...analysis.weak.filter((item) => item.total >= 8)];
    if (!candidates.length) return [];
    const index = this.questionIndex(catalog);
    return candidates.flatMap((item) => {
      const items = index.get(item.questionType) ?? [];
      if (!items.length) return [];
      return [{ questionType: item.questionType, skill: item.skill, labelZh: skillLabel(item.skill, item.labelZh),
        total: item.total, accuracy: item.accuracy, units: new Set(items.map((q) => q.unitId)) }];
    });
  }

  practiceByType(options) {
    const questionType = typeof options?.questionType === "string" ? options.questionType.trim() : "";
    const channelMatch = /^(reading|listening)[:·](.+)$/.exec(questionType);
    const skill = channelMatch?.[1] ?? (["reading", "listening"].includes(options?.channel) ? options.channel : null);
    const type = normalizeType(channelMatch?.[2] ?? questionType);
    const count = options?.count ?? 12;
    if (!type || !Number.isInteger(count) || count < 1 || count > 40) {
      throw new AiError(400, "COACH_INVALID_PRACTICE_TYPE", "请选择有效题型，专项题数须为 1 至 40");
    }
    const { analysis } = this.rawAnalysis();
    const keys = skill ? [`${skill}:${type}`] : [`listening:${type}`, `reading:${type}`];
    const index = this.questionIndex();
    const candidates = keys.flatMap((key) => index.get(key) ?? []);
    const sorted = [...candidates].sort((a, b) => Number(analysis.unitState.has(a.unitId)) - Number(analysis.unitState.has(b.unitId)) ||
      Number(analysis.knownWrong.has(b.questionId)) - Number(analysis.knownWrong.has(a.questionId)) ||
      (analysis.unitAccuracy.get(a.unitId) ?? 101) - (analysis.unitAccuracy.get(b.unitId) ?? 101) ||
      b.high - a.high || a.unitId.localeCompare(b.unitId));
    const items = [];
    const used = new Set();
    // 先给每篇一个名额，其余名额再填同篇题，保留题目原 Part 和材料。
    for (const item of sorted) {
      if (items.length >= count) break;
      if (used.has(item.unitId)) continue;
      items.push(item);
      used.add(item.unitId);
    }
    const selected = new Set(items.map((item) => item.questionId));
    for (const item of sorted) {
      if (items.length >= count) break;
      if (selected.has(item.questionId)) continue;
      items.push(item);
      selected.add(item.questionId);
    }
    const byUnit = new Map();
    for (const item of items) {
      if (!byUnit.has(item.unitId)) byUnit.set(item.unitId, { ...item, questionIds: [], questionCount: 0, done: analysis.unitState.has(item.unitId),
        myAccuracy: analysis.unitAccuracy.get(item.unitId) ?? null });
      byUnit.get(item.unitId).questionIds.push(item.questionId);
      byUnit.get(item.unitId).questionCount++;
    }
    return { questionType: skill ? keys[0] : type, labelZh: QUESTION_LABELS[type], items: [...byUnit.values()], questions: items, total: candidates.length };
  }

  async diagnosisReport(options = {}, onChunk = () => {}) {
    const { revision, analysis } = this.rawAnalysis();
    const cached = this.backend.kvGet(REPORT);
    if (!options?.force && cached?.revision === revision) return cached.report;
    if (this.activeReport.has(revision)) return this.activeReport.get(revision);
    const job = this.buildReport(revision, analysis, onChunk);
    this.activeReport.set(revision, job);
    try { return await job; } finally { this.activeReport.delete(revision); }
  }

  primeReport() {
    if (!this.backend.kvGet(SESSION)) return;
    const session = this.session(this.rawAnalysis().analysis);
    const cached = this.backend.kvGet(REPORT);
    if (session?.completedAt && (!cached || session.completedAt > cached.report.generatedAt)) return this.diagnosisReport();
  }

  async buildReport(revision, analysis, onChunk) {
    const summary = profileContext(analysis);
    const catalog = loadCatalog(this.backend);
    const source = this.backend.contentEnvelope("GET", "/practice/v1/albums", {})?.data?.list ?? [];
    const albumNames = new Map(source.map((album) => [String(album.id), album.titleZh || album.title]));
    const practice = this.priorities(analysis, catalog).map(({ questionType, labelZh, skill, units }) => ({
      questionType, labelZh, items: catalog[skill].filter((unit) => units.has(unit.id)).slice(0, 4)
        .map((unit) => ({ unitId: unit.id, albumId: unit.albumId, titleZh: unit.title, albumTitle: albumNames.get(unit.albumId) ?? null }))
    }));
    let body;
    if (analysis.gradedQuestions || Object.values(analysis.bands).some((item) => item.band != null)) {
      if (!aiConfigurationError(this.backend.ai)) {
        try { body = await modelDiagnosis(this.backend.ai, { ...summary, practice, target: this.backend.kvGet("coach:profile")?.targetBand }, onChunk); }
        catch (error) { if (!(error instanceof AiError)) throw error; }
      }
    }
    const report = { text: body ?? ruleReport(analysis, practice), generatedAt: this.clock().toISOString(),
      source: body ? "ai" : "rule", revision, practice };
    if (analysisStamp(this.backend, this.clock().toISOString()) === revision) this.backend.kvSet(REPORT, { revision, report });
    return report;
  }
}

function ruleReport(analysis, practice) {
  if (!analysis.gradedQuestions && !Object.values(analysis.bands).some((item) => item.band != null)) {
    return "目前还没有可用于估分的练习记录。先完成一套听力和一套阅读，再回看题型正确率；写作和口语如有已保存的评分，也会纳入画像。";
  }
  const scores = Object.values(analysis.bands).filter((item) => item.band != null)
    .map((item) => `${LABELS[item.skill]}${item.low === item.high ? item.band : `${item.low}–${item.high}`} 分`);
  const sections = [`总体判断：目前可估计${scores.join("、")}。练习样本与正式试卷不同，优先看题型证据。`];
  if (analysis.strong.length) sections.push(`强项：${analysis.strong.map((item) =>
    `${skillLabel(item.skill, item.labelZh)} ${item.correct}/${item.total} 题`).join("；")}。`);
  if (analysis.weak.length) {
    sections.push("优先处理：", ...analysis.weak.map((item) => {
      const target = practice.find((row) => row.questionType === item.questionType)?.items[0];
      return `- ${skillLabel(item.skill, item.labelZh)} ${item.correct}/${item.total} 题${item.total < 8 ? "，样本少" : ""}。${target ? `先用「${target.titleZh}」练一组` : "先选同题型练一组"}，逐题核对定位依据、答案形式和审题条件，然后隔一天重做。`;
    }));
  }
  for (const skill of ["writing", "speaking"]) {
    const dimension = analysis.bands[skill].dimensions?.[0];
    if (dimension) sections.push(`${LABELS[skill]}优先检查${dimension.labelZh}（${dimension.band} 分，${dimension.total} 份评分）。`);
  }
  sections.push("预计提分：先验证弱题型在新卷上的正确率能否稳定提高，再据下一次整套结果判断估分变化。");
  return sections.join("\n\n");
}
