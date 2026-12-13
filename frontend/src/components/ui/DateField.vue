<script setup lang="ts">
// 考试日期（PM-SPEC §2.4）：显示固定为“2027 年 2 月 1 日 周一”+“还有 56 天（约 8 周）”，不依赖系统区域设置。
// 点开是自己画的月历（最早今天 +7 天，之前置灰；顶部“4 周后 / 8 周后 / 12 周后”）。右边「还没定」：勾上后日期变灰，下面出现准备周数滑动条（2–26 周）。
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import Icon from "./Icon.vue";
import Slider from "./Slider.vue";
import { addDays, dayKey, daysBetween, parseDay, WEEK_ZH } from "@/lib/coach/dates";

const props = withDefaults(defineProps<{ modelValue: string; undecided: boolean; weeks: number; minDays?: number }>(), { minDays: 7 });
const emit = defineEmits<{ "update:modelValue": [v: string]; "update:undecided": [v: boolean]; "update:weeks": [v: number] }>();

const today = dayKey();
const minDate = computed(() => addDays(today, props.minDays));
const zh = (k: string) => { const d = parseDay(k); return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日 周${WEEK_ZH[d.getDay()]}`; };
const left = computed(() => daysBetween(today, props.modelValue));
const leftText = computed(() => (left.value <= 0 ? "日期已过" : `还有 ${left.value} 天（约 ${Math.max(1, Math.round(left.value / 7))} 周）`));

const open = ref(false);
const up = ref(false);
const root = ref<HTMLElement | null>(null);
const view = ref({ y: 0, m: 0 });
const cursor = ref(props.modelValue);
function show() {
  if (props.undecided) return;
  const d = parseDay(props.modelValue >= minDate.value ? props.modelValue : minDate.value);
  view.value = { y: d.getFullYear(), m: d.getMonth() }; cursor.value = dayKey(d);
  // 下方放不下（约 400px）且上方更宽裕时向上弹出
  const r = root.value?.querySelector('.df-btn')?.getBoundingClientRect();
  up.value = !!r && innerHeight - r.bottom < 400 && r.top > innerHeight - r.bottom;
  open.value = true;
  nextTick(() => focusCursor());
}
function close(refocus = false) { open.value = false; if (refocus) nextTick(() => root.value?.querySelector<HTMLElement>(".df-btn")?.focus()); }
const monthTitle = computed(() => `${view.value.y} 年 ${view.value.m + 1} 月`);
function shift(n: number) { const d = new Date(view.value.y, view.value.m + n, 1); view.value = { y: d.getFullYear(), m: d.getMonth() }; }
/** 周一开头的 6×7 格 */
const cells = computed(() => {
  const first = new Date(view.value.y, view.value.m, 1);
  const lead = (first.getDay() + 6) % 7;
  return Array.from({ length: 42 }, (_, i) => { const d = new Date(view.value.y, view.value.m, 1 - lead + i); const k = dayKey(d); return { k, n: d.getDate(), other: d.getMonth() !== view.value.m, dis: k < minDate.value, today: k === today }; });
});
const canPrev = computed(() => new Date(view.value.y, view.value.m, 1) > parseDay(minDate.value));
function pick(k: string) { if (k < minDate.value) return; emit("update:modelValue", k); close(true); }
function quick(w: number) { pick(addDays(today, w * 7)); }
function focusCursor() { root.value?.querySelector<HTMLElement>(`[data-day="${cursor.value}"]`)?.focus(); }
function gridKey(e: KeyboardEvent) {
  const map: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
  if (e.key in map) {
    e.preventDefault();
    const n = addDays(cursor.value, map[e.key]);
    if (n < minDate.value) return;
    cursor.value = n; const d = parseDay(n);
    if (d.getMonth() !== view.value.m || d.getFullYear() !== view.value.y) view.value = { y: d.getFullYear(), m: d.getMonth() };
    nextTick(focusCursor);
  } else if (e.key === "Escape") { e.preventDefault(); close(true); }
}
function outside(e: PointerEvent) { if (open.value && root.value && !root.value.contains(e.target as Node)) close(); }
watch(open, (v) => { if (v) document.addEventListener("pointerdown", outside, true); else document.removeEventListener("pointerdown", outside, true); });
onBeforeUnmount(() => document.removeEventListener("pointerdown", outside, true));
</script>

<template>
  <div ref="root" class="df" :class="{ off: undecided }">
    <div class="df-row">
      <button type="button" class="df-btn" :disabled="undecided" :aria-expanded="open" aria-haspopup="dialog" @click="open ? close() : show()" @keydown.esc="close()">
        <Icon name="flag" size="sm" />
        <span class="df-val">{{ zh(modelValue) }}</span>
        <span class="df-left num" :class="{ warn: !undecided && left < minDays }">{{ undecided ? "还没定" : leftText }}</span>
        <Icon name="chev-d" size="sm" class="df-chev" />
      </button>
      <label class="df-check"><input type="checkbox" :checked="undecided" @change="emit('update:undecided', ($event.target as HTMLInputElement).checked); close()" /><span class="df-box"><Icon name="check" size="xs" /></span>还没定</label>
    </div>

    <div v-if="open" class="df-pop pop" :class="{ up }" role="dialog" aria-label="选择考试日期">
      <div class="df-quick"><button v-for="w in [4, 8, 12]" :key="w" type="button" class="df-q" @click="quick(w)">{{ w }} 周后</button></div>
      <div class="df-head">
        <button type="button" class="btn ghost sm icon" :disabled="!canPrev" aria-label="上个月" @click="shift(-1)"><Icon name="chev-l" size="sm" /></button>
        <b class="num">{{ monthTitle }}</b>
        <button type="button" class="btn ghost sm icon" aria-label="下个月" @click="shift(1)"><Icon name="chev-r" size="sm" /></button>
      </div>
      <div class="df-grid" role="grid" @keydown="gridKey">
        <span v-for="w in ['一', '二', '三', '四', '五', '六', '日']" :key="w" class="df-wk">{{ w }}</span>
        <button
          v-for="c in cells" :key="c.k" type="button" class="df-day num" :data-day="c.k" :tabindex="c.k === cursor ? 0 : -1"
          :class="{ other: c.other, dis: c.dis, 'df-today': c.today, on: c.k === modelValue }" :disabled="c.dis" :aria-selected="c.k === modelValue" :aria-label="zh(c.k)"
          @click="pick(c.k)"
        >{{ c.n }}</button>
      </div>
      <p class="df-note">最早可选 {{ zh(minDate) }}，至少留出一周准备。</p>
    </div>

    <div v-if="undecided" class="df-weeks">
      <div class="label">准备多久</div>
      <Slider
        :model-value="weeks" :min="2" :max="26" :step="1" :big-step="4" :majors="[2, 8, 12, 16, 20, 26]" label="准备周数"
        :tick-label="(v) => `${v} 周`" :value-text="(v) => `${v} 周`" @update:model-value="(v) => v != null && emit('update:weeks', v)"
      >
        <template #display="{ value }"><div class="sl-big"><b class="serif num">{{ value }}</b><small>周</small></div></template>
      </Slider>
    </div>
  </div>
</template>
