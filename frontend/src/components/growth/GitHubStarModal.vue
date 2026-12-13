<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import {
  formatStarUsageStats,
  getGitHubRepoUrl,
  openGitHubRepoExternal,
  type StarUsageStats
} from "@/lib/githubStar";

export type GitHubStarCloseReason = "escape" | "backdrop" | "close_button" | "starred_complete";

const props = withDefaults(
  defineProps<{
    open: boolean;
    variant?: "modal" | "toast";
    repoUrl?: string;
    stats?: Partial<StarUsageStats> | null;
    thanksDurationMs?: number;
    autoOpenExternal?: boolean;
    openExternal?: (url: string) => void;
    teleport?: boolean;
  }>(),
  {
    variant: "modal",
    repoUrl: undefined,
    stats: null,
    thanksDurationMs: 1500,
    autoOpenExternal: true,
    openExternal: undefined,
    teleport: true
  }
);

const emit = defineEmits<{
  star: [url: string];
  snooze: [];
  dismissForever: [];
  close: [reason: GitHubStarCloseReason];
  "update:open": [value: boolean];
}>();

const uid = `ghs-${Math.random().toString(36).slice(2, 9)}`;
const titleId = `${uid}-title`;
const descId = `${uid}-desc`;

const dialogRef = ref<HTMLElement | null>(null);
const primaryBtnRef = ref<HTMLButtonElement | null>(null);
const thanked = ref(false);

let thanksTimer: ReturnType<typeof setTimeout> | null = null;
let openerEl: HTMLElement | null = null;
let keyListenerActive = false;

const resolvedRepoUrl = computed(() => getGitHubRepoUrl(props.repoUrl));
const statsText = computed(() => formatStarUsageStats(props.stats));
const isModal = computed(() => props.variant !== "toast");

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function clearThanksTimer() {
  if (thanksTimer != null) {
    clearTimeout(thanksTimer);
    thanksTimer = null;
  }
}

function getFocusableElements(): HTMLElement[] {
  if (!dialogRef.value) return [];
  return [...dialogRef.value.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
    (el) => !el.hasAttribute("disabled") && el.getAttribute("aria-hidden") !== "true"
  );
}

function handleKeydown(e: KeyboardEvent) {
  if (!props.open) return;
  if (e.key === "Escape") {
    e.stopPropagation();
    if (thanked.value) {
      finishThankedClose();
      return;
    }
    requestClose("escape");
    return;
  }
  if (e.key === "Tab" && isModal.value && dialogRef.value) {
    const els = getFocusableElements();
    if (!els.length) {
      e.preventDefault();
      dialogRef.value.focus();
      return;
    }
    const first = els[0];
    const last = els[els.length - 1];
    const current = document.activeElement as HTMLElement | null;
    const inside = !!current && dialogRef.value.contains(current);
    if (e.shiftKey && (current === first || !inside)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (current === last || !inside)) {
      e.preventDefault();
      first.focus();
    }
  }
}

function attachKeyListener() {
  if (keyListenerActive || typeof window === "undefined") return;
  window.addEventListener("keydown", handleKeydown, true);
  keyListenerActive = true;
}

function detachKeyListener() {
  if (!keyListenerActive || typeof window === "undefined") return;
  window.removeEventListener("keydown", handleKeydown, true);
  keyListenerActive = false;
}

function restoreOpenerFocus() {
  const prev = openerEl;
  openerEl = null;
  if (prev && prev.isConnected) {
    try {
      prev.focus();
    } catch {
      /* ignore */
    }
  }
}

function requestClose(reason: GitHubStarCloseReason) {
  clearThanksTimer();
  emit("close", reason);
  emit("update:open", false);
}

function finishThankedClose() {
  clearThanksTimer();
  emit("close", "starred_complete");
  emit("update:open", false);
}

function handleBackdropMouseDown() {
  if (!isModal.value) return;
  if (thanked.value) {
    finishThankedClose();
    return;
  }
  requestClose("backdrop");
}

function handleCloseButton() {
  if (thanked.value) {
    finishThankedClose();
    return;
  }
  requestClose("close_button");
}

