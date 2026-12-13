// 教练计划日与设备本地日历协调纯辅助：
// - 实际计划日由教练服务的 localDate(clock()) 决定（返回在 today.date，WebAPI 可选附带 calendar 元数据）
// - 严格区分：真实跨时区新鲜响应 vs 断网旧数据 / 陈旧缓存快照（calendar.nextDayAt <= now）vs 交错迟到响应
// - 同区与原生桌面行为不变；不修改全局 TZ、不强行绑定某一时区、不信任过期缓存。
import { addDays, dayKey, daysBetween, mdZh, weekdayZh } from "./dates";
import type { Today, TodayCalendar } from "./types";

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAY_LEN_MS = 26 * 3_600_000; // 覆盖秋令时 25h 日并留 1h 冗余
const MIN_TIMER_MS = 500;
const MAX_TIMER_MS = 93_600_500; // 26h + 500ms

export function isIsoDay(v: unknown): v is string {
  return typeof v === "string" && ISO_DAY_RE.test(v);
}

/** 校验服务端可选 calendar 元数据是否合法且与 today.date 一致 */
export function validTodayCalendar(today: Pick<Today, "date" | "calendar"> | null | undefined): TodayCalendar | null {
  const cal = today?.calendar;
  if (!cal || !isIsoDay(cal.date) || !isIsoDay(today?.date) || cal.date !== today.date) return null;
  const nextMs = cal.nextDayAt ? Date.parse(cal.nextDayAt) : NaN;
  const nowMs = cal.now ? Date.parse(cal.now) : NaN;
  if (!Number.isFinite(nextMs)) return null;
  if (Number.isFinite(nowMs) && (nextMs <= nowMs || nextMs - nowMs > MAX_DAY_LEN_MS)) return null;
  return cal;
}

/** 带 calendar 元数据的 today 响应在当前绝对时刻 now 是否已过服务端次日午夜（过期/陈旧快照） */
export function isTodayCalendarExpired(
  today: Pick<Today, "date" | "calendar"> | null | undefined,
  now = new Date()
): boolean {
  const cal = validTodayCalendar(today);
  if (!cal?.nextDayAt) return false;
  const nextMs = Date.parse(cal.nextDayAt);
  return Number.isFinite(nextMs) && now.getTime() >= nextMs;
}

/** 在已知服务端日历下推算绝对时刻 now 对应的计划日 YYYY-MM-DD（优先使用 IANA timeZone 精确处理夏令时） */
export function formatDayInCalendar(cal: TodayCalendar, now = new Date()): string | null {
  if (cal.timeZone) {
    try {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: cal.timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }).formatToParts(now);
      const y = parts.find((p) => p.type === "year")?.value;
      const m = parts.find((p) => p.type === "month")?.value;
      const d = parts.find((p) => p.type === "day")?.value;
      if (y && m && d) {
        const out = `${y}-${m}-${d}`;
        if (isIsoDay(out)) return out;
      }
    } catch {
      /* 浏览器不支持该 IANA 时区名时降级 */
    }
  }
  const nextMs = cal.nextDayAt ? Date.parse(cal.nextDayAt) : NaN;
  if (Number.isFinite(nextMs)) {
    if (now.getTime() < nextMs) return cal.date;
    const elapsedDays = Math.floor((now.getTime() - nextMs) / 86_400_000) + 1;
    return addDays(cal.date, Math.max(1, elapsedDays));
  }
  if (typeof cal.utcOffsetMinutes === "number" && Number.isFinite(cal.utcOffsetMinutes)) {
    const shifted = new Date(now.getTime() + cal.utcOffsetMinutes * 60_000);
    return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
  }
  return null;
}

/**
 * 估算当前时刻应处于的目标计划日：
 * - 带有效 calendar：未过 nextDayAt 返回 cal.date；已过 nextDayAt 推算服务端进入的新计划日（至少 cal.date + 1）。
 * - 无 calendar（桌面本地或旧 WebAPI 兼容）：若在当前 localToday 已成功确认且无错误（±2 天内），保留 today.date；否则按 localToday。
 */
