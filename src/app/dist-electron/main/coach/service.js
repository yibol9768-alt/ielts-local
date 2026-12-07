import { randomUUID } from "node:crypto";
import { AiError } from "../ai/store.js";
import { profileContext } from "./analysis.js";
import { loadCatalog } from "./catalog.js";
import { DiagnosticService } from "./diagnostic.js";
import { loadRecords, paceAndStreak, practiceSummary, refreshProgress } from "./progress.js";
import { expandSchedule, weeklySummary } from "./schedule.js";
import { addDays, adjustmentOptions, adjustmentRange, LABELS, localDate, normalizeProfile, pausedSkills, ruleStrategy, singaporeDate, SKILLS, text } from "./strategy.js";
import { aiConfigurationError, modelChat, modelDaily, modelStrategy } from "./model.js";

const PROFILE = "coach:profile";
const PLAN = "coach:plan";
const DAILY = "coach:daily-message";
const CHAT = "coach:chat";
const REMINDER = "coach:reminder-date";

function fail(code, message, status = 409) { return new AiError(status, code, message); }
const ratio = (correct, total) => total ? Math.round(correct * 100 / total) : null;

function planContext(plan, currentDay, pace, profile) {
  return plan ? {
    date: currentDay, startDate: plan.startDate, endDate: plan.endDate, summaryZh: plan.strategy.summaryZh,
    phase: plan.strategy.phases.find((p) => p.from <= currentDay && currentDay <= p.to)?.name ?? null,
    plannedMinutesPerDay: profile?.dailyMinutes, pace,
    today: plan.days.find((day) => day.date === currentDay)?.tasks.map(({ kind, titleZh, minutes, status }) => ({ kind, titleZh, minutes, status })) ?? []
  } : null;
}

function proposalConstraints(reason, prompt, date) {
  return {
    range: adjustmentRange(prompt, date) ?? adjustmentRange(reason, date),
    paused: [...new Set([...pausedSkills(prompt), ...pausedSkills(reason)])]
  };
}

function normalizeProposal(proposal, prompt, date, dailyMinutes) {
  const constraints = proposalConstraints(proposal.reasonZh, prompt, date);
  if (!constraints.range && !constraints.paused.length) return proposal;
  const { minutes, boost } = adjustmentOptions(proposal.reasonZh, date, dailyMinutes, constraints);
  const { range, paused } = constraints;
  const rangeZh = range && (range.start === range.end ? range.start : `${range.start} 至 ${range.end}`);
  const pauseZh = paused.length && `暂停${paused.map((skill) => LABELS[skill]).join("、")}`;
  const reasonZh = [rangeZh, minutes != null && `每日学习时长调整为 ${minutes} 分钟`,
    pauseZh, boost.length && `优先练习${boost.map((skill) => LABELS[skill]).join("、")}`]
    .filter(Boolean).join("，");
  return { reasonZh, summaryZh: pauseZh || "调整指定日期的练习计划" };
}

function dailyKey({ plan, today, pace }) {
  const statuses = (date) => plan?.days.find((day) => day.date === date)?.tasks.map((task) => task.status);
  return JSON.stringify([today, plan?.revision, pace.status, pace.deltaDays, statuses(today), statuses(addDays(today, -1))]);
}

function dailyFacts({ yesterday, accuracy, pace }) {
  const progress = yesterday.tasks
    ? `昨天完成了 ${yesterday.done}/${yesterday.tasks} 项任务${yesterday.partial ? `，另有 ${yesterday.partial} 项完成了一部分` : ""}。`
    : "昨天没有安排计划任务。";
  const scores = Object.entries(accuracy).flatMap(([key, { previous, latest }]) => {
    if (latest == null) return [];
    return [`昨天${key}正确率 ${latest}%${previous == null ? "，缺少前天数据" : `（前天 ${previous}%）`}`];
  });
  const status = pace.status === "behind" ? `目前落后约 ${Math.abs(pace.deltaDays)} 个学习日。`
    : pace.status === "ahead" ? `目前超前约 ${pace.deltaDays} 个学习日。` : "目前与计划进度一致。";
  return [progress, scores.length ? `${scores.join("；")}。` : "昨天缺少已判分题目，暂时无法比较正确率。", status].join("");
}

