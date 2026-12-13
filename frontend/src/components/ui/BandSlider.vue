<script setup lang="ts">
// 目标分滑动条（PM-SPEC §2.2）：4.5–9.0，步长 0.5；大号版显示分数和 CEFR 对应等级，紧凑版（size="sm"）数值写在行尾。
import Slider from "./Slider.vue";

const props = withDefaults(defineProps<{ modelValue: number | null; size?: "lg" | "sm"; label?: string; min?: number; max?: number }>(), { size: "lg", min: 4.5, max: 9 });
const emit = defineEmits<{ "update:modelValue": [v: number] }>();
const fmt = (v: number) => v.toFixed(1);
/** IELTS 官方公布的 CEFR 对应关系 */
function cefr(v: number) { return v >= 8.5 ? "C2" : v >= 7 ? "C1" : v >= 5.5 ? "B2" : v >= 4 ? "B1" : "A2"; }
const majors = [5, 6, 7, 8, 9].filter((v) => v >= props.min && v <= props.max);
</script>

<template>
  <Slider
    :model-value="modelValue" :min="min" :max="max" :step="0.5" :big-step="1" :majors="majors" :size="size" :label="label ?? '目标总分'"
    :tick-label="(v) => String(v)" :value-text="(v) => `${fmt(v)} 分`" @update:model-value="(v) => v != null && emit('update:modelValue', v)"
  >
    <template #display="{ value }">
      <div class="sl-big"><b class="serif num">{{ value != null ? fmt(value) : "—" }}</b><small>分</small></div>
      <p v-if="value != null" class="sl-sub">约相当于欧洲语言共同参考框架 CEFR {{ cefr(value) }}</p>
    </template>
    <template #end="{ value }"><b v-if="size === 'sm'" class="sl-val num">{{ value != null ? fmt(value) : "—" }}</b></template>
  </Slider>
</template>