export function expectedPlanDayAt(
  today: Pick<Today, "date" | "calendar"> | null | undefined,
  now = new Date(),
  opts?: { syncedLocalDay?: string; hasSyncError?: boolean }
): string {
  const localToday = dayKey(now);
  if (!today || !isIsoDay(today.date)) return localToday;
  const cal = validTodayCalendar(today);
  if (cal) {
    if (!isTodayCalendarExpired(today, now)) return cal.date;
    const projected = formatDayInCalendar(cal, now);
    if (projected && projected > cal.date) return projected;
    const nextMs = cal.nextDayAt ? Date.parse(cal.nextDayAt) : NaN;
    const elapsed = Number.isFinite(nextMs) ? Math.max(1, Math.floor((now.getTime() - nextMs) / 86_400_000) + 1) : 1;
    return addDays(cal.date, elapsed);
  }
  if (today.date === localToday) return localToday;
  const diff = daysBetween(localToday, today.date);
  if (Math.abs(diff) <= 2 && opts?.syncedLocalDay === localToday && !opts?.hasSyncError) {
    return today.date;
  }
  return localToday;
}

export interface CoachCalendarState {
  /** 设备当地当前日历日期 YYYY-MM-DD */
  localToday: string;
  /** /today 与 /plan 共同使用的当前计划日 YYYY-MM-DD */
  activePlanDay: string;
  /** 当前 cs.today 是否已过期/陈旧（绝不展示旧日已完成任务） */
  isStale: boolean;
  /** 是否因 calendar.nextDayAt 已过期而判定陈旧（即使收到 200 旧缓存） */
  calendarExpired: boolean;
  /** 当前真实计划日与设备当地日不同（且非陈旧态） */
  isOffset: boolean;
  /** activePlanDay 相对 localToday 的天数差（-1 落后本机 1 天，+1 领先本机 1 天，0 同日） */
  offsetDays: number;
  /** 是否带有有效服务端 calendar 元数据 */
  hasCalendar: boolean;
  /** 是否已到期需要拉取最新计划日 */
  rolloverDue: boolean;
}

export function resolveCoachCalendar(
  today: Pick<Today, "date" | "calendar"> | null | undefined,
  now = new Date(),
  opts: {
    syncedLocalDay?: string;
    rolloverPending?: boolean;
    hasSyncError?: boolean;
  } = {}
): CoachCalendarState {
  const localToday = dayKey(now);
  if (!today || !isIsoDay(today.date)) {
    return {
      localToday,
      activePlanDay: localToday,
      isStale: false,
      calendarExpired: false,
      isOffset: false,
      offsetDays: 0,
      hasCalendar: false,
      rolloverDue: false
    };
  }

  const cal = validTodayCalendar(today);
  if (cal) {
    const calendarExpired = isTodayCalendarExpired(today, now);
    const activePlanDay = expectedPlanDayAt(today, now, opts);
    // 带 calendar 时：只要 nextDayAt 已过即判定陈旧，绝不信任陈旧缓存；未过 nextDayAt 则真实有效
    const isStale = calendarExpired;
    const offsetDays = daysBetween(localToday, activePlanDay);
    const isOffset = !isStale && activePlanDay !== localToday;
    return {
      localToday,
      activePlanDay,
      isStale,
      calendarExpired,
      isOffset,
      offsetDays,
      hasCalendar: true,
      rolloverDue: calendarExpired
    };
  }

  // 无 calendar（桌面本地或旧版 WebAPI 兼容路径）
  const diff = daysBetween(localToday, today.date);
  const confirmedLegacyOffset =
    diff !== 0 &&
    Math.abs(diff) <= 2 &&
    opts.syncedLocalDay === localToday &&
    !opts.hasSyncError &&
    !opts.rolloverPending;

  if (confirmedLegacyOffset) {
    return {
      localToday,
      activePlanDay: today.date,
      isStale: false,
      calendarExpired: false,
      isOffset: true,
      offsetDays: diff,
      hasCalendar: false,
      rolloverDue: false
    };
  }

  const behindLocal = today.date < localToday;
  const rolloverDue = behindLocal || (today.date > localToday && Boolean(opts.syncedLocalDay && opts.syncedLocalDay < localToday));
  const isStale = behindLocal && Boolean(
    opts.rolloverPending || opts.hasSyncError || (opts.syncedLocalDay && opts.syncedLocalDay < localToday)
  );
  const activePlanDay = isStale
    ? localToday
    : (today.date > localToday && Math.abs(diff) <= 2 ? today.date : localToday);
  const offsetDays = daysBetween(localToday, activePlanDay);
  return {
    localToday,
    activePlanDay,
    isStale,
    calendarExpired: false,
    isOffset: !isStale && activePlanDay !== localToday,
    offsetDays,
    hasCalendar: false,
    rolloverDue
  };
}

