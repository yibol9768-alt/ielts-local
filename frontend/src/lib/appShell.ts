// 全局外壳轻状态协调器（零业务重依赖，不引入 commercial/library/speaking/vocab，确保首屏入口 chunk 零膨胀）
import { reactive } from "vue";
import type { FeedbackCategory } from "./commercial";

export const appShell = reactive({
  cmdkMounted: false,
  cmdkOpen: false,
  feedbackMounted: false,
  feedbackOpen: false,
  feedbackCategory: "bug" as FeedbackCategory,
  /** 最近一次已知的商业方案层级（由 commercial.ts 在按需加载后同步，用于免费用户求 Star 门禁零重依赖判定） */
  knownTier: null as string | null
});

export function openCommandPalette() {
  appShell.cmdkMounted = true;
  appShell.cmdkOpen = true;
}

export function toggleCommandPalette() {
  if (!appShell.cmdkMounted) {
    openCommandPalette();
  } else {
    appShell.cmdkOpen = !appShell.cmdkOpen;
  }
}

export function openFeedbackDrawer(category: FeedbackCategory = "bug") {
  appShell.feedbackCategory = category;
  appShell.feedbackMounted = true;
  appShell.feedbackOpen = true;
}

export function closeFeedbackDrawer() {
  appShell.feedbackOpen = false;
}

export function setKnownTier(tier: string | null | undefined) {
  appShell.knownTier = tier ? String(tier).trim().toLowerCase() : null;
}

/** 桌面端优先走主进程外部浏览器，网页端安全打开新标签页 */
export function openExternalUrl(url: string) {
  try {
    const ext = window.trainer?.openExternal;
    if (typeof ext === "function") {
      void ext(url);
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
  } catch {
    /* ignore */
  }
}
