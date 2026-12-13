// 计划页（CoachPlan.vue）专属跨日、选日跟随与按日任务匹配纯辅助。
// 保持与 /today 同一本地日历口径，不修改共享 coach 状态层与时区协议。
import type { Plan, Task, Today } from "./types";

export interface PlanSelectionState {
  sel: string;
  month: string;
  followToday: boolean;
  manualMonth: boolean;
}

export type PlanSyncReason = "mount" | "focus" | "visible" | "pageshow" | "online" | "tick" | "midnight" | "manual";

/** 将目标日期所属月份夹在计划可见月份区间内（计划未加载或跨月边界时保留原月份） */
export function resolvePlanMonth(day: string, months: string[]): string {
  const target = day.slice(0, 7);
  if (!months.length || months.includes(target)) return target;
  if (target < months[0]) return months[0];
  if (target > months[months.length - 1]) return months[months.length - 1];
  return target;
}

/**
 * 本地日历跨日后的计划页选日/月份推进规则：
 * - 默认跟随今天（followToday=true）：所选日同步推进到新一天；若用户未手动翻月，月历也同步跨月/跨年。
 * - 用户明确查看历史或未来日期（followToday=false）：绝不擅自抢回今天，保留原选日与原月历位置。
 */
export function applyPlanRolloverSelection(
  state: PlanSelectionState,
  prevDay: string,
  nextDay: string,
  months: string[]
): PlanSelectionState {
  if (!prevDay || !nextDay || prevDay === nextDay) return { ...state };
  if (!state.followToday) return { ...state };
  const nextTodayMonth = resolvePlanMonth(nextDay, months);
  const nextMonth = state.manualMonth ? state.month : nextTodayMonth;
  return {
    sel: nextDay,
    month: nextMonth,
    followToday: true,
    manualMonth: nextMonth !== nextTodayMonth
  };
}

/**
 * 严格按日期匹配任务列表：
 * 仅当 cs.today.date === day 时使用实时 cs.today.tasks，绝不把昨天（或不同日期）的 cs.today.tasks 误配给今天。
 */
export function resolvePlanTasksForDay(day: string, today: Today | null, plan: Plan | null): Task[] {
  if (today && today.date === day) return today.tasks;
  return plan?.days.find((x) => x.date === day)?.tasks || [];
}

/** 计算距下一次本地午夜（+300ms 缓冲）的延迟毫秒数（上限 26h 以兼容秋令时 25h 日） */
export function msUntilNextMidnight(now = new Date()): number {
  const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 300);
  return Math.max(500, Math.min(93_600_500, nextMidnight.getTime() - now.getTime()));
}

/** 判断某次生命周期触发是否需要发起同步请求 */
export function shouldSyncPlanOnLifecycle(
  reason: PlanSyncReason,
  opts: { hasPlan: boolean; hasError: boolean; dayChanged: boolean; rolloverPending: boolean }
): boolean {
  if (!opts.hasPlan) {
    return opts.dayChanged || opts.hasError || reason === "mount" || reason === "manual";
  }
  if (reason === "tick" || reason === "midnight") return opts.dayChanged || opts.rolloverPending;
  if (reason === "online") return opts.dayChanged || opts.rolloverPending || opts.hasError;
  return true;
}
