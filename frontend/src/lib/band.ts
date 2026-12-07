// AI 估分的显示：估分 + 大致范围，不显示得过分精确（briefs：写作改卷 12-07）
// 范围优先用后端新增的范围字段（bandRange / overallRange / range），其次用 confidence.{lower,upper}；都没有时只显示估分。
import type { Grade } from "./ai";

export const fmtBand = (x?: number | null) => (x == null || Number.isNaN(Number(x)) ? "—" : Number(x).toFixed(1));
const fmtEnd = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(1));
const floorHalf = (x: number) => Math.floor(x * 2) / 2, ceilHalf = (x: number) => Math.ceil(x * 2) / 2;

export function gradeRange(g?: (Grade & Record<string, any>) | null): { low: number; high: number } | null {
  if (!g) return null;
  const r = g.estimatedBandRange || g.bandRange || g.overallRange || g.range || null;
  let lo = NaN, hi = NaN;
  if (Array.isArray(r)) { lo = Number(r[0]); hi = Number(r[1]); }
  else if (r) { lo = Number(r.low ?? r.lower); hi = Number(r.high ?? r.upper); }
  if (!(Number.isFinite(lo) && Number.isFinite(hi)) && g.confidence && g.confidence.method !== "unavailable" && g.confidence.lower != null && g.confidence.upper != null) { lo = Number(g.confidence.lower); hi = Number(g.confidence.upper); }
  return Number.isFinite(lo) && Number.isFinite(hi) ? norm(lo, hi, g) : null;
}
function norm(lo: number, hi: number, g: Grade) {
  let low = Math.max(0, floorHalf(Math.min(lo, hi))), high = Math.min(9, ceilHalf(Math.max(lo, hi)));
  if (g.overallBand != null) {
    const b = Number(g.overallBand);
    low = Math.min(low, b); high = Math.max(high, b);
    // 显示上不超过估分 ±1（如 7.5 → 至多 6.5–8.5）；后端给得更宽时在这里截断
    low = Math.max(low, Math.max(0, b - 1)); high = Math.min(high, Math.min(9, b + 1));
  }
  return high > low ? { low, high } : null;
}
export function rangeText(g?: Grade | null) { const r = gradeRange(g as any); return r ? `大致 ${fmtEnd(r.low)}–${fmtEnd(r.high)}` : ""; }
/** 「估分 6.5 · 大致 6–7」；没有范围只显示估分 */
export function bandLine(g?: Grade | null) { if (!g) return ""; const r = rangeText(g); return `估分 ${fmtBand(g.overallBand)}${r ? ` · ${r}` : ""}`; }
export const BAND_NOTE = "AI 估分仅供参考，与考官评分可能相差半分到一分";
/** 分项：只说“约 x”，不给小数以外的精度暗示 */
export const critText = (v?: number | null) => (v == null ? "—" : `约 ${fmtBand(v)}`);
