<script setup lang="ts">
import { confirms, toasts } from "@/lib/overlay";
import Modal from "./Modal.vue";
import Icon from "./Icon.vue";
function answer(id: number, v: boolean) {
  const i = confirms.findIndex((c) => c.id === id);
  if (i >= 0) { const c = confirms[i]; confirms.splice(i, 1); c.resolve(v); }
}
</script>
<template>
  <Modal v-for="c in confirms" :key="c.id" :title="c.title" :width="420" @close="answer(c.id, false)">
    <p v-if="c.body" class="confirm-body">{{ c.body }}</p>
    <template #footer>
      <button v-if="c.cancel" type="button" class="btn" @click="answer(c.id, false)">{{ c.cancel }}</button>
      <button type="button" class="btn" :class="c.danger ? 'danger solid' : 'primary'" autofocus @click="answer(c.id, true)">{{ c.ok }}</button>
    </template>
  </Modal>
  <Teleport to="body">
    <TransitionGroup tag="div" name="toast" class="toasts" role="status" aria-live="polite" aria-atomic="false">
      <div v-for="t in toasts" :key="t.id" class="toast" :class="t.kind" :role="t.kind === 'error' ? 'alert' : 'status'">
        <Icon :name="t.kind === 'error' ? 'info' : t.kind === 'ok' ? 'check' : 'info'" size="sm" />
        <span class="toast-msg">{{ t.text }}</span>
        <button v-if="t.action" type="button" class="toast-act" @click="t.action.run()">{{ t.action.label }}</button>
      </div>
    </TransitionGroup>
  </Teleport>
</template>
<style>
.confirm-body { color: var(--c-text-2); font-size: var(--fs-14); line-height: 1.7; }
.toasts {
  position: fixed;
  left: 50%;
  bottom: max(28px, env(safe-area-inset-bottom));
  transform: translateX(-50%);
  z-index: 300;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  pointer-events: none;
  max-width: calc(100vw - 24px);
}
.toast {
  pointer-events: auto;
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 42px;
  padding: 9px 16px;
  border-radius: 14px;
  background: rgba(31, 30, 29, 0.92);
  backdrop-filter: blur(16px) saturate(140%);
  -webkit-backdrop-filter: blur(16px) saturate(140%);
  border: 1px solid rgba(255, 248, 236, 0.12);
  color: #F4F1EA;
  font-size: var(--fs-13);
  line-height: 1.45;
  box-shadow:
    0 14px 34px rgba(28, 22, 16, 0.24),
    0 2px 8px rgba(28, 22, 16, 0.12);
  max-width: min(560px, calc(100vw - 24px));
}
:root[data-theme="dark"] .toast {
  background: rgba(38, 37, 34, 0.94);
  border-color: rgba(255, 248, 236, 0.14);
  color: var(--c-text);
  box-shadow:
    0 16px 38px rgba(0, 0, 0, 0.56),
    0 2px 10px rgba(0, 0, 0, 0.32);
}
.toast-msg { min-width: 0; word-break: break-word; }
.toast.ok .ic { color: #8BB57B; }
.toast.error .ic { color: #E07E71; }
.toast-act {
  flex: none;
  white-space: nowrap;
  border: 0;
  background: transparent;
  color: #F0A58B;
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 2px;
  padding: 2px 4px;
  border-radius: 6px;
  cursor: pointer;
  transition: opacity var(--dur-fast) var(--ease);
}
.toast-act:hover { opacity: 0.84; }
.toast-enter-active,
.toast-leave-active {
  transition: opacity var(--dur-slow) var(--ease), transform var(--dur-slow) var(--ease);
}
.toast-move {
  transition: transform var(--dur-slow) var(--ease);
}
.toast-enter-from {
  opacity: 0;
  transform: translateY(12px) scale(0.96);
}
.toast-leave-to {
  opacity: 0;
  transform: translateY(6px) scale(0.97);
}
@media (max-width: 720px) {
  .toasts {
    bottom: calc(74px + env(safe-area-inset-bottom));
    width: calc(100vw - 24px);
  }
  .toast {
    max-width: 100%;
    padding: 10px 14px;
  }
  .toast-act {
    min-height: 36px;
    padding: 4px 6px;
  }
}
</style>
