import { reactive, watch } from "vue";

export type ThemePref = "system" | "light" | "dark";
export interface Prefs { theme: ThemePref; textScale: "regular" | "large" | "xl"; readFont: "serif" | "sans"; showTypes: boolean; hideWritingRef: boolean }
export const THEME_COLOR_LIGHT = "#F5F3EC";
export const THEME_COLOR_DARK = "#161614";
const KEY = "trainer.prefs.v1";

function load(): Prefs {
  const d: Prefs = { theme: "system", textScale: "regular", readFont: "serif", showTypes: true, hideWritingRef: false };
  try { return { ...d, ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch { return d; }
}
export const prefs = reactive<Prefs>(load());

const mq = typeof matchMedia === "function"
  ? matchMedia("(prefers-color-scheme: dark)")
  : ({ matches: false, addEventListener: () => {} } as unknown as MediaQueryList);

export function isDark() { return prefs.theme === "dark" || (prefs.theme === "system" && mq.matches); }

function syncThemeColorMeta(color: string, theme: ThemePref) {
  if (typeof document === "undefined") return;
  const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  if (metas.length > 0) {
    metas.forEach((m) => {
      const media = m.getAttribute("media") || "";
      const next = theme === "system"
        ? (/dark/.test(media) ? THEME_COLOR_DARK : /light/.test(media) ? THEME_COLOR_LIGHT : color)
        : color;
      m.setAttribute("content", next);
    });
  } else if (document.head) {
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    meta.content = color;
    document.head.appendChild(meta);
  }
}

export function applyPrefs() {
  const el = document.documentElement;
  const dark = isDark();
  const bg = dark ? THEME_COLOR_DARK : THEME_COLOR_LIGHT;
  el.dataset.theme = dark ? "dark" : "light";
  el.dataset.textScale = prefs.textScale;
  el.dataset.readFont = prefs.readFont;
  syncThemeColorMeta(bg, prefs.theme);
  window.trainer?.setTheme?.(prefs.theme).catch(() => null);
  window.trainer?.setOverlayColor?.(bg, dark ? "#F2EFE8" : "#1B1A18");
  // 安卓壳：状态栏、导航栏底色与暖象牙 / 暖曜石画布保持一致（mobile/android MainActivity 的 AndroidShell）
  try { window.AndroidShell?.setSystemBars(bg, dark); } catch { /* 桌面没有这个桥 */ }
}

export function initPrefs() {
  applyPrefs();
  mq.addEventListener("change", applyPrefs);
  watch(prefs, () => { try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* 存不了就算了 */ } applyPrefs(); }, { deep: true });
}
export const TEXT_SCALES: { key: Prefs["textScale"]; label: string }[] = [
  { key: "regular", label: "标准" }, { key: "large", label: "大" }, { key: "xl", label: "特大" }
];