/**
 * 防止交错/迟到的旧日或更早时刻的 today 响应覆写已切换到的新状态。
 * - 若新旧响应均含服务端 calendar.now，拦截更早服务端时刻的回退；
 * - 若新响应日期早于当前日期，拦截已过期响应、当前仍有效 calendar 或不晚于本机日期的回退。
 */
export function isRegressiveToday(
  next: Pick<Today, "date" | "calendar"> | null | undefined,
  current: Pick<Today, "date" | "calendar"> | null | undefined,
  now = new Date()
): boolean {
  if (!next?.date || !current?.date) return false;
  const nextCal = validTodayCalendar(next);
  const curCal = validTodayCalendar(current);
  if (nextCal?.now && curCal?.now) {
    const nextNowMs = Date.parse(nextCal.now);
    const curNowMs = Date.parse(curCal.now);
    if (Number.isFinite(nextNowMs) && Number.isFinite(curNowMs) && nextNowMs < curNowMs) {
      return true;
    }
  }
  if (next.date < current.date) {
    if (isTodayCalendarExpired(next, now)) return true;
    if (curCal && !isTodayCalendarExpired(current, now)) return true;
    if (current.date <= dayKey(now)) return true;
  }
  return false;
}

/**
 * 计算距下一次日界（本机午夜 vs 服务端计划日午夜的较早者，含 +300ms 缓冲）的延迟毫秒数。
 * 精确覆盖春跳 23h 与秋回 25h 夏令时日界。
 */
export function msUntilNextCalendarBoundary(now = new Date(), calendar?: TodayCalendar | null): number {
  const localNext = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 300);
  const localDelay = Math.max(MIN_TIMER_MS, Math.min(MAX_TIMER_MS, localNext.getTime() - now.getTime()));
  const nextMs = calendar?.nextDayAt ? Date.parse(calendar.nextDayAt) : NaN;
  if (Number.isFinite(nextMs)) {
    const serverDelay = nextMs - now.getTime() + 300;
    if (serverDelay > 0) {
      return Math.max(MIN_TIMER_MS, Math.min(localDelay, Math.min(MAX_TIMER_MS, serverDelay)));
    }
  }
  return localDelay;
}

/** 真实计划日与设备当地日不同时的简短说明（同日或陈旧态返回空串） */
export function planCalendarNotice(state: CoachCalendarState): string {
  if (!state.isOffset || state.isStale) return "";
  const planLabel = `${mdZh(state.activePlanDay)} ${weekdayZh(state.activePlanDay)}`;
  const localLabel = `${mdZh(state.localToday)} ${weekdayZh(state.localToday)}`;
  if (state.offsetDays < 0) {
    return `当前计划日为 ${planLabel}（本机为 ${localLabel}，因时区不同暂未进入次日），到计划次日会自动切换。`;
  }
  return `当前计划日为 ${planLabel}（本机为 ${localLabel}，因时区不同已进入次日），今天与计划页均按此日期显示。`;
}

/** 跨日断网或收到陈旧快照时的明确告警文案 */
export function staleCalendarMessage(state: CoachCalendarState, reason?: string): string {
  const target = mdZh(state.activePlanDay);
  const label = state.activePlanDay !== state.localToday ? `计划日 ${target}` : target;
  if (reason) {
    return `已进入 ${label}，但暂时无法同步当日任务（${reason}），联网后会自动刷新。`;
  }
  return `当前收到的计划日期已过期，正在等待同步 ${label} 的最新任务；可点击重试。`;
}