function handleStarClick() {
  if (thanked.value) return;
  const url = resolvedRepoUrl.value;
  if (props.autoOpenExternal) {
    openGitHubRepoExternal(url, props.openExternal);
  }
  emit("star", url);
  thanked.value = true;
  clearThanksTimer();
  const delay = Math.max(0, Number(props.thanksDurationMs) || 0);
  if (delay === 0) {
    finishThankedClose();
  } else {
    thanksTimer = setTimeout(finishThankedClose, delay);
  }
}

function handleSnoozeClick() {
  clearThanksTimer();
  emit("snooze");
  emit("update:open", false);
}

function handleDismissForeverClick() {
  clearThanksTimer();
  emit("dismissForever");
  emit("update:open", false);
}

watch(
  () => props.open,
  (opened) => {
    if (opened) {
      thanked.value = false;
      clearThanksTimer();
      openerEl =
        typeof document !== "undefined" &&
        document.activeElement instanceof HTMLElement &&
        document.activeElement !== document.body
          ? document.activeElement
          : null;
      attachKeyListener();
      nextTick(() => {
        if (primaryBtnRef.value) {
          primaryBtnRef.value.focus();
        } else {
          dialogRef.value?.focus();
        }
      });
    } else {
      clearThanksTimer();
      detachKeyListener();
      thanked.value = false;
      restoreOpenerFocus();
    }
  },
  { immediate: true }
);

onBeforeUnmount(() => {
  clearThanksTimer();
  detachKeyListener();
  restoreOpenerFocus();
});
</script>

<template>
  <Teleport to="body" :disabled="!teleport">
    <div
      v-if="open"
      class="ghs-layer"
      :class="isModal ? 'ghs-layer-modal' : 'ghs-layer-toast'"
      @mousedown.self="handleBackdropMouseDown"
    >
      <section
        ref="dialogRef"
        class="ghs-surface"
        :class="isModal ? 'ghs-card-modal' : 'ghs-card-toast'"
        role="dialog"
        :aria-modal="isModal ? 'true' : 'false'"
        :aria-labelledby="titleId"
        :aria-describedby="thanked ? undefined : descId"
        tabindex="-1"
      >
        <header class="ghs-head">
          <div class="ghs-brand">
            <span class="ghs-mark" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                <path
                  fill-rule="evenodd"
                  clip-rule="evenodd"
                  d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z"
                />
              </svg>
            </span>
            <span class="ghs-sep" aria-hidden="true" />
            <span class="ghs-tag">开源免费底座</span>
          </div>

          <button
            type="button"
            class="ghs-close"
            aria-label="关闭"
            @click="handleCloseButton"
          >
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </header>

        <div v-if="thanked" class="ghs-thanks" role="status" aria-live="polite">
          <span class="ghs-thanks-icon" aria-hidden="true">
            <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4.5 10.5l3.5 3.5 7.5-8" />
            </svg>
          </span>
          <h2 :id="titleId" class="ghs-thanks-title">感谢你的支持，祝备考顺利</h2>
          <p class="ghs-thanks-sub">GitHub 仓库页面已为你打开</p>
        </div>

        <template v-else>
          <div class="ghs-content">
            <h2 :id="titleId" class="ghs-title">如果这套工具帮到了你的备考</h2>

            <p :id="descId" class="ghs-body">
              <span class="ghs-lead">所有离线刷题、精读导出与错题重刷都永久免费。</span><span class="ghs-muted">我们只在 GitHub 上开源维护这套桌面与网页工作台。花 3 秒点一颗 Star，就是对项目持续迭代最大的支持。</span>
            </p>

            <p v-if="statsText" class="ghs-stats">{{ statsText }}</p>
          </div>

          <footer class="ghs-footer">
            <div class="ghs-actions">
              <button
                ref="primaryBtnRef"
                type="button"
                class="ghs-btn-primary"
                @click="handleStarClick"
              >
                <svg class="ghs-ic" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round" aria-hidden="true">
                  <path d="M8 1.9l1.85 3.75 4.14.6-3 2.92.71 4.13L8 11.35 4.3 13.3l.71-4.13-3-2.92 4.14-.6L8 1.9z" />
                </svg>
                <span>去 GitHub 点颗 Star</span>
                <svg class="ghs-ic-ext" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M5 11L11 5M6.5 5H11v4.5" />
                </svg>
              </button>

              <button
                type="button"
                class="ghs-btn-secondary"
                @click="handleSnoozeClick"
              >
                稍后再说
              </button>
            </div>

            <button
              type="button"
              class="ghs-btn-quiet"
              @click="handleDismissForeverClick"
            >
              不再提示
            </button>
          </footer>
        </template>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.ghs-layer {
  --ghs-bg: #fdfcf8;
  --ghs-border: rgba(45, 35, 25, 0.10);
  --ghs-border-strong: rgba(45, 35, 25, 0.18);
  --ghs-ink: #1b1a18;
  --ghs-ink-muted: #4e4b45;
  --ghs-ink-subtle: #635f57;
  --ghs-hover: rgba(34, 28, 22, 0.05);
  --ghs-pill-bg: #b65436;
  --ghs-pill-bg-hover: #a5492d;
  --ghs-pill-fg: #ffffff;
  --ghs-stats-bg: #f5f3ec;
  --ghs-scrim: rgba(28, 22, 16, 0.28);
  --ghs-shadow: 0 20px 50px -12px rgba(45, 35, 25, 0.16), 0 4px 14px -4px rgba(45, 35, 25, 0.07);
  --ghs-focus: rgba(182, 84, 54, 0.24);

  position: fixed;
  z-index: 110;
  font-family: var(--font-ui, -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif);
  -webkit-app-region: no-drag;
}

