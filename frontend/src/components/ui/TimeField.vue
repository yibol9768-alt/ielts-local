<script setup lang="ts">
// 提醒时间（PM-SPEC §2.7）：24 小时制，固定显示“20:00”，不随系统显示 08:00 PM。时 0–23，分 00/15/30/45。
import { computed } from "vue";
import Icon from "./Icon.vue";

const props = defineProps<{ modelValue: string; disabled?: boolean; label?: string }>();
const emit = defineEmits<{ "update:modelValue": [v: string] }>();
const hh = computed(() => Number((props.modelValue || "20:00").split(":")[0]) || 0);
const mm = computed(() => Number((props.modelValue || "20:00").split(":")[1]) || 0);
const mins = computed(() => [...new Set([0, 15, 30, 45, mm.value])].sort((a, b) => a - b));
const p2 = (n: number) => String(n).padStart(2, "0");
const set = (h: number, m: number) => emit("update:modelValue", `${p2(h)}:${p2(m)}`);
</script>

<template>
  <div class="tf" :class="{ dis: disabled }">
    <Icon name="clock" size="sm" />
    <select class="tf-sel num" :value="hh" :disabled="disabled" :aria-label="`${label || '提醒时间'}：时`" @change="set(Number(($event.target as HTMLSelectElement).value), mm)">
      <option v-for="h in 24" :key="h - 1" :value="h - 1">{{ p2(h - 1) }}</option>
    </select>
    <span class="tf-colon">:</span>
    <select class="tf-sel num" :value="mm" :disabled="disabled" :aria-label="`${label || '提醒时间'}：分`" @change="set(hh, Number(($event.target as HTMLSelectElement).value))">
      <option v-for="m in mins" :key="m" :value="m">{{ p2(m) }}</option>
    </select>
  </div>
</template>
