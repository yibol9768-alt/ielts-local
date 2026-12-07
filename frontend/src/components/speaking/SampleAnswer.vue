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
  for (const m of marks) { const v = props.sample.vocab![m.i]; out += esc(text.slice(pos, m.s)) + `<mark class="xp" title="${esc(v.zh + (v.note ? " · " + v.note : ""))}">${esc(text.slice(m.s, m.e))}</mark>`; pos = m.e; }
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
  <div class="sample">
    <div class="smp-head">
      <span class="band-chip"><b class="serif num">{{ sample.band || "7" }}</b><span>分示范</span></span>
      <MiniAudio :src="sample.audio" :text="sample.text" label="示范朗读" />
      <span class="grow" /><span class="muted num">{{ words }} 词</span>
    </div>
    <div class="smp-text selectable" v-html="html" />
    <div v-if="sample.vocab?.length" class="smp-vocab">
      <div class="label">好用表达</div>
      <div class="xp-list">
        <div v-for="v in sample.vocab" :key="v.en" class="xp-item">
          <div class="grow"><b class="serif">{{ v.en }}</b><span class="xp-zh">{{ v.zh }}</span><p v-if="v.note" class="note">{{ v.note }}</p></div>
          <button class="btn ghost sm icon" :class="{ starred: starred(v.en) }" :title="starred(v.en) ? '已在生词本（点击移除）' : '收进生词本'" @click="star(v.en)"><Icon :name="starred(v.en) ? 'check' : 'plus'" size="sm" /></button>
        </div>
      </div>
    </div>
    <div v-if="sample.tipsZh" class="smp-tip"><Icon name="spark" size="sm" /><div><b>答题思路</b><p>{{ sample.tipsZh }}</p></div></div>
  </div>
</template>
<style>
.sample { display: flex; flex-direction: column; gap: 14px; }
.smp-head { display: flex; align-items: center; gap: 12px; }
.smp-head .muted { font-size: var(--fs-12); }
.band-chip { display: inline-flex; align-items: baseline; gap: 3px; height: 30px; padding: 0 11px; border-radius: var(--r-full); background: var(--c-primary-soft); color: var(--c-primary); font-size: var(--fs-12); line-height: 30px; }
.band-chip b { font-size: 17px; font-weight: 600; }
.smp-text { font-family: var(--font-read); font-size: calc(16.5px * var(--text-scale)); line-height: 1.85; color: var(--c-text); }
.smp-text p { margin: 0 0 10px; } .smp-text p:last-child { margin: 0; }
.smp-text mark.xp { background: linear-gradient(transparent 58%, var(--c-primary-soft-2) 58%); color: inherit; border-radius: 2px; padding: 0 1px; cursor: help; }
.smp-vocab .label { margin-bottom: 8px; }
.xp-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 8px; }
.xp-item { display: flex; align-items: flex-start; gap: 6px; padding: 10px 8px 10px 14px; border-radius: var(--r-lg); background: var(--c-surface-2); border: 1px solid var(--c-divider); }
.xp-item b { font-weight: 500; font-size: 15.5px; margin-right: 8px; }
.xp-item .xp-zh { font-size: var(--fs-13); color: var(--c-text-2); }
.xp-item .note { font-size: var(--fs-12); color: var(--c-text-3); margin-top: 3px; line-height: 1.5; }
.xp-item .btn.starred { color: var(--c-correct-text); }
.smp-tip { display: flex; gap: 10px; padding: 12px 14px; border-radius: var(--r-lg); background: var(--c-warn-soft); color: var(--c-text); font-size: var(--fs-13); line-height: 1.7; }
.smp-tip > .ic { color: var(--c-warn); margin-top: 3px; }
.smp-tip b { font-weight: 600; margin-right: 6px; }
.smp-tip p { display: inline; }
</style>