function dailyFallback(data) {
  const { today, pace } = data;
  const first = today.find((task) => task.status !== "done");
  const advice = first ? `今天可以先做「${first.titleZh}」，预留 ${first.minutes} 分钟。`
    : today.length ? "今天的任务已经完成，留一点时间回顾错题。" : "今天没有待办练习，可以休息或回顾最近的错题。";
  return dailyFacts(data) + advice + (pace.deltaDays <= -3 ? "如果接下来时间紧，可以请教练调整剩余计划。" : "");
}

export class CoachService {
  constructor(backend, { clock = () => new Date() } = {}) {
    this.backend = backend;
    this.clock = clock;
    this.diagnostic = new DiagnosticService(backend, clock);
    this.planning = false;
    this.dailyJobs = new Map();
    this.chatJob = null;
    this.chatVersion = 0;
    this.preview = null;
  }

  getProfile() { return this.backend.kvGet(PROFILE); }

  saveProfile(input) {
    const profile = normalizeProfile(input, localDate(this.clock()));
    this.backend.kvSet(PROFILE, profile);
    return profile;
  }

  snapshot() {
    const now = this.clock();
    const today = localDate(now);
    const recent = addDays(today, -6);
    const plan = this.backend.kvGet(PLAN);
    const from = plan?.startDate < recent ? plan.startDate : recent;
    const records = loadRecords(this.backend, { from, today, now });
    if (refreshProgress(plan, records, today)) this.backend.kvSet(PLAN, plan);
    return { plan, today, now, records, ...paceAndStreak(plan, today) };
  }

  present(plan) {
    return plan ? { ...plan, weeks: weeklySummary(plan.days, plan.strategy.phases) } : null;
  }

  getPlan() {
    if (!this.backend.kvGet(PLAN)) return null;
    return this.present(this.snapshot().plan);
  }

  async generatePlan(options = {}, onProgress = () => {}) {
    return this.buildPlan({ useAi: options?.useAi === true, onProgress });
  }

  async adjustPlan(options, onProgress = () => {}, preview = false) {
    const input = text(options?.reasonZh, 500);
    if (!input) throw fail("COACH_INVALID_ADJUSTMENT", "请填写调整原因", 400);
    // 界面会把建议摘要和原因一起放入输入框。原样提交时按实际原因执行。
    const history = this.chatHistory();
    const index = history.findLastIndex(({ applied, proposal }) => !applied && proposal &&
      (input === proposal.reasonZh || input === text(`${proposal.summaryZh}（${proposal.reasonZh}）`, 500)));
    const suggestion = history[index];
    const reasonZh = suggestion?.proposal.reasonZh ?? input;
    const original = index > 0 && history[index - 1].role === "user" ? history[index - 1] : null;
    const constraints = original && proposalConstraints(reasonZh, original.text, singaporeDate(new Date(original.createdAt)));
    return this.buildPlan({ useAi: true, reasonZh, constraints, suggestionId: suggestion?.id, onProgress, preview });
  }

