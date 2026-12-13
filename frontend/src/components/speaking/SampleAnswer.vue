<script setup lang="ts">
// 示范回答：分数段、可播放的示范音频、文中高亮好用表达（悬停看中文）、表达清单（可收进生词本）、中文思路
import { computed } from "vue";
import Icon from "@/components/ui/Icon.vue";
import MiniAudio from "@/components/MiniAudio.vue";
import { isStarred, loadVocab, lookupWord, toggleStar, vs } from "@/lib/vocab/store";
import { toast } from "@/lib/overlay";
import type { Sample } from "@/lib/speaking";
const props = defineProps<{ sample: Sample; source?: string }>();
const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
// 表达里的 “…”、sb/sth 是占位，取最长的一段字面去原文里找
function needle(en: string) { return en.split(/…|\.\.\.|\bsb\b|\bsth\b|\bA\b|\bB\b/).map((x) => x.trim()).sort((a, b) => b.length - a.length)[0] || en; }
const html = computed(() => {
  const text = props.sample.text; const marks: { s: number; e: number; i: number }[] = [];
  (props.sample.vocab || []).forEach((v, i) => {
    const n = needle(v.en); if (n.length < 3) return;
    const at = text.toLowerCase().indexOf(n.toLowerCase());
    if (at >= 0 && !marks.some((m) => at < m.e && at + n.length > m.s)) marks.push({ s: at, e: at + n.length, i });
  });
  marks.sort((a, b) => a.s - b.s);
  let out = ""; let pos = 0;
  for (const m of marks) { const v = props.sample.vocab![m.i]; out += esc(text.slice(pos, m.s)) + `<mark class="spk-xp" title="${esc(v.zh + (v.note ? " · " + v.note : ""))}">${esc(text.slice(m.s, m.e))}</mark>`; pos = m.e; }
  out += esc(text.slice(pos));
  return out.split(/\n\s*\n/).map((p) => `<p>${p.replace(/\n/g, "<br>")}</p>`).join("");
});
const words = computed(() => (props.sample.text.match(/[A-Za-z’'-]+/g) || []).length);
async function star(en: string) {
  if (!vs.loaded) await loadVocab();
  const one = !/\s/.test(en.trim()) ? lookupWord(en.trim()) : null;
  const on = toggleStar(en.trim(), one, { title: props.source || "口语示范回答" });
  toast(on ? `已收进生词本：${en}` : `已从生词本移除：${en}`, on ? "ok" : "info");
}
const starred = (en: string) => { void vs.stamp; void Object.keys(vs.stars).length; const one = !/\s/.test(en.trim()) ? lookupWord(en.trim()) : null; return isStarred(one, en.trim()); };
</script>
<template>
  <div class="spk-sample">
    <div class="spk-smp-head">
      <span class="spk-band-chip"><b class="serif num">{{ sample.band || "7" }}</b><span>分示范</span></span>
      <MiniAudio :src="sample.audio" :text="sample.text" label="示范朗读" />
      <span class="grow" /><span class="muted num">{{ words }} 词</span>
    </div>
    <div class="spk-smp-text selectable" lang="en" v-html="html" />
    <div v-if="sample.vocab?.length" class="spk-smp-vocab">
      <div class="label">好用表达</div>
      <div class="spk-xp-list">
        <div v-for="v in sample.vocab" :key="v.en" class="spk-xp-item">
          <div class="grow"><b class="serif" lang="en">{{ v.en }}</b><span class="spk-xp-zh">{{ v.zh }}</span><p v-if="v.note" class="spk-xp-note">{{ v.note }}</p></div>
          <button type="button" class="btn ghost sm icon" :class="{ 'spk-starred': starred(v.en) }" :title="starred(v.en) ? '已在生词本（点击移除）' : '收进生词本'" :aria-label="starred(v.en) ? `从生词本移除 ${v.en}` : `把 ${v.en} 收进生词本`" :aria-pressed="starred(v.en)" @click="star(v.en)"><Icon :name="starred(v.en) ? 'check' : 'plus'" size="sm" /></button>
        </div>
      </div>
    </div>
    <div v-if="sample.tipsZh" class="spk-smp-tip"><Icon name="spark" size="sm" /><div><b>答题思路</b><p>{{ sample.tipsZh }}</p></div></div>
  </div>
</template>
<style>
.spk-sample { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.spk-smp-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; }
.spk-smp-head .muted { font-size: var(--fs-12); white-space: nowrap; flex: none; }
.spk-smp-head .mini-audio { min-width: 0; max-width: 100%; }
.spk-band-chip { display: inline-flex; align-items: baseline; gap: 3px; height: 30px; padding: 0 12px; border-radius: var(--r-full); background: var(--c-primary-soft); color: var(--c-primary-text); font-size: var(--fs-12); line-height: 30px; flex: none; }
.spk-band-chip b { font-size: 17px; font-weight: 600; }
.spk-smp-text { font-family: var(--font-read); font-size: calc(16.5px * var(--text-scale)); line-height: 1.85; color: var(--c-text); min-width: 0; overflow-wrap: anywhere; }
.spk-smp-text p { margin: 0 0 10px; } .spk-smp-text p:last-child { margin: 0; }
.spk-smp-text mark.spk-xp { background: linear-gradient(transparent 58%, var(--c-primary-soft-2) 58%); color: inherit; border-radius: 2px; padding: 0 1px; cursor: help; overflow-wrap: anywhere; }
.spk-smp-vocab .label { margin-bottom: 8px; }
.spk-xp-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(240px, 100%), 1fr)); gap: 8px; }
.spk-xp-item { display: flex; align-items: flex-start; gap: 6px; padding: 10px 6px 10px 14px; border-radius: var(--r-lg); background: var(--c-surface-2); border: 1px solid var(--c-divider); min-width: 0; transition: border-color var(--dur-fast) var(--ease); }
.spk-xp-item:hover { border-color: var(--c-border-strong); }
.spk-xp-item > .grow { padding-top: 3px; min-width: 0; overflow-wrap: anywhere; }
.spk-xp-item .btn { flex: none; }
.spk-xp-item b { font-weight: 500; font-size: 15.5px; margin-right: 8px; line-height: 1.4; overflow-wrap: anywhere; }
.spk-xp-item .spk-xp-zh { font-size: var(--fs-13); color: var(--c-text-2); overflow-wrap: anywhere; }
.spk-xp-item .spk-xp-note { font-size: var(--fs-12); color: var(--c-text-3); margin-top: 3px; line-height: 1.5; overflow-wrap: anywhere; }
.spk-xp-item .btn.spk-starred { color: var(--c-correct-text); }
.spk-smp-tip { display: flex; gap: 10px; padding: 12px 16px; border-radius: var(--r-lg); background: var(--c-warn-soft); color: var(--c-text); font-size: var(--fs-13); line-height: 1.75; min-width: 0; }
.spk-smp-tip > .ic { color: var(--c-warn-text); margin-top: 4px; flex: none; }
.spk-smp-tip > div { min-width: 0; overflow-wrap: anywhere; }
.spk-smp-tip b { display: block; font-weight: 600; margin-bottom: 2px; }
.spk-smp-tip p { color: var(--c-text); }
@media (max-width: 720px) {
  .spk-xp-list { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 480px) {
  .spk-smp-head { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 8px 10px; }
  .spk-smp-head .spk-band-chip { grid-column: 1; grid-row: 1; }
  .spk-smp-head > .grow { display: none; }
  .spk-smp-head .muted { grid-column: 3; grid-row: 1; justify-self: end; }
  .spk-smp-head .mini-audio { grid-column: 1 / -1; grid-row: 2; justify-self: start; }
}
</style>
