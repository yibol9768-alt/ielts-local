<script setup lang="ts">
// 报告 · 能力画像「需要处理」：一行一个弱项（题型 + 正确率 + 错几题），按钮固定在行尾。
// 典型错题按篇合并（「盐的历史 · 第 8、9、10 题」），最多 2 条，其余去错题本看；已复盘的交卷不再列出。
// 题数不到 5 题的题型不当弱项，单独一行「再练几题才准」。
import { computed, watch } from "vue";
import Icon from "@/components/ui/Icon.vue";
import type { Finding } from "@/lib/coach";
import { findUnit } from "@/lib/library";
import { fmtRatio } from "@/lib/format";
import { fmtQNums, groupRefs, loadReviewMarks, reviewed, splitWeak, typeKey, type RefLike } from "@/lib/mistakes";

// thinTypes：新主进程单独给出的题少题型（weaknesses 里已不含）；没有时（旧主进程/本机分析）前端自己把不到 5 题的挪出来
const props = defineProps<{ list: Finding[]; thinTypes?: Finding[] }>();
const emit = defineEmits<{ practice: [f: Finding] }>();

const split = computed(() => splitWeak(props.list, props.thinTypes));
const solid = computed(() => split.value.solid);
const thin = computed(() => split.value.thin);
watch(() => props.list, (l) => { loadReviewMarks(l.flatMap((f) => (f.refs || []).map((r) => r.resultId))).catch(() => null); }, { immediate: true });

// 主进程给的中文篇名优先（shortTitle 取第一个中文名），题库目录的中文名只作后备
const titleOf = (r: RefLike) => { const u = r.unitId ? findUnit(r.unitId) : undefined; return [r.titleZh, u?.titleZh, r.title, u?.title]; };
function groups(f: Finding) { reviewed.stamp; return groupRefs((f.refs || []).filter((r) => !reviewed.marks[r.resultId]), titleOf, 40); }
const wrongN = (f: Finding) => (f.n != null && f.acc != null ? Math.round(f.n * (1 - f.acc)) : null);
const correctN = (f: Finding) => (f.n != null && f.acc != null ? Math.round(f.n * f.acc) : null);
/** 只保留证据里的错因，题数和正确率已单独显示 */
const cause = (f: Finding) => /主要错因：([^；;。]+)/.exec(f.evidenceZh || "")?.[1] || "";
function statLine(f: Finding) {
  const w = wrongN(f);
  if (f.n == null) return f.evidenceZh;
  return `${f.n} 题错 ${w ?? "?"} 题${cause(f) ? ` · 多是「${cause(f)}」` : ""}`;
}
const allLink = (f: Finding) => ({ path: "/stats", query: { tab: "mistakes", ...(f.questionType || f.channel === "reading" || f.channel === "listening" ? { type: typeKey(f.labelZh), ch: f.channel } : {}) } });
/** 这类题一共错了几道（统计里的数；没有时按列出的条数），比前两条多才显示「查看全部」 */
function moreCount(f: Finding) { const g = groups(f); const listed = g.reduce((a, x) => a + x.count, 0); const total = Math.max(wrongN(f) ?? 0, listed); return total > g.slice(0, 2).reduce((a, x) => a + x.count, 0) ? total : 0; }
const reviewLink = (g: ReturnType<typeof groups>[number]) => ({ name: "review", params: { resultId: g.resultId }, query: { from: "stats", ...(g.questionId ? { questionId: g.questionId } : g.qNumber ? { q: g.qNumber } : {}) } });
</script>