  async buildPlan({ useAi, reasonZh, constraints, suggestionId, onProgress, preview }) {
    if (this.planning) throw fail("COACH_PLAN_BUSY", "正在生成学习计划，请等本次完成");
    this.planning = true;
    try {
      const profile = this.getProfile();
      if (!profile) throw fail("COACH_PROFILE_REQUIRED", "请先完成学习设定");
      const initial = this.snapshot();
      if (reasonZh && !initial.plan) throw fail("COACH_PLAN_REQUIRED", "请先生成学习计划");
      const from = initial.today;
      const to = reasonZh ? initial.plan.endDate
        : profile.examDate ? addDays(profile.examDate, -1) : addDays(from, profile.prepWeeks * 7 - 1);
      if (from > to) throw fail("COACH_PLAN_ENDED", "备考计划已结束，请更新考试日期后生成新计划");
      const singaporeToday = singaporeDate(initial.now);
      const adjustment = reasonZh ? adjustmentOptions(reasonZh, singaporeToday, profile.dailyMinutes, constraints ?? undefined) : null;
      if (adjustment && (adjustment.start > to || (adjustment.end && adjustment.end < (from > adjustment.start ? from : adjustment.start)))) {
        throw fail("COACH_ADJUSTMENT_OUTSIDE_PLAN", "指定日期没有可调整的计划任务");
      }
      onProgress("正在读取练习记录和已安装题包");
      const catalog = loadCatalog(this.backend);
      const { analysis } = this.diagnostic.rawAnalysis();
      const priorities = this.diagnostic.priorities(analysis, catalog);
      const skills = ["reading", "listening", "writing", "speaking"];
      const verified = Object.fromEntries(skills.flatMap((skill) => {
        const item = analysis.bands[skill];
        return item.band != null && (item.raw40 == null || item.sampleSize >= 8) ? [[skill, item.band]] : [];
      }));
      const bands = { ...(profile.currentBand ?? initial.records.currentBand), ...verified };
      if (analysis.estimatedOverall != null) bands.overall = analysis.estimatedOverall;
      const assessed = this.diagnostic.profileAnalysis();
      const weakAreas = [...new Set([...profile.weakAreas, ...priorities.map((item) => item.labelZh),
        ...assessed.criteria.filter((item) => item.band < (profile.targetBand[item.skill] ?? profile.targetBand.overall))
          .map((item) => `${item.skill === "writing" ? "写作" : "口语"} · ${item.labelZh}`)])];
      const data = {
        profile: { ...profile, weakAreas }, from, to, currentBand: bands, estimatedCurrentBand: profile.currentBand == null,
        profileAnalysis: profileContext(analysis),
        availability: Object.fromEntries(SKILLS.map((skill) => [skill, catalog[skill].length])),
        ...(adjustment ? { adjustment, previousPlan: planContext(initial.plan, from, initial.pace, profile) } : {}),
        recentPractice: practiceSummary(this.backend, initial.records, from, 7, useAi && !aiConfigurationError(this.backend.ai))
      };
      let result = { strategy: null, attempts: 0 };
      const previewKey = reasonZh ? JSON.stringify([initial.plan.revision, from, profile, adjustment]) : null;
      if (useAi) {
        onProgress("正在生成备考策略");
        result = previewKey && this.preview?.key === previewKey
          ? structuredClone(this.preview.result) : await modelStrategy(this.backend.ai, data, onProgress);
        if (preview) this.preview = { key: previewKey, result: structuredClone(result) };
      }
      if (JSON.stringify(profile) !== JSON.stringify(this.getProfile()) || from !== localDate(this.clock()) ||
        (adjustment && singaporeToday !== singaporeDate(this.clock()))) {
        throw fail("COACH_PLAN_INPUT_CHANGED", "学习设定或日期已变化，请重新生成计划");
      }
      const latest = useAi ? this.snapshot() : initial;
      const activeCatalog = useAi ? loadCatalog(this.backend) : catalog;
      const strategy = result.strategy ?? ruleStrategy(data);
      const previous = reasonZh ? latest.plan.days : [];
      onProgress("正在从题包挑选每天的练习");
      const activePriorities = priorities.length ? this.diagnostic.priorities(analysis, activeCatalog) : priorities;
      const days = expandSchedule({ profile, strategy, from, to, catalog: activeCatalog, records: latest.records, previous, adjustment, priorities: activePriorities });
      const plannedAt = latest.now.toISOString();
      for (const day of days) for (const task of day.tasks) task.plannedAt ??= plannedAt;
      if (reasonZh) {
        const historicalPhases = latest.plan.strategy.phases.filter((phase) => phase.from < from)
          .map((phase) => ({ ...phase, to: phase.to < from ? phase.to : addDays(from, -1) }));
        strategy.phases = [...historicalPhases, ...strategy.phases.map((phase) => ({ ...phase, id: randomUUID() }))];
        strategy.milestones = [...latest.plan.strategy.milestones.filter((m) => m.date < from), ...strategy.milestones];
      }
      const id = reasonZh ? latest.plan.id : randomUUID();
      const createdAt = reasonZh ? latest.plan.createdAt : latest.now.toISOString();
      const plan = {
        id, createdAt, startDate: reasonZh ? latest.plan.startDate : from, endDate: to, strategy,
        days: [...previous.filter((day) => day.date < from), ...days],
        weakAreas, priorityTypes: priorities.map(({ units: _units, ...item }) => item),
        strategySource: result.strategy ? "ai" : "rules", strategyAttempts: result.attempts,
        ...(result.reason ? { strategyFallbackCode: result.reason } : {}),
        ...(Object.keys(bands).length && (profile.currentBand == null || Object.keys(verified).length) ? { estimatedCurrentBand: bands } : {}),
        ...(reasonZh ? { adjustedAt: latest.now.toISOString(), adjustmentReasonZh: reasonZh,
          adjustment: { start: adjustment.start, end: adjustment.end, minutes: adjustment.minutes,
            boost: adjustment.boost, pausedSkills: adjustment.pausedSkills } } : {}),
        revision: randomUUID()
      };
      strategy.source = result.strategy ? "ai" : "rule";
      refreshProgress(plan, latest.records, from);
      if (!preview) {
        this.backend.db.transaction(() => {
          this.backend.kvSet(PLAN, plan);
          if (reasonZh) {
            const history = this.chatHistory();
            const proposal = history.findLast((message) => !message.applied && message.id === suggestionId);
            if (proposal) { proposal.applied = true; this.backend.kvSet(CHAT, history); }
          }
        })();
        this.preview = null;
      }
      onProgress(preview ? "调整预览已就绪" : "学习计划已就绪");
      return this.present(plan);
    } finally {
      this.planning = false;
    }
  }

