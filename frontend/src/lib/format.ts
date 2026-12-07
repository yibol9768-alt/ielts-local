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
export function pct(v?: number | null, digits = 0): string { return v == null || Number.isNaN(Number(v)) ? "—" : `${Number(v).toFixed(digits)}%`; }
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
