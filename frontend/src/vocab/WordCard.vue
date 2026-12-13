<script setup lang="ts">
// 单词详情卡：学习页、单词本、做题/解析划词查词共用
import { computed, ref, watch } from "vue";
import Icon from "@/components/ui/Icon.vue";
import Modal from "@/components/ui/Modal.vue";
import { api, mediaUrl } from "@/lib/api";
import { parseArticle } from "@/lib/article";
import { speak } from "@/lib/vocab/speech";
import { posLabel } from "@/lib/vocab/quiz";
import { isStarred, toggleStar, vs, statusOf, type Entry } from "@/lib/vocab/store";
import { toast } from "@/lib/overlay";
import AiChat from "@/components/AiChat.vue";
import type { Exam } from "@/lib/types";
import { reveal } from "@/lib/scroll";

const props = defineProps<{ entry: Entry; compact?: boolean; source?: { title?: string; unitId?: string; text?: string } }>();
const accent = ref<"en-GB" | "en-US">(vs.settings.accent);
const e = computed(() => props.entry);
const groups = computed(() => {
  const m: { pos: string; items: { zh: string; common?: boolean }[] }[] = [];
  for (const s of e.value.senses) { const g = m.find((x) => x.pos === s.partOfSpeech) || (m.push({ pos: s.partOfSpeech, items: [] }), m[m.length - 1]); g.items.push({ zh: s.zh, common: s.ieltsCommon }); }
  return m;
});
const audioUrl = (a?: string) => e.value.audio?.[a || accent.value]?.url || e.value.audio?.["en-GB"]?.url || e.value.audio?.["en-US"]?.url || null;
function say(slow = false) { speak(e.value.headword, { url: audioUrl(), accent: accent.value, slow }); }
function sayEx(ex: { en: string; audio?: Record<string, { url: string }> }) { speak(ex.en, { url: ex.audio?.["en-GB"]?.url || null, accent: "en-GB" }); }
function hl(text: string, form?: string) {
  const f = form || e.value.headword;
  const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));
  return esc(text).replace(new RegExp(`\\b(${f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})\\b`, "i"), "<b>$1</b>");
}
const pic = computed(() => mediaUrl(e.value.imageRef?.url));
const picBad = ref(false);
watch(() => e.value.id, () => { picBad.value = false; });
const starred = computed(() => (vs.stamp, isStarred(e.value)));
const starTick = ref(0);
function star() { const on = toggleStar(e.value.headword, e.value, props.source); starTick.value++; toast(on ? `已加入生词本：${e.value.headword}` : "已移出生词本", "ok"); }
const st = computed(() => (starTick.value, vs.cards[e.value.id], statusOf(e.value.id)));
const forms = computed(() => [...new Set([e.value.headword, e.value.lemma, ...Object.entries(e.value.forms || {}).filter(([k]) => !["0", "1"].includes(k)).map(([, v]) => v)].filter(Boolean).map((x) => String(x).toLowerCase()))]);

// 真题例句
const corpus = ref<{ unitId: string; partId: string; title: string; channel: string; sentenceIndex: number; text: string; form: string }[]>([]);
const corpusTotal = ref(0);
watch(() => e.value.id, async () => {
  corpus.value = []; corpusTotal.value = 0;
  try { const r = await api.get<{ list: typeof corpus.value; total: number }>("/local/vocab/corpus", { forms: forms.value.join(","), limit: props.compact ? 2 : 4 }); corpus.value = r.list; corpusTotal.value = r.total; } catch { /* 无题包 */ }
}, { immediate: true });
const src = ref<null | { title: string; paras: { si: number; text: string }[][]; si: number }>(null);
async function openSource(c: (typeof corpus.value)[number]) {
  try {
    const ex = await api.get<Exam>(`/practice/v1/units/${c.unitId}/exam`);
    const part = ex.parts.find((p) => String(p.id) === c.partId) || ex.parts[0];
    const art = parseArticle(part);
    src.value = { title: c.title, si: c.sentenceIndex, paras: (art?.paragraphs || []).map((p) => p.sentences.map((s) => ({ si: s.index, text: (p.label && s === p.sentences[0] ? `${p.label}  ` : "") + s.text }))) };
    setTimeout(() => reveal(document.querySelector(".src-modal .on"), { block: "center" }), 80);
  } catch { toast("打不开原文", "error"); }
}
const aiOpen = ref(false);
const aiActions = computed(() => [
  { label: "AI 助记", path: "/vocab/assist", body: { word: e.value.headword, type: "mnemonic" }, prompt: `给 ${e.value.headword} 编个助记` },
  { label: "近义辨析", path: "/vocab/assist", body: { word: e.value.headword, type: "synonym" }, prompt: `${e.value.headword} 和近义词怎么区分` },
  { label: "常用搭配", path: "/vocab/assist", body: { word: e.value.headword, type: "collocation" }, prompt: `${e.value.headword} 的常用搭配` }
]);
const rel = computed(() => [
  { k: "同义", list: e.value.synonyms || [] }, { k: "近义", list: e.value.near || [] }, { k: "反义", list: e.value.antonyms || [] }
].filter((x) => x.list.length));
</script>

