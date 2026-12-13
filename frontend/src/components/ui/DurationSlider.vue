<script setup lang="ts">
// 每日时长（PM-SPEC §2.3）：15 分钟–4 小时，步长 15 分钟；取代“胶囊 + 自定义分钟”。
import Slider from "./Slider.vue";
import { durText } from "@/lib/firstrun";
import { fmtNum } from "@/lib/format";

defineProps<{ modelValue: number; summary?: string }>();
const emit = defineEmits<{ "update:modelValue": [v: number] }>();
const tick = (m: number) => (m < 60 ? `${fmtNum(m, 0)} 分` : `${fmtNum(m / 60, 1)} 小时`);
</script>

<template>
  <Slider
    :model-value="modelValue" :min="15" :max="240" :step="15" :big-step="60" :majors="[30, 60, 120, 180, 240]" label="每个学习日的学习时长"
    :tick-label="tick" :value-text="durText" @update:model-value="(v) => v != null && emit('update:modelValue', v)"
  >
    <template #display="{ value }">
      <div class="sl-big"><b class="serif num">{{ value != null && value >= 60 ? "约 " : "" }}{{ value != null ? durText(value) : "—" }}</b></div>
      <p v-if="summary" class="sl-sub">{{ summary }}</p>
    </template>
  </Slider>
  <p v-if="modelValue < 30" class="sl-hint">时间比较少，计划会以单词和单篇练习为主。</p>
  <p v-else-if="modelValue > 180" class="sl-hint">记得留出休息，计划会多排整套模考。</p>
</template>