:global(:root[data-theme="dark"]) .ghs-layer {
  --ghs-bg: #1e1d1b;
  --ghs-border: rgba(255, 248, 236, 0.10);
  --ghs-border-strong: rgba(255, 248, 236, 0.18);
  --ghs-ink: #f2efe8;
  --ghs-ink-muted: #bbb6ac;
  --ghs-ink-subtle: #a09b91;
  --ghs-hover: rgba(255, 248, 236, 0.06);
  --ghs-pill-bg: #b05033;
  --ghs-pill-bg-hover: #ba5638;
  --ghs-pill-fg: #ffffff;
  --ghs-stats-bg: #262522;
  --ghs-scrim: rgba(0, 0, 0, 0.62);
  --ghs-shadow: 0 24px 64px -10px rgba(0, 0, 0, 0.68), 0 4px 16px -4px rgba(0, 0, 0, 0.38);
  --ghs-focus: rgba(224, 123, 90, 0.30);
}

.ghs-layer-modal {
  inset: 0;
  background: var(--ghs-scrim);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  display: grid;
  place-items: center;
  padding: max(16px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
  overscroll-behavior: contain;
  animation: ghs-fade-in 160ms cubic-bezier(0.2, 0, 0, 1);
}

.ghs-layer-toast {
  right: max(20px, env(safe-area-inset-right));
  bottom: max(20px, env(safe-area-inset-bottom));
  pointer-events: none;
}

.ghs-surface {
  pointer-events: auto;
  box-sizing: border-box;
  width: 400px;
  max-width: calc(100vw - 32px);
  max-height: calc(100dvh - 32px);
  overflow-y: auto;
  overscroll-behavior: contain;
  background: var(--ghs-bg);
  color: var(--ghs-ink);
  border: 1px solid var(--ghs-border);
  border-radius: 18px;
  box-shadow: var(--ghs-shadow);
  padding: 22px 24px 16px;
  animation: ghs-slide-in 190ms cubic-bezier(0.2, 0, 0, 1);
}

.ghs-card-toast {
  width: 380px;
  border-radius: 16px;
  padding: 20px 22px 14px;
}

.ghs-surface:focus-visible {
  outline: 2px solid var(--ghs-focus);
  outline-offset: 2px;
}

.ghs-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}

.ghs-brand {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}

.ghs-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 999px;
  border: 1px solid var(--ghs-border);
  color: var(--ghs-ink);
  flex: none;
}

.ghs-sep {
  width: 1px;
  height: 11px;
  background: var(--ghs-border-strong);
  flex: none;
}

.ghs-tag {
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0.02em;
  color: var(--ghs-ink-muted);
  white-space: nowrap;
}

.ghs-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--ghs-ink-subtle);
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease;
}

.ghs-close:hover {
  background: var(--ghs-hover);
  color: var(--ghs-ink);
}

.ghs-close:focus-visible {
  outline: 2px solid var(--ghs-focus);
  outline-offset: 2px;
}