<template>
  <article class="wcard" :class="{ compact }">
    <header class="wc-head">
      <div v-if="pic && !picBad" class="wc-pic" :title="e.imageRef?.sourceId === 'openmoji' ? '插图：OpenMoji（CC BY-SA 4.0）' : '插图'"><img :src="pic" alt="" draggable="false" @error="picBad = true" /></div>
      <div class="grow">
        <h2 class="wc-word">{{ e.headword }}</h2>
        <div class="wc-pron">
          <span v-if="e.phonetic" class="ph">/{{ e.phonetic }}/</span>
          <div class="seg sm acc"><button :class="{ on: accent === 'en-GB' }" @click="accent = 'en-GB'; say()">英</button><button :class="{ on: accent === 'en-US' }" @click="accent = 'en-US'; say()">美</button></div>
          <button class="btn ghost sm icon" title="朗读" @click="say()"><Icon name="vol" size="sm" /></button>
          <button class="btn ghost sm" title="慢速朗读" @click="say(true)">慢速</button>
        </div>
      </div>
      <div class="wc-side">
        <span v-if="st.label !== '未学'" class="tag" :class="st.cls === 'ok' ? 'ok' : st.cls === 'kill' ? 'primary' : ''">{{ st.label }}</span>
        <button class="btn sm" :class="{ soft: starred }" @click="star"><Icon name="plus" size="sm" />{{ starred ? "已在生词本" : "加入生词本" }}</button>
      </div>
    </header>

    <section class="wc-sec senses">
      <div v-for="g in groups" :key="g.pos" class="sense-row">
        <span class="pos">{{ posLabel(g.pos) }}</span>
        <span class="zh-list"><span v-for="(it, i) in g.items" :key="i" class="zh-item" :class="{ common: it.common }">{{ it.zh }}<em v-if="it.common">雅思常考</em></span></span>
      </div>
    </section>

    <section v-if="e.mnemonic?.text" class="wc-sec mnemo"><Icon name="spark" size="sm" /><p>{{ e.mnemonic.text }}</p></section>
    <section v-if="e.morphology?.length" class="wc-sec morph">
      <div class="label">词根词缀</div>
      <div class="morph-row"><span v-for="(m, i) in e.morphology" :key="i" class="mseg"><b>{{ m.segment }}</b><small>{{ m.zh }}</small></span></div>
    </section>

    <section v-if="e.examples?.length" class="wc-sec">
      <div class="label">例句</div>
      <div v-for="ex in (compact ? e.examples.slice(0, 1) : e.examples)" :key="ex.id" class="ex">
        <button class="btn ghost sm icon play" title="朗读例句" @click="sayEx(ex)"><Icon name="vol" size="sm" /></button>
        <div><p class="en" v-html="hl(ex.en, ex.matchedForm)" /><p class="zh2">{{ ex.zh }}</p></div>
      </div>
    </section>

    <section v-if="corpus.length" class="wc-sec">
      <div class="label">真题例句<span class="muted"> · 已装题库中出现 {{ corpusTotal }} 次</span></div>
      <button v-for="c in corpus" :key="c.unitId + c.sentenceIndex" class="ex real" @click="openSource(c)">
        <span class="tag">{{ c.channel === "listening" ? "听力" : "阅读" }}</span>
        <div><p class="en" v-html="hl(c.text, c.form)" /><p class="zh2 src">{{ c.title }} · 查看原文</p></div>
      </button>
    </section>

    <template v-if="!compact">
      <section v-if="e.collocations?.length" class="wc-sec">
        <div class="label">常用搭配</div>
        <div class="wc-chips"><span v-for="c in e.collocations" :key="c.en" class="chip2"><b>{{ c.en }}</b>{{ c.zh }}</span></div>
      </section>
      <section v-if="rel.length" class="wc-sec rel">
        <div v-for="r in rel" :key="r.k" class="rel-row"><span class="label">{{ r.k }}</span><span class="wc-chips"><span v-for="w in r.list" :key="w.word" class="chip2"><b>{{ w.word }}</b>{{ w.zh }}</span></span></div>
      </section>
      <section v-if="e.derivatives?.length" class="wc-sec">
        <div class="label">派生词</div>
        <div class="wc-chips"><span v-for="w in e.derivatives" :key="w.word" class="chip2"><b>{{ w.word }}</b><i>{{ posLabel(w.partOfSpeech) }}</i>{{ w.zh }}</span></div>
      </section>
      <section v-if="e.confusables?.length" class="wc-sec">
        <div class="label">易混词</div>
        <p v-for="w in e.confusables" :key="w.word" class="conf"><b>{{ w.word }}</b>{{ w.differenceZh }}</p>
      </section>
      <section class="wc-sec wc-ai">
        <button class="adv-toggle" @click="aiOpen = !aiOpen"><Icon :name="aiOpen ? 'chev-d' : 'chev-r'" size="sm" /><Icon name="spark" size="sm" />问 AI：助记、近义辨析、搭配</button>
        <div v-if="aiOpen" class="wc-ai-box"><AiChat :scope="`vocab:${e.headword.toLowerCase()}`" :actions="aiActions" compact placeholder="点下面的按钮，或直接问这个词的用法。" /></div>
      </section>
      <section v-if="e.forms && Object.keys(e.forms).length" class="wc-sec forms">
        <span v-for="(v, k) in e.forms" v-show="!['0', '1'].includes(String(k))" :key="k" class="muted">{{ ({ p: "过去式", d: "过去分词", i: "现在分词", 3: "三单", r: "比较级", t: "最高级", s: "复数" } as any)[k] || k }} <b>{{ v }}</b></span>
      </section>
    </template>

    <Modal v-if="src" :title="src.title" subtitle="真题原文" :width="720" @close="src = null">
      <div class="src-modal">
        <p v-for="(p, i) in src.paras" :key="i"><span v-for="s in p" :key="s.si" :class="{ on: s.si === src.si }">{{ s.text }} </span></p>
      </div>
    </Modal>
  </article>
