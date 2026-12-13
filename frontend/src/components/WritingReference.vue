<script setup lang="ts">
// 写作参考：Task 1 图表数据摘要、中文提纲、范文（可折叠，显示分数段与字数）、中文讲解、好用表达（可收进生词本）
import { reactive } from "vue";
import Icon from "@/components/ui/Icon.vue";
import { countWords, type WRef } from "@/lib/writing";
import { isStarred, loadVocab, lookupWord, toggleStar, vs } from "@/lib/vocab/store";
import { toast } from "@/lib/overlay";
const props = defineProps<{ data: WRef; task: "task1" | "task2"; essaysOpen?: boolean; source?: string }>();
const s = reactive({ open: Object.fromEntries((props.data.modelEssays || []).map((_, i) => [i, !!props.essaysOpen])) as Record<number, boolean>, sec: { chart: true, outline: true, analysis: !!props.essaysOpen, expr: true } as Record<string, boolean> });
const paras = (t?: string) => (t || "").split(/\n\s*\n|\n/).map((x) => x.trim()).filter(Boolean);
async function star(en: string) {
  if (!vs.loaded) await loadVocab();
  const one = !/\s/.test(en.trim()) ? lookupWord(en.trim()) : null;
  const on = toggleStar(en.trim(), one, { title: props.source || "写作参考" });
  toast(on ? `已收进生词本：${en}` : `已从生词本移除：${en}`, on ? "ok" : "info");
}
const starred = (en: string) => { void Object.keys(vs.stars).length; return isStarred(!/\s/.test(en.trim()) ? lookupWord(en.trim()) : null, en.trim()); };
</script>
<template>
  <div class="wref">
    <section v-if="data.chartSummary && task === 'task1'" class="wref-sec">
      <button class="wref-h" @click="s.sec.chart = !s.sec.chart"><Icon name="chart" size="sm" /><b>图表数据</b><span class="grow" /><Icon :name="s.sec.chart ? 'chev-u' : 'chev-d'" size="sm" /></button>
      <div v-if="s.sec.chart" class="wref-chart selectable"><p v-for="(p, i) in paras(data.chartSummary)" :key="i">{{ p }}</p></div>
    </section>
    <section v-if="data.outlineZh?.length" class="wref-sec">
      <button class="wref-h" @click="s.sec.outline = !s.sec.outline"><Icon name="list" size="sm" /><b>写作提纲</b><span class="grow" /><Icon :name="s.sec.outline ? 'chev-u' : 'chev-d'" size="sm" /></button>
      <ol v-if="s.sec.outline" class="wref-outline selectable"><li v-for="(o, i) in data.outlineZh" :key="i">{{ o }}</li></ol>
    </section>
    <section v-for="(e, i) in data.modelEssays || []" :key="'e' + i" class="wref-sec essay-sec" :class="{ open: s.open[i] }">
      <button class="wref-h" @click="s.open[i] = !s.open[i]">
        <Icon name="pen" size="sm" /><b>范文{{ (data.modelEssays?.length || 0) > 1 ? ` ${i + 1}` : "" }}</b>
        <span class="band-chip sm"><b class="serif num">{{ e.band || "7" }}</b>分</span><span class="muted num">{{ e.wordCount || countWords(e.text) }} 词</span>
        <span class="grow" /><span class="muted">{{ s.open[i] ? "收起" : "展开" }}</span><Icon :name="s.open[i] ? 'chev-u' : 'chev-d'" size="sm" />
      </button>
      <div v-if="s.open[i]" class="wref-essay selectable"><p v-for="(p, k) in paras(e.text)" :key="k">{{ p }}</p></div>
      <p v-else class="wref-peek">{{ e.text.slice(0, 120) }}…</p>
    </section>
    <section v-if="data.analysisZh" class="wref-sec">
      <button class="wref-h" @click="s.sec.analysis = !s.sec.analysis"><Icon name="spark" size="sm" /><b>中文讲解</b><span class="grow" /><Icon :name="s.sec.analysis ? 'chev-u' : 'chev-d'" size="sm" /></button>
      <div v-if="s.sec.analysis" class="wref-ana selectable"><p v-for="(p, i) in paras(data.analysisZh)" :key="i">{{ p }}</p></div>
    </section>
    <section v-if="data.expressions?.length" class="wref-sec">
      <button class="wref-h" @click="s.sec.expr = !s.sec.expr"><Icon name="words" size="sm" /><b>好用表达</b><span class="muted num">{{ data.expressions.length }}</span><span class="grow" /><Icon :name="s.sec.expr ? 'chev-u' : 'chev-d'" size="sm" /></button>
      <div v-if="s.sec.expr" class="wref-expr">
        <div v-for="x in data.expressions" :key="x.en" class="xp-row">
          <div class="grow selectable"><b class="serif">{{ x.en }}</b><span>{{ x.zh }}</span><p v-if="x.note" class="note">{{ x.note }}</p></div>
          <button class="btn ghost sm icon" :class="{ starred: starred(x.en) }" :title="starred(x.en) ? '已在生词本（点击移除）' : '收进生词本'" @click="star(x.en)"><Icon :name="starred(x.en) ? 'check' : 'plus'" size="sm" /></button>
        </div>
      </div>
    </section>
    <p class="disc">参考范文与讲解由 AI 生成并经复核，仅供学习参考</p>
  </div>
