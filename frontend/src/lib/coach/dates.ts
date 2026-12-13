// 日期工具（本地时区，YYYY-MM-DD）
export const WEEK_ZH = ["日", "一", "二", "三", "四", "五", "六"];
export function dayKey(d = new Date()) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
export function parseDay(k: string) { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); }
export function addDays(k: string, n: number) { const d = parseDay(k); d.setDate(d.getDate() + n); return dayKey(d); }
export function daysBetween(a: string, b: string) { return Math.round((parseDay(b).getTime() - parseDay(a).getTime()) / 86400000); }
export function mdZh(k: string) { const d = parseDay(k); return `${d.getMonth() + 1} 月 ${d.getDate()} 日`; }
export function mdShort(k: string) { const d = parseDay(k); return `${d.getMonth() + 1}/${d.getDate()}`; }
export function weekdayZh(k: string) { return `周${WEEK_ZH[parseDay(k).getDay()]}`; }

/** 系统时区没设（解析成 UTC / Etc/*）而界面是中文时，问候语按北京时间算；其余一律按本机时间 */
export function greetHour(now = new Date(), tz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; } })(), lang = typeof navigator !== "undefined" ? navigator.language || "" : "") {
  const unset = !tz || tz === "UTC" || tz.startsWith("Etc/");
  if (unset && /^zh/i.test(lang)) return (now.getUTCHours() + 8) % 24;
  return now.getHours();
}
export function greetingZh(h: number) { return h < 5 ? "夜深了" : h < 11 ? "早上好" : h < 14 ? "中午好" : h < 18 ? "下午好" : "晚上好"; }
