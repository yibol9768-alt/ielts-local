<script setup lang="ts">
// 听力原文：按句分行、播放时逐词高亮；点句播放、单句复读、↑↓ 切句、空格播放/暂停
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { Article, Sentence } from "@/lib/types";

const props = defineProps<{
  article: Article; audio: HTMLAudioElement; blind: boolean; clickToPlay: boolean; repeat: number; // 0=连续播放
  answerMarks?: Record<number, { q: string; cls: string }[]>; zhMode?: "off" | "sentence" | "para"; zh?: Record<number, string>; focusSi?: number[];
}>();
const emit = defineEmits<{ sentence: [si: number] }>();
const host = ref<HTMLElement | null>(null);
const sentences = computed<Sentence[]>(() => props.article.paragraphs.flatMap((p) => p.sentences).filter((s) => s.start != null));
const curSi = ref<number | null>(null);
let repeatLeft = 0;
// 区间播放（多句答案）：从 from 播到 to；单句复读时整个区间复读，播到区间末尾回到 from
let range: { from: number; to: number; si: number[] } | null = null;
let words: { el: HTMLElement; start: number; end: number }[] = [];
let lastWord: HTMLElement | null = null;
let raf = 0;

function collect() {
  words = [...(host.value?.querySelectorAll<HTMLElement>(".w[data-s]") || [])].map((el) => ({ el, start: Number(el.dataset.s), end: Number(el.dataset.e) }));
}
function findWord(t: number) {
  let lo = 0, hi = words.length - 1, ans = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (words[mid].start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
  return ans >= 0 && t <= words[ans].end + 0.25 ? words[ans] : null;
}
function frame() {
  const t = props.audio.currentTime;
  const w = findWord(t);
  if (w?.el !== lastWord) { lastWord?.classList.remove("on"); w?.el.classList.add("on"); lastWord = w?.el || null; }
  // 拖动/跳到区间外：退出区间播放
  if (range && (t < range.from - 0.5 || t > range.to + 0.5)) range = null;
  const s = sentences.value.find((x) => t >= (x.start ?? 0) && t < (x.end ?? 0));
  const inRange = !!range && !!s && range.si.includes(s.index);
  if (s && s.index !== curSi.value && (inRange || !(props.repeat > 0 && curSi.value != null && repeatLeft > 0))) { curSi.value = s.index; scrollTo(s.index); }
  if (range) {
    if (props.repeat > 0 && !props.audio.paused && t >= range.to - 0.02) {
      if (repeatLeft > 1) { repeatLeft--; props.audio.currentTime = range.from; }
      else { props.audio.pause(); props.audio.currentTime = range.from; repeatLeft = props.repeat; }
    }
  } else if (props.repeat > 0 && curSi.value != null) {
    // 单句复读：播到句尾回到句首
    const cs = sentences.value.find((x) => x.index === curSi.value);
    if (cs && t >= (cs.end ?? 0) - 0.02) {
      if (repeatLeft > 1) { repeatLeft--; props.audio.currentTime = cs.start ?? 0; }
      else { props.audio.pause(); props.audio.currentTime = cs.start ?? 0; repeatLeft = props.repeat; }
    }
  }
  raf = requestAnimationFrame(frame);
}
function scrollTo(si: number) {
  const el = host.value?.querySelector<HTMLElement>(`.ts[data-si="${si}"]`);
  if (!el) return;
  const box = el.closest(".rv-scroll") as HTMLElement | null;
  if (!box) return;
  const r = el.getBoundingClientRect(), b = box.getBoundingClientRect();
  if (r.top < b.top + 40 || r.bottom > b.bottom - 60) box.scrollTo({ top: box.scrollTop + r.top - b.top - b.height / 3, behavior: "smooth" });
}
function playSentence(si: number) {
  const s = sentences.value.find((x) => x.index === si); if (!s) return;
  range = null;
  curSi.value = si; repeatLeft = props.repeat; scrollTo(si);
  props.audio.currentTime = s.start ?? 0;
  props.audio.play().catch(() => null);
}
/** 播放一段答案句（sentenceIndex 区间），from 指定从区间里的哪一句开始 */
function playRange(set: number[], from?: number) {
  const list = sentences.value.filter((x) => set.includes(x.index));
  if (!list.length) return;
  if (list.length === 1) { playSentence(list[0].index); return; }
  const first = list.find((x) => x.index === from) || list[0], last = list[list.length - 1];
  range = { from: first.start ?? 0, to: last.end ?? last.start ?? 0, si: list.map((x) => x.index) };
  curSi.value = first.index; repeatLeft = props.repeat; scrollTo(first.index);
  props.audio.currentTime = range.from;
  props.audio.play().catch(() => null);
}
function move(d: number) {
  range = null;
  const list = sentences.value; if (!list.length) return;
  const i = Math.max(0, list.findIndex((x) => x.index === curSi.value));
  const n = list[Math.max(0, Math.min(list.length - 1, i + d))];
  if (props.audio.paused) { curSi.value = n.index; repeatLeft = props.repeat; props.audio.currentTime = n.start ?? 0; scrollTo(n.index); } else playSentence(n.index);
}
function toggle() {
  if (props.audio.paused) {
    if (curSi.value == null && props.focusSi?.length) { playRange(props.focusSi); return; }
    repeatLeft = props.repeat || 0; props.audio.play().catch(() => null);
  } else props.audio.pause();
}
defineExpose({ playSentence, playRange, move, toggle });
function clickS(si: number) {
  emit("sentence", si);
  if (window.getSelection()?.toString()) return;
  if (props.clickToPlay) playSentence(si); else { curSi.value = si; }
}
watch(() => props.repeat, (r) => { repeatLeft = r; });
watch(() => props.article, () => nextTick(collect));
onMounted(() => { collect(); raf = requestAnimationFrame(frame); });
onBeforeUnmount(() => cancelAnimationFrame(raf));
const ans = computed(() => new Set(Object.keys(props.answerMarks || {}).map(Number)));
const focus = computed(() => new Set(props.focusSi || []));
function fmt(t?: number) { if (t == null) return ""; const m = Math.floor(t / 60), s = Math.floor(t % 60); return `${m}:${String(s).padStart(2, "0")}`; }
</script>
<template>
  <div ref="host" class="transcript" :class="{ blind }">
    <div v-for="(p, pi) in article.paragraphs" :key="pi" class="tp">
      <div v-for="s in p.sentences" :key="s.index" class="ts" :data-si="s.index" :class="{ cur: curSi === s.index, ans: ans.has(s.index), focus: focus.has(s.index) }" @click="clickS(s.index)">
        <span class="tt num">{{ fmt(s.start) }}</span>
        <div class="tx">
          <span v-for="m in answerMarks?.[s.index] || []" :key="m.q" class="qref" :class="m.cls">{{ m.q }}</span>
          <template v-if="s.words?.length"><span v-for="(w, wi) in s.words" :key="wi" class="w" :data-s="w.start" :data-e="w.end">{{ w.text }}</span></template>
          <template v-else>{{ s.text }}</template>
          <span v-if="zhMode !== 'off' && zh?.[s.index]" class="zh">{{ zh[s.index] }}</span>
        </div>
      </div>
    </div>
  </div>
</template>
<style>
.transcript { font-family: var(--font-read); font-size: calc(var(--fs-17) * .94 * var(--text-scale)); line-height: 1.75; }
.ts { display: grid; grid-template-columns: 44px 1fr; gap: 8px; padding: 6px 10px 6px 4px; border-radius: 10px; margin: 0 -10px 2px -4px; cursor: pointer; transition: background var(--dur-fast); position: relative; }
.ts:hover { background: var(--c-hover); }
.ts::before { content: ""; position: absolute; left: -10px; top: 10px; bottom: 10px; width: 3px; border-radius: 2px; background: transparent; }
.ts.cur::before { background: var(--c-primary); }
.ts.cur { background: var(--c-bg); }
.tt { font-family: var(--font-ui); font-size: var(--fs-11); color: var(--c-text-4); padding-top: 6px; text-align: right; }
.ts.ans .tx { text-decoration: underline; text-decoration-color: var(--c-primary-soft-2); text-decoration-thickness: 2px; text-underline-offset: 5px; }
.ts.focus .tx { background: var(--c-hl-answer); box-shadow: 0 0 0 3px var(--c-hl-answer); border-radius: 4px; text-decoration: none; }
.w { border-radius: 3px; transition: background 80ms, color 80ms; }
.w.on { background: var(--c-primary-fill, var(--c-primary)); color: var(--c-on-primary); box-shadow: 0 0 0 2px var(--c-primary-fill, var(--c-primary)); }
.transcript .zh { display: inline-block; width: 100%; text-decoration: none; }
.transcript.blind .tx .w, .transcript.blind .tx { color: transparent; text-shadow: 0 0 9px var(--n-400); }
.transcript.blind .ts.cur .w.on { color: transparent; }
.transcript.blind .qref, .transcript.blind .zh { color: initial; text-shadow: none; }
</style>
