import { randomUUID } from "node:crypto";
import { AiError } from "../ai/store.js";
import { packChecksum } from "../bankConfigStore.js";
import { profileContext } from "./analysis.js";
import { loadCatalog } from "./catalog.js";
import { DiagnosticService } from "./diagnostic.js";
import { EXAM_SKILLS, taskReviewId } from "./examReview.js";
import { checkinDays, loadRecords, mergeCheckins, paceAndStreak, practiceSummary, refreshProgress, restDays, speakingItemId, speakingTaskKeys, streakOf } from "./progress.js";
import { expandSchedule, pendingExamReview, pendingPracticeReview, weeklySummary } from "./schedule.js";
import { buildScoreHistory } from "./scoreHistory.js";
import { addDays, adjustmentOptions, adjustmentRange, cleanCopy, daysBetween, dropSentences, LABELS, localDate, normalizeProfile, pausedSkills, ruleStrategy, sanitizeStrategyCopy, singaporeDate, SKILLS, text } from "./strategy.js";
import { aiConfigurationError, modelChat, modelDaily, modelStrategy } from "./model.js";

const PROFILE = "coach:profile";
const PLAN = "coach:plan";
const DAILY = "coach:daily-message";
const CHAT = "coach:chat";
const REMINDER = "coach:reminder-date";
const TASK_STATUSES = new Set(["done", "partial", "todo"]);
const presentTask = (task) => ({ ...task, doneRef: task.status === "done" ? task.doneRef ?? null : null });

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

function dailyKey({ plan, today, pace, materials }) {
  const statuses = (date) => plan?.days.find((day) => day.date === date)?.tasks.map((task) => task.status);
  return JSON.stringify([today, plan?.startDate, plan?.revision, pace.status, pace.deltaDays, statuses(today), statuses(addDays(today, -1)), materials?.materialNoticeZh]);
}

function paceNote(pace) {
  return pace.status === "behind" ? `目前落后约 ${Math.abs(pace.deltaDays)} 个学习日。`
    : pace.status === "ahead" ? `目前超前约 ${pace.deltaDays} 个学习日。` : "目前与计划进度一致。";
}

function dailyFacts({ yesterday, accuracy, pace, firstDay, today, materialNoticeZh }) {
  // 计划第 1 天不该提“昨天”：用欢迎语替代昨日完成情况和正确率对比
  if (firstDay) {
    const minutes = today.reduce((sum, task) => sum + task.minutes, 0);
    const intro = today.length
      ? `今天是计划第 1 天，安排了 ${today.length} 项任务，共约 ${minutes} 分钟。`
      : materialNoticeZh ? "今天是计划第 1 天。" : "今天是计划第 1 天，按设定今天是休息日。";
    return intro + (materialNoticeZh ?? "") + paceNote(pace);
  }
  const progress = yesterday.tasks
    ? `昨天完成了 ${yesterday.done}/${yesterday.tasks} 项任务${yesterday.partial ? `，另有 ${yesterday.partial} 项完成了一部分` : ""}。`
    : "昨天没有安排计划任务。";
  const scores = Object.entries(accuracy).flatMap(([key, { previous, latest }]) => {
    if (latest == null) return [];
    return [`昨天${key}正确率 ${latest}%${previous == null ? "，缺少前天数据" : `（前天 ${previous}%）`}`];
  });
  return [progress, scores.length ? `${scores.join("；")}。` : "昨天缺少已判分题目，暂时无法比较正确率。", materialNoticeZh, paceNote(pace)].join("");
}

function dailyAdvice({ today, pace, firstDay }) {
  const first = today.find((task) => task.status !== "done");
  const advice = first ? `今天可以先做「${first.titleZh}」，预留 ${first.minutes} 分钟。`
    : today.length ? "今天的任务已经完成，留一点时间回顾错题。" : "今天没有待办练习，可以休息或回顾最近的错题。";
  return advice + (!firstDay && pace.deltaDays <= -3 ? "如果接下来时间紧，可以请教练调整剩余计划。" : "");
}