</template>

<style>
.wcard { display: flex; flex-direction: column; gap: 16px; }
.wc-head { display: flex; align-items: flex-start; gap: 12px 16px; flex-wrap: wrap; }
.wc-head > .grow { min-width: 230px; }
.wc-pic { width: 92px; height: 92px; flex: none; border-radius: 22px; background: var(--c-surface-2); border: 1px solid var(--c-divider); display: grid; place-items: center; overflow: hidden; }
.wc-pic img { width: 78%; height: 78%; object-fit: contain; }
.wcard.compact .wc-pic { width: 64px; height: 64px; border-radius: 16px; }
.wc-word { font-family: var(--font-display); font-weight: 500; font-size: 40px; line-height: 1.1; letter-spacing: -.01em; user-select: text; }
.wcard.compact .wc-word { font-size: 30px; }
.wc-pron { display: flex; align-items: center; gap: 8px; margin-top: 8px; color: var(--c-text-2); }
.wc-pron .ph { font-family: var(--font-read); font-size: 16px; margin-right: 4px; }
.wc-side { display: flex; flex-direction: column; align-items: flex-end; gap: 8px; margin-left: auto; }
.wc-sec { border-top: 1px solid var(--c-divider); padding-top: 14px; }
.wc-sec .label { margin-bottom: 8px; }
.senses { border-top: 0; padding-top: 0; }
.sense-row { display: flex; gap: 12px; align-items: baseline; padding: 3px 0; font-size: 17px; }
.sense-row .pos { font-family: var(--font-read); font-style: italic; color: var(--c-text-3); min-width: 38px; font-size: 15px; }
.zh-list { display: flex; flex-wrap: wrap; gap: 4px 14px; }
.zh-item em { font-style: normal; font-size: 11px; font-weight: 500; color: var(--c-primary-text); background: var(--c-primary-soft); border-radius: 5px; padding: 1px 6px; margin-left: 6px; vertical-align: 2px; }
.zh-item.common { font-weight: 500; }
.mnemo { display: flex; gap: 10px; align-items: flex-start; background: var(--c-warn-soft); border: 0; border-radius: 12px; padding: 12px 14px; color: var(--c-text); }
.mnemo .ic { color: var(--c-warn-text); margin-top: 4px; }
.mnemo p { font-size: var(--fs-14); line-height: 1.7; }
.morph-row { display: flex; gap: 6px; flex-wrap: wrap; }
.mseg { display: inline-flex; flex-direction: column; align-items: center; padding: 6px 12px; border-radius: 10px; background: var(--c-surface-3); }
.mseg b { font-family: var(--font-read); font-size: 17px; font-weight: 600; }
.mseg small { font-size: 11px; color: var(--c-text-2); }
.ex { display: flex; gap: 8px; align-items: flex-start; padding: 6px 0; width: 100%; text-align: left; border: 0; background: transparent; font: inherit; }
.ex .play { margin-top: 2px; flex: none; }
.ex .en { font-family: var(--font-read); font-size: 16.5px; line-height: 1.6; user-select: text; }
.ex .en b { color: var(--c-primary-text); font-weight: 600; }
.ex .zh2 { font-size: var(--fs-13); color: var(--c-text-2); line-height: 1.6; }
.ex.real { border-radius: 10px; padding: 8px; margin: 0 -8px; width: calc(100% + 16px); cursor: pointer; transition: background var(--dur-fast) var(--ease); }
.ex.real:hover { background: var(--c-hover); }
.ex.real .tag { margin-top: 3px; flex: none; }
.zh2.src { color: var(--c-text-3); font-size: var(--fs-12); margin-top: 2px; }
.ex.real:hover .zh2.src { color: var(--c-text-2); }
.wc-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.chip2 { display: inline-flex; align-items: baseline; gap: 6px; padding: 5px 10px; border-radius: 9px; background: var(--c-surface-3); font-size: var(--fs-13); color: var(--c-text-2); }
.chip2 b { color: var(--c-text); font-weight: 600; font-family: var(--font-read); font-size: 15px; }
.chip2 i { font-family: var(--font-read); color: var(--c-text-3); }
.rel-row { display: flex; gap: 12px; align-items: baseline; padding: 3px 0; }
.rel-row .label { margin: 0; min-width: 30px; }
.conf { font-size: var(--fs-13); line-height: 1.7; color: var(--c-text-2); padding: 2px 0; }
.conf b { font-family: var(--font-read); font-size: 15px; color: var(--c-text); margin-right: 10px; }
.wc-ai .adv-toggle { display: inline-flex; align-items: center; gap: 5px; border: 0; background: transparent; color: var(--c-text-2); font-size: var(--fs-13); padding: 4px 6px; margin-left: -6px; border-radius: 8px; transition: background var(--dur-fast), color var(--dur-fast); }
.wc-ai .adv-toggle:hover { background: var(--c-hover); color: var(--c-text); }
.wc-ai-box { height: 380px; display: flex; flex-direction: column; margin-top: 8px; border: 1px solid var(--c-divider); border-radius: 16px; background: var(--c-bg); overflow: hidden; }
.forms { display: flex; flex-wrap: wrap; gap: 4px 16px; font-size: var(--fs-12); }
.forms b { margin-left: 2px; }
.forms b { color: var(--c-text); font-weight: 600; }
.src-modal { font-family: var(--font-read); font-size: 16px; line-height: 1.8; max-height: 60vh; overflow: auto; user-select: text; }
.src-modal p { margin-bottom: 12px; }
.src-modal .on { background: var(--c-hl-answer); box-shadow: 0 0 0 2px var(--c-hl-answer); border-radius: 3px; }
</style>
