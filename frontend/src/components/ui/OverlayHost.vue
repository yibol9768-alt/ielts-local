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
      <button v-if="c.cancel" class="btn" @click="answer(c.id, false)">{{ c.cancel }}</button>
      <button class="btn" :class="c.danger ? 'danger solid' : 'primary'" autofocus @click="answer(c.id, true)">{{ c.ok }}</button>
    </template>
  </Modal>
  <Teleport to="body">
    <TransitionGroup tag="div" name="toast" class="toasts">
      <div v-for="t in toasts" :key="t.id" class="toast" :class="t.kind">
        <Icon :name="t.kind === 'error' ? 'info' : t.kind === 'ok' ? 'check' : 'info'" size="sm" />
        <span>{{ t.text }}</span>
        <button v-if="t.action" class="toast-act" @click="t.action.run()">{{ t.action.label }}</button>
      </div>
    </TransitionGroup>
  </Teleport>
</template>
<style>
.confirm-body { color: var(--c-text-2); font-size: var(--fs-14); line-height: 1.7; }
.toasts { position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%); z-index: 300; display: flex; flex-direction: column; align-items: center; gap: 8px; pointer-events: none; }
.toast { pointer-events: auto; display: flex; align-items: center; gap: 10px; min-height: 40px; padding: 8px 16px; border-radius: 14px; background: var(--n-900); color: var(--n-50); font-size: var(--fs-13); box-shadow: var(--sh-pop); max-width: 560px; }
:root[data-theme="dark"] .toast { background: var(--n-200); color: var(--c-text); }
.toast.ok .ic { color: #A9C79B; } .toast.error .ic { color: #F0A496; }
.toast-act { border: 0; background: transparent; color: #F0B49E; font-weight: 600; padding: 0 2px; }
.toast-enter-active, .toast-leave-active { transition: opacity var(--dur-slow) var(--ease), transform var(--dur-slow) var(--ease); }
.toast-enter-from, .toast-leave-to { opacity: 0; transform: translateY(10px); }
</style>
