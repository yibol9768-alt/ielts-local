<script lang="ts">
// 打开中的弹窗（后开的在上）：Esc 只交给最上面那一个
const stack: object[] = [];

// 嵌套弹窗安全的背景滚动锁：记录打开前的行内样式，直到最后一层弹窗关闭/卸载时精确恢复
let scrollLockCount = 0;
let savedScrollStyles: {
  htmlOverflow: string;
  bodyOverflow: string;
  htmlOverscroll: string;
  bodyOverscroll: string;
} | null = null;

function acquireScrollLock() {
  if (typeof document === "undefined") return;
  if (scrollLockCount === 0) {
    savedScrollStyles = {
      htmlOverflow: document.documentElement.style.overflow,
      bodyOverflow: document.body.style.overflow,
      htmlOverscroll: document.documentElement.style.overscrollBehavior,
      bodyOverscroll: document.body.style.overscrollBehavior
    };
    document.documentElement.style.overflow = "hidden";
    document.body.style.overflow = "hidden";
    document.documentElement.style.overscrollBehavior = "none";
    document.body.style.overscrollBehavior = "none";
    document.documentElement.dataset.modalOpen = "1";
  }
  scrollLockCount += 1;
}

function releaseScrollLock() {
  if (typeof document === "undefined" || scrollLockCount <= 0) return;
  scrollLockCount -= 1;
  if (scrollLockCount === 0) {
    if (savedScrollStyles) {
      document.documentElement.style.overflow = savedScrollStyles.htmlOverflow;
      document.body.style.overflow = savedScrollStyles.bodyOverflow;
      document.documentElement.style.overscrollBehavior = savedScrollStyles.htmlOverscroll;
      document.body.style.overscrollBehavior = savedScrollStyles.bodyOverscroll;
      savedScrollStyles = null;
    }
    delete document.documentElement.dataset.modalOpen;
  }
}
</script>
<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import Icon from "./Icon.vue";
// 默认可关闭（Esc、点遮罩、右上角关闭）；只有确实不能关的弹窗显式传 :closable="false"
// 可访问性：标题作为对话框名称（aria-labelledby）；打开时把焦点移进弹窗、Tab/Shift+Tab 在弹窗内循环；关闭后焦点还给打开它的元素
const props = withDefaults(defineProps<{ title?: string; subtitle?: string; width?: number; closable?: boolean; scrim?: "light" | "strong" }>(), { closable: true });
const emit = defineEmits<{ close: [] }>();
const me = {};
const box = ref<HTMLElement | null>(null);
const uid = `modal-${Math.random().toString(36).slice(2, 9)}`;
const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const focusables = () => [...(box.value?.querySelectorAll<HTMLElement>(FOCUSABLE) || [])].filter((e) => e.offsetParent !== null || e === document.activeElement);
function onKey(e: KeyboardEvent) {
  if (stack[stack.length - 1] !== me) return;
  if (e.key === "Escape") { e.stopPropagation(); if (props.closable) emit("close"); return; }
  if (e.key !== "Tab" || !box.value) return;
  const els = focusables();
  if (!els.length) { e.preventDefault(); box.value.focus(); return; }
  const first = els[0], last = els[els.length - 1], cur = document.activeElement as HTMLElement | null;
  const inside = !!cur && box.value.contains(cur);
  if (e.shiftKey && (cur === first || !inside)) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && (cur === last || !inside)) { e.preventDefault(); first.focus(); }
}
let opener: HTMLElement | null = null;
let lockedByMe = false;
onMounted(() => {
  opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  stack.push(me);
  acquireScrollLock();
  lockedByMe = true;
  window.addEventListener("keydown", onKey, true);
  nextTick(() => {
    if (!box.value || box.value.contains(document.activeElement)) return; // 内容里自己 autofocus 了就不动
    // 优先表单控件，其次主按钮，最后弹窗本身；不先落在右上角“关闭”上
    const els = focusables();
    const pick = els.find((e) => e.matches("input, textarea, select")) || els.find((e) => e.matches(".btn.primary")) || els.find((e) => !e.closest(".modal-head")) || null;
    (pick || box.value).focus();
  });
});
onBeforeUnmount(() => {
  const i = stack.indexOf(me); if (i >= 0) stack.splice(i, 1);
  if (lockedByMe) { releaseScrollLock(); lockedByMe = false; }
  window.removeEventListener("keydown", onKey, true);
  const o = opener; if (o && o.isConnected) requestAnimationFrame(() => { if (!document.activeElement || document.activeElement === document.body) o.focus(); });
});
</script>
<template>
  <Teleport to="body">
    <div class="modal-scrim" :class="scrim" @mousedown.self="closable !== false && emit('close')">
      <div ref="box" class="modal" :style="{ width: (width || 440) + 'px' }" role="dialog" aria-modal="true" tabindex="-1" :aria-labelledby="title ? uid : undefined" :aria-label="title ? undefined : '对话框'">
        <div v-if="title" class="modal-head">
          <div class="grow">
            <h3 :id="uid">{{ title }}</h3>
            <p v-if="subtitle">{{ subtitle }}</p>
          </div>
          <button v-if="closable !== false" type="button" class="btn ghost sm icon" aria-label="关闭" @click="emit('close')"><Icon name="x" /></button>
        </div>
        <div class="modal-body"><slot /></div>
        <div v-if="$slots.footer" class="modal-foot"><slot name="footer" /></div>
      </div>
    </div>
  </Teleport>
