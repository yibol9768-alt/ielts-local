<script setup lang="ts">
// 「今天」：默认首页。顺序：今天的任务 → 督学消息（默认折叠 3 行）→ 本周重点 / 诊断。
// 没有计划时不再嵌向导：没目标 → “设定目标”卡（去 /welcome）；有目标没计划 → “继续：生成计划”卡，点了直接生成。
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";

import Icon from "@/components/ui/Icon.vue";
import CoachBar from "@/components/coach/CoachBar.vue";
import TaskRow from "@/components/coach/TaskRow.vue";
import DiagnosticRun from "@/components/coach/DiagnosticRun.vue";
import PracticeDialog from "@/components/coach/PracticeDialog.vue";
import { addDays, coach, cs, diagState, firstDiagPending, FOCUS_ZH, type Analysis, type Finding, dayKey, dayStatus, daysBetween, examDay, loadCoach, mdZh, msUntilNextCalendarBoundary, needsMaterial, paceText, parseDay, planCalendarNotice, refreshPlanAndToday, refreshToday, resolveCoachCalendar, setPlan, staleCalendarMessage, taskWeight, validTodayCalendar, WEEK_ZH, weekdayZh, greetHour, greetingZh, type Plan } from "@/lib/coach";
import { openCoach } from "@/lib/coach/drawer";
import { aiState, needsLogin, openAccessCode, plainAi, refreshAi } from "@/lib/ai";
import QuotaCard from "@/components/account/QuotaCard.vue";
import { examPacks, lib, loadPacks } from "@/lib/library";
import { fmtBand, fmtHours, fmtMinutes, fmtRatio, shortDate, tidyNums } from "@/lib/format";
import { IS_WEB } from "@/web/session";

const isWeb = computed(() => IS_WEB || Boolean((window.trainer as any)?.web));
const m = reactive({ text: "", streaming: false, loading: false, err: "", at: "", stale: false, refreshing: false });
const ui = reactive({ diag: !!diagState().plan || diagState().awaiting === "start", practice: null as Finding | null, msgOpen: false, gen: false, genStage: "", genErr: "", firstStamp: 0, retrying: false, refreshing: false, refreshErr: "", dayRolloverPending: false });
// 四科都「不确定」：计划首日先做整套听读诊断（向导里承诺过），放在今天任务的最上面；做完按结果重排计划
const firstDiag = computed(() => { ui.firstStamp; cs.stamp; return !!cs.plan && firstDiagPending(cs.profile); });
const an = reactive({ a: null as Analysis | null });
async function loadFocus() { try { an.a = await coach.profileAnalysis(); } catch { an.a = null; } }
/** 读当天点评。today().stale 或跨日切换时：先撤掉旧文字，再按最新日期和进度重新生成 */
let againAfter = false; // 生成途中 today 又变 stale 或跨日：这一段写完后再重写一次
let msgDate = "";
async function loadMessage(force = false) {
  if (!cs.today || isDayStale.value) return;
  if (m.loading) { if (cs.today.stale || (msgDate && cs.today.date !== msgDate)) againAfter = true; return; }
  const targetDate = cs.today.date;
  const fresh = cs.today.message;
  if (fresh && !force && !cs.today.stale) { m.text = fresh.text; m.at = fresh.generatedAt; m.stale = !!fresh.stale; m.err = ""; msgDate = targetDate; return; }
  m.refreshing = !force && (!!cs.today.stale || !!m.text);
  if (m.refreshing) { m.text = ""; m.at = ""; }
  m.loading = true; m.err = ""; m.stale = false; againAfter = false; let got = "";
  const base = cs.today;
  try {
    const r = await coach.dailyMessage({ force }, (t) => { if (cs.today?.date !== targetDate) return; if (!m.streaming) { m.streaming = true; m.text = ""; } got += t; m.text = got; });
    if (cs.today?.date !== targetDate) {
      againAfter = true;
      return;
    }
    m.text = r.text; m.at = r.generatedAt; m.stale = !!r.stale; msgDate = targetDate;
    if (cs.today === base) { cs.today.message = r; cs.today.stale = false; } else if (cs.today && !cs.today.stale) cs.today.message = r;
  } catch (e: any) {
    if (cs.today?.date !== targetDate) { againAfter = true; return; }
    m.err = e?.message || "督学消息没有生成";
    if (cs.today?.stale) m.stale = true;
  }
  finally { m.loading = false; m.streaming = false; m.refreshing = false; }
  if (againAfter || (cs.today !== base && (cs.today?.stale || (cs.today?.date && cs.today.date !== msgDate)))) { againAfter = false; m.stale = false; loadMessage(); }
}
// 回到页面、跨午夜或点「刷新」后 today() 换了新对象：跨日或点评失效就自动重写；后端已有更新的点评就直接换上
watch(() => cs.today, (t, prev) => {
  if (!t) return;
  const freshCheck = resolveCoachCalendar(t, now.value, {
    syncedLocalDay: cs.todaySyncedLocalDay,
    rolloverPending: false,
    hasSyncError: false
  });
  if (!freshCheck.isStale) {
    ui.dayRolloverPending = false;
    if (ui.refreshErr && /^(已进入|当前收到的计划日期已过期)/.test(ui.refreshErr)) ui.refreshErr = "";
    lastObservedPlanDay = freshCheck.activePlanDay;
  }
  armMidnightTimer();
  const rolledDay = Boolean(t.date && ((prev?.date && prev.date !== t.date) || (msgDate && msgDate !== t.date)));
  if (m.loading) { if (t.stale || rolledDay) againAfter = true; return; }
  if (rolledDay) {
    if (freshCheck.isStale) { m.text = ""; m.at = ""; m.stale = false; m.err = ""; return; }
    if (t.message) { m.text = t.message.text; m.at = t.message.generatedAt; m.stale = !!t.message.stale; m.err = ""; msgDate = t.date; }
    else { m.text = ""; m.at = ""; m.stale = false; m.err = ""; msgDate = t.date; loadMessage(); }
    loadFocus();
    return;
  }
  if (freshCheck.isStale) return;
  if (t.stale) loadMessage();
  else if (t.message && t.message.generatedAt !== m.at) { m.text = t.message.text; m.at = t.message.generatedAt; m.stale = !!t.message.stale; m.err = ""; msgDate = t.date; }
});
async function init() {
  now.value = new Date();
  lastObservedDay = dayKey(now.value);
  await loadCoach(true);
  const after = resolveCoachCalendar(cs.today, now.value, {
    syncedLocalDay: cs.todaySyncedLocalDay,
    rolloverPending: Boolean(cs.error),
    hasSyncError: Boolean(cs.error)
  });
  lastObservedPlanDay = after.activePlanDay;
  if (cs.plan && after.isStale) {
    ui.dayRolloverPending = true;
    ui.refreshErr = staleCalendarMessage(after, cs.error || undefined);
  } else if (!after.isStale) {
    ui.dayRolloverPending = false;
    ui.refreshErr = "";
  }
  armMidnightTimer();
  refreshAi();
  if (cs.plan && !after.isStale) { loadMessage(); loadFocus(); }
}
async function retryLoad() {
  if (ui.retrying || cs.loading) return;
  ui.retrying = true;
  try { await init(); }
  finally { ui.retrying = false; }
}
async function onRefreshToday() {
  if (ui.refreshing) return;
  now.value = new Date();
  lastObservedDay = dayKey(now.value);
  ui.refreshing = true; ui.refreshErr = "";
  try {
    if (!cs.plan) {
      await loadCoach(true);
    } else {
      await refreshPlanAndToday({ throwOnError: true });
    }
    const after = resolveCoachCalendar(cs.today, new Date(), {
      syncedLocalDay: cs.todaySyncedLocalDay,
      rolloverPending: false,
      hasSyncError: false
    });
    lastObservedPlanDay = after.activePlanDay;
    if (!after.isStale) {
      ui.dayRolloverPending = false;
      ui.refreshErr = "";
      armMidnightTimer();
      loadFocus();
    } else {
      ui.dayRolloverPending = true;
      ui.refreshErr = staleCalendarMessage(after);
    }
    await loadPacks().catch(() => null);
  } catch (e: any) {
    const failCal = resolveCoachCalendar(cs.today, new Date(), {
      syncedLocalDay: cs.todaySyncedLocalDay,
      rolloverPending: true,
      hasSyncError: true
    });
    if (failCal.isStale) {
      ui.dayRolloverPending = true;
      ui.refreshErr = staleCalendarMessage(failCal, e?.message || "连不上服务器");
    } else {
      ui.refreshErr = e?.message || "刷新今日任务失败，请稍后重试。";
    }
  } finally {
    ui.refreshing = false;
  }
}

