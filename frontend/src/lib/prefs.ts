import { reactive, watch } from "vue";

export type ThemePref = "system" | "light" | "dark";
export interface Prefs { theme: ThemePref; textScale: "regular" | "large" | "xl"; readFont: "serif" | "sans"; showTypes: boolean; hideWritingRef: boolean }
const KEY = "trainer.prefs.v1";
function load(): Prefs {
  const d: Prefs = { theme: "system", textScale: "regular", readFont: "serif", showTypes: true, hideWritingRef: false };
  try { return { ...d, ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch { return d; }
}
export const prefs = reactive<Prefs>(load());

const mq = matchMedia("(prefers-color-scheme: dark)");
export function isDark() { return prefs.theme === "dark" || (prefs.theme === "system" && mq.matches); }
function apply() {
  const el = document.documentElement;
  const dark = isDark();
  el.dataset.theme = dark ? "dark" : "light";
  el.dataset.textScale = prefs.textScale;
  el.dataset.readFont = prefs.readFont;
  window.trainer?.setTheme(prefs.theme).catch(() => null);
  window.trainer?.setOverlayColor(dark ? "#262624" : "#F5F4ED", dark ? "#ECEAE3" : "#1F1E1D");
}
export function initPrefs() {
  apply();
  mq.addEventListener("change", apply);
  watch(prefs, () => { try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* 存不了就算了 */ } apply(); }, { deep: true });
}
export const TEXT_SCALES: { key: Prefs["textScale"]; label: string }[] = [
  { key: "regular", label: "标准" }, { key: "large", label: "大" }, { key: "xl", label: "特大" }
];
