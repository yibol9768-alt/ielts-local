<script setup lang="ts">
// 计划：倒计时与总进度、策略摘要、阶段时间线、月历（每天完成度）、选中日期的任务、里程碑、每周统计，最底部是分数走势（ScoreTrend）。
// 顶栏主按钮「调整计划」打开问教练抽屉的调整流程；「修改目标 / 重新生成」收在 ⋯ 菜单里。
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import Modal from "@/components/ui/Modal.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import CoachBar from "@/components/coach/CoachBar.vue";
import TaskRow from "@/components/coach/TaskRow.vue";
import SetupWizard from "@/components/coach/SetupWizard.vue";
import ScoreTrend from "@/components/coach/ScoreTrend.vue";
import { addDays, coach, cs, dayKey, diagState, dayStatus, daysBetween, examDay, FOCUS_KEYS, FOCUS_ZH, KIND, loadCoach, mdShort, mdZh, msUntilNextCalendarBoundary, parseDay, planCalendarNotice, refreshPlanAndToday, refreshToday, resolveCoachCalendar, setPlan, staleCalendarMessage, taskWeight, validTodayCalendar, WEEK_ZH, weekdayZh, type Plan } from "@/lib/coach";
import { applyPlanRolloverSelection, resolvePlanMonth, shouldSyncPlanOnLifecycle, type PlanSyncReason } from "@/lib/coach/planRollover";
import { openCoach } from "@/lib/coach/drawer";
import { examPacks } from "@/lib/library";
import { aiState, openAccessCode, refreshAi } from "@/lib/ai";
import { toast } from "@/lib/overlay";
import { fmtBand, fmtHours, fmtMinutes, pct } from "@/lib/format";

const route = useRoute(); const router = useRouter();
// 日历响应式推进：本机日历与服务端真实计划日统一协调，停留跨午夜/唤醒/复网与 /today 一致
const now = ref(new Date());
const localToday = computed(() => dayKey(now.value));
const initialPlanDay = resolveCoachCalendar(cs.today, now.value, {
  syncedLocalDay: cs.todaySyncedLocalDay
}).activePlanDay;
let lastObservedDay = dayKey(now.value);
let lastObservedPlanDay = initialPlanDay;
let disposed = false;
let midnightTimer: number | null = null;
let clockTimer: number | null = null;
let measureRaf: number | null = null;
let syncInflight: Promise<void> | null = null;
let syncInflightKey = "";

const ui = reactive({
  edit: route.query.edit === "1",
  regen: false,
  regenAi: true,
  regenBusy: false,
  regenStage: "",
  month: initialPlanDay.slice(0, 7),
  sel: initialPlanDay,
  followToday: true,
  manualMonth: false,
  menu: false,
  sumOpen: false,
  calOpen: false,
  dayAll: false,
  refreshing: false,
  retrying: false,
  refreshErr: "",
  dayRolloverPending: false
});
const closeMenu = (e: MouseEvent) => { if (ui.menu && !(e.target as HTMLElement)?.closest?.(".pl-more")) ui.menu = false; };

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

function armMidnightTimer() {
  if (midnightTimer != null) { window.clearTimeout(midnightTimer); midnightTimer = null; }
  if (disposed) return;
  midnightTimer = window.setTimeout(() => {
    midnightTimer = null;
    if (disposed) return;
    void syncPlanForLifecycle("midnight");
    armMidnightTimer();
  }, msUntilNextCalendarBoundary(new Date(), validTodayCalendar(cs.today)));
}

function syncSelectionForPlanDay(prevDay: string, nextDay: string) {
  if (!prevDay || !nextDay || prevDay === nextDay) return;
  const nextSel = applyPlanRolloverSelection(
    { sel: ui.sel, month: ui.month, followToday: ui.followToday, manualMonth: ui.manualMonth },
    prevDay,
    nextDay,
    months.value
  );
  ui.sel = nextSel.sel;
  ui.month = nextSel.month;
  ui.followToday = nextSel.followToday;
  ui.manualMonth = nextSel.manualMonth;
}

function advanceObservedDay(currentNow: Date): {
  curDay: string;
  localChanged: boolean;
  planChanged: boolean;
  rolloverTriggered: boolean;
  targetKey: string;
  curCal: ReturnType<typeof resolveCoachCalendar>;
} {
  now.value = currentNow;
  const curDay = dayKey(currentNow);
  const curCal = resolveCoachCalendar(cs.today, currentNow, {
    syncedLocalDay: cs.todaySyncedLocalDay,
    rolloverPending: ui.dayRolloverPending,
    hasSyncError: Boolean(ui.refreshErr || cs.error)
  });
  const localChanged = curDay !== lastObservedDay;
  const prevPlanDay = lastObservedPlanDay;
  const nextPlanDay = curCal.activePlanDay;
  if (nextPlanDay !== prevPlanDay) {
    lastObservedPlanDay = nextPlanDay;
    syncSelectionForPlanDay(prevPlanDay, nextPlanDay);
  }
  if (localChanged) lastObservedDay = curDay;
  const planChanged = nextPlanDay !== prevPlanDay || curCal.rolloverDue;
  const rolloverTriggered = curCal.rolloverDue || (localChanged && !curCal.hasCalendar && nextPlanDay !== cs.today?.date);
  return { curDay, localChanged, planChanged, rolloverTriggered, targetKey: `${curDay}|${nextPlanDay}`, curCal };
}

