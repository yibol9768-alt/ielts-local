/** 专辑名：主进程已给成品名（如“听力 · 全年高频”）时原样显示；只有旧格式（没有“·”）才中性化：去掉来源前缀、写成“阅读 · 12 月高频” */
export function albumName(raw?: string | null): string {
  const t = String(raw || "").trim();
  if (/[·・]/.test(t)) return t;
  let s = t.replace(/^[A-Z]家/, "");
  s = s.replace(/（[A-Z]家[^）]*）/g, "").replace(/\([A-Z]家[^)]*\)/g, "");
  const m = /^(阅读|听力|写作)\s*(.+)$/.exec(s);
  if (m) s = `${m[1]} · ${m[2]}`;
  return s.replace(/(\d)([一-龥])/g, "$1 $2").replace(/([一-龥])(\d)/g, "$1 $2").replace(/\s+/g, " ").trim();
}
export function channelZh(c?: string | null) { return c === "listening" ? "听力" : c === "writing" ? "写作" : "阅读"; }
export function bytes(n?: number | null): string {
  if (!n && n !== 0) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;
  return `${(n / 1073741824).toFixed(2)} GB`;
}
/** 百分比（输入已是 0–100）：最多一位小数，去掉多余的 .0 */
export function pct(v?: number | null, digits = 0): string { return v == null || !Number.isFinite(Number(v)) ? "—" : `${fmtNum(Number(v), Math.min(1, Math.max(0, digits)))}%`; }

// ---- 数字与时长：界面上的数字一律经这里，避免 56.400000000000006 这类浮点尾数 ----
const ok = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
/** 一般数字：四舍五入到最多 digits 位小数，去掉末尾的 0（3、3.5，不会是 3.50 或 3.4999999） */
export function fmtNum(n?: number | null, digits = 1): string {
  if (!ok(n)) return "—";
  const f = 10 ** digits; const r = Math.round(n * f) / f;
  return String(Object.is(r, -0) ? 0 : r);
}
/** 比例（0–1）→ 百分比：0.536 → "54%"；digits 最多 1 */
export function fmtRatio(x?: number | null, digits = 0): string { return ok(x) ? pct(x * 100, digits) : "—"; }
/** 雅思分数：固定一位小数（6.0、6.5） */
export function fmtBand(b?: number | null): string { return ok(b) ? (Math.round(b * 10) / 10).toFixed(1) : "—"; }
/** 秒 → 中文时长：56 秒 / 2 分 56 秒 / 3 分钟 / 1 小时 5 分。秒数先四舍五入到整数 */
export function fmtDuration(sec?: number | null): string {
  if (!ok(sec)) return "—";
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} 秒`;
  if (s < 3600) { const m = Math.floor(s / 60), r = s % 60; return r ? `${m} 分 ${r} 秒` : `${m} 分钟`; }
  return fmtMinutes(s / 60);
}
/** 分钟 → 中文时长：45 分钟 / 1 小时 / 1 小时 30 分。分钟先四舍五入到整数 */
export function fmtMinutes(min?: number | null): string {
  if (!ok(min)) return "—";
  const m = Math.max(0, Math.round(min)); const h = Math.floor(m / 60), r = m % 60;
  return h ? `${h} 小时${r ? ` ${r} 分` : ""}` : `${m} 分钟`;
}
/** 分钟 → 小时（一位小数）：90 → "1.5 小时"；不足 60 分钟按分钟显示 */
export function fmtHours(min?: number | null, unit = "小时"): string {
  if (!ok(min)) return "—";
  return min >= 60 ? `${fmtNum(min / 60, 1)} ${unit}` : fmtMinutes(min);
}
/** 兜底：后端或 AI 写好的文字里若混进长小数（3 位以上，如 27.586206896551722），收成一位 */
export function tidyNums(text?: string | null): string {
  return String(text ?? "").replace(/(?<![\d.])(\d+)\.(\d{3,})(?![\d.])/g, (_, i: string, d: string) => fmtNum(Number(`${i}.${d}`), 1));
}
export function clock(sec?: number | null): string {
  if (sec == null || !Number.isFinite(sec)) return "—";
  const s = Math.max(0, Math.floor(sec)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const p = (x: number) => String(x).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(r)}` : `${p(m)}:${p(r)}`;
}
export function parseTime(s?: string | null): Date | null {
  if (!s) return null;
  const d = new Date(/^\d{4}-\d\d-\d\d \d/.test(s) ? s.replace(" ", "T") : s);
  return Number.isNaN(d.getTime()) ? null : d;
}
export function shortDate(s?: string | null): string {
  const d = parseTime(s); if (!d) return "—";
  const now = new Date(); const p = (x: number) => String(x).padStart(2, "0");
  const sameDay = d.toDateString() === now.toDateString();
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (sameDay) return `今天 ${p(d.getHours())}:${p(d.getMinutes())}`;
  if (d.toDateString() === y.toDateString()) return `昨天 ${p(d.getHours())}:${p(d.getMinutes())}`;
  return d.getFullYear() === now.getFullYear() ? `${p(d.getMonth() + 1)}-${p(d.getDate())}` : `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
export function dateTime(s?: string | null): string {
  const d = parseTime(s); if (!d) return "—"; const p = (x: number) => String(x).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
const TYPE_ZH: Record<string, string> = {
  "fill-in-the-blank": "填空", "single-choice": "单选", "multiple-choice": "多选", matching: "匹配", map: "地图", contain: "段落信息",
  judgment_true_false_not_given: "判断正误", judgment_yes_no_not_given: "观点判断", reading_heading: "段落标题", reading_person_match: "人名匹配",
  flowchart_fill: "流程图", diagram_fill: "示意图", regular_single_choice: "单选"
};
export function typeLabel(t: { type: string; subtype?: string | null }, channel?: string): string {
  if (t.subtype && TYPE_ZH[t.subtype]) return TYPE_ZH[t.subtype];
  if (t.type === "map" && channel === "reading") return "段落信息";
  return TYPE_ZH[t.type] || t.type;
}