// 日期和问候语随本机日历响应式推进；计划任务日与服务端真实计划日对齐，跨午夜/后台唤醒/复网自动同步
const now = ref(new Date());
const localToday = computed(() => dayKey(now.value));
const calState = computed(() => {
  cs.stamp;
  return resolveCoachCalendar(cs.today, now.value, {
    syncedLocalDay: cs.todaySyncedLocalDay,
    rolloverPending: ui.dayRolloverPending,
    hasSyncError: Boolean(ui.refreshErr || cs.error)
  });
});
const planToday = computed(() => calState.value.activePlanDay);
const isDayStale = computed(() => calState.value.isStale);
const isPlanOffset = computed(() => calState.value.isOffset);
const calendarNotice = computed(() => planCalendarNotice(calState.value));
const effectiveRefreshErr = computed(() => {
  if (ui.refreshErr) return ui.refreshErr;
  if (calState.value.calendarExpired) return staleCalendarMessage(calState.value);
  return "";
});
let lastObservedDay = dayKey(now.value);
let lastObservedPlanDay = planToday.value;
let midnightTimer: number | null = null;
let rolloverInflight: Promise<void> | null = null;
let rolloverInflightKey = "";

function armMidnightTimer() {
  if (midnightTimer != null) { window.clearTimeout(midnightTimer); midnightTimer = null; }
  const delay = msUntilNextCalendarBoundary(new Date(), validTodayCalendar(cs.today));
  midnightTimer = window.setTimeout(() => {
    midnightTimer = null;
    void syncTodayForLifecycle("midnight");
    armMidnightTimer();
  }, delay);
}