async function syncPlanForLifecycle(reason: PlanSyncReason) {
  if (disposed) return;
  const currentNow = new Date();
  const { localChanged, planChanged, rolloverTriggered, targetKey, curCal } = advanceObservedDay(currentNow);
  if (rolloverTriggered && cs.plan) ui.dayRolloverPending = true;
  if (localChanged || planChanged) armMidnightTimer();

  const legacyOffsetTick = reason === "tick" && !curCal.hasCalendar && curCal.isOffset && currentNow.getMinutes() % 15 === 0;
  if (!legacyOffsetTick && !shouldSyncPlanOnLifecycle(reason, {
    hasPlan: !!cs.plan,
    hasError: Boolean(effectiveRefreshErr.value || cs.error),
    dayChanged: localChanged || planChanged,
    rolloverPending: ui.dayRolloverPending
  })) return;

  // 同一计划日内反复同时唤醒复用在途请求；一旦跨入新计划日（targetKey 变化），直接发起新日同步。
  if (syncInflight && syncInflightKey === targetKey && reason !== "manual") return syncInflight;

  let run!: Promise<void>;
  syncInflightKey = targetKey;
  run = (async () => {
    ui.refreshing = true;
    if (reason === "online" || reason === "manual" || !rolloverTriggered) ui.refreshErr = "";
    try {
      if (!cs.plan || reason === "mount") {
        await loadCoach();
        if (disposed) return;
        const after = resolveCoachCalendar(cs.today, new Date(), {
          syncedLocalDay: cs.todaySyncedLocalDay,
          rolloverPending: Boolean(cs.error),
          hasSyncError: Boolean(cs.error)
        });
        if (after.activePlanDay !== lastObservedPlanDay) {
          syncSelectionForPlanDay(lastObservedPlanDay, after.activePlanDay);
          lastObservedPlanDay = after.activePlanDay;
        }
        if (cs.plan && after.isStale) {
          ui.dayRolloverPending = true;
          ui.refreshErr = staleCalendarMessage(after, cs.error || undefined);
        } else if (!after.isStale) {
          ui.dayRolloverPending = false;
          ui.refreshErr = "";
        }
        if (ui.followToday && !ui.manualMonth) ui.month = resolvePlanMonth(ui.sel, months.value);
        armMidnightTimer();
        if (reason === "mount") refreshAi();
        return;
      }
      if (rolloverTriggered || planChanged || localChanged || reason === "manual") {
        await refreshPlanAndToday({ throwOnError: true });
      } else {
        await refreshToday({ throwOnError: true, syncPlanOnRollover: true });
      }
      if (disposed) return;
      const after = resolveCoachCalendar(cs.today, new Date(), {
        syncedLocalDay: cs.todaySyncedLocalDay,
        rolloverPending: false,
        hasSyncError: false
      });
      if (after.activePlanDay !== lastObservedPlanDay) {
        syncSelectionForPlanDay(lastObservedPlanDay, after.activePlanDay);
        lastObservedPlanDay = after.activePlanDay;
      }
      if (!after.isStale) {
        ui.dayRolloverPending = false;
        ui.refreshErr = "";
        armMidnightTimer();
      } else {
        ui.dayRolloverPending = true;
        ui.refreshErr = staleCalendarMessage(after);
      }
    } catch (e: any) {
      if (disposed) return;
      const failCal = resolveCoachCalendar(cs.today, new Date(), {
        syncedLocalDay: cs.todaySyncedLocalDay,
        rolloverPending: true,
        hasSyncError: true
      });
      if (failCal.isStale) {
        ui.dayRolloverPending = true;
        ui.refreshErr = staleCalendarMessage(failCal, e?.message || "连不上服务器");
      } else if (reason === "online" || reason === "manual") {
        ui.refreshErr = e?.message || "刷新计划失败，请稍后重试。";
      }
    } finally {
      if (!disposed) ui.refreshing = false;
      if (syncInflight === run) { syncInflight = null; syncInflightKey = ""; }
    }
  })();
  syncInflight = run;
  return run;
}

async function onRefreshPlan() {
  if (ui.refreshing) return;
  await syncPlanForLifecycle("manual");
}
async function retryLoad() {
  if (ui.retrying || cs.loading) return;
  ui.retrying = true;
  try { await syncPlanForLifecycle("mount"); }
  finally { if (!disposed) ui.retrying = false; }
}

const onFocus = () => { void syncPlanForLifecycle("focus"); };
const onVisibility = () => { if (document.visibilityState === "visible") void syncPlanForLifecycle("visible"); };
const onPageShow = () => { void syncPlanForLifecycle("pageshow"); };
const onOnline = () => { void syncPlanForLifecycle("online"); };

