<script setup lang="ts">
// 听力原文：按句分行、播放时逐词高亮；点句播放、单句复读、↑↓ 切句、空格播放/暂停
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { Article, Sentence } from "@/lib/types";
import { inject } from "vue";
import { CTX } from "@/exam/ctx";
import { SEEK_EVENT } from "@/exam/audio";

const props = defineProps<{
  article: Article; audio: HTMLAudioElement; blind: boolean; clickToPlay: boolean; repeat: number; // 0=连续播放
  answerMarks?: Record<number, { q: string; cls: string }[]>; zhMode?: "off" | "sentence" | "para"; zh?: Record<number, string>; focusSi?: number[];
}>();
const emit = defineEmits<{ sentence: [si: number] }>();
const host = ref<HTMLElement | null>(null);
// 题包按句号切句，「Mrs.」「Dr.」这类称谓缩写也被切开（…taught by Mrs. / Oliver, …）。这里只在显示和播放时把它和下一句并成一行，
// 题包里的句号不变：并进来的句子用 alias 指到这一行的首句号，答案句、题号徽标、译文都按原句号映射过来。
type Row = Sentence & { members: number[] };
const ABBR = /(?:^|[\s(])(?:Mr|Mrs|Ms|Dr|Prof)\.$/;
const rowsOf = (paras: Article["paragraphs"]) => paras.map((p) => {
  const out: Row[] = [];
  for (const x of p.sentences) {
    const prev = out[out.length - 1];
    if (prev && ABBR.test(prev.text.trim()) && x.start != null && prev.start != null) {
      prev.text = `${prev.text.trimEnd()} ${x.text.trimStart()}`; prev.end = x.end ?? prev.end;
      prev.words = [...(prev.words || []), ...(x.words || [])]; prev.members.push(x.index);
    } else out.push({ ...x, words: x.words ? [...x.words] : x.words, members: [x.index] });
  }
  return out;
});
const rows = computed(() => rowsOf(props.article.paragraphs));
const alias = computed(() => { const m = new Map<number, number>(); for (const p of rows.value) for (const r of p) for (const i of r.members) m.set(i, r.index); return m; });
const head = (si: number) => alias.value.get(si) ?? si;
const sentences = computed<Row[]>(() => rows.value.flat().filter((s) => s.start != null));
const marksOf = (r: Row) => r.members.flatMap((i) => props.answerMarks?.[i] || []);
const zhOf = (r: Row) => r.members.map((i) => props.zh?.[i]).filter(Boolean).join(" ");
const curSi = ref<number | null>(null);
let repeatLeft = 0;
// 区间播放（多句答案）：从 from 播到 to；单句复读时整个区间复读，播到区间末尾回到 from
let range: { from: number; to: number; si: number[] } | null = null;
// 「播放答案句」：连续播放模式下播到这里就停（单句复读模式照旧按次数复读后停）；用户拖动、点句、切句后失效
let stopAt: number | null = null;
let words: { el: HTMLElement; start: number; end: number }[] = [];
let lastWord: HTMLElement | null = null;
let raf = 0;
let userSought = false;
let cancelPendingSeek: (() => void) | null = null;
function clearPendingSeek() {
  if (cancelPendingSeek) { const fn = cancelPendingSeek; cancelPendingSeek = null; fn(); }
}
function hasRealAudio() {
  return typeof props.audio.hasAttribute !== "function" || Boolean(props.audio.src || props.audio.currentSrc);
}
function seekAndPlay(target: number, autoplay: boolean) {
  clearPendingSeek();
  if (!hasRealAudio()) return;
  const go = () => {
    cancelPendingSeek = null;
    if (!hasRealAudio()) return;
    props.audio.currentTime = target;
    if (autoplay) props.audio.play().catch(() => null);
  };
  if (typeof props.audio.readyState === "number" && props.audio.readyState < 1) {
    cancelPendingSeek = () => props.audio.removeEventListener("loadedmetadata", go);
    props.audio.addEventListener("loadedmetadata", go, { once: true });
    return;
  }
  go();
}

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
  if (stopAt != null && props.repeat === 0 && !props.audio.paused && t >= stopAt - 0.02) { props.audio.pause(); stopAt = null; }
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
// 用户拖/点进度条或按键跳转（player.seek 同步发 SEEK_EVENT）：退出区间播放，当前句改成落点所在句，复读从这句重新数。
// 否则单句复读开着时拖过句尾，下一帧就被拉回原句句首。
function onUserSeek() {
  clearPendingSeek();
  userSought = true;
  const t = props.audio.currentTime;
  range = null; stopAt = null; repeatLeft = props.repeat;
  curSi.value = sentences.value.find((x) => t >= (x.start ?? 0) && t < (x.end ?? 0))?.index ?? null;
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
  si = head(si);
  const s = sentences.value.find((x) => x.index === si); if (!s) return;
  range = null; stopAt = null; userSought = false;
  curSi.value = si; repeatLeft = props.repeat; scrollTo(si);
  seekAndPlay(s.start ?? 0, true);
}
/** 播放一段答案句（sentenceIndex 区间），from 指定从区间里的哪一句开始；once：连续播放模式下播完这段就停 */
function playRange(set: number[], from?: number, once = false) {
  set = set.map(head); if (from != null) from = head(from);
  const list = sentences.value.filter((x) => set.includes(x.index));
  if (!list.length) return;
  const end = list[list.length - 1].end ?? null;
  if (list.length === 1) { playSentence(list[0].index); if (once) stopAt = end; return; }
  const first = list.find((x) => x.index === from) || list[0], last = list[list.length - 1];
  range = { from: first.start ?? 0, to: last.end ?? last.start ?? 0, si: list.map((x) => x.index) };
  curSi.value = first.index; repeatLeft = props.repeat; userSought = false; scrollTo(first.index);
  stopAt = once ? end : null;
  seekAndPlay(range.from, true);
}
function move(d: number) {
  range = null; stopAt = null; userSought = false;
  const list = sentences.value; if (!list.length) return;
  const i = Math.max(0, list.findIndex((x) => x.index === curSi.value));
  const n = list[Math.max(0, Math.min(list.length - 1, i + d))];
  if (props.audio.paused) { curSi.value = n.index; repeatLeft = props.repeat; seekAndPlay(n.start ?? 0, false); scrollTo(n.index); } else playSentence(n.index);
}
function toggle() {
  if (!hasRealAudio()) return;
  if (props.audio.paused) {
    if (curSi.value == null && !userSought && props.audio.currentTime < 0.05 && props.focusSi?.length) { playRange(props.focusSi); return; }
    repeatLeft = props.repeat || 0; props.audio.play().catch(() => null);
  } else props.audio.pause();
}
defineExpose({ playSentence, playRange, move, toggle });
// 题号徽标：跳到这道题的解析（解析页提供 ctx.jumpTo）
const ectx = inject(CTX, null);
function jump(q: string) { ectx?.jumpTo?.(q); }
function clickS(si: number) {
  emit("sentence", si);
  if (window.getSelection()?.toString()) return;
  if (props.clickToPlay) playSentence(si); else { curSi.value = si; }
}
watch(() => props.repeat, (r) => { repeatLeft = r; });
watch(() => props.article, () => { clearPendingSeek(); userSought = false; range = null; stopAt = null; curSi.value = null; nextTick(collect); });
onMounted(() => { collect(); raf = requestAnimationFrame(frame); props.audio.addEventListener(SEEK_EVENT, onUserSeek); });
onBeforeUnmount(() => { clearPendingSeek(); cancelAnimationFrame(raf); props.audio.removeEventListener(SEEK_EVENT, onUserSeek); });
const ans = computed(() => new Set(Object.keys(props.answerMarks || {}).map((k) => head(Number(k)))));
const focus = computed(() => new Set((props.focusSi || []).map(head)));
function fmt(t?: number) { if (t == null) return ""; const m = Math.floor(t / 60), s = Math.floor(t % 60); return `${m}:${String(s).padStart(2, "0")}`; }
</script>
<template>
  <div ref="host" class="rt-transcript" :class="{ blind }">
    <div v-for="(p, pi) in rows" :key="pi" class="tp">
      <div v-for="s in p" :key="s.index" class="ts" :data-si="s.index" :class="{ cur: curSi === s.index, ans: ans.has(s.index), focus: focus.has(s.index) }" @click="clickS(s.index)">
        <span class="tt num">{{ fmt(s.start) }}</span>
        <div class="tx">
          <i v-for="m in s.members.slice(1)" :key="`a${m}`" class="ts-alias" :data-si="m" aria-hidden="true" />
          <button v-for="m in marksOf(s)" :key="m.q" type="button" class="qref qjump" :class="m.cls" :aria-label="`第 ${m.q} 题，跳到解析`" :title="`第 ${m.q} 题，跳到解析`" @click.stop="jump(m.q)">{{ m.q }}</button>
          <template v-if="s.words?.length"><span v-for="(w, wi) in s.words" :key="wi" class="w" :data-s="w.start" :data-e="w.end">{{ w.text }}</span></template>
          <template v-else>{{ s.text }}</template>
          <span v-if="zhMode !== 'off' && zhOf(s)" class="zh">{{ zhOf(s) }}</span>
        </div>
      </div>
    </div>
  </div>
</template>
<style>
.rt-transcript { font-family: var(--font-read); font-size: calc(var(--fs-17) * .94 * var(--text-scale)); line-height: 1.75; }
.ts { display: grid; grid-template-columns: 44px 1fr; gap: 8px; padding: 6px 10px 6px 4px; border-radius: 10px; margin: 0 -10px 2px -4px; cursor: pointer; transition: background var(--dur-fast); position: relative; }
.ts:hover { background: var(--c-hover); }
.ts::before { content: ""; position: absolute; left: -10px; top: 10px; bottom: 10px; width: 3px; border-radius: 2px; background: transparent; }
.ts.cur::before { background: var(--c-primary); }
.ts.cur { background: var(--c-bg); }
.tt { font-family: var(--font-ui); font-size: var(--fs-11); color: var(--c-text-4); padding-top: 6px; text-align: right; }
.ts.ans .tx { text-decoration: underline; text-decoration-color: var(--c-primary-soft-2); text-decoration-thickness: 2px; text-underline-offset: 5px; }
.ts.focus .tx { background: var(--c-hl-answer); box-shadow: 0 0 0 3px var(--c-hl-answer); border-radius: 4px; text-decoration: none; }
.ts-alias { position: absolute; width: 0; height: 0; overflow: hidden; }
.w { border-radius: 3px; transition: background 80ms, color 80ms; }
.w.on { background: var(--c-primary-fill, var(--c-primary)); color: var(--c-on-primary); box-shadow: 0 0 0 2px var(--c-primary-fill, var(--c-primary)); }
.rt-transcript .zh { display: inline-block; width: 100%; text-decoration: none; }
.rt-transcript.blind .tx .w, .rt-transcript.blind .tx { color: transparent; text-shadow: 0 0 9px var(--n-400); }
.rt-transcript.blind .ts.cur .w.on { color: transparent; }
.rt-transcript.blind .qref, .rt-transcript.blind .zh { color: initial; text-shadow: none; }
</style>
