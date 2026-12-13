// 学习计划 → 单词每日量：只读 coach.today() 里当天的单词任务，写进 store.planQuota（不改 lib/coach）
import { cs, dayKey, loadCoach, refreshToday } from "../coach";
import { planQuota, vs } from "./store";

export async function syncPlanQuota() {
  try {
    await loadCoach();
    if (cs.plan && cs.today && cs.today.date !== dayKey()) await refreshToday();
  } catch { /* 读不到计划就按单词自己的设置 */ }
  const t = cs.plan ? cs.today?.tasks?.find((x) => x.kind === "vocab") : undefined;
  const n = Number(t?.target?.newWords), r = Number(t?.target?.reviewWords);
  // 有计划：当天有单词任务就用它的定额；当天没排单词，新词为 0（到期复习照常）
  planQuota.active = !!(cs.plan && cs.today);
  planQuota.newPerDay = t && Number.isFinite(n) ? Math.max(0, n) : 0;
  planQuota.reviewCap = Number.isFinite(r) && r > 0 ? r : vs.settings.reviewCap;
  // 连续打卡：有计划时用计划的口径（今天页同一个数），没有计划时由页面用单词自己的打卡
  planQuota.streak = cs.plan && cs.today ? cs.today.streak : null;
  planQuota.date = cs.today?.date || "";
}
