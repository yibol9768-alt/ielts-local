<script setup lang="ts">
// 通用滑动条（PM-SPEC §2.1）：拖动、点轨道跳到最近的步长；滚轮不响应（防误改）；←/→ 一步，PageUp/PageDown 大步，Home/End 到两端。
// nullable：允许“空值”（轨道虚线、没有滑块），点轨道或按方向键后出现滑块。样式在 styles/setup.css（.sl-*）。
import { computed, ref } from "vue";

const props = withDefaults(defineProps<{
  modelValue: number | null; min: number; max: number; step: number;
  bigStep?: number; majors?: number[]; tickLabel?: (v: number) => string; valueText?: (v: number) => string;
  size?: "lg" | "sm"; label?: string; nullable?: boolean; nullText?: string; nullStart?: number; disabled?: boolean; dots?: boolean;
}>(), { size: "lg", nullText: "不确定", dots: undefined });
const emit = defineEmits<{ "update:modelValue": [v: number | null] }>();

const inner = ref<HTMLElement | null>(null);
const decimals = computed(() => (String(props.step).split(".")[1] || "").length);
const snap = (v: number) => { const n = Math.round((v - props.min) / props.step); return Number(Math.min(props.max, Math.max(props.min, props.min + n * props.step)).toFixed(decimals.value)); };
const pct = (v: number) => ((v - props.min) / (props.max - props.min)) * 100;
const value = computed(() => (props.modelValue == null ? null : snap(props.modelValue)));
const count = computed(() => Math.round((props.max - props.min) / props.step) + 1);
const showDots = computed(() => props.dots ?? count.value <= 40);
const points = computed(() => Array.from({ length: count.value }, (_, i) => Number((props.min + i * props.step).toFixed(decimals.value))));
const majorSet = computed(() => new Set(props.majors || []));
const text = (v: number) => (props.valueText ? props.valueText(v) : String(v));

function set(v: number | null) { if (props.disabled) return; const n = v == null ? null : snap(v); if (n !== props.modelValue) emit("update:modelValue", n); }
function fromX(x: number) { const r = inner.value!.getBoundingClientRect(); const t = Math.min(1, Math.max(0, (x - r.left) / (r.width || 1))); return props.min + t * (props.max - props.min); }
let dragging = false;
function down(e: PointerEvent) {
  if (props.disabled || e.button !== 0 || !inner.value) return;
  dragging = true; (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId); set(fromX(e.clientX));
}
function move(e: PointerEvent) { if (dragging) set(fromX(e.clientX)); }
function up(e: PointerEvent) { dragging = false; (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId); }
function key(e: KeyboardEvent) {
  if (props.disabled) return;
  const big = props.bigStep ?? props.step * Math.max(2, Math.round(count.value / 6));
  const start = value.value ?? props.nullStart ?? snap((props.min + props.max) / 2);
  const map: Record<string, number> = { ArrowLeft: -props.step, ArrowDown: -props.step, ArrowRight: props.step, ArrowUp: props.step, PageDown: -big, PageUp: big };
  if (e.key in map) set(value.value == null ? start : start + map[e.key]);
  else if (e.key === "Home") set(props.min);
  else if (e.key === "End") set(props.max);
  else if ((e.key === "Backspace" || e.key === "Delete") && props.nullable) set(null);
  else return;
  e.preventDefault();
}
/** 刻度文字：两端贴边对齐，不出界 */
const labelStyle = (v: number) => { const p = pct(v); return { left: `${p}%`, transform: p <= 0 ? "none" : p >= 100 ? "translateX(-100%)" : "translateX(-50%)" }; };
</script>

<template>
  <div class="sl" :class="[size, { 'sl-empty': value == null, dis: disabled }]">
    <div v-if="size === 'lg' && $slots.display" class="sl-display"><slot name="display" :value="value" /></div>
    <div class="sl-row">
      <span v-if="size === 'sm' && label" class="sl-label">{{ label }}</span>
      <div
        class="sl-track" role="slider" :tabindex="disabled ? -1 : 0" :aria-label="label" :aria-disabled="disabled || undefined"
        :aria-valuemin="min" :aria-valuemax="max" :aria-valuenow="value ?? undefined" :aria-valuetext="value == null ? nullText : text(value)"
        @pointerdown="down" @pointermove="move" @pointerup="up" @pointercancel="up" @keydown="key"
      >
        <div ref="inner" class="sl-inner">
          <div class="sl-rail" />
          <i v-if="value != null" class="sl-fill" :style="{ width: pct(value) + '%' }" />
          <template v-if="showDots"><span v-for="v in points" :key="v" class="sl-dot" :class="{ on: value != null && v <= value, major: majorSet.has(v) }" :style="{ left: pct(v) + '%' }" /></template>
          <span v-if="value != null" class="sl-thumb" :style="{ left: pct(value) + '%' }" />
        </div>
      </div>
      <slot name="end" :value="value" />
    </div>
    <div v-if="size === 'lg' && majors?.length" class="sl-ticks" aria-hidden="true">
      <span v-for="v in majors" :key="v" :class="{ on: value === v }" :style="labelStyle(v)">{{ tickLabel ? tickLabel(v) : v }}</span>
    </div>
  </div>
</template>
