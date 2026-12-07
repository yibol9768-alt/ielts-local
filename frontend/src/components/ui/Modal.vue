<script setup lang="ts">
import { onBeforeUnmount, onMounted } from "vue";
import Icon from "./Icon.vue";
const props = defineProps<{ title?: string; subtitle?: string; width?: number; closable?: boolean; scrim?: "light" | "strong" }>();
const emit = defineEmits<{ close: [] }>();
function onKey(e: KeyboardEvent) { if (e.key === "Escape" && props.closable !== false) { e.stopPropagation(); emit("close"); } }
onMounted(() => window.addEventListener("keydown", onKey, true));
onBeforeUnmount(() => window.removeEventListener("keydown", onKey, true));
</script>
<template>
  <Teleport to="body">
    <div class="modal-scrim" :class="scrim" @mousedown.self="closable !== false && emit('close')">
      <div class="modal" :style="{ width: (width || 440) + 'px' }" role="dialog" aria-modal="true">
        <header v-if="title" class="modal-head">
          <div class="grow">
            <h3>{{ title }}</h3>
            <p v-if="subtitle">{{ subtitle }}</p>
          </div>
          <button v-if="closable !== false" class="btn ghost sm icon" aria-label="关闭" @click="emit('close')"><Icon name="x" /></button>
        </header>
        <div class="modal-body"><slot /></div>
        <footer v-if="$slots.footer" class="modal-foot"><slot name="footer" /></footer>
      </div>
    </div>
  </Teleport>
</template>
<style>
.modal-scrim { position: fixed; inset: 0; z-index: 100; background: var(--c-scrim); display: grid; place-items: center; animation: scrim-in var(--dur) var(--ease); -webkit-app-region: no-drag; }
.modal { max-width: calc(100vw - 48px); max-height: calc(100vh - 64px); display: flex; flex-direction: column; background: var(--c-surface); border-radius: 20px; box-shadow: var(--sh-pop); border: 1px solid var(--c-border); animation: modal-in var(--dur-slow) var(--ease); overflow: hidden; }
:root[data-theme="dark"] .modal { background: var(--n-100); }
.modal-head { display: flex; align-items: flex-start; gap: 12px; padding: 22px 22px 6px 26px; }
.modal-head h3 { font-family: var(--font-display); font-size: 21px; font-weight: 500; line-height: 1.3; }
.modal-head p { margin-top: 4px; font-size: var(--fs-13); color: var(--c-text-3); }
.modal-body { padding: 12px 26px 8px; overflow: auto; }
.modal-foot { display: flex; justify-content: flex-end; gap: 8px; padding: 16px 22px 22px; }
@keyframes scrim-in { from { opacity: 0; } }
@keyframes modal-in { from { opacity: 0; transform: translateY(8px) scale(.985); } }
</style>