</template>
<style>
.modal-scrim {
  position: fixed;
  inset: 0;
  z-index: 100;
  background: var(--c-scrim);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  display: grid;
  place-items: center;
  padding: max(16px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
  overscroll-behavior: contain;
  animation: scrim-in var(--dur) var(--ease);
  -webkit-app-region: no-drag;
}
.modal-scrim.light {
  background: rgba(34, 28, 22, .18);
  backdrop-filter: blur(2px);
  -webkit-backdrop-filter: blur(2px);
}
.modal-scrim.strong {
  background: rgba(18, 15, 12, .52);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
}
.modal {
  max-width: calc(100vw - 48px);
  max-height: calc(100dvh - 64px);
  display: flex;
  flex-direction: column;
  background: var(--c-surface);
  border-radius: 20px;
  box-shadow: var(--sh-pop);
  border: 1px solid var(--c-border-strong);
  overscroll-behavior: contain;
  animation: modal-in var(--dur-slow) var(--ease);
  overflow: hidden;
}
:root[data-theme="dark"] .modal {
  background: var(--c-elevated);
  border-color: var(--c-border-strong);
  box-shadow: var(--sh-pop);
}
.modal:focus-visible { outline: none; } /* 只在没有可聚焦元素时才聚焦弹窗本身 */
.modal-head { display: flex; align-items: flex-start; gap: 12px; padding: 22px 22px 6px 26px; flex: none; }
.modal-head h3 { font-family: var(--font-display); font-size: 21px; font-weight: 500; line-height: 1.3; }
.modal-head p { margin-top: 4px; font-size: var(--fs-13); color: var(--c-text-3); text-wrap: balance; }
.modal-body { padding: 12px 26px 8px; overflow: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch; }
.modal-foot { display: flex; justify-content: flex-end; gap: 8px; padding: 14px 22px; padding-bottom: max(14px, env(safe-area-inset-bottom)); flex: none; }
@keyframes scrim-in { from { opacity: 0; } }
@keyframes modal-in { from { opacity: 0; transform: translateY(10px) scale(.978); } }
@media (max-width: 720px) {
  .modal {
    max-width: calc(100vw - 24px);
    max-height: calc(100dvh - 32px);
    border-radius: 18px;
  }
  .modal-head { padding: 18px 18px 6px 20px; }
  .modal-body { padding: 10px 20px 8px; }
  .modal-foot { padding: 12px 18px; padding-bottom: max(14px, env(safe-area-inset-bottom)); }
}
</style>