.ghs-content {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ghs-title {
  margin: 0;
  font-size: 19px;
  font-weight: 600;
  line-height: 1.32;
  letter-spacing: -0.02em;
  color: var(--ghs-ink);
  text-wrap: balance;
}

.ghs-body {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.66;
  font-weight: 400;
}

.ghs-lead {
  color: var(--ghs-ink);
  font-weight: 500;
}

.ghs-muted {
  color: var(--ghs-ink-muted);
}

.ghs-stats {
  margin: 4px 0 0;
  padding: 7px 11px;
  border-radius: 10px;
  background: var(--ghs-stats-bg);
  font-size: 12px;
  line-height: 1.45;
  color: var(--ghs-ink-muted);
  font-variant-numeric: tabular-nums;
}

.ghs-footer {
  margin-top: 20px;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
}

.ghs-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ghs-btn-primary {
  flex: 1 1 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 40px;
  padding: 0 18px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: var(--ghs-pill-bg);
  color: var(--ghs-pill-fg);
  font-family: inherit;
  font-size: 13.5px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 140ms ease, transform 120ms ease;
}

.ghs-btn-primary:hover {
  background: var(--ghs-pill-bg-hover);
}

.ghs-btn-primary:active {
  transform: scale(0.985);
}

.ghs-btn-primary:focus-visible {
  outline: 2px solid var(--ghs-focus);
  outline-offset: 2px;
}

.ghs-ic,
.ghs-ic-ext {
  flex: none;
}

.ghs-ic-ext {
  opacity: 0.72;
}

.ghs-btn-secondary {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 40px;
  padding: 0 16px;
  border: 1px solid var(--ghs-border-strong);
  border-radius: 999px;
  background: transparent;
  color: var(--ghs-ink);
  font-family: inherit;
  font-size: 13.5px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease;
}

.ghs-btn-secondary:hover {
  background: var(--ghs-hover);
}

.ghs-btn-secondary:focus-visible {
  outline: 2px solid var(--ghs-focus);
  outline-offset: 2px;
}

.ghs-btn-quiet {
  align-self: center;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 40px;
  padding: 0 14px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--ghs-ink-subtle);
  font-family: inherit;
  font-size: 12px;
  font-weight: 400;
  line-height: 1;
  cursor: pointer;
  transition: color 140ms ease, background-color 140ms ease;
}

.ghs-btn-quiet:hover {
  color: var(--ghs-ink-muted);
  background: var(--ghs-hover);
}

.ghs-btn-quiet:focus-visible {
  outline: 2px solid var(--ghs-focus);
  outline-offset: 2px;
}

.ghs-thanks {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 8px;
  padding: 14px 4px 18px;
}

.ghs-thanks-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  border-radius: 999px;
  border: 1px solid var(--ghs-border-strong);
  color: var(--ghs-ink);
  margin-bottom: 4px;
}

.ghs-thanks-title {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
  line-height: 1.35;
  letter-spacing: -0.015em;
  color: var(--ghs-ink);
}

.ghs-thanks-sub {
  margin: 0;
  font-size: 12.5px;
  color: var(--ghs-ink-muted);
}

@keyframes ghs-fade-in {
  from {
    opacity: 0;
  }
}

@keyframes ghs-slide-in {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.985);
  }
}

@media (max-width: 640px) {
  .ghs-layer-modal {
    align-items: end;
    padding: 16px 12px max(12px, env(safe-area-inset-bottom));
  }

  .ghs-layer-toast {
    left: 12px;
    right: 12px;
    bottom: calc(72px + env(safe-area-inset-bottom));
  }

  .ghs-surface,
  .ghs-card-toast {
    width: 100%;
    max-width: calc(100vw - 24px);
    padding: 20px 20px max(14px, env(safe-area-inset-bottom));
    border-radius: 18px;
  }

  .ghs-actions {
    flex-direction: column;
    align-items: stretch;
  }

  .ghs-btn-primary,
  .ghs-btn-secondary {
    width: 100%;
    min-height: 44px;
  }

  .ghs-btn-quiet {
    min-height: 40px;
    width: 100%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ghs-layer-modal,
  .ghs-surface {
    animation: none;
  }

  .ghs-close,
  .ghs-btn-primary,
  .ghs-btn-secondary,
  .ghs-btn-quiet {
    transition: none;
  }

  .ghs-btn-primary:active {
    transform: none;
  }
}
</style>