  today() {
    const date = localDate(this.clock());
    if (!this.backend.kvGet(PLAN)) {
      return { date, tasks: [], ...paceAndStreak(null, date), message: null, stale: false };
    }
    const snapshot = this.snapshot();
    const { plan, pace, streak } = snapshot;
    const day = plan.days.find((item) => item.date === snapshot.today);
    const cached = this.backend.kvGet(DAILY);
    const current = cached?.key === dailyKey(snapshot);
    return { date: snapshot.today, tasks: day?.tasks ?? [], pace, streak, weeklyFocus: day?.priorityTypes ?? [],
      weeklyFocusZh: day?.priorityTypes?.[0]?.labelZh ?? null,
      message: current ? cached.message : null,
      stale: cached?.date === snapshot.today && !current,
      ...(day?.needsMaterials ? { needsMaterials: true } : {}) };
  }

  async dailyMessage(options = {}, onChunk = () => {}) {
    const snapshot = this.snapshot();
    const key = dailyKey(snapshot);
    const cached = this.backend.kvGet(DAILY);
    if (!options?.force && cached?.key === key) return cached.message;
    if (this.dailyJobs.has(key)) return this.dailyJobs.get(key);
    const job = this.buildDailyMessage(snapshot, key, onChunk);
    this.dailyJobs.set(key, job);
    try { return await job; } finally { this.dailyJobs.delete(key); }
  }

  dailyData({ plan, records, pace, today: date }) {
    const yesterday = addDays(date, -1);
    const prior = plan?.days.find((day) => day.date === yesterday)?.tasks ?? [];
    const { days } = practiceSummary(this.backend, records, date, 3, false);
    const comparisons = Object.fromEntries([["阅读", "reading"], ["听力", "listening"]].map(([label, skill]) => {
      const [a, b] = days.slice(-3, -1).map((d) => ratio(d[skill].correct, d[skill].total));
      return [label, { previous: a, latest: b }];
    }));
    return { today: plan?.days.find((day) => day.date === date)?.tasks ?? [], pace, accuracy: comparisons,
      yesterday: { tasks: prior.length, done: prior.filter((task) => task.status === "done").length,
        partial: prior.filter((task) => task.status === "partial").length } };
  }