onMounted(() => {
  disposed = false;
  window.addEventListener("mousedown", closeMenu);
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("online", onOnline);
  mq = window.matchMedia?.("(max-width: 1180px)") || null; onMq(); mq?.addEventListener?.("change", onMq);
  if (typeof ResizeObserver !== "undefined") { ro = new ResizeObserver(measure); if (dayList.value) ro.observe(dayList.value); }
  armMidnightTimer();
  clockTimer = window.setInterval(() => { void syncPlanForLifecycle("tick"); }, 60_000);
  void syncPlanForLifecycle("mount");
});
onBeforeUnmount(() => {
  disposed = true;
  if (clockTimer != null) { window.clearInterval(clockTimer); clockTimer = null; }
  if (midnightTimer != null) { window.clearTimeout(midnightTimer); midnightTimer = null; }
  if (measureRaf != null) { cancelAnimationFrame(measureRaf); measureRaf = null; }
  window.removeEventListener("mousedown", closeMenu);
  window.removeEventListener("focus", onFocus);
  document.removeEventListener("visibilitychange", onVisibility);
  window.removeEventListener("pageshow", onPageShow);
  window.removeEventListener("online", onOnline);
  mq?.removeEventListener?.("change", onMq);
  ro?.disconnect();
});
watch(() => cs.today, (t) => {
  if (!t?.date) return;
  const freshCheck = resolveCoachCalendar(t, now.value, {
    syncedLocalDay: cs.todaySyncedLocalDay,
    rolloverPending: false,
    hasSyncError: false
  });
  if (!freshCheck.isStale) {
    ui.dayRolloverPending = false;
    if (ui.refreshErr && /^(已进入|当前收到的计划日期已过期)/.test(ui.refreshErr)) ui.refreshErr = "";
  }
  armMidnightTimer();
});
watch(planToday, (nextDay, prevDay) => {
  if (!nextDay || !prevDay || nextDay === prevDay) return;
  lastObservedPlanDay = nextDay;
  syncSelectionForPlanDay(prevDay, nextDay);
});
const goalLink = computed(() => (examPacks().length ? "/welcome?only=goal" : "/welcome"));
const plan = computed(() => cs.plan);
const diagAwaiting = diagState().awaiting === "start";
const selIsStaleToday = computed(() => ui.sel === planToday.value && isDayStale.value);
const exam = computed(() => examDay(cs.profile, plan.value));
const daysLeft = computed(() => (exam.value ? daysBetween(planToday.value, exam.value) : null));
const planDayMap = computed(() => {
  cs.stamp;
  const m = new Map<string, Plan["days"][number]["tasks"]>();
  for (const d of plan.value?.days || []) m.set(d.date, d.tasks);
  return m;
});
const tasksOf = (d: string) => {
  if (!isDayStale.value && cs.today && cs.today.date === d) return cs.today.tasks;
  return planDayMap.value.get(d) || [];
};
const overall = computed(() => {
  cs.stamp;
  const all = (plan.value?.days || []).flatMap((d) => tasksOf(d.date));
  const tot = all.reduce((a, t) => a + t.minutes, 0) || 1;
  return { pct: Math.round((all.reduce((a, t) => a + t.minutes * taskWeight(t), 0) / tot) * 100), done: all.filter((t) => t.status === "done").length, n: all.length };
});
const span = computed(() => (plan.value ? daysBetween(plan.value.startDate, plan.value.endDate) + 1 : 1));
const pos = (d: string) => (plan.value ? Math.max(0, Math.min(100, ((daysBetween(plan.value.startDate, d) + 0.5) / span.value) * 100)) : 0);
const phases = computed(() => {
  const td = planToday.value;
  return (plan.value?.strategy.phases || []).map((p, i) => ({ ...p, i, w: daysBetween(p.from, p.to) + 1, past: p.to < td, cur: p.from <= td && td <= p.to }));
});
// 策略卡默认只显示前 2 句，可展开看全文
const sentences = computed(() => (plan.value?.strategy.summaryZh || "").match(/[^。！？!?]+[。！？!?]?/g) || []);
const sumShort = computed(() => sentences.value.slice(0, 2).join(""));
const sumLong = computed(() => sentences.value.length > 2);
const dailyText = computed(() => { const m = cs.profile?.dailyMinutes; return m ? `每天 ${fmtMinutes(m)}` : ""; });
const examFull = (d: string) => { const [y, m, dd] = d.split("-").map(Number); return `${y} 年 ${m} 月 ${dd} 日`; };
const kcls = (k: string) => (k === "vocab" ? "k-vocab" : KIND[k]?.cls || "");