async function syncTodayForLifecycle(reason: "focus" | "visible" | "pageshow" | "online" | "tick" | "midnight") {
  const currentNow = new Date();
  now.value = currentNow;
  const curDay = dayKey(currentNow);
  const curCal = resolveCoachCalendar(cs.today, currentNow, {
    syncedLocalDay: cs.todaySyncedLocalDay,
    rolloverPending: ui.dayRolloverPending,
    hasSyncError: Boolean(ui.refreshErr || cs.error)
  });
  const localChanged = curDay !== lastObservedDay;
  const planChanged = curCal.activePlanDay !== lastObservedPlanDay || curCal.rolloverDue;
  const legacyOffsetTick = reason === "tick" && !curCal.hasCalendar && curCal.isOffset && currentNow.getMinutes() % 15 === 0;
  lastObservedDay = curDay;
  lastObservedPlanDay = curCal.activePlanDay;
  const targetKey = `${curDay}|${curCal.activePlanDay}`;

  if (!cs.plan) {
    if ((reason === "online" || reason === "visible" || reason === "pageshow" || reason === "focus") && cs.error && !ui.retrying && !cs.loading) {
      await retryLoad();
    }
    return;
  }

  if ((reason === "tick" || reason === "midnight") && !localChanged && !planChanged && !ui.dayRolloverPending && !legacyOffsetTick) return;
  if (reason === "online" && !localChanged && !planChanged && !effectiveRefreshErr.value && !ui.dayRolloverPending && !cs.error) return;

  const rolloverTriggered = curCal.rolloverDue || (localChanged && !curCal.hasCalendar && curCal.activePlanDay !== cs.today?.date);
  if (rolloverTriggered) {
    ui.dayRolloverPending = true;
  }
  if (localChanged || planChanged) armMidnightTimer();
  if (rolloverInflight && rolloverInflightKey === targetKey) return rolloverInflight;

  let run!: Promise<void>;
  rolloverInflightKey = targetKey;
  run = (async () => {
    ui.refreshing = true;
    if (reason === "online" || !rolloverTriggered) ui.refreshErr = "";
    try {
      if (rolloverTriggered || planChanged || localChanged) {
        await refreshPlanAndToday({ throwOnError: true });
      } else {
        await refreshToday({ throwOnError: true, syncPlanOnRollover: true });
      }
      const after = resolveCoachCalendar(cs.today, new Date(), {
        syncedLocalDay: cs.todaySyncedLocalDay,
        rolloverPending: false,
        hasSyncError: false
      });
      lastObservedPlanDay = after.activePlanDay;
      if (!after.isStale) {
        ui.dayRolloverPending = false;
        ui.refreshErr = "";
        armMidnightTimer();
        loadFocus();
      } else {
        ui.dayRolloverPending = true;
        ui.refreshErr = staleCalendarMessage(after);
      }
    } catch (e: any) {
      const failCal = resolveCoachCalendar(cs.today, new Date(), {
        syncedLocalDay: cs.todaySyncedLocalDay,
        rolloverPending: true,
        hasSyncError: true
      });
      if (failCal.isStale) {
        ui.dayRolloverPending = true;
        ui.refreshErr = staleCalendarMessage(failCal, e?.message || "连不上服务器");
      } else if (reason === "online") {
        ui.refreshErr = e?.message || "刷新今日任务失败，请稍后重试。";
      }
    } finally {
      ui.refreshing = false;
      if (rolloverInflight === run) { rolloverInflight = null; rolloverInflightKey = ""; }
    }
  })();
  rolloverInflight = run;
  return run;
}

const onFocus = () => { void syncTodayForLifecycle("focus"); };
const onVisibility = () => { if (document.visibilityState === "visible") void syncTodayForLifecycle("visible"); };
const onPageShow = () => { void syncTodayForLifecycle("pageshow"); };
const onOnline = () => { void syncTodayForLifecycle("online"); };
const clock = window.setInterval(() => { void syncTodayForLifecycle("tick"); }, 60_000);
onMounted(() => {
  init();
  armMidnightTimer();
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("online", onOnline);
});
onBeforeUnmount(() => {
  window.clearInterval(clock);
  if (midnightTimer != null) { window.clearTimeout(midnightTimer); midnightTimer = null; }
  window.removeEventListener("focus", onFocus);
  document.removeEventListener("visibilitychange", onVisibility);
  window.removeEventListener("pageshow", onPageShow);
  window.removeEventListener("online", onOnline);
});
async function onGenerated(p: Plan) { ui.diag = false; ui.firstStamp++; await setPlan(p); m.text = ""; loadMessage(); loadFocus(); }
/** 有目标、没计划（老版本向导中断）：不重走问题，直接按已存目标生成 */
async function generate() {
  if (ui.gen) return;
  ui.gen = true; ui.genErr = ""; ui.genStage = "";
  const off = coach.onPlanProgress((t) => (ui.genStage = t));
  try { await refreshAi().catch(() => null); const p = await coach.generatePlan({ useAi: !!aiState.configured }); await onGenerated(p); }
  catch (e: any) { ui.genErr = e?.message || "计划没有生成成功"; }
  finally { off(); ui.gen = false; }
}
// 去设定目标：已装题包的老用户只走目标和时间两屏（/welcome?only=goal），全新用户走完整首次使用
const goalLink = computed(() => (examPacks().length ? "/welcome?only=goal" : "/welcome"));
const t = computed(() => cs.today);
const pace = computed(() => (!isDayStale.value ? cs.today?.pace || null : null));
const tasks = computed(() => (isDayStale.value ? [] : t.value?.tasks || []));
const doneN = computed(() => tasks.value.filter((x) => x.status === "done").length);
const totalMin = computed(() => tasks.value.reduce((a, x) => a + x.minutes, 0));
const ratio = computed(() => (totalMin.value ? tasks.value.reduce((a, x) => a + x.minutes * taskWeight(x), 0) / totalMin.value : 0));
const exam = computed(() => examDay(cs.profile, cs.plan));
const daysLeft = computed(() => (exam.value ? daysBetween(planToday.value, exam.value) : null));
const phase = computed(() => cs.plan?.strategy.phases.find((p) => p.from <= planToday.value && planToday.value <= p.to));
const dayNo = computed(() => (cs.plan ? daysBetween(cs.plan.startDate, planToday.value) + 1 : 0));
const title = computed(() => `${now.value.getMonth() + 1} 月 ${now.value.getDate()} 日，${weekdayZh(localToday.value)}`);
const greet = computed(() => greetingZh(greetHour(now.value)));