  async buildDailyMessage(snapshot, key, onChunk) {
    const configured = !aiConfigurationError(this.backend.ai);
    const data = this.dailyData(snapshot);
    let body;
    if (configured && snapshot.plan) {
      let started = false;
      const facts = dailyFacts(data);
      try {
        const advice = await modelDaily(this.backend.ai, data.today, (chunk) => {
          onChunk(started ? chunk : facts + chunk.trimStart());
          started = true;
        });
        body = facts + advice;
      }
      catch (error) {
        if (!(error instanceof AiError)) throw error;
      }
    }
    const latest = this.snapshot();
    const stale = key !== dailyKey(latest);
    const message = { text: stale ? dailyFallback(this.dailyData(latest)) : body ?? dailyFallback(data),
      generatedAt: latest.now.toISOString(), source: body && !stale ? "ai" : "rules", stale };
    if (!stale) this.backend.kvSet(DAILY, { date: snapshot.today, key, message });
    return message;
  }

  chatHistory() { return this.backend.kvGet(CHAT, []); }

  chatClear() {
    this.chatVersion++;
    this.backend.kvSet(CHAT, []);
    return [];
  }

  async chatSend(input, onChunk = () => {}) {
    const configurationError = aiConfigurationError(this.backend.ai);
    if (configurationError) throw configurationError;
    const prompt = text(input, 8000);
    if (!prompt) throw fail("COACH_INVALID_MESSAGE", "请输入不超过 8000 字的消息", 400);
    if (this.chatJob) throw fail("AI_CONVERSATION_BUSY", "教练仍在回复上一条消息");
    const version = this.chatVersion;
    this.chatJob = this.buildChat(prompt, (chunk) => {
      if (version === this.chatVersion) onChunk(chunk);
    }, version);
    try { return await this.chatJob; } finally { this.chatJob = null; }
  }

  async buildChat(prompt, onChunk, version) {
    const history = this.chatHistory();
    const { plan, today, now, records, pace, streak } = this.snapshot();
    const profile = this.getProfile();
    const data = { profile, plan: planContext(plan, today, pace, profile), streak,
      recentPractice: practiceSummary(this.backend, records, today, 7),
      profileAnalysis: profileContext(this.diagnostic.rawAnalysis().analysis) };
    const adjustmentDate = singaporeDate(now);
    data.adjustmentCalendar = { today: adjustmentDate, timeZone: "Asia/Singapore",
      requestedRange: adjustmentRange(prompt, adjustmentDate), requestedPausedSkills: pausedSkills(prompt) };
    if (plan && pace.deltaDays <= -3) data.suggestAdjustment = true;
    const user = { id: randomUUID(), role: "user", text: prompt, createdAt: now.toISOString() };
    const reply = await modelChat(this.backend.ai, history, prompt, data, onChunk);
    if (reply.proposal && profile) reply.proposal = normalizeProposal(reply.proposal, prompt, adjustmentDate, profile.dailyMinutes);
    if (version !== this.chatVersion) throw fail("COACH_CHAT_CLEARED", "这次对话已清空");
    const message = { id: randomUUID(), role: "assistant", ...reply, createdAt: this.clock().toISOString() };
    this.backend.kvSet(CHAT, [...this.chatHistory(), user, message].slice(-200));
    return message;
  }

  checkReminder(notify) {
    const now = this.clock();
    const date = localDate(now);
    const time = [now.getHours(), now.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":");
    const reminderTime = this.getProfile()?.reminderTime;
    if (!reminderTime || time < reminderTime || this.backend.kvGet(REMINDER) === date) return false;
    const { tasks } = this.today();
    if (!tasks.some((task) => task.status !== "done")) return false;
    if (!notify(tasks.filter((task) => task.status !== "done").length)) return false;
    this.backend.kvSet(REMINDER, date);
    return true;
  }

  primeDailyMessage() {
    if (!this.backend.kvGet(PLAN)) return;
    return this.dailyMessage();
  }
}