</template>
<style>
.wref { display: flex; flex-direction: column; gap: 10px; font-family: var(--font-ui); font-size: var(--fs-13); line-height: var(--lh-ui); color: var(--c-text); }
.wref-sec { background: var(--c-surface); border: 1px solid var(--c-border); border-radius: var(--r-lg); overflow: hidden; }
.wref-h { width: 100%; display: flex; align-items: center; gap: 8px; height: 46px; padding: 0 14px 0 16px; border: 0; background: transparent; text-align: left; color: var(--c-text); font-size: var(--fs-13); }
.wref-h { transition: background var(--dur-fast) var(--ease); }
.wref-h:hover { background: var(--c-hover); }
.wref-h > .ic:last-child { color: var(--c-text-3); }
.wref-h > .ic:first-child { color: var(--c-primary-text); }
.wref-h > b { font-weight: 600; }
.wref-h .muted { font-size: var(--fs-12); }
.band-chip.sm { height: 22px; line-height: 22px; padding: 0 8px; font-size: var(--fs-11); display: inline-flex; align-items: baseline; gap: 2px; border-radius: var(--r-full); background: var(--c-primary-soft); color: var(--c-primary-text); }
.band-chip.sm b { font-size: 14px; font-weight: 600; }
.wref-chart { margin: 0 16px 14px; padding: 12px 14px; border-radius: var(--r-md); background: var(--c-surface-2); font-size: var(--fs-13); line-height: 1.75; color: var(--c-text-2); }
.wref-chart p + p { margin-top: 2px; }
.wref-outline { margin: 0 16px 14px; padding-left: 20px; font-size: var(--fs-14); line-height: 1.8; }
.wref-essay { padding: 2px 18px 16px; font-family: var(--font-read); font-size: calc(16px * var(--text-scale)); line-height: 1.85; }
.wref-essay p { margin: 0 0 10px; }
.wref-peek { padding: 0 18px 14px; font-family: var(--font-read); font-size: 14.5px; line-height: 1.6; color: var(--c-text-2); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.wref-ana { padding: 0 18px 14px; font-size: var(--fs-14); line-height: 1.8; color: var(--c-text-2); }
.wref-ana p + p { margin-top: 6px; }
.wref-expr { padding: 0 8px 8px; display: grid; grid-template-columns: 1fr; }
.xp-row { display: flex; align-items: center; gap: 6px; padding: 8px 8px 8px 10px; border-radius: var(--r-md); }
.xp-row:hover { background: var(--c-hover); }
.xp-row b { font-weight: 500; font-size: 15.5px; margin-right: 10px; }
.xp-row span { font-size: var(--fs-13); color: var(--c-text-2); }
.xp-row .note { font-size: var(--fs-12); color: var(--c-text-3); }
.xp-row .btn.starred { color: var(--c-correct-text); }
</style>