// 本周（周一开始）
const week = computed(() => {
  cs.stamp;
  const k = planToday.value; const mon = addDays(k, -((parseDay(k).getDay() + 6) % 7));
  const days = Array.from({ length: 7 }, (_, i) => addDays(mon, i));
  const map = new Map((cs.plan?.days || []).map((d) => [d.date, !isDayStale.value && t.value?.date === d.date ? t.value.tasks : d.tasks]));
  const cols = days.map((d) => { const ts = map.get(d) || []; const plan = ts.reduce((a, x) => a + x.minutes, 0); const done = ts.reduce((a, x) => a + x.minutes * taskWeight(x), 0); return { d, wd: WEEK_ZH[parseDay(d).getDay()], plan, done, st: d > k ? (ts.length ? "future" : "rest") : dayStatus(ts), n: ts.length, ok: ts.filter((x) => x.status === "done").length, today: d === k }; });
  const max = Math.max(30, ...cols.map((c) => c.plan));
  // 每天约多少：按本周计划里学习日的时长预算（问教练「这周减量」后会变），没有预算再用目标里的每日时长
  const budgets = days.map((d) => cs.plan?.days.find((x) => x.date === d)?.budgetMinutes).filter((n): n is number => typeof n === "number" && n > 0);
  const daily = budgets.length ? Math.round(budgets.reduce((a, n) => a + n, 0) / budgets.length) : cs.profile?.dailyMinutes || 0;
  return { cols, max, daily, tasks: cols.reduce((a, c) => a + c.n, 0), ok: cols.reduce((a, c) => a + c.ok, 0), plan: cols.reduce((a, c) => a + c.plan, 0), done: Math.round(cols.reduce((a, c) => a + c.done, 0)) };
});
const last7 = computed(() => { cs.stamp; const k = planToday.value; const map = new Map((cs.plan?.days || []).map((d) => [d.date, d.tasks])); return Array.from({ length: 7 }, (_, i) => { const d = addDays(k, i - 6); const ts = !isDayStale.value && t.value?.date === d ? t.value.tasks : map.get(d) || []; return { d, wd: i === 6 ? (isPlanOffset.value ? WEEK_ZH[parseDay(d).getDay()] : "今") : WEEK_ZH[parseDay(d).getDay()], st: dayStatus(ts), today: i === 6 }; }); });
const h = (m: number) => fmtHours(m);
const behindALot = computed(() => (!isDayStale.value && t.value?.pace.status === "behind" && t.value.pace.deltaDays >= 3));
const focus = computed<Finding[]>(() => {
  const wf = (cs.today as any)?.weeklyFocus as { questionType: string; labelZh: string }[] | undefined;
  if (wf?.length) return wf.slice(0, 3).map((x) => { const w = an.a?.weaknesses.find((y) => y.questionType === x.questionType); return w || { key: x.questionType, labelZh: x.labelZh, questionType: x.questionType, channel: x.questionType.split(":")[0], evidenceZh: "计划本周多排这类题" }; });
  return (an.a?.weaknesses || []).slice(0, 2);
});
const hasRunnableTask = computed(() => tasks.value.some((x) => !needsMaterial(x)));
const noPacks = computed(() => lib.loaded && !lib.error && !examPacks().length);
// 当前计划日计划要练却排不出题（后端标 needsMaterials）：题包装好后会自动补
const todayPlanDay = computed(() => { cs.stamp; return cs.plan?.days.find((d) => d.date === planToday.value) as any; });
const needsMat = computed(() => !isDayStale.value && !!todayPlanDay.value?.needsMaterials);
const missingSkillsZh = computed(() => {
  const raw = ((cs.today as any)?.missingExamSkills ?? todayPlanDay.value?.missingExamSkills) as string[] | undefined;
  if (!Array.isArray(raw) || !raw.length) return "";
  return [...new Set(raw)].map((k) => FOCUS_ZH[k]).filter(Boolean).join("、");
});
const isDesktopPackCopy = (s?: string | null) => !!s && /本机|「题包」页|装一个题包|装好对应题包/.test(s);
/** 有可练任务时的顶部提示：区分全部缺题、可装新题包与部分科目暂无新题，绝不在有任务时误报「本机无题」 */
const materialBanner = computed<null | { warn: boolean; text: string; action: "downloads" | "refresh" | "none" }>(() => {
  cs.stamp;
  if (!tasks.value.length) return null;
  if (noPacks.value && !hasRunnableTask.value) {
    return isWeb.value
      ? { warn: true, text: "当前题库尚未就绪，任务暂时没有具体题目，请稍后刷新再试。", action: "refresh" }
      : { warn: true, text: "还没装题包，任务里的阅读、听力、写作暂时没有具体题目。", action: "downloads" };
  }
  const td = cs.today;
  if (!isWeb.value && td?.downloadableExamCount) {
    return {
      warn: false,
      text: td.materialNoticeZh || `「题包」页还有约 ${td.downloadableExamCount} 篇练习可装，装好后会补上新任务。`,
      action: "downloads"
    };
  }
  if (!(td?.needsMaterials || td?.materialNoticeZh || needsMat.value)) return null;
  if (isWeb.value) {
    const clean = td?.materialNoticeZh && !isDesktopPackCopy(td.materialNoticeZh) ? td.materialNoticeZh : "";
    return {
      warn: false,
      text: clean || (missingSkillsZh.value
        ? `今天已排好 ${tasks.value.length} 项练习；当前题库中${missingSkillsZh.value}暂无新题。`
        : `今天已排好 ${tasks.value.length} 项练习；当前题库中部分科目暂无新题。`),
      action: "none"
    };
  }
  const serverCopy = td?.materialNoticeZh && !/本机还没有合适的新题/.test(td.materialNoticeZh) ? td.materialNoticeZh : "";
  return {
    warn: false,
    text: serverCopy || (missingSkillsZh.value
      ? `今天已排好 ${tasks.value.length} 项练习；${missingSkillsZh.value}暂无新题，装好对应题包后可补齐每日时长。`
      : `今天已排好 ${tasks.value.length} 项练习；其余科目暂无新题，装好对应题包后可补齐每日时长。`),
    action: "downloads"
  };
});
/** 任务为空且确实因缺题排不出时的文案 */
const emptyMatNotice = computed(() => {
  cs.stamp;
  const raw = cs.today?.materialNoticeZh;
  if (isWeb.value) {
    return raw && !isDesktopPackCopy(raw) ? raw : "当前题库暂时没有合适的新题，请稍后刷新再试。";
  }
  return raw || "本机还没有合适的新题，去「题包」页装一个题包就能开始练。";
});
/** 任务为空且是因为缺题（不是休息日） */
const waitingMat = computed(() => !!(cs.today?.needsMaterials || cs.today?.materialNoticeZh || needsMat.value));
// 有没有练习数据：第一天（还没打卡、还没完成过任务）右栏只放倒计时和本周计划，不摆一排 0
const hasProgress = computed(() => {
  cs.stamp;
  if ((t.value?.streak || 0) > 0) return true;
  const k = planToday.value;
  return (cs.plan?.days || []).some((d) => d.date <= k && (!isDayStale.value && t.value?.date === d.date ? t.value.tasks : d.tasks).some((x) => x.status !== "todo"));
});
const paceTitle = computed(() => (pace.value ? `按计划应完成 ${Math.round(pace.value.expectedPct)}% · 实际完成 ${Math.round(pace.value.actualPct)}%` : ""));
// 督学消息默认折叠到 3 行，超出才显示“展开”
const msgEl = ref<HTMLElement | null>(null);
const msgClamped = ref(false);
watch(() => [m.text, ui.msgOpen], () => nextTick(() => { const el = msgEl.value; msgClamped.value = !!el && !ui.msgOpen && el.scrollHeight > el.clientHeight + 2; }));
</script>