<template>
  <div class="wkl">
    <div v-for="(x, i) in solid" :key="x.key" class="wkl-row">
      <span class="wkl-rank">{{ i + 1 }}</span>
      <div class="wkl-main">
        <div class="wkl-head"><b class="wkl-name">{{ x.labelZh }}</b><span v-if="x.acc != null" class="wkl-pct num">{{ fmtRatio(x.acc) }}</span></div>
        <p class="wkl-sub">{{ statLine(x) }}</p>
        <div v-if="groups(x).length" class="wkl-refs">
          <RouterLink v-for="g in groups(x).slice(0, 2)" :key="g.key" class="wkl-ref" :to="reviewLink(g)" :title="`${g.fullTitle} · 打开解析`">
            <Icon name="chev-r" size="xs" class="wkl-ic" /><span class="wkl-rt">{{ g.title }}</span><span class="wkl-rq num">{{ fmtQNums(g.qNumbers) }}</span>
          </RouterLink>
          <RouterLink v-if="moreCount(x)" class="wkl-all" :to="allLink(x)">查看全部 {{ moreCount(x) }} 道错题</RouterLink>
        </div>
      </div>
      <button class="btn sm soft wkl-go" :title="`专项练习：${x.labelZh}`" @click="emit('practice', x)"><Icon name="target" size="sm" />去专项</button>
    </div>
    <p v-if="!solid.length" class="wkl-none">{{ thin.length ? "暂时看不出明显弱项。" : "没有明显弱项，保持节奏。" }}</p>
    <div v-if="thin.length" class="wkl-thin">
      <Icon name="info" size="sm" class="wkl-thin-ic" />
      <span class="wkl-thin-t">题太少，再练几题才准：</span>
      <button v-for="t in thin" :key="t.key" class="wkl-chip" :title="`练这类题：${t.labelZh}`" @click="emit('practice', t)">{{ t.labelZh.replace(/^(阅读|听力) · /, "") }}<span class="num">{{ correctN(t) ?? "?" }}/{{ t.n }}</span></button>
    </div>
  </div>
</template>

<style scoped>
.wkl-row { display: grid; grid-template-columns: 24px minmax(0, 1fr) auto; gap: 12px; align-items: start; padding: 12px 20px; }
.wkl-row + .wkl-row { border-top: 1px solid var(--c-divider); }
.wkl-rank { width: 24px; height: 24px; border-radius: 8px; display: grid; place-items: center; font-size: 12px; font-weight: 700; margin-top: 1px; background: var(--c-wrong-soft); color: var(--c-wrong-text); }
.wkl-main { min-width: 0; }
.wkl-head { display: flex; align-items: baseline; gap: 10px; min-width: 0; }
.wkl-name { font-weight: 600; font-size: var(--fs-14); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wkl-pct { font-family: var(--font-display); font-size: 18px; color: var(--c-wrong-text); flex: none; }
.wkl-sub { font-size: var(--fs-12); color: var(--c-text-3); margin-top: 1px; line-height: 1.55; }
.wkl-refs { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; margin-top: 6px; min-width: 0; max-width: 100%; }
.wkl-ref { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; min-width: 0; font-size: var(--fs-12); color: var(--c-text-2); padding: 2px 0; }
.wkl-ref:hover .wkl-rt { color: var(--c-primary); text-decoration: underline; }
.wkl-ic { color: var(--c-text-3); flex: none; }
.wkl-rt { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wkl-rq { flex: none; white-space: nowrap; color: var(--c-text-3); }
.wkl-rq::before { content: "·"; margin: 0 4px 0 2px; }
.wkl-all { font-size: var(--fs-12); color: var(--c-primary); padding: 2px 0 0 16px; }
.wkl-go { flex: none; white-space: nowrap; }
.wkl-none { padding: 6px 20px 8px; color: var(--c-text-3); font-size: var(--fs-13); }
.wkl-thin { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin: 4px 20px 4px; padding: 9px 12px; border-radius: 12px; background: var(--c-hover); font-size: var(--fs-12); color: var(--c-text-3); }
.wkl-thin-ic { flex: none; }
.wkl-chip { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px; border: 1px solid var(--c-divider); background: var(--c-surface); color: var(--c-text-2); font-size: var(--fs-12); cursor: pointer; }
.wkl-chip:hover { border-color: var(--c-primary); color: var(--c-primary); }
.wkl-chip .num { color: var(--c-text-3); }
@media (max-width: 720px) {
  .wkl-row { padding: 12px 14px; gap: 10px; }
  .wkl-ref, .wkl-all { min-height: 36px; }
  .wkl-go { min-height: 40px; padding: 0 10px; }
  .wkl-thin { margin: 4px 14px; }
  .wkl-chip { min-height: 36px; }
}
</style>