function dailyFallback(data) { return dailyFacts(data) + dailyAdvice(data); }

function checkinInfo(days, date, day, rest = []) {
  return { streak: streakOf(days, date, rest), days,
    today: { date, checked: days.includes(date), planTasksDone: (day?.tasks ?? []).filter((task) => task.status === "done").length } };
}

// AI 建议同样不能出现内部说法；第 1 天再按句去掉“昨天”。
function dailyAdviceText(advice, data) {
  let cleaned = cleanCopy(advice);
  if (data.firstDay) cleaned = dropSentences(cleaned, /昨天|昨日/).trim();
  return cleaned || dailyAdvice(data);
}

export class CoachService {
  constructor(backend, { clock = () => new Date(), getDownloadPacks } = {}) {
    this.backend = backend;
    this.clock = clock;
    this.getDownloadPacks = getDownloadPacks;
    this.diagnostic = new DiagnosticService(backend, clock);
    this.planning = false;
    this.dailyJobs = new Map();
    this.chatJob = null;
    this.chatVersion = 0;
    this.preview = null;
  }

  getProfile() { return this.backend.kvGet(PROFILE); }

  scoreHistory(input) { return buildScoreHistory(this.backend, input, this.clock()); }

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
    const records = loadRecords(this.backend, { from, today, now, plan });
    const progressed = refreshProgress(plan, records, today);
    const repaired = this.repairPracticeTasks(plan, records, today, now);
    if (progressed || repaired) this.backend.kvSet(PLAN, plan);
    const checkins = checkinDays(this.backend, plan, today);
    const rest = restDays(plan);
    const materials = this.materialsFor(plan?.days.find(({ date }) => date === today), records);
    return { plan, today, now, records, checkins, rest, materials, ...paceAndStreak(plan, today, checkins, rest) };
  }

  // 旧计划和已经排到未来的任务也要用现在的交卷与复盘记录核对。
  repairPracticeTasks(plan, records, today, now) {
    if (!plan) return false;
    const needs = new Set();
    const queuedReviews = new Set();
    const priorSpeakingDone = new Set();
    for (const day of plan.days) {
      if (day.date >= today) continue;
      for (const task of day.tasks) {
        if (task.kind === "speaking" && task.status === "done" && !task.target?.reviewRecordId) {
          const spId = speakingItemId(task.target);
          if (spId) priorSpeakingDone.add(spId);
        }
      }
    }
    const practicedBeforeDate = (task, dayDate) => {
      const practiced = records.speakingPracticed;
      if (!practiced) return false;
      for (const key of speakingTaskKeys(task.target, records.speakingQuestions)) {
        const entry = Object.hasOwn(practiced, key) ? practiced[key] : null;
        if (!entry?.at) continue;
        const parsed = new Date(entry.at);
        if (Number.isFinite(parsed.getTime()) && localDate(parsed) < dayDate) return true;
      }
      return false;
    };
    const seenSpeaking = new Set();
    let changed = false;
    const previous = plan.days.map((day) => {
      if (day.date < today) return day;
      const originalMinutes = day.tasks.reduce((sum, task) => sum + task.minutes, 0);
      const tasks = day.tasks.flatMap((task) => {
        const { kind, target, status } = task;
        if (status === "done" || task.manual) {
          if (kind === "speaking" && !target?.reviewRecordId) {
            const spId = speakingItemId(target);
            if (spId) seenSpeaking.add(spId);
          }
          return [task];
        }
        let valid = true;
        const reviewId = taskReviewId(task);
        if (reviewId && (target.reviewRecordId || EXAM_SKILLS.includes(target.channel))) {
          const review = target.reviewRecordId
            ? pendingPracticeReview(records, kind, target.writingUnitId ?? target.speakingTopicId, day.date)
            : pendingExamReview(records, target.unitId, day.date);
          valid = review?.id === reviewId && !queuedReviews.has(reviewId);
          if (valid) queuedReviews.add(reviewId);
        } else if (EXAM_SKILLS.includes(kind)) {
          valid = !records.units.has(target.unitId);
        } else if (kind === "mock" && status === "todo") {
          valid = !(target.unitIds ?? []).some((id) => records.units.has(id));
        } else if (kind === "speaking") {
          const spId = speakingItemId(target);
          const duplicate = Boolean(spId && (priorSpeakingDone.has(spId) || seenSpeaking.has(spId)));
          const practicedEarlier = practicedBeforeDate(task, day.date);
          if (status === "todo") valid = !duplicate && !practicedEarlier;
          else if (day.date > today) valid = !duplicate && !practicedEarlier;
          if (valid && spId) seenSpeaking.add(spId);
        }
        if (!valid) { needs.add(day.date); return []; }
        if (!EXAM_SKILLS.includes(kind)) return [task];
        const titleZh = task.titleZh.replace(/(^| · )重做 · /, "$1");
        if (titleZh === task.titleZh) return [task];
        changed = true;
        return [{ ...task, titleZh }];
      });
      return { ...day, ...(day.budgetMinutes == null && originalMinutes > 0 ? { budgetMinutes: originalMinutes } : {}), tasks };
    });
    const profile = this.getProfile();
    let catalog = null;
    const missingSpeakingDays = previous.filter((day) => day.date >= today && (day.budgetMinutes ?? 0) > 0 &&
      day.missingExamSkills?.includes("speaking") && !day.tasks.some((task) => task.kind === "speaking" && !task.target?.reviewRecordId));
    if (missingSpeakingDays.length && profile) {
      catalog = loadCatalog(this.backend);
      const hasFresh = catalog.speaking.some((item) => !records.spoken?.(item) && !priorSpeakingDone.has(item.id) && !seenSpeaking.has(item.id));
      if (hasFresh) {
        for (const day of missingSpeakingDays) {
          needs.add(day.date);
          const usedMin = day.tasks.reduce((sum, task) => sum + task.minutes, 0);
          if ((day.budgetMinutes ?? 0) - usedMin < 12) {
            const dropIdx = day.tasks.findLastIndex((task) => task.status === "todo" && !task.manual &&
              task.kind !== "speaking" && task.kind !== "mock" && task.kind !== "review" && !taskReviewId(task));
            if (dropIdx >= 0) day.tasks.splice(dropIdx, 1);
          }
        }
      }
    }
    if (needs.size) {
      if (profile) {
        catalog ??= loadCatalog(this.backend);
        const days = expandSchedule({ profile, strategy: plan.strategy, from: today, to: plan.endDate, catalog,
          records, previous, adjustment: plan.adjustment, refill: { dates: needs } });
        const plannedAt = now.toISOString();
        const originalIds = new Set(previous.flatMap(({ tasks }) => tasks.map(({ id }) => id)));
        for (const day of days) for (const task of day.tasks) {
          if (!originalIds.has(task.id)) task.plannedAt = plannedAt;
        }
        plan.days = [...previous.filter(({ date }) => date < today), ...days];
      } else {
        plan.days = previous;
      }
    } else if (changed) {
      plan.days = previous;
    }
    if (needs.size || changed) {
      plan.revision = randomUUID();
      plan.updatedAt = now.toISOString();
    }
    return needs.size > 0 || changed;
  }

  materialsFor(day, records = null) {
    if (!day) return {};
    const isWeb = Boolean(this.backend?.library);
    const visibleCount = (day.tasks ?? []).filter((task) => {
      if (!records?.marks) return true;
      const id = taskReviewId(task);
      if (!id) return true;
      const markedAt = records.marks.get(id);
      return !markedAt || (task.status === "done" && (task.manual || task.doneAt !== markedAt));
    }).length;
    const missingSkills = [...new Set(day.missingExamSkills ?? [])].filter((skill) => LABELS[skill]);
    const missingLabels = missingSkills.map((skill) => LABELS[skill]);
    if (!missingSkills.length) {
      if (!day.needsMaterials) return {};
      if (visibleCount > 0) return { needsMaterials: true, partialMaterials: true };
      return {
        needsMaterials: true,
        materialNoticeZh: isWeb
          ? "当前题库暂时没有合适的新题，请稍后刷新再试。"
          : "本机还没有合适的新题，去「题包」页装一个题包就能开始练。"
      };
    }
    const missing = new Set(missingLabels);
    const installed = new Set((!isWeb && this.downloadPacks?.length ? this.backend.packs.list() : [])
      .filter(({ dirExists }) => dirExists).map(({ packId }) => packId));
    const available = new Map((isWeb ? [] : this.downloadPacks ?? []).filter((pack) => !pack.locked && pack.access !== "code" && packChecksum(pack) &&
      missing.has(pack.category) && !installed.has(pack.id) && Number.isSafeInteger(pack.unitCount) && pack.unitCount > 0)
      .map((pack) => [pack.id, pack.unitCount]));
    const count = [...available.values()].reduce((sum, n) => sum + n, 0);
    if (count) {
      return {
        needsMaterials: true,
        ...(visibleCount > 0 ? { partialMaterials: true } : {}),
        missingExamSkills: missingSkills,
        downloadableExamCount: count,
        materialNoticeZh: `「题包」页还有约 ${count} 篇练习可装，装好后会补上新任务。`
      };
    }
    if (day.needsMaterials) {
      if (visibleCount > 0) {
        const missingZh = missingLabels.join("、");
        return {
          needsMaterials: true,
          partialMaterials: true,
          missingExamSkills: missingSkills,
          materialNoticeZh: isWeb
            ? `今天已排好 ${visibleCount} 项练习；当前题库中${missingZh}暂无新题。`
            : `今天已排好 ${visibleCount} 项练习；${missingZh}暂无新题，装好对应题包后可补齐每日时长。`
        };
      }
      return {
        needsMaterials: true,
        missingExamSkills: missingSkills,
        materialNoticeZh: isWeb
          ? "当前题库暂时没有合适的新题，请稍后刷新再试。"
          : "本机还没有合适的新题，去「题包」页装一个题包就能开始练。"
      };
    }
    return {};
  }

  async refreshToday() {
    const snapshot = this.snapshot();
    const { plan, today } = snapshot;
    if (this.getDownloadPacks && plan?.days.find(({ date }) => date === today)?.missingExamSkills?.length) {
      this.downloadPacks = await this.getDownloadPacks().catch(() => null);
      return this.today();
    }
    return this.today(snapshot);
  }

  present(plan) {
    return plan ? { ...plan, days: plan.days.map((day) => ({ ...day, tasks: day.tasks.map(presentTask) })),
      weeks: weeklySummary(plan.days, plan.strategy.phases) } : null;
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
      // 策略文案给学员看：去掉“不依赖虚构题包”“官方真题”这类内部说法，整句被去掉时用规则文案兜底
      const strategy = result.strategy
        ? sanitizeStrategyCopy(result.strategy, ruleStrategy(data).summaryZh)
        : ruleStrategy(data);
      const previous = reasonZh ? latest.plan.days : (latest.plan?.days ?? []).filter((day) => day.date === from)
        .map((day) => ({ ...day, tasks: day.tasks.filter((task) => task.status === "done")
          .map((task) => ({ ...task, plannedAt: task.plannedAt ?? latest.plan.createdAt })) }));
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

  today(snapshot = this.snapshot()) {
    const { plan, today: date, pace, streak, materials, checkins, rest, records } = snapshot;
    mergeCheckins(this.backend, checkins);
    if (!plan) return { date, tasks: [], pace, streak, checkin: checkinInfo(checkins, date, null, rest), message: null, stale: false };
    const day = plan.days.find((item) => item.date === date);
    const cached = this.backend.kvGet(DAILY);
    const current = cached?.key === dailyKey(snapshot);
    // 仅靠标记复盘完成的任务从今天的列表隐藏。保留计划中的任务位置，撤销后可恢复同一任务。
    const tasks = (day?.tasks ?? []).filter((task) => {
      const id = taskReviewId(task);
      if (!id) return true;
      const markedAt = records.marks.get(id);
      return !markedAt || (task.status === "done" && (task.manual || task.doneAt !== markedAt));
    }).map(presentTask);
    return { date, tasks, pace, streak,
      checkin: checkinInfo(checkins, date, day, rest), weeklyFocus: day?.priorityTypes ?? [],
      weeklyFocusZh: day?.priorityTypes?.[0]?.labelZh ?? null,
      message: current ? cached.message : null,
      stale: cached?.date === date && !current,
      ...materials };
  }

  // 连续打卡的唯一口径：当天完成计划任务 ≥1 项，或背单词 ≥10 个。
  checkin() {
    const date = localDate(this.clock());
    const plan = this.backend.kvGet(PLAN);
    const days = checkinDays(this.backend, plan, date);
    mergeCheckins(this.backend, days);
    return checkinInfo(days, date, plan?.days.find((item) => item.date === date) ?? null, restDays(plan));
  }

  // 手动打勾：口语“复制资料包”等应用拿不到记录的练习记 partial，用户也可直接改回 todo。
  // 手动状态记在 task.manual 上，自动核对不再改写它。
  setTaskStatus(input) {
    const plan = this.backend.kvGet(PLAN);
    if (!plan) throw fail("COACH_PLAN_REQUIRED", "请先生成学习计划");
    // 约定字段是 id；早期前端发过 taskId，这里一并兼容，两种写法都能打勾
    const id = text(input?.id ?? input?.taskId, 80);
    if (!id) throw fail("COACH_INVALID_TASK", "请指定要修改的任务", 400);
    const status = input?.status;
    if (!TASK_STATUSES.has(status)) throw fail("COACH_INVALID_TASK_STATUS", "任务状态须为 done、partial 或 todo", 400);
    const day = plan.days.find((item) => item.tasks.some((task) => task.id === id));
    const task = day?.tasks.find((item) => item.id === id);
    if (!task) throw fail("COACH_TASK_NOT_FOUND", "没有找到这个任务", 404);
    const now = this.clock();
    const at = now.toISOString();
    if (status === "done" && task.status !== "done" && !taskReviewId(task)) {
      // A manual check can follow a submission before the next Today refresh.
      delete task.manual;
      delete task.doneRef;
      const today = localDate(now);
      const records = loadRecords(this.backend, { from: plan.startDate ?? day.date, today, now, plan });
      refreshProgress(plan, records, today);
    }
    task.manual = { status, at };
    task.status = status;
    if (status === "done") task.doneAt = task.doneRef ? task.doneAt : at;
    else {
      delete task.doneAt;
      delete task.doneRef;
      delete task.reviewedAt;
    }
    if (status === "todo") delete task.progress;
    this.backend.kvSet(PLAN, plan);
    return { task: presentTask(task), plan: this.present(plan) };
  }

  // 题包装好后补题：保留策略、已完成任务和其他日子的安排，只给今天及以后缺内容的任务排题。
  refillMaterials() {
    const snapshot = this.snapshot();
    const { plan } = snapshot;
    if (!plan) throw fail("COACH_PLAN_REQUIRED", "请先生成学习计划");
    const profile = this.getProfile();
    if (!profile) throw fail("COACH_PROFILE_REQUIRED", "请先完成学习设定");
    if (this.planning) throw fail("COACH_PLAN_BUSY", "正在生成学习计划，请等本次完成");
    const from = snapshot.today;
    if (from > plan.endDate) return { ...this.present(plan), refilled: { days: 0, tasks: 0 } };
    const catalog = loadCatalog(this.backend);
    const assignedSpeaking = new Set(plan.days.flatMap((day) => day.tasks)
      .filter((task) => task.kind === "speaking" && !task.target?.reviewRecordId)
      .map((task) => speakingItemId(task.target)).filter(Boolean));
    const newlyAvailable = new Set([
      ...EXAM_SKILLS.filter((skill) => catalog[skill].some(({ id }) => !snapshot.records.units.has(id))),
      ...(catalog.speaking.some((item) => !snapshot.records.spoken?.(item) && !assignedSpeaking.has(item.id)) ? ["speaking"] : [])
    ]);
    const needs = new Set(plan.days.filter((day) => day.date >= from && (day.budgetMinutes ?? 0) > 0 &&
      (day.needsMaterials || (day.unallocatedMinutes ?? 0) > 0 || !day.tasks.length ||
        day.missingExamSkills?.some((skill) => newlyAvailable.has(skill)))).map((day) => day.date));
    if (!needs.size) return { ...this.present(plan), refilled: { days: 0, tasks: 0 } };
    const previous = plan.days.map((day) => {
      if (!needs.has(day.date) || !day.missingExamSkills?.includes("speaking") || !newlyAvailable.has("speaking") ||
        day.tasks.some((task) => task.kind === "speaking" && !task.target?.reviewRecordId)) return day;
      const usedMin = day.tasks.reduce((sum, task) => sum + task.minutes, 0);
      if ((day.budgetMinutes ?? 0) - usedMin >= 12) return day;
      const tasks = [...day.tasks];
      const dropIdx = tasks.findLastIndex((task) => task.status === "todo" && !task.manual &&
        task.kind !== "speaking" && task.kind !== "mock" && task.kind !== "review" && !taskReviewId(task));
      if (dropIdx >= 0) tasks.splice(dropIdx, 1);
      return { ...day, tasks };
    });
    const replacedForSpeaking = previous.some((day, i) => day !== plan.days[i]);
    const priorities = (plan.priorityTypes ?? []).map(({ questionType, labelZh }) => ({
      skill: String(questionType ?? "").split(":")[0], questionType, labelZh, units: new Set()
    })).filter((item) => SKILLS.includes(item.skill));
    const count = () => plan.days.filter((day) => needs.has(day.date)).reduce((sum, day) => sum + day.tasks.length, 0);
    const before = count();
    const days = expandSchedule({ profile, strategy: plan.strategy, from, to: plan.endDate, catalog,
      records: snapshot.records, previous, adjustment: plan.adjustment, priorities, refill: { dates: needs } });
    const plannedAt = snapshot.now.toISOString();
    for (const day of days) for (const task of day.tasks) task.plannedAt ??= plannedAt;
    plan.days = [...plan.days.filter((day) => day.date < from), ...days];
    const added = count() - before;
    refreshProgress(plan, snapshot.records, from);
    // 补上新题会改变今天的待办和督学上下文，换一个版本号让旧点评和预览失效
    if (added > 0 || replacedForSpeaking) {
      plan.revision = randomUUID();
      plan.updatedAt = snapshot.now.toISOString();
    }
    this.backend.kvSet(PLAN, plan);
    return { ...this.present(plan), refilled: { days: needs.size, tasks: added } };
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

  dailyData({ plan, records, pace, today: date, materials }) {
    const yesterday = addDays(date, -1);
    const prior = plan?.days.find((day) => day.date === yesterday)?.tasks ?? [];
    const { days } = practiceSummary(this.backend, records, date, 3, false);
    const comparisons = Object.fromEntries([["阅读", "reading"], ["听力", "listening"]].map(([label, skill]) => {
      const [a, b] = days.slice(-3, -1).map((d) => ratio(d[skill].correct, d[skill].total));
      return [label, { previous: a, latest: b }];
    }));
    return { today: plan?.days.find((day) => day.date === date)?.tasks ?? [], pace, accuracy: comparisons,
      materialNoticeZh: materials?.materialNoticeZh,
      dayNumber: plan ? daysBetween(plan.startDate, date) + 1 : null, firstDay: !!plan && date === plan.startDate,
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
        }, { firstDay: data.firstDay, dayNumber: data.dayNumber });
        body = facts + dailyAdviceText(advice, data);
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
    const notified = notify(tasks.filter((task) => task.status !== "done").length);
    const complete = (shown) => {
      if (!shown) return false;
      this.backend.kvSet(REMINDER, date);
      return true;
    };
    return typeof notified?.then === "function" ? notified.then(complete) : complete(notified);
  }

  primeDailyMessage() {
    if (!this.backend.kvGet(PLAN)) return;
    return this.dailyMessage();
  }
}
