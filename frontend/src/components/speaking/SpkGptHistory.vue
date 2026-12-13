<script setup lang="ts">
// ChatGPT 反馈记录：每次一行（来源、练习范围、时间、四项分、总分），点开看反馈全文。
import { ref } from "vue";
import Icon from "@/components/ui/Icon.vue";
import { dateTime } from "@/lib/format";
import { fmtBand } from "@/lib/band";
import { CRIT_EN, CRIT_KEY, CRIT_ZH, CRITS, SOURCE_ZH, sourceOf, type SpkRec } from "@/lib/speakback";

const props = withDefaults(defineProps<{ recs: SpkRec[]; max?: number; showTitle?: boolean }>(), { max: 5, showTitle: true });
const open = ref<string>("");
const all = ref(false);
const id = (r: SpkRec, i: number) => `${r.at}#${i}`;
const sc = (r: SpkRec, c: (typeof CRITS)[number]) => r.grade?.scores?.[CRIT_KEY[c]] ?? null;
</script>

<template>
  <div class="sgh">
    <article v-for="(r, i) in (all ? recs : recs.slice(0, props.max))" :key="id(r, i)" class="sgh-row" :class="{ 'sgh-open': open === id(r, i) }">
      <button class="sgh-head" :aria-expanded="open === id(r, i)" @click="open = open === id(r, i) ? '' : id(r, i)">
        <span class="sgh-src" :class="`sgh-src-${sourceOf(r)}`">{{ SOURCE_ZH[sourceOf(r)] }}</span>
        <span class="sgh-main">
          <b v-if="showTitle" class="ellipsis">{{ r.question || "口语练习" }}</b>
          <span class="sgh-sub muted num">{{ dateTime(r.at) }}<template v-for="c in CRITS" :key="c"> · <span :title="CRIT_ZH[c]">{{ CRIT_EN[c] }} {{ fmtBand(sc(r, c)) }}{{ c === 'p' && r.grade?.pronunciationInferred ? '*' : '' }}</span></template></span>
        </span>
        <span class="sgh-band num" :aria-label="`总分 ${fmtBand(r.band)}`">{{ fmtBand(r.band) }}</span>
        <Icon :name="open === id(r, i) ? 'chev-u' : 'chev-d'" size="sm" class="sgh-chev" />
      </button>
      <div v-if="open === id(r, i)" class="sgh-body">
        <div class="sgh-scores">
          <span v-for="c in CRITS" :key="c"><em>{{ CRIT_ZH[c] }}{{ c === 'p' && r.grade?.pronunciationInferred ? "（按文本推断）" : "" }}</em><b class="num">{{ fmtBand(sc(r, c)) }}</b></span>
          <span class="sgh-scores-total"><em>总分</em><b class="num">{{ fmtBand(r.band) }}</b></span>
        </div>
        <pre v-if="r.feedback" class="sgh-text selectable" lang="en">{{ r.feedback }}</pre>
        <p v-else class="muted">没有保存反馈全文。</p>
      </div>
    </article>
    <button v-if="recs.length > props.max" class="btn ghost sm sgh-more" @click="all = !all">{{ all ? "收起" : `显示全部 ${recs.length} 条` }}</button>
  </div>
</template>

<style>
.sgh { display: flex; flex-direction: column; gap: 6px; }
.sgh-row { border: 1px solid var(--c-border); border-radius: var(--r-lg); background: var(--c-surface); overflow: hidden; }
.sgh-open { box-shadow: var(--sh-2, none); }
.sgh-head { width: 100%; display: flex; align-items: center; gap: 10px; padding: 10px 12px; background: transparent; border: 0; text-align: left; color: inherit; font: inherit; }
.sgh-head:hover { background: var(--c-hover); }
.sgh-src { flex: none; font-size: var(--fs-11); font-weight: 600; padding: 2px 8px; border-radius: 999px; }
.sgh-src-chatgpt, .sgh-src-chatgpt-self-reported { background: var(--c-primary-soft); color: var(--c-primary-text); }
.sgh-src-app-ai-transcript { background: var(--c-correct-soft); color: var(--c-correct-text); }
.sgh-src-app-ai { background: var(--c-surface-3); color: var(--c-text-2); }
.sgh-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.sgh-main b { font-size: var(--fs-13); font-weight: 600; }
.sgh-sub { font-size: var(--fs-12); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sgh-band { flex: none; font-family: var(--font-display); font-size: 22px; color: var(--c-primary-text); min-width: 2.4em; text-align: right; }
.sgh-chev { flex: none; color: var(--c-text-3); }
.sgh-body { padding: 4px 14px 14px; border-top: 1px solid var(--c-divider); display: flex; flex-direction: column; gap: 10px; }
.sgh-scores { display: flex; flex-wrap: wrap; gap: 6px; padding-top: 10px; }
.sgh-scores span { display: inline-flex; align-items: baseline; gap: 6px; padding: 4px 10px; border-radius: 10px; background: var(--c-surface-3); }
.sgh-scores em { font-style: normal; font-size: var(--fs-12); color: var(--c-text-2); }
.sgh-scores b { font-size: var(--fs-14); }
.sgh-scores .sgh-scores-total { background: var(--c-primary-soft); }
.sgh-scores .sgh-scores-total b { color: var(--c-primary-text); }
.sgh-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--font-ui); font-size: var(--fs-13); line-height: 1.65; max-height: 420px; overflow: auto; color: var(--c-text); }
.sgh-more { align-self: flex-start; }
@media (max-width: 720px) {
  .sgh-head { padding: 10px; gap: 8px; }
  .sgh-sub { white-space: normal; }
}
</style>