<template>
  <div class="coach">
    <CoachBar title="今天">
      <span v-if="cs.plan" class="date">{{ isPlanOffset ? `计划日 ${mdZh(planToday)}` : mdZh(planToday) }}</span>
    </CoachBar>
    <div class="co-scroll">
      <div v-if="!cs.loaded" class="co-inner"><div class="skel" style="height: 40px; width: 280px; margin-bottom: 22px" /><div class="td-grid"><div class="td-main"><div class="skel" style="height: 300px; border-radius: 18px" /><div class="skel" style="height: 120px; border-radius: 18px" /></div><div class="td-side"><div class="skel" style="height: 160px; border-radius: 18px" /></div></div></div>

      <DiagnosticRun v-else-if="!cs.plan && ui.diag && cs.profile" mode="start" back="today" @planned="onGenerated" @finished="() => null" />

      <!-- 有目标、没计划：直接生成，不重走问题 -->
      <div v-else-if="!cs.plan && cs.profile" class="co-inner td-empty">
        <section class="card td-start">
          <span class="coach-av"><Icon name="spark" /></span>
          <template v-if="ui.gen"><h2>正在生成计划…</h2><p class="row gap-2" style="justify-content: center"><span class="typing"><i /><i /><i /></span>{{ ui.genStage || "按你的目标和每天的时间排任务" }}</p></template>
          <template v-else>
            <h2>继续：生成计划</h2>
            <p>目标 {{ fmtBand(cs.profile.targetBand.overall) }} 分 · 每天 {{ fmtMinutes(cs.profile.dailyMinutes) }}{{ cs.profile.examDate ? ` · ${mdZh(cs.profile.examDate)}考试` : "" }}。目标已经填好，点一下就按它排好每天的任务。</p>
            <p v-if="ui.genErr" class="err-t">{{ ui.genErr }}</p>
            <div class="row gap-2" style="justify-content: center; margin-top: 18px"><RouterLink :to="goalLink" class="btn">改一下目标</RouterLink><button class="btn primary" type="button" :disabled="ui.gen" @click="generate"><Icon name="spark" size="sm" />{{ ui.genErr ? "重试" : "生成计划" }}</button></div>
          </template>
        </section>
      </div>

      <!-- 临时加载错误：区分临时错误和「还没目标」的空数据 -->
      <div v-else-if="!cs.plan && cs.error" class="co-inner td-empty">
        <section class="card td-start" role="alert">
          <span class="coach-av"><Icon name="offline" /></span>
          <h2>暂时读不到今日计划</h2>
          <p class="err-t">{{ cs.error }}</p>
          <div class="row gap-2" style="justify-content: center; margin-top: 18px">
            <button class="btn primary" type="button" :disabled="ui.retrying || cs.loading" @click="retryLoad"><Icon name="refresh" size="sm" />{{ ui.retrying || cs.loading ? "正在重试…" : "重试" }}</button>
          </div>
        </section>
      </div>

      <!-- 还没目标 -->
      <div v-else-if="!cs.plan" class="co-inner td-empty">
        <section class="card td-start">
          <span class="coach-av"><Icon name="target" /></span>
          <h2>先告诉我你的目标，1 分钟。</h2>
          <p>目标分、考试日期和每天能学多久。填好后按你的时间排出每天的任务，做完自动打勾。</p>
          <div class="row gap-2" style="justify-content: center; margin-top: 18px"><RouterLink :to="goalLink" class="btn primary"><Icon name="target" size="sm" />设定目标</RouterLink></div>
        </section>
      </div>

      <div v-else class="co-inner">
        <div v-if="effectiveRefreshErr" class="banner warn" role="alert"><Icon name="info" size="sm" /><span class="grow">{{ effectiveRefreshErr }}</span><button class="btn sm" type="button" :disabled="ui.refreshing" @click="onRefreshToday"><Icon name="refresh" size="sm" />{{ ui.refreshing ? "正在重试…" : "重试" }}</button></div>
        <div v-if="calendarNotice && !effectiveRefreshErr" class="banner" role="status"><Icon name="info" size="sm" /><span class="grow">{{ calendarNotice }}</span></div>
        <div v-if="materialBanner" class="banner" :class="{ warn: materialBanner.warn }"><Icon name="info" size="sm" /><span class="grow">{{ materialBanner.text }}</span><RouterLink v-if="materialBanner.action === 'downloads'" to="/downloads" class="btn sm">去装题包</RouterLink><button v-else-if="materialBanner.action === 'refresh'" class="btn sm" type="button" :disabled="ui.refreshing" @click="onRefreshToday"><Icon name="refresh" size="sm" />{{ ui.refreshing ? "正在刷新…" : "刷新" }}</button></div>
        <div v-if="behindALot" class="banner"><Icon name="spark" size="sm" /><span class="grow">已经落后 {{ t?.pace.deltaDays || 0 }} 天了。不用硬追，可以让我按你现在的节奏把剩下的计划重排一下。</span><button class="btn sm" @click="openCoach({ adjust: true, reason: '落后了，帮我按现在的节奏把进度追回来' })">调整计划</button></div>

        <div class="td-hero">
          <div class="grow">
            <h2>{{ greet }}，今天是 {{ title }}</h2>
            <div class="sub">
              <span v-if="daysLeft != null">{{ cs.profile?.examDate ? (daysLeft > 0 ? `距考试还有 ${daysLeft} 天` : daysLeft === 0 ? (isPlanOffset ? `${mdZh(planToday)}考试，加油` : "今天考试，加油") : "考试日已过") : daysLeft > 0 ? `距计划结束还有 ${daysLeft} 天` : daysLeft === 0 ? (isPlanOffset ? `${mdZh(planToday)}是计划最后一天` : "今天是计划最后一天") : "计划已结束" }}</span><i v-if="phase" />
              <span v-if="phase">{{ phase.name }}</span><i />
              <span>计划第 {{ dayNo }} 天</span>
            </div>
          </div>
          <span v-if="pace" class="pace-pill" :class="pace.status" :title="paceTitle"><i class="dot" />{{ paceText(pace) }}</span>
        </div>

        <div class="td-grid">
          <div class="td-main">
            <!-- 四科不确定：首日先做诊断（第一屏先看到） -->
            <DiagnosticRun v-if="firstDiag" mode="first" back="today" class="td-first-diag" @planned="onGenerated" @finished="() => null" @cancel="ui.firstStamp++" />
            <!-- 今日任务（第一屏先看到） -->
            <section class="card tasks-card">
              <div class="card-head">
                <svg class="co-ring" :class="{ full: ratio >= 0.999 }" viewBox="0 0 44 44"><circle class="bg" cx="22" cy="22" r="18" /><circle class="fg" cx="22" cy="22" r="18" :stroke-dasharray="113.1" :stroke-dashoffset="113.1 * (1 - ratio)" /><text x="22" y="22">{{ fmtRatio(ratio) }}</text></svg>
                <div class="grow"><h3>{{ firstDiag ? (isPlanOffset ? `诊断之外的 ${mdZh(planToday)} 任务` : "诊断之外的日常任务") : (isPlanOffset ? `${mdZh(planToday)} 计划任务` : "今天的任务") }}</h3><div class="meta">{{ isDayStale ? (ui.refreshing ? (planToday !== localToday ? `正在同步 ${mdZh(planToday)} 计划任务…` : "正在同步今日任务…") : (planToday !== localToday ? `待同步 ${mdZh(planToday)} 计划任务` : "待同步今日任务")) : tasks.length ? `${isPlanOffset ? `${mdZh(planToday)} ${weekdayZh(planToday)} · ` : ""}${doneN}/${tasks.length} 项完成 · 共约 ${h(totalMin)}` : waitingMat ? "待补题" : "休息日" }}</div></div>
                <button class="btn ghost sm" type="button" :disabled="ui.refreshing" @click="onRefreshToday"><Icon name="refresh" size="sm" />{{ ui.refreshing ? "刷新中…" : "刷新" }}</button>
              </div>
              <div v-if="!isDayStale && tasks.length && doneN === tasks.length" class="all-done"><Icon name="check" size="sm" />{{ isPlanOffset ? `${mdZh(planToday)} 的计划任务全部完成，打卡成功。想多练可以去「阅读 · 听力」挑几篇，或者早点休息。` : "今天的任务全部完成，打卡成功。想多练可以去「阅读 · 听力」挑几篇，或者早点休息。" }}</div>
              <TaskRow v-for="x in tasks" :key="`${planToday}:${x.id}`" :task="x" :day="cs.today?.date || planToday" />
              <div v-if="isDayStale" class="tasks-empty">
                <h4>{{ ui.refreshing ? `正在同步 ${mdZh(planToday)} 的今日任务…` : `尚未同步 ${mdZh(planToday)} 的今日任务` }}</h4>
                <p>联网后会自动刷新到最新一天的练习；此前已完成的作答记录已保留，不会丢失。</p>
                <div class="row gap-2" style="justify-content: center; margin-top: 14px">
                  <button class="btn sm primary" type="button" :disabled="ui.refreshing" @click="onRefreshToday"><Icon name="refresh" size="sm" />{{ ui.refreshing ? "正在同步…" : "重试同步" }}</button>
                </div>
              </div>
              <div v-else-if="!tasks.length && waitingMat" class="tasks-empty">
                <h4>{{ isWeb ? "当前暂无可练新题" : "今天还缺练习题" }}</h4>
                <p>{{ emptyMatNotice }}</p>
                <div class="row gap-2" style="justify-content: center; margin-top: 14px">
                  <button v-if="isWeb" class="btn sm primary" type="button" :disabled="ui.refreshing" @click="onRefreshToday"><Icon name="refresh" size="sm" />{{ ui.refreshing ? "正在刷新…" : "刷新重试" }}</button>
                  <RouterLink v-else to="/downloads" class="btn sm primary">去装题包</RouterLink>
                </div>
              </div>
              <div v-else-if="!tasks.length" class="tasks-empty"><h4>{{ isPlanOffset ? `${mdZh(planToday)} 休息` : "今天休息" }}</h4><p>按计划当天不安排练习。想保持手感，可以背几个单词。</p><div class="row gap-2" style="justify-content: center; margin-top: 14px"><RouterLink to="/vocab" class="btn sm">背单词</RouterLink></div></div>
              <p class="co-note td-links" style="padding: 4px 20px 6px"><template v-if="tasks.length">点任务直接开始；做完后按练习记录自动打勾。</template><span class="grow" /><RouterLink to="/library?filter=done" class="link">已做过的题目</RouterLink><RouterLink to="/stats?tab=mistakes" class="link">错题本</RouterLink></p>
            </section>

            <!-- 督学消息（默认 3 行） -->
            <section class="card msg-card">
              <div class="msg-head">
                <span class="coach-av"><Icon name="chat" /></span>
                <div class="grow"><b>{{ isPlanOffset ? `${mdZh(planToday)} 督学` : "今日督学" }}</b><span>{{ isDayStale ? "等待同步今日任务…" : m.at ? `${shortDate(m.at)} 写给你` : m.refreshing ? "进度有变化，正在按最新进度重写…" : m.loading ? "正在写…" : "" }}</span></div>
                <button class="btn ghost sm" :disabled="m.loading || isDayStale" title="重新生成今天的点评" @click="loadMessage(true)"><Icon name="refresh" size="sm" />{{ m.loading ? "生成中" : "换一段" }}</button>
              </div>
              <p v-if="isDayStale" class="co-note">联网同步今日任务后会自动更新今天的督学点评。</p>
              <div v-else-if="m.loading && !m.text" class="msg-skel"><div class="skel" style="width: 96%" /><div class="skel" style="width: 88%" /><div class="skel" style="width: 64%" /></div>
              <template v-else-if="m.text">
                <p ref="msgEl" class="msg-body selectable" :class="{ clamp: !ui.msgOpen }">{{ tidyNums(plainAi(m.text)) }}<span v-if="m.streaming" class="cursor" /></p>
                <button v-if="msgClamped || ui.msgOpen" class="msg-more" @click="ui.msgOpen = !ui.msgOpen">{{ ui.msgOpen ? "收起" : "展开全文" }}<Icon :name="ui.msgOpen ? 'chev-u' : 'chev-d'" size="xs" /></button>
              </template>
              <p v-else-if="m.err" class="err-t">{{ m.err }} <button type="button" class="link" @click="loadMessage(true)">重试</button></p>
              <button v-if="m.stale && !m.loading" class="msg-stale" @click="loadMessage()"><Icon name="refresh" size="sm" />进度已变化，点此更新点评</button>
              <div class="msg-foot">
                <template v-if="aiState.checked && !aiState.configured && needsLogin()"><Icon name="user" size="sm" /><span>这是规则生成的简评。<button type="button" class="link" @click="openAccessCode">登录后启用 AI 教练</button>，会按你的正确率和快慢写具体建议。</span></template>
                <template v-else><span class="grow">有想法或遇到困难，直接跟教练说。</span><button class="btn sm" @click="openCoach()"><Icon name="chat" size="sm" />和教练聊聊</button></template>
              </div>
            </section>

            <!-- 本周重点攻克（来自报告 · 能力画像） -->
            <section v-if="focus.length" class="card focus-card">
              <span class="kind-ic k-mock"><Icon name="target" /></span>
              <div class="grow">
                <div class="row gap-2"><h3>本周重点攻克</h3><span class="grow" /><RouterLink to="/stats?tab=ability" class="btn ghost sm">看能力画像<Icon name="chev-r" size="xs" /></RouterLink></div>
                <div class="co-chips"><button v-for="w in focus" :key="w.key" class="fc-item" @click="ui.practice = w"><b>{{ w.labelZh }}</b><span v-if="w.acc != null">{{ fmtRatio(w.acc) }}</span><span class="link" style="color: var(--c-primary-text)">去专项练习 ›</span></button></div>
                <p v-if="an.a?.update.due" class="co-note" style="margin-top: 8px">上次诊断后又做了 {{ an.a.update.setsSince }} 套，<RouterLink to="/stats?tab=ability&diag=1">更新一下诊断</RouterLink>。</p>
              </div>
            </section>
            <section v-else-if="an.a && !an.a.questions && !firstDiag" class="card focus-card">
              <span class="kind-ic k-mock"><Icon name="target" /></span>
              <div class="grow"><h3>还不知道你的强弱项</h3><p class="co-note" style="margin-top: 4px">做一套听力和一套阅读的诊断，计划会按你的弱题型多排专项练习。</p></div>
              <RouterLink to="/stats?tab=ability&diag=1" class="btn sm">开始诊断</RouterLink>
            </section>
          </div>

          <aside class="td-side">
            <section v-if="daysLeft != null && daysLeft >= 0" class="card side-card">
              <div class="label"><Icon name="clock" size="sm" />{{ cs.profile?.examDate ? "考试倒计时" : "距计划结束" }}</div>
              <div class="count-big"><b class="num">{{ daysLeft }}</b><span class="muted">天</span></div>
              <div class="count-sub">{{ exam ? mdZh(exam) : "" }}{{ cs.profile?.examDate ? "考试" : "计划结束" }} · 目标 {{ fmtBand(cs.profile?.targetBand.overall) }}</div>
            </section>
            <template v-if="hasProgress">
              <section v-if="t" class="card side-card">
                <div class="label"><Icon name="flag" size="sm" />连续打卡</div>
                <div class="streak-row"><b class="num">{{ t.streak }}</b><span class="muted">天</span></div>
                <div class="week-dots"><div v-for="d in last7" :key="d.d" :class="{ 'co-today': d.today }"><i :class="d.st" /><span>{{ d.wd }}</span></div></div>
                <p class="pace-note">当天完成至少 1 项计划任务就算打卡。</p>
              </section>
              <section class="card side-card">
                <div class="label"><Icon name="chart" size="sm" />本周小结</div>
                <div class="wk-chart">
                  <div v-for="c in week.cols" :key="c.d" class="wk-col" :class="{ 'co-today': c.today }" :title="`${c.d}：计划 ${fmtMinutes(c.plan)}，完成约 ${fmtMinutes(c.done)}`">
                    <div class="wk-bar" :style="{ height: (c.plan / week.max) * 72 + 'px' }"><i :style="{ height: c.plan ? (c.done / c.plan) * 100 + '%' : '0' }" /></div><span>{{ c.wd }}</span>
                  </div>
                </div>
                <div class="wk-stats"><div><b class="num">{{ week.ok }}/{{ week.tasks }}</b><span>任务完成</span></div><div><b class="num">{{ h(week.done) }}</b><span>已学 / 计划 {{ h(week.plan) }}</span></div></div>
              </section>
            </template>
            <section v-else class="card side-card">
              <div class="label"><Icon name="list" size="sm" />本周计划</div>
              <div class="count-big"><b class="num">{{ h(week.plan).replace(/ .*/, "") }}</b><span class="muted">{{ h(week.plan).replace(/^[^ ]* /, "") }}</span></div>
              <div class="count-sub">{{ week.tasks }} 项任务 · 每天约 {{ week.daily ? fmtMinutes(week.daily) : "—" }}</div>
              <p class="pace-note">做完第一项任务后，这里会显示连续打卡和每天的完成情况。</p>
            </section>
            <QuotaCard />
          </aside>
        </div>
      </div>
    </div>
    <PracticeDialog v-if="ui.practice" :finding="ui.practice" back="today" @close="ui.practice = null" />
  </div>
</template>

<style scoped>
.td-links { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; }
button.link { border: 0; background: transparent; padding: 0; color: var(--c-primary-text); font: inherit; cursor: pointer; display: inline; }
button.link:hover { text-decoration: underline; text-underline-offset: 3px; }
@media (max-width: 720px) { .td-links .link { min-height: 44px; display: inline-flex; align-items: center; } }
</style>
