<script setup lang="ts">
// 「问教练」右侧抽屉：任何带侧栏的页面都能打开；今天页“和教练聊聊”、计划页“调整计划”打开的也是它。
// 内容就是教练聊天（CoachChat 的抽屉版）；adjust 模式先显示调整计划流程，做完或点“返回聊天”回到聊天。
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import Icon from "./ui/Icon.vue";
import CoachChat from "@/views/CoachChat.vue";
import AdjustDialog from "./coach/AdjustDialog.vue";
import { closeCoach, drawer } from "@/lib/coach/drawer";
const route = useRoute();
watch(() => route.fullPath, () => { if (drawer.open) closeCoach(); });

// 焦点管理（对话框惯例）：打开时把焦点移进抽屉（有输入框就落在输入框，否则落在抽屉本身），
// Tab / Shift+Tab 只在抽屉里循环，关闭时还给打开它的按钮（侧栏「问教练」、今天页「和教练聊聊」等）。
const panel = ref<HTMLElement | null>(null);
let opener: HTMLElement | null = null;
const FOCUSABLE = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
function focusables(): HTMLElement[] {
  return panel.value ? [...panel.value.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement) : [];
}
function focusIn() {
  const box = panel.value; if (!box || box.contains(document.activeElement)) return;
  const field = focusables().find((el) => el.matches("textarea, input"));
  (field || box).focus({ preventScroll: true });
}
watch(() => drawer.open, async (open) => {
  if (open) {
    const a = document.activeElement as HTMLElement | null;
    opener = a && a !== document.body ? a : null;
    await nextTick(); focusIn();
    setTimeout(focusIn, 120); // 聊天记录、AI 状态异步加载完输入框才出现
  } else {
    const back = opener; opener = null;
    if (back?.isConnected && !document.querySelector(".modal-scrim")) nextTick(() => back.focus({ preventScroll: true }));
  }
});
function onKey(e: KeyboardEvent) {
  if (!drawer.open || document.querySelector(".modal-scrim")) return;
  if (e.key === "Escape") { e.stopPropagation(); closeCoach(); return; }
  if (e.key !== "Tab" || !panel.value) return;
  const list = focusables();
  if (!list.length) { e.preventDefault(); panel.value.focus(); return; }
  const first = list[0], last = list[list.length - 1], cur = document.activeElement as HTMLElement | null;
  const inside = !!cur && panel.value.contains(cur);
  if (e.shiftKey && (!inside || cur === first || cur === panel.value)) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && (!inside || cur === last)) { e.preventDefault(); first.focus(); }
}
onMounted(() => window.addEventListener("keydown", onKey));
onBeforeUnmount(() => window.removeEventListener("keydown", onKey));
</script>
<template>
  <Teleport to="body">
    <Transition name="cdw">
      <div v-if="drawer.open" class="cdw-scrim" @mousedown.self="closeCoach">
        <aside ref="panel" class="cdw" role="dialog" aria-modal="true" aria-label="问教练" tabindex="-1">
          <header class="cdw-head">
            <span class="coach-av"><Icon name="chat" /></span>
            <b class="grow">问教练</b>
            <RouterLink to="/coach" class="btn ghost sm" title="全屏打开">全屏</RouterLink>
            <button class="btn ghost sm icon" aria-label="关闭" @click="closeCoach"><Icon name="x" /></button>
          </header>
          <div v-if="drawer.adjust" class="cdw-adjust"><AdjustDialog inline :reason="drawer.reason" @close="drawer.adjust = false" /></div>
          <CoachChat v-else drawer />
        </aside>
      </div>
    </Transition>
  </Teleport>
</template>
<style>
.cdw-scrim { position: fixed; inset: 0; z-index: 90; background: color-mix(in srgb, var(--c-scrim) 55%, transparent); display: flex; justify-content: flex-end; -webkit-app-region: no-drag; }
.cdw { width: min(460px, calc(100vw - 48px)); height: 100%; background: var(--c-surface); border-left: 1px solid var(--c-border); box-shadow: var(--sh-pop); display: flex; flex-direction: column; min-height: 0; }
:root[data-theme="dark"] .cdw { background: var(--n-100); }
.cdw-head { display: flex; align-items: center; gap: 10px; padding: 14px 14px 10px 18px; border-bottom: 1px solid var(--c-divider); flex: none; }
.cdw-head .coach-av { width: 28px; height: 28px; }
.cdw-head .coach-av .ic { width: 14px; height: 14px; }
.cdw-head b { font-size: var(--fs-14); font-weight: 600; }
.cdw .coach.cc-drawer { min-height: 0; }
.cdw .cc { max-width: none; }
.cdw .cc-ctx { padding: 12px 16px 2px; align-items: center; }
.cdw .cc .cc-msgs { padding: 12px 16px; }
.cdw .cc .sugg { padding: 0 16px 10px; justify-content: flex-start; }
.cdw .cc .composer { margin: 0 14px 14px; }
.cdw .cc-rule { margin: 0 16px 16px; }
.cdw-adjust { flex: 1; min-height: 0; overflow: auto; }
.cdw:focus { outline: none; }
.cdw-enter-active, .cdw-leave-active { transition: background var(--dur) var(--ease); }
.cdw-enter-active .cdw, .cdw-leave-active .cdw { transition: transform var(--dur-slow) var(--ease); }
.cdw-enter-from, .cdw-leave-to { background: transparent; }
.cdw-enter-from .cdw, .cdw-leave-to .cdw { transform: translateX(100%); }
/* 手机竖屏：抽屉占满整屏，避开状态栏/手势条 */
@media (max-width: 720px) {
  .cdw { width: 100%; border-left: 0; padding: env(safe-area-inset-top) 0 env(safe-area-inset-bottom); }
  .cdw-head { padding: 8px 8px 8px 16px; }
}
</style>
