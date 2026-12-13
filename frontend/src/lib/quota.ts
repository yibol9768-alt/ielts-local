// 每日 AI 额度的显示工具（LOGIN-UI-SPEC §4 S7、S8）。纯函数，便于单测。
// 规则：数字只在服务端算；剩余时长一律用服务端 resetAt 计算，不用本地 0 点推算；不显示 UTC/ISO。

export type FeatureKey = "writing" | "chat" | "speaking" | "photo";
export const FEATURES: { key: FeatureKey; short: string; unit: string; tip: (limit: number) => string }[] = [
  { key: "writing", short: "写作", unit: "篇", tip: (n) => `写作 AI 批改：每天 ${n} 篇` },
  { key: "chat", short: "对话", unit: "条", tip: (n) => `AI 对话：每天 ${n} 条` },
  { key: "speaking", short: "口语", unit: "次", tip: (n) => `口语转写点评：每天 ${n} 次（一次转写含一次点评）` },
  { key: "photo", short: "看图", unit: "次", tip: (n) => `拍照识题：每天 ${n} 次` }
];
export const DEFAULT_LIMITS: Record<FeatureKey, number> = { writing: 5, chat: 50, speaking: 20, photo: 10 };

/** 剩余时长：「6 小时 12 分」；不足 1 小时返回 null（调用方用「不到 1 小时」）；异常值（负数、>24h、非法日期）按 0 / 24h 截断 */
export function remainParts(resetAt: string | number | null | undefined, now = Date.now()): { h: number; m: number; underHour: boolean } {
  const t = typeof resetAt === "number" ? resetAt : Date.parse(String(resetAt || ""));
  let sec = Number.isFinite(t) ? Math.round((t - now) / 1000) : 0;
  sec = Math.min(Math.max(sec, 0), 24 * 3600);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  return { h, m, underHour: sec < 3600 };
}
/** 「6 小时 12 分」「不到 1 小时」 */
export function remainText(resetAt: string | number | null | undefined, now = Date.now()): string {
  const r = remainParts(resetAt, now);
  if (r.underHour) return "不到 1 小时";
  return r.m ? `${r.h} 小时 ${r.m} 分` : `${r.h} 小时`;
}
/** 不限额项：服务端给 unlimited:true（limit / remaining 为 null）；两个数值都是 null 也按不限处理，避免显示 0/0 */
export function isUnlimited(x: TrainerQuotaFeature | null | undefined): boolean {
  if (!x) return false;
  return x.unlimited === true || (x.limit == null && x.remaining == null && x.unlimited !== false);
}
/** 四项都不限 */
export const allUnlimited = (q: TrainerQuota | null | undefined) => !!q && FEATURES.every((f) => isUnlimited(q.features?.[f.key]));
/** S7-08 / S7-09 / S7-10（也用于 S4-08 / S4-09） */
export function resetLine(q: TrainerQuota | null | undefined, now = Date.now()): string {
  if (!q) return "";
  if (allUnlimited(q)) return "今日 AI 次数不限";
  // 只有所有项都有限额且都用完才算「已用完」；任一项不限就不算
  const allOut = FEATURES.every((f) => { const x = q.features?.[f.key]; return !x || (!isUnlimited(x) && Number(x.remaining) <= 0); });
  if (allOut) return `今天的额度已用完，北京时间 0 点重置（还有 ${remainText(q.resetAt, now)}）。`;
  const r = remainParts(q.resetAt, now);
  return r.underHour ? "北京时间每天 0 点重置 · 不到 1 小时后重置" : `北京时间每天 0 点重置 · 今天还剩 ${remainText(q.resetAt, now)}`;
}
export interface Chip { key: FeatureKey; short: string; text: string; remaining: number | null; limit: number | null; empty: boolean; unlimited: boolean; title: string }
const UNLIMITED_TIP: Record<FeatureKey, string> = { writing: "写作 AI 批改", chat: "AI 对话", speaking: "口语转写点评", photo: "拍照识题" };
/** 四格小条：「写作 3/5」（剩余/上限）；剩余 0 标 empty（warn 色）；不限额项显示「不限」，不告警 */
export function quotaChips(q: TrainerQuota | null | undefined): Chip[] {
  return FEATURES.map((f) => {
    const x = q?.features?.[f.key];
    if (isUnlimited(x)) {
      const used = Number(x!.used);
      const title = `${UNLIMITED_TIP[f.key]}：不限次数` + (Number.isFinite(used) && used > 0 ? ` · 今天已用 ${used} ${f.unit}` : "");
      return { key: f.key, short: f.short, text: "不限", remaining: null, limit: null, empty: false, unlimited: true, title };
    }
    const limit = x ? Number(x.limit) || 0 : DEFAULT_LIMITS[f.key];
    const remaining = x ? Math.max(0, Number(x.remaining ?? limit - (x.used || 0)) || 0) : limit;
    const fc = f.key === "speaking" ? Number(x?.feedbackCredits || 0) : 0;
    return { key: f.key, short: f.short, text: `${remaining}/${limit}`, remaining, limit, empty: remaining <= 0, unlimited: false, title: f.tip(limit) + (fc > 0 ? ` · 含 ${fc} 次免费点评` : "") };
  });
}
/**
 * 管理员四项都有限额且上限相同（如都是 1000）：返回这个上限，额度卡合并写「每项每日 1000 次」；
 * 非管理员、任一项不限或缺项、上限不同：返回 null（按项显示）
 */