// 月历
const months = computed(() => { if (!plan.value) return []; const out: string[] = []; let m = plan.value.startDate.slice(0, 7); const end = (exam.value || plan.value.endDate).slice(0, 7); while (m <= end && out.length < 24) { out.push(m); const d = parseDay(`${m}-01`); d.setMonth(d.getMonth() + 1); m = dayKey(d).slice(0, 7); } return out; });
const todayMonth = computed(() => resolvePlanMonth(planToday.value, months.value));
const showBackToToday = computed(() => ui.sel !== planToday.value || ui.month !== todayMonth.value);
type Cell = { d: string; out: boolean; cls: string[]; n: number; min: number; pct: number; pending?: boolean };
function cellOf(k: string): Cell {
  const td = planToday.value;
  const inPlan = !!plan.value && k >= plan.value.startDate && k <= plan.value.endDate;
  const pending = k === td && isDayStale.value;
  const ts = inPlan ? tasksOf(k) : [];
  const st = !inPlan ? "" : pending ? "" : dayStatus(ts);
  const cls = [inPlan ? "inplan" : "", st, k < td ? "past" : "", k === td ? "co-today" : "", k === exam.value ? "exam" : "", k === ui.sel ? "cal-sel" : ""].filter(Boolean);
  if (k > td && st !== "rest") { const i = cls.indexOf("todo"); if (i >= 0) cls.splice(i, 1); }
  const min = ts.reduce((a, t) => a + t.minutes, 0);
  return { d: k, out: false, cls, n: ts.length, min, pct: pending || !min ? 0 : (ts.reduce((a, t) => a + t.minutes * taskWeight(t), 0) / min) * 100, pending };
}
const cal = computed(() => {
  cs.stamp;
  const m = ui.month || planToday.value.slice(0, 7); const first = parseDay(`${m}-01`);
  const lead = (first.getDay() + 6) % 7; const cells: Cell[] = [];
  for (let i = 0; i < lead; i++) cells.push({ d: `x${i}`, out: true, cls: [], n: 0, min: 0, pct: 0 });
  for (let d = new Date(first); d.getMonth() === first.getMonth(); d.setDate(d.getDate() + 1)) cells.push(cellOf(dayKey(d)));
  return cells;
});
// 窄窗（≤1180px，日历和任务上下排）：日历默认收成「所选日期所在的一周」，可展开整月
const narrow = ref(false);
let mq: MediaQueryList | null = null;
const onMq = () => (narrow.value = !!mq?.matches);
const weekMode = computed(() => narrow.value && !ui.calOpen);
const weekStart = computed(() => addDays(ui.sel, -((parseDay(ui.sel).getDay() + 6) % 7)));
const week = computed(() => { cs.stamp; return Array.from({ length: 7 }, (_, i) => cellOf(addDays(weekStart.value, i))); });
const calFirst = computed(() => `${months.value[0] || planToday.value.slice(0, 7)}-01`);
const calLast = computed(() => { const m = months.value[months.value.length - 1] || planToday.value.slice(0, 7); const d = parseDay(`${m}-01`); d.setMonth(d.getMonth() + 1); d.setDate(0); return dayKey(d); });
const weekLabel = computed(() => { const a = weekStart.value, b = addDays(a, 6); return a.slice(0, 7) === b.slice(0, 7) ? `${mdZh(a)} – ${Number(b.slice(8))} 日` : `${mdZh(a)} – ${mdZh(b)}`; });
function stepWeek(n: number) {
  ui.sel = addDays(ui.sel, n * 7);
  ui.followToday = ui.sel === planToday.value;
  ui.month = resolvePlanMonth(ui.sel, months.value);
  ui.manualMonth = ui.month !== todayMonth.value;
}
function stepMonth(delta: number) {
  const next = months.value[mi.value + delta];
  if (!next) return;
  ui.month = next;
  ui.manualMonth = next !== todayMonth.value;
}
function pick(d: string) {
  ui.sel = d;
  ui.followToday = d === planToday.value;
  const dm = d.slice(0, 7);
  if (dm !== ui.month && months.value.includes(dm)) {
    ui.month = dm;
    ui.manualMonth = dm !== todayMonth.value;
  }
}
function goToday() {
  const cur = planToday.value;
  ui.sel = cur;
  ui.followToday = true;
  ui.month = resolvePlanMonth(cur, months.value);
  ui.manualMonth = false;
}
const mi = computed(() => months.value.indexOf(ui.month));
const monthZh = computed(() => { const [y, m] = (ui.month || planToday.value).split("-"); return `${y} 年 ${Number(m)} 月`; });
const selTasks = computed(() => { cs.stamp; return selIsStaleToday.value ? [] : tasksOf(ui.sel); });
// 所选日期的任务：头部汇总；超过 6 项且不止一个科目时按科目分组，组头可折叠（全部做完的组默认收起）
const selSum = computed(() => { cs.stamp; const ts = selTasks.value; const min = ts.reduce((a, t) => a + t.minutes, 0); return { n: ts.length, min, done: ts.filter((t) => t.status === "done").length, pct: min ? Math.round((ts.reduce((a, t) => a + t.minutes * taskWeight(t), 0) / min) * 100) : 0 }; });
const groups = computed(() => {
  cs.stamp; const ts = selTasks.value; const by = new Map<string, typeof ts>();
  for (const t of ts) {
    const k = t.kind || "review";
    let list = by.get(k);
    if (!list) { list = []; by.set(k, list); }
    list.push(t);
  }
  if (ts.length <= 6 || by.size < 2) return null;
  return [...by].map(([k, list]) => ({ k, zh: KIND[k]?.zh || "其他", cls: kcls(k), list, min: list.reduce((a, t) => a + t.minutes, 0), done: list.filter((t) => t.status === "done").length }));
});
const fold = reactive<Record<string, boolean>>({});
// 默认：做完的组收起；窄窗（上下排、列表跟着整页滚）只展开第一个没做完的组，其余只留组头
const firstOpen = computed(() => (groups.value?.find((g) => !(g.done === g.list.length && ui.sel <= planToday.value)) || null)?.k);
const folded = (g: { k: string; done: number; list: unknown[] }) => fold[g.k] ?? ((g.done === g.list.length && ui.sel <= planToday.value) || (narrow.value && g.k !== firstOpen.value));
watch(() => ui.sel, () => { for (const k of Object.keys(fold)) delete fold[k]; ui.dayAll = false; if (dayList.value) dayList.value.scrollTop = 0; });
// 宽屏时右栏和月历等高、在卡内滚动；内容超出时底部给「展开全部」，展开后整页滚、月历吸顶
const dayList = ref<HTMLElement | null>(null);
const over = ref(false);
const measure = () => { const el = dayList.value; over.value = !!el && el.scrollHeight > el.clientHeight + 2; };
let ro: ResizeObserver | null = null;
watch(dayList, (el, old) => { if (old) ro?.unobserve(old); if (el) { ro?.observe(el); measure(); } });
watch([selTasks, groups, () => ({ ...fold }), () => ui.dayAll], () => {
  if (measureRaf != null) cancelAnimationFrame(measureRaf);
  measureRaf = requestAnimationFrame(() => { measureRaf = null; if (!disposed) measure(); });
}, { deep: true });
// 每周统计（单次遍历 O(D) 按周分桶，消除 O(W×D) 嵌套过滤与线性查找）
const weeks = computed(() => {
  cs.stamp; if (!plan.value) return [];
  const td = planToday.value;
  const start = addDays(plan.value.startDate, -((parseDay(plan.value.startDate).getDay() + 6) % 7));
  const totalWeeks = Math.max(1, Math.floor(daysBetween(start, plan.value.endDate) / 7) + 1);
  const buckets = Array.from({ length: totalWeeks }, (_, idx) => {
    const w = addDays(start, idx * 7);
    const to = addDays(w, 6);
    return { i: idx + 1, from: w, to, plan: 0, doneRaw: 0, n: 0, ok: 0, cur: w <= td && td <= to, future: w > td };
  });
  for (const d of plan.value.days) {
    const idx = Math.floor(daysBetween(start, d.date) / 7);
    if (idx < 0 || idx >= buckets.length) continue;
    const b = buckets[idx];
    const ts = tasksOf(d.date);
    for (const t of ts) {
      b.plan += t.minutes;
      b.doneRaw += t.minutes * taskWeight(t);
      b.n += 1;
      if (t.status === "done") b.ok += 1;
    }
  }
  return buckets.map(({ doneRaw, ...b }) => ({ ...b, done: Math.round(doneRaw) }));
});
const h = (m: number) => fmtHours(m, "h");

