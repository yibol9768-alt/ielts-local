<script setup lang="ts">
// 每周学习日（PM-SPEC §2.6）：7 个圆形开关（主色实底选中态）+「工作日」「每天」；至少留一天。
import { ref } from "vue";
import { WEEK_ZH } from "@/lib/coach/dates";

const props = defineProps<{ modelValue: number[] }>();
const emit = defineEmits<{ "update:modelValue": [v: number[]] }>();
const ORDER = [1, 2, 3, 4, 5, 6, 0];
const shake = ref(-1); const warn = ref(false);
let t: ReturnType<typeof setTimeout> | undefined;
function toggle(d: number) {
  const on = props.modelValue.includes(d);
  if (on && props.modelValue.length === 1) { shake.value = d; warn.value = true; clearTimeout(t); t = setTimeout(() => { shake.value = -1; warn.value = false; }, 1600); return; }
  emit("update:modelValue", on ? props.modelValue.filter((x) => x !== d) : [...props.modelValue, d].sort((a, b) => a - b));
}
const same = (a: number[]) => a.length === props.modelValue.length && a.every((x) => props.modelValue.includes(x));
</script>

<template>
  <div class="wd">
    <div class="wd-days" role="group" aria-label="每周哪几天学">
      <button v-for="d in ORDER" :key="d" type="button" class="wd-day" :class="{ on: modelValue.includes(d), shake: shake === d }" :aria-pressed="modelValue.includes(d)" :aria-label="`周${WEEK_ZH[d]}`" @click="toggle(d)">{{ WEEK_ZH[d] }}</button>
    </div>
    <div class="wd-quick">
      <button type="button" class="wd-q" :class="{ on: same([1, 2, 3, 4, 5]) }" @click="emit('update:modelValue', [1, 2, 3, 4, 5])">工作日</button>
      <button type="button" class="wd-q" :class="{ on: same([0, 1, 2, 3, 4, 5, 6]) }" @click="emit('update:modelValue', [0, 1, 2, 3, 4, 5, 6])">每天</button>
    </div>
    <p v-if="warn" class="wd-warn" role="status">至少留一天</p>
  </div>
</template>
