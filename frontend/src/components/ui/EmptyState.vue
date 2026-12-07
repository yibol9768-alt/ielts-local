<script setup lang="ts">
import Icon from "./Icon.vue";
defineProps<{ icon?: string; title: string; body?: string }>();
</script>
<template>
  <div class="empty">
    <div class="empty-ic"><Icon :name="icon || 'book'" size="xl" /></div>
    <h3>{{ title }}</h3>
    <p v-if="body">{{ body }}</p>
    <div v-if="$slots.default" class="empty-act"><slot /></div>
  </div>
</template>
<style>
.empty { display: flex; flex-direction: column; align-items: center; text-align: center; padding: 56px 24px; color: var(--c-text-2); }
.empty-ic { width: 56px; height: 56px; border-radius: 18px; display: grid; place-items: center; background: var(--c-surface-3); color: var(--c-text-2); margin-bottom: 18px; }
.empty h3 { font-family: var(--font-display); font-size: 22px; font-weight: 500; color: var(--c-text); }
.empty p { margin-top: 8px; max-width: 420px; line-height: 1.7; font-size: var(--fs-14); text-wrap: balance; }
.empty-act { margin-top: 22px; display: flex; gap: 10px; }
</style>