function cellTitle(c: { d: string; n: number; min: number; pct: number; pending?: boolean }) {
  if (c.pending) return `${mdZh(c.d)}：待同步今日任务`;
  return c.n ? `${mdZh(c.d)}：${c.n} 项 · ${fmtMinutes(c.min)}${c.d <= planToday.value ? ` · 完成 ${pct(c.pct)}` : ""}` : `${mdZh(c.d)}：休息`;
}
async function onEdited(p: Plan) { ui.edit = false; await setPlan(p); router.replace({ query: {} }); toast("目标已保存，计划已重新生成", "ok"); }
async function regen() {
  ui.regenBusy = true; ui.regenStage = "";
  const off = coach.onPlanProgress((t) => (ui.regenStage = t));
  try { const p = await coach.generatePlan({ useAi: ui.regenAi && aiState.configured }); await setPlan(p); ui.regen = false; toast("已重新生成计划", "ok"); }
  catch (e: any) { toast(`没有生成成功：${e?.message || e}`, "error"); }
  finally { off(); ui.regenBusy = false; }
}
</script>

<template>
  <div class="coach">
    <CoachBar title="计划">
      <template v-if="plan && !ui.edit">
        <button class="btn sm primary" @click="openCoach({ adjust: true })"><Icon name="repeat" size="sm" />调整计划</button>
        <div class="pl-more">
          <button class="btn sm icon" title="更多" aria-label="更多操作" :aria-expanded="ui.menu" @click="ui.menu = !ui.menu"><Icon name="more" size="sm" /></button>
          <Transition name="pop">
            <div v-if="ui.menu" class="pop menu" role="menu">
              <button class="menu-item" role="menuitem" @click="ui.menu = false; ui.edit = true"><Icon name="target" size="sm" />修改目标</button>
              <button class="menu-item" role="menuitem" @click="ui.menu = false; ui.regen = true"><Icon name="refresh" size="sm" />重新生成计划…</button>
            </div>
          </Transition>
        </div>
      </template>
    </CoachBar>
    <div class="co-scroll">
      <SetupWizard v-if="ui.edit && cs.loaded" :initial="cs.profile" editing @done="onEdited" @cancel="ui.edit = false; router.replace({ query: {} })" />
      <EmptyState v-else-if="cs.loaded && !plan && diagAwaiting" icon="target" title="诊断结果已出，还没排计划" body="回到诊断结果，按诊断结果生成学习计划。"><RouterLink to="/today" class="btn primary">回到诊断结果</RouterLink></EmptyState>
      <EmptyState v-else-if="cs.loaded && !plan && cs.profile" icon="target" title="还没有学习计划" body="目标已经填好，回到「今天」点一下就能生成计划。"><RouterLink to="/today" class="btn primary">去生成计划</RouterLink></EmptyState>
      <EmptyState v-else-if="cs.loaded && !plan && cs.error" icon="offline" title="暂时读不到学习计划" :body="cs.error"><button class="btn primary" type="button" :disabled="ui.retrying || cs.loading" @click="retryLoad"><Icon name="refresh" size="sm" />{{ ui.retrying || cs.loading ? "正在重试…" : "重试" }}</button></EmptyState>
      <EmptyState v-else-if="cs.loaded && !plan" icon="target" title="先告诉我你的目标，1 分钟。" body="目标分、考试日期和每天能学多久。填好后按你的时间排好每天的任务。"><RouterLink :to="goalLink" class="btn primary">设定目标</RouterLink></EmptyState>
      <div v-else-if="plan" class="co-inner">
        <div v-if="effectiveRefreshErr" class="banner warn" role="alert"><Icon name="info" size="sm" /><span class="grow">{{ effectiveRefreshErr }}</span><button class="btn sm" type="button" :disabled="ui.refreshing" @click="onRefreshPlan"><Icon name="refresh" size="sm" />{{ ui.refreshing ? "正在重试…" : "重试" }}</button></div>
        <div v-if="calendarNotice && !effectiveRefreshErr" class="banner" role="status"><Icon name="info" size="sm" /><span class="grow">{{ calendarNotice }}</span></div>
        <div class="pl-tiles three">
          <div class="card pl-tile"><span class="label">{{ cs.profile?.examDate ? "距考试" : "距计划结束" }}</span><b class="num">{{ daysLeft != null ? `${Math.max(0, daysLeft)} 天` : "—" }}</b><span class="muted">{{ exam ? `${examFull(exam)} ${weekdayZh(exam)}${cs.profile?.examDate ? "考试" : "计划结束"}` : "" }}{{ dailyText ? ` · ${dailyText}` : "" }}</span></div>
          <div class="card pl-tile"><span class="label">目标</span><b class="num">{{ fmtBand(cs.profile?.targetBand.overall) }}</b><span class="muted">{{ cs.profile?.currentBand?.overall != null ? `现在约 ${fmtBand(cs.profile.currentBand.overall)}` : "当前水平按做题记录估计" }}</span></div>
          <div class="card pl-tile"><span class="label">总进度</span><b class="num">{{ overall.pct }}%</b><div class="bar"><i :style="{ width: overall.pct + '%' }" /></div><span class="muted">{{ overall.done }}/{{ overall.n }} 项任务</span></div>
        </div>

        <section class="card pl-summary">
          <span class="coach-av"><Icon name="chat" /></span>
          <div class="grow">
            <div class="row gap-2" style="margin-bottom: 6px"><span class="label" style="margin: 0">策略</span><span class="tag" :class="plan.strategy.source === 'ai' ? 'primary' : ''">{{ plan.strategy.source === "ai" ? "由 AI 教练制定" : plan.strategy.source === "rule" ? "按标准方案制定" : "已生成" }}</span><span class="muted" style="font-size: var(--fs-11)">{{ mdZh(dayKey(new Date(plan.createdAt))) }}生成 · <button type="button" class="link" @click="ui.regen = true">重新生成</button></span></div>
            <p class="selectable">{{ ui.sumOpen || !sumLong ? plan.strategy.summaryZh : sumShort }}</p>
            <button v-if="sumLong" class="pl-sum-more" @click="ui.sumOpen = !ui.sumOpen">{{ ui.sumOpen ? "收起" : "展开全文" }}</button>
            <p v-if="plan.strategy.source === 'rule' && !aiState.configured" class="co-note" style="margin-top: 8px"><button type="button" class="link" @click="openAccessCode">登录后启用 AI 教练</button>，可以按你的薄弱项重新制定策略。</p>
          </div>
        </section>

        <section class="card pl-sec">
          <div class="card-head"><h3>阶段</h3><span class="meta">{{ phases.length }} 个阶段，越往后越接近考试节奏</span></div>
          <div class="timeline">
            <div class="tl-track">
              <div v-for="p in phases" :key="p.id" class="tl-seg" :class="{ past: p.past, cur: p.cur }" :style="{ flex: p.w, '--i': p.i }" :title="`${p.name} ${p.from} – ${p.to}`">{{ p.name.replace("阶段", "") }}</div>
              <span v-if="planToday >= plan.startDate && planToday <= plan.endDate" class="tl-now" :style="{ left: pos(planToday) + '%' }" />
            </div>
            <div class="tl-ms"><i v-for="m in plan.strategy.milestones" :key="m.date + m.titleZh" :class="{ passed: m.date < planToday }" :style="{ left: pos(m.date) + '%' }" :title="`${mdZh(m.date)} ${m.titleZh}`" /></div>
          </div>
          <div class="phases">
            <div v-for="p in phases" :key="p.id" class="phase" :class="{ cur: p.cur }">
              <h4>{{ p.name }}<span v-if="p.cur" class="tag primary">进行中</span><span v-else-if="p.past" class="tag ok">已完成</span></h4>
              <div class="dates">{{ mdShort(p.from) }} – {{ mdShort(p.to) }} · {{ p.w }} 天</div>
              <p>{{ p.goalZh }}</p>
              <div class="focus-bar"><i v-for="k in FOCUS_KEYS" :key="k" :class="kcls(k)" :style="{ width: (p.focus[k] || 0) + '%' }" :title="`${FOCUS_ZH[k]} ${p.focus[k]}%`" /></div>
              <div class="focus-lg"><span v-for="k in FOCUS_KEYS" :key="k" :class="kcls(k)">{{ FOCUS_ZH[k] }} {{ p.focus[k] || 0 }}%</span></div>
            </div>
          </div>
        </section>

        <div class="pl-two pl-cal-two" :class="{ 'pl-day-all': ui.dayAll }">
          <section class="card pl-sec pl-cal-card">
            <div class="card-head"><h3>日历</h3><span class="grow" />
              <div v-if="weekMode" class="cal-nav"><button class="btn ghost sm icon" aria-label="上一周" :disabled="addDays(weekStart, -1) < calFirst" @click="stepWeek(-1)"><Icon name="chev-l" size="sm" /></button><b class="pl-cal-label">{{ weekLabel }}</b><button class="btn ghost sm icon" aria-label="下一周" :disabled="addDays(weekStart, 7) > calLast" @click="stepWeek(1)"><Icon name="chev-r" size="sm" /></button></div>
              <div v-else class="cal-nav"><button class="btn ghost sm icon" aria-label="上个月" :disabled="mi <= 0" @click="stepMonth(-1)"><Icon name="chev-l" size="sm" /></button><b class="pl-cal-label">{{ monthZh }}</b><button class="btn ghost sm icon" aria-label="下个月" :disabled="mi >= months.length - 1" @click="stepMonth(1)"><Icon name="chev-r" size="sm" /></button></div>
              <button v-if="narrow" class="btn ghost sm pl-cal-toggle" :aria-expanded="ui.calOpen" @click="ui.calOpen = !ui.calOpen; ui.month = resolvePlanMonth(ui.sel, months); ui.manualMonth = ui.month !== todayMonth">{{ ui.calOpen ? "收成一周" : "整月" }}<Icon :name="ui.calOpen ? 'chev-u' : 'chev-d'" size="xs" /></button>
            </div>
            <div class="cal">
              <div class="cal-grid" :class="{ 'pl-week': weekMode }">
                <div v-for="w in [1, 2, 3, 4, 5, 6, 0]" :key="w" class="cal-wd">{{ WEEK_ZH[w] }}</div>
                <button v-for="c in weekMode ? week : cal" :key="c.d" class="cal-d" :class="[...c.cls, { out: c.out }]" :disabled="c.out" :title="c.out ? '' : cellTitle(c)" @click="pick(c.d)">
                  <span class="num">{{ c.out ? "" : Number(c.d.slice(8)) }}</span>
                  <span v-if="c.n" class="cal-fill"><i :style="{ width: (c.d <= planToday && !c.pending ? c.pct : 0) + '%' }" /></span>
                </button>
              </div>
              <template v-if="!weekMode">
                <p class="pl-day-hint" style="margin-top: 10px">格子下方小条是当天完成度，悬停看任务数和时长；点一天在{{ narrow ? "下面" : "右边" }}看当天任务。</p>
                <div class="cal-legend"><span><i style="background: var(--c-primary)" />全部完成</span><span><i style="background: var(--c-primary-soft-2)" />完成一部分</span><span><i style="background: var(--c-wrong-soft)" />没完成</span><span><i style="background: var(--c-bg); border: 1px solid var(--c-border)" />待完成</span><span><i style="border: 1px dashed var(--c-border-strong)" />休息</span></div>
              </template>
            </div>
          </section>
          <section class="card pl-sec day-panel">
            <div class="card-head pl-day-head">
              <div class="grow">
                <h3>{{ ui.sel === planToday ? (isPlanOffset ? `${mdZh(ui.sel)}（当前计划日）` : "今天") : mdZh(ui.sel) }}</h3>
                <span class="meta">{{ ui.sel === planToday && !isPlanOffset ? `${mdZh(ui.sel)} ` : "" }}{{ weekdayZh(ui.sel) }}<template v-if="selIsStaleToday"> · {{ ui.refreshing ? (planToday !== localToday ? `正在同步 ${mdZh(planToday)} 计划任务…` : "正在同步今日任务…") : (planToday !== localToday ? `待同步 ${mdZh(planToday)} 计划任务` : "待同步今日任务") }}</template><template v-else-if="selSum.n"> · {{ selSum.n }} 项 · {{ fmtMinutes(selSum.min) }}</template></span>
              </div>
              <button v-if="showBackToToday" type="button" class="btn ghost sm pl-today-btn" @click="goToday">{{ isPlanOffset ? "回到当前计划日" : "回到今天" }}</button>
              <div v-if="!selIsStaleToday && selSum.n && ui.sel <= planToday" class="pl-day-prog" :title="`按时长算完成 ${selSum.pct}%`"><span class="num">{{ selSum.done }}/{{ selSum.n }}</span><div class="bar" :class="{ ok: selSum.done === selSum.n }"><i :style="{ width: selSum.pct + '%' }" /></div></div>
            </div>
            <p v-if="!selIsStaleToday && selSum.n && ui.sel > planToday" class="co-note pl-day-note">还没到这一天；想提前做可以去对应页面，做完会自动算进去。</p>
            <div ref="dayList" class="pl-day-list">
              <div v-if="selIsStaleToday" class="tasks-empty">
                <h4>{{ ui.refreshing ? `正在同步 ${mdZh(planToday)} 的今日任务…` : `尚未同步 ${mdZh(planToday)} 的今日任务` }}</h4>
                <p>联网后会自动刷新到最新一天的练习；此前已完成的作答记录已保留，不会丢失。</p>
                <div class="row gap-2" style="justify-content: center; margin-top: 14px">
                  <button class="btn sm primary" type="button" :disabled="ui.refreshing" @click="onRefreshPlan"><Icon name="refresh" size="sm" />{{ ui.refreshing ? "正在同步…" : "重试同步" }}</button>
                </div>
              </div>
              <template v-else-if="groups">
                <template v-for="g in groups" :key="g.k">
                  <button class="pl-grp" :class="g.cls" :aria-expanded="!folded(g)" @click="fold[g.k] = !folded(g)">
                    <Icon :name="folded(g) ? 'chev-r' : 'chev-d'" size="xs" /><b>{{ g.zh }}</b><span>{{ g.list.length }} 项 · {{ fmtMinutes(g.min) }}<template v-if="ui.sel <= planToday"> · 完成 {{ g.done }}/{{ g.list.length }}</template></span>
                  </button>
                  <template v-if="!folded(g)"><TaskRow v-for="x in g.list" :key="`${ui.sel}:${x.id}`" :task="x" :readonly="ui.sel > planToday" :day="ui.sel" back="plan" /></template>
                </template>
              </template>
              <template v-else><TaskRow v-for="x in selTasks" :key="`${ui.sel}:${x.id}`" :task="x" :readonly="ui.sel > planToday" :day="ui.sel" back="plan" /></template>
              <p v-if="!selIsStaleToday && !selTasks.length" class="muted" style="padding: 10px 20px 14px">{{ plan && (ui.sel < plan.startDate || ui.sel > plan.endDate) ? "不在计划范围内" : "休息日" }}</p>
            </div>
            <button v-if="!narrow && (over || ui.dayAll)" class="pl-day-more" @click="ui.dayAll = !ui.dayAll">{{ ui.dayAll ? "收起，回到和日历等高" : `展开全部 ${selSum.n} 项` }}<Icon :name="ui.dayAll ? 'chev-u' : 'chev-d'" size="xs" /></button>
          </section>
        </div>

        <div class="pl-two">
          <section class="card pl-sec">
            <div class="card-head"><h3>每周统计</h3></div>
            <table class="wk-table">
              <thead><tr><th>周</th><th>日期</th><th>完成</th><th class="r">学习时长</th></tr></thead>
              <tbody>
                <tr v-for="w in weeks" :key="w.i" :class="{ cur: w.cur }"><td>第 {{ w.i }} 周<span v-if="w.cur" class="tag primary" style="margin-left: 6px">本周</span></td><td class="muted">{{ mdShort(w.from) }}–{{ mdShort(w.to) }}</td>
                  <td><div class="row gap-2"><div class="bar" :class="{ ok: w.n && w.ok === w.n }"><i :style="{ width: (w.n ? (w.ok / w.n) * 100 : 0) + '%' }" /></div><span class="num muted">{{ w.future ? `${w.n} 项` : `${w.ok}/${w.n}` }}</span></div></td>
                  <td class="r num">{{ w.future ? h(w.plan) : `${h(w.done)} / ${h(w.plan)}` }}</td></tr>
              </tbody>
            </table>
          </section>
          <section class="card pl-sec">
            <div class="card-head"><h3>里程碑</h3></div>
            <div class="ms-list">
              <div v-for="m in plan.strategy.milestones" :key="m.date + m.titleZh" class="ms" :class="{ passed: m.date < planToday }"><span class="d">{{ mdShort(m.date) }}</span><i class="pin" /><span class="t grow">{{ m.titleZh }}</span><span class="muted num" style="font-size: var(--fs-12)">{{ m.date < planToday ? "已过" : m.date === planToday ? (isPlanOffset ? "当前计划日" : "今天") : `还有 ${daysBetween(planToday, m.date)} 天` }}</span></div>
            </div>
          </section>
        </div>

        <ScoreTrend :start="plan.startDate" :today="planToday" :end="exam" :target="cs.profile?.targetBand.overall ?? null" :exam-label="cs.profile?.examDate ? '考试' : '计划结束'" />
      </div>
    </div>

    <Modal v-if="ui.regen" title="重新生成计划？" subtitle="按现在的目标从今天起重新排。已完成的练习记录不受影响。" :width="480" @close="!ui.regenBusy && (ui.regen = false)">
      <div class="opt-cards" style="margin-bottom: 6px">
        <button class="opt-card" :class="{ on: ui.regenAi && aiState.configured, disabled: !aiState.configured }" @click="aiState.configured ? (ui.regenAi = true) : openAccessCode()"><b><Icon name="spark" size="sm" />AI 教练制定</b><span>{{ aiState.configured ? "按目标、近期正确率和薄弱项定策略" : "登录后启用 AI 教练" }}</span></button>
        <button class="opt-card" :class="{ on: !ui.regenAi || !aiState.configured }" @click="ui.regenAi = false"><b><Icon name="list" size="sm" />标准方案</b><span>离线可用，按固定比例分配</span></button>
      </div>
      <p v-if="ui.regenBusy" class="row gap-2 muted" style="margin-top: 10px"><span class="typing"><i /><i /><i /></span>{{ ui.regenStage || "正在生成…" }}</p>
      <template #footer><button class="btn" :disabled="ui.regenBusy" @click="ui.regen = false">取消</button><button class="btn primary" :disabled="ui.regenBusy" @click="regen">{{ ui.regenBusy ? "生成中…" : "重新生成" }}</button></template>
    </Modal>
  </div>
</template>

<style scoped>
.pl-today-btn { flex: none; white-space: nowrap; }
button.link { border: 0; background: transparent; padding: 0; color: var(--c-primary-text); font: inherit; cursor: pointer; display: inline; }
button.link:hover { text-decoration: underline; text-underline-offset: 3px; }
</style>