export function uniformLimit(q: TrainerQuota | null | undefined, role?: string | null): number | null {
  if (role !== "admin" || !q) return null;
  let n: number | null = null;
  for (const f of FEATURES) {
    const x = q.features?.[f.key];
    if (!x || isUnlimited(x)) return null;
    const lim = Number(x.limit);
    if (!Number.isFinite(lim) || lim <= 0 || (n != null && lim !== n)) return null;
    n = lim;
  }
  return n;
}
/** 合并显示的摘要：「每项每日 1000 次」；不满足条件返回 "" */
export function mergedQuotaText(q: TrainerQuota | null | undefined, role?: string | null): string {
  const n = uniformLimit(q, role);
  return n == null ? "" : `每项每日 ${n} 次`;
}
/** 合并显示时每格只写剩余数（「写作 994」），上限在摘要里说一次 */
export function mergedChips(q: TrainerQuota | null | undefined, role?: string | null): Chip[] | null {
  if (uniformLimit(q, role) == null) return null;
  return quotaChips(q).map((c) => ({ ...c, text: String(c.remaining), title: `${c.title} · 今天还剩 ${c.remaining}` }));
}
/** S7 全局登录弹窗底部一行 */
export const LOGIN_QUOTA_LINE = "登录后可用：写作 5 篇 · 对话 50 条 · 口语 20 次 · 看图 10 次，北京时间 0 点重置。";
export const boosted = (q: TrainerQuota | null | undefined) => Number(q?.boost || 1) > 1;

/** S8：额度用完的长句。used/limit 取自 429 响应，单位按 feature；无法识别 feature 时用通用句 */
export function exhaustedText(e: { feature?: string; used?: number; limit?: number; resetAt?: string; retryAfterSeconds?: number } | null | undefined, now = Date.now()): string {
  const reset = e?.resetAt || (e?.retryAfterSeconds ? now + e.retryAfterSeconds * 1000 : null);
  const left = remainText(reset, now);
  const f = FEATURES.find((x) => x.key === e?.feature);
  if (!f) return `今天的 AI 次数用完了。北京时间 0 点重置，还有 ${left}。`;
  const lim = Number(e?.limit) || DEFAULT_LIMITS[f.key];
  const used = Number(e?.used ?? lim);
  const n = `（${used}/${lim} ${f.unit}）`;
  switch (f.key) {
    case "writing": return `今天的写作 AI 批改用完了${n}。北京时间 0 点重置，还有 ${left}。作文已经存在本机，明天再改；离线练习不受影响。`;
    case "chat": return `今天的 AI 对话用完了${n}。北京时间 0 点重置，还有 ${left}。今天可以先做题、背单词。`;
    case "speaking": return `今天的口语转写点评用完了${n}。北京时间 0 点重置，还有 ${left}。录音和文字作答照常保存，明天再转写评分。`;
    default: return `今天的拍照识题用完了${n}。北京时间 0 点重置，还有 ${left}。可以先手写或手动输入作文。`;
  }
}
/** 收到 AI_QUOTA_EXCEEDED 后把该 feature 的剩余置 0（服务端没扣，不再本地递减）；返回新对象 */
export function quotaAfterExceeded(q: TrainerQuota | null | undefined, e: { feature?: string; limit?: number; used?: number; resetAt?: string }): TrainerQuota | null {
  if (!q || !e?.feature || !FEATURES.some((f) => f.key === e.feature)) return q || null;
  const k = e.feature as FeatureKey;
  const old = q.features?.[k];
  const limit = Number(e.limit ?? old?.limit ?? DEFAULT_LIMITS[k]);
  return { ...q, resetAt: e.resetAt || q.resetAt, features: { ...q.features, [k]: { ...(old || {}), limit, used: Number(e.used ?? limit), remaining: 0, unlimited: false } } };
}

/** 过渡期剩余天数（服务端给了 legacy.until 才有）；过期或没给返回 null */
export function daysLeft(until: string | null | undefined, now = Date.now()): number | null {
  const t = Date.parse(String(until || ""));
  if (!Number.isFinite(t) || t <= now) return null;
  return Math.ceil((t - now) / 86400000);
}
