<script setup lang="ts">
// 统计：做题量、正确率趋势、题型与错因分布、练习日历、写作/口语/背单词数据
import { computed, onMounted, reactive } from "vue";
import { useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import { api } from "@/lib/api";
import { kvGet } from "@/lib/kv";
import { dateTime, pct, typeLabel } from "@/lib/format";
import { dayKey, loadVocab, streak, vs } from "@/lib/vocab/store";
import { isMastered } from "@/lib/vocab/fsrs";
import type { ReviewData } from "@/lib/types";
import type { WRecord } from "@/lib/writing";

const router = useRouter();
interface Rec { recordId: string; channel: string; titleEn: string; titleZh?: string; accuracy: number | null; completedAt: string; reviewTarget?: { attemptId: string } }
const s = reactive({ loading: true, recs: [] as Rec[], reviews: [] as { rec: Rec; d: ReviewData }[], writing: [] as WRecord[], speaking: [] as { at: string; band?: number | null }[] });
onMounted(async () => {
  try {
    const r = await api.get<{ records?: Rec[]; list?: Rec[] }>("/practice/v1/me/practice-history/records", { pageNo: 1, pageSize: 300 });
    s.recs = (r.records || r.list || []).filter((x) => x.channel === "reading" || x.channel === "listening");
    const recent = s.recs.slice(0, 60);
    const out = await Promise.all(recent.map(async (rec) => { try { return { rec, d: await api.get<ReviewData>(`/practice/v1/results/${rec.reviewTarget?.attemptId || rec.recordId}/review`) }; } catch { return null; } }));
    s.reviews = out.filter(Boolean) as typeof s.reviews;
  } catch { /* 没有记录 */ }
  s.writing = await kvGet<WRecord[]>("writing-history", []);
  s.speaking = await kvGet<{ at: string; band?: number | null }[]>("speaking-history", []);
  await loadVocab().catch(() => null);
  s.loading = false;
});
// 逐题
const qs = computed(() => s.reviews.flatMap(({ rec, d }) => d.parts.flatMap((p) => p.groups.flatMap((g) => g.questions.map((q) => ({ ch: rec.channel, day: dayKey(new Date(rec.completedAt.replace(" ", "T"))), type: typeLabel({ type: g.type, subtype: g.questionSubtype }, rec.channel), g, q }))))));
const graded = computed(() => qs.value.filter((x) => x.q.state != null));
const acc = (list: typeof graded.value) => (list.length ? (list.filter((x) => x.q.state === "1").length / list.length) * 100 : null);
// 已判分 ≠ 作答：空着交卷的题也会判分（判错），分开写，和下面错因里的“没作答”对得上
const answered = (x: { q: { userAnswer?: unknown } }) => String(x.q.userAnswer ?? "").trim() !== "";
function gradedSub(ch: string) { const list = graded.value.filter((x) => x.ch === ch); const n = list.filter(answered).length; return n === list.length ? `${list.length} 题已判分` : `${list.length} 题已判分 · 作答 ${n} 题`; }
const tiles = computed(() => [
  { k: "做题", v: `${s.recs.length}`, sub: `篇 · ${qs.value.length} 题` },
  { k: "阅读正确率", v: pct(acc(graded.value.filter((x) => x.ch === "reading"))), sub: gradedSub("reading") },
  { k: "听力正确率", v: pct(acc(graded.value.filter((x) => x.ch === "listening"))), sub: gradedSub("listening") },
  { k: "写作", v: `${s.writing.length}`, sub: s.writing.some((w) => w.band) ? `篇 · AI 均分 ${(s.writing.filter((w) => w.band).reduce((a, w) => a + (w.band || 0), 0) / s.writing.filter((w) => w.band).length).toFixed(1)}` : "篇" },
  { k: "单词", v: `${Object.values(vs.cards).filter((c) => c.state !== 0).length}`, sub: `已学 · 掌握 ${Object.values(vs.cards).filter(isMastered).length}` },
  { k: "连续打卡", v: `${streak()}`, sub: "天（背单词）" }
]);
// 正确率趋势（按天，阅读/听力）
const trend = computed(() => {
  const days = [...new Set(graded.value.map((x) => x.day))].sort().slice(-14);
  const line = (ch: string) => days.map((d) => acc(graded.value.filter((x) => x.ch === ch && x.day === d)));
  return { days, r: line("reading"), l: line("listening") };
});
const W = 860, H = 160; // 只决定图的长宽比：卡片约 950px 宽时正好铺满
function path(vals: (number | null)[]) {
  const n = Math.max(1, trend.value.days.length - 1);
  const pts = vals.map((v, i) => (v == null ? null : [(i / n) * W, H - (v / 100) * H] as const)).filter(Boolean) as (readonly [number, number])[];
  return pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
}
const pts = (vals: (number | null)[]) => { const n = Math.max(1, trend.value.days.length - 1); return vals.map((v, i) => (v == null ? null : { x: (i / n) * W, y: H - (v / 100) * H, v })).filter(Boolean) as { x: number; y: number; v: number }[]; };
// 题型
const types = computed(() => {
  const m = new Map<string, { n: number; ok: number; ch: string }>();
  for (const x of graded.value) { const k = `${x.ch === "listening" ? "听" : "读"}·${x.type}`; const e = m.get(k) || { n: 0, ok: 0, ch: x.ch }; e.n++; if (x.q.state === "1") e.ok++; m.set(k, e); }
  return [...m.entries()].map(([k, e]) => ({ k, ...e, acc: (e.ok / e.n) * 100 })).sort((a, b) => b.n - a.n).slice(0, 10);
});
// 错因（按答案判断）
function lev(a: string, b: string) { const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]); for (let j = 1; j <= b.length; j++) d[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length][b.length]; }
const causes = computed(() => {
  const c = { blank: 0, spell: 0, form: 0, tfng: 0, choice: 0 };
  // 非正确即错：state "0"（留空）和 "2"（答错）等所有非 "1" 的已判分题都计入
  for (const x of graded.value.filter((y) => y.q.state !== "1")) {
    const u = String(x.q.userAnswer || "").trim().toLowerCase(); const r = String(x.q.rightAnswer || "").split("|").map((t) => t.trim().toLowerCase());
    if (!u) c.blank++;
    else if (x.g.type === "fill-in-the-blank") { if (r.some((t) => t.replace(/s$/, "") === u.replace(/s$/, "") || t.replace(/^(the|a|an) /, "") === u.replace(/^(the|a|an) /, ""))) c.form++; else if (r.some((t) => lev(t, u) <= 2)) c.spell++; else c.choice++; }
    else if (/judgment/.test(x.g.questionSubtype || "")) c.tfng++;
    else c.choice++;
  }
  const total = Object.values(c).reduce((a, b) => a + b, 0) || 1;
  return [
    { k: "没作答", n: c.blank, cls: "c1" }, { k: "拼写差一点", n: c.spell, cls: "c2" }, { k: "单复数/冠词", n: c.form, cls: "c3" },
    { k: "判断题混淆", n: c.tfng, cls: "c4" }, { k: "理解或定位错", n: c.choice, cls: "c5" }
  ].map((x) => ({ ...x, p: (x.n / total) * 100 }));
});
const wrongTotal = computed(() => causes.value.reduce((a, b) => a + b.n, 0));
// 练习日历（做题 + 背单词 + 写作）
const heat = computed(() => {
  const count: Record<string, number> = {};
  const add = (d: string, n = 1) => (count[d] = (count[d] || 0) + n);
  for (const r of s.recs) add(dayKey(new Date(r.completedAt.replace(" ", "T"))), 10);
  for (const w of s.writing) add(dayKey(new Date(w.at)), 10);
  for (const e of vs.log) add(dayKey(new Date(e.at)));
  const days: { k: string; n: number; future: boolean; today: boolean }[] = [];
  const start = new Date(); start.setDate(start.getDate() - 7 * 18 + 1); start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  for (let d = new Date(start); days.length < 7 * 18; d.setDate(d.getDate() + 1)) { const k = dayKey(d); days.push({ k, n: count[k] || 0, future: d > new Date(), today: k === dayKey() }); }
  return days;
});
const activeDays = computed(() => heat.value.filter((d) => d.n).length);
const lvl = (n: number) => (n === 0 ? 0 : n < 10 ? 1 : n < 30 ? 2 : n < 60 ? 3 : 4);
</script>

<template>
  <div class="stats">
    <div class="toolbar drag"><h1 class="serif">统计</h1></div>
    <div class="st-scroll">
      <div class="st-inner">
        <div class="tiles6">
          <div v-for="t in tiles" :key="t.k" class="card tile6"><span class="label">{{ t.k }}</span><b class="serif num">{{ t.v }}</b><span class="muted" :title="t.sub">{{ t.sub }}</span></div>
        </div>
        <EmptyState v-if="!s.loading && !s.recs.length" icon="chart" title="还没有做题记录" body="做完一篇阅读或听力，这里会出现正确率走势、题型和错因分析。"><RouterLink to="/library" class="btn primary">去题库</RouterLink></EmptyState>
        <div v-else class="st-grid">
          <section class="card st-card wide">
            <header><h3 class="serif">正确率趋势</h3><span class="grow" /><span class="lg-i"><i class="r" />阅读</span><span class="lg-i"><i class="l" />听力</span></header>
            <svg :viewBox="`-34 -10 ${W + 50} ${H + 34}`" class="trend">
              <g v-for="y in [0, 50, 100]" :key="y"><line x1="0" :y1="H - (y / 100) * H" :x2="W" :y2="H - (y / 100) * H" class="grid" /><text x="-8" :y="H - (y / 100) * H + 4" text-anchor="end" class="tk">{{ y }}%</text></g>
              <path :d="path(trend.r)" class="ln r" /><path :d="path(trend.l)" class="ln l" />
              <circle v-for="(p, i) in pts(trend.r)" :key="'r' + i" :cx="p.x" :cy="p.y" r="3.5" class="dt r"><title>阅读 {{ p.v.toFixed(0) }}%</title></circle>
              <circle v-for="(p, i) in pts(trend.l)" :key="'l' + i" :cx="p.x" :cy="p.y" r="3.5" class="dt l"><title>听力 {{ p.v.toFixed(0) }}%</title></circle>
              <text v-for="(d, i) in trend.days" :key="d" :x="(i / Math.max(1, trend.days.length - 1)) * W" :y="H + 20" text-anchor="middle" class="tk">{{ d.slice(5) }}</text>
            </svg>
          </section>
          <section class="card st-card types-card">
            <header><h3 class="serif">题型正确率</h3></header>
            <div v-for="t in types" :key="t.k" class="trow"><span class="tk2">{{ t.k }}</span><div class="bar" :class="{ ok: t.acc >= 70 }"><i :style="{ width: t.acc + '%' }" /></div><b class="num">{{ t.acc.toFixed(0) }}%</b><span class="muted num">{{ t.n }} 题</span></div>
          </section>
          <section class="card st-card">
            <header><h3 class="serif">错因分布</h3><span class="grow" /><span class="muted">{{ wrongTotal }} 道错题</span></header>
            <div class="stack"><i v-for="c in causes" :key="c.k" :class="c.cls" :style="{ width: c.p + '%' }" /></div>
            <div v-for="c in causes" :key="c.k" class="crow"><i :class="c.cls" /><span>{{ c.k }}</span><span class="grow" /><b class="num">{{ c.n }}</b><span class="muted num">{{ c.p.toFixed(0) }}%</span></div>
            <p class="muted fine2">按作答与标准答案自动归类，只作参考。</p>
          </section>
          <section class="card st-card">
            <header><h3 class="serif">练习日历</h3><span class="grow" /><span class="muted num">近 18 周练了 {{ activeDays }} 天</span></header>
            <div class="heat big"><i v-for="d in heat" :key="d.k" :class="[`l${lvl(d.n)}`, { t: d.today, f: d.future }]" :title="`${d.k}`" /></div>
            <p class="muted fine2">做题、写作、背单词都算一次练习，颜色越深当天练得越多。</p>
          </section>
          <section class="card st-card wide">
            <header><h3 class="serif">最近练习</h3></header>
            <button v-for="r in s.recs.slice(0, 10)" :key="r.recordId" class="hist-row2" @click="router.push(`/review/${r.reviewTarget?.attemptId || r.recordId}`)">
              <span class="tag">{{ r.channel === "listening" ? "听力" : "阅读" }}</span><b class="grow ellipsis serif">{{ r.titleEn }}</b><span class="muted">{{ r.titleZh }}</span>
              <span class="band num" :class="{ none: r.accuracy == null }">{{ r.accuracy == null ? "未判分" : pct(r.accuracy) }}</span><span class="muted num">{{ dateTime(r.completedAt) }}</span><Icon name="chev-r" size="sm" class="muted" />
            </button>
          </section>
        </div>
      </div>
    </div>
  </div>
</template>

<style>
.stats { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.stats .toolbar { padding-left: 28px; } .stats .toolbar h1 { margin-left: 0; }
.st-scroll { flex: 1; overflow: auto; }
.st-inner { max-width: 1080px; margin: 0 auto; padding: 28px 36px 60px; display: flex; flex-direction: column; gap: 18px; }
.tiles6 { display: grid; grid-template-columns: repeat(6, 1fr); gap: 12px; }
.tile6 { padding: 14px 16px 13px; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.tile6 b { font-size: 28px; font-weight: 500; line-height: 1.2; margin: 2px 0 1px; }
.tile6 .muted { font-size: var(--fs-11); line-height: 1.45; word-break: keep-all; }
.st-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 18px; align-items: start; }
.st-grid .types-card { grid-row: span 2; }
.st-card { padding: 4px 18px 16px; overflow: hidden; }
.st-card.wide { grid-column: 1 / -1; }
.st-card > header { display: flex; align-items: center; gap: 10px; padding: 14px 0 10px; font-size: var(--fs-12); }
.st-card > header h3 { font-size: var(--fs-15); font-weight: 600; }
.lg-i { display: inline-flex; align-items: center; gap: 5px; color: var(--c-text-2); }
.lg-i i { width: 14px; height: 3px; border-radius: 2px; display: inline-block; }
.lg-i .r, .ln.r, .dt.r { background: var(--c-primary); stroke: var(--c-primary); }
.lg-i .l, .ln.l, .dt.l { background: var(--c-note); stroke: var(--c-note); }
.trend { width: 100%; height: auto; max-height: 230px; display: block; margin-bottom: 4px; }
.trend .grid { stroke: var(--c-divider); }
.trend .tk { font-size: 11px; fill: var(--c-text-3); font-family: var(--font-ui); }
.trend .ln { fill: none; stroke-width: 2.5; stroke-linejoin: round; }
.trend .dt { fill: var(--c-surface); stroke-width: 2; }
.trow { display: grid; grid-template-columns: 110px 1fr 42px 50px; gap: 10px; align-items: center; padding: 5px 0; font-size: var(--fs-13); }
.trow .tk2 { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.trow b { text-align: right; }
.trow .muted { font-size: var(--fs-11); text-align: right; }
.trow .bar { height: 7px; }
.trow b { font-weight: 600; }
.stack { display: flex; height: 12px; border-radius: 6px; overflow: hidden; background: var(--c-hover); margin-bottom: 12px; }
.stack i { display: block; height: 100%; }
.c1 { background: var(--n-400); } .c2 { background: var(--c-warn); } .c3 { background: var(--c-note); } .c4 { background: var(--c-wrong); } .c5 { background: var(--c-primary); }
.crow { display: flex; align-items: center; gap: 8px; padding: 4px 0; font-size: var(--fs-13); }
.crow i { width: 10px; height: 10px; border-radius: 3px; display: inline-block; }
.crow .muted { min-width: 36px; text-align: right; font-size: var(--fs-12); }
.fine2 { font-size: var(--fs-11); margin-top: 10px; line-height: 1.6; }
.heat.big { display: grid; grid-template-rows: repeat(7, 14px); grid-auto-flow: column; grid-auto-columns: 14px; gap: 4px; margin-top: 2px; }
.heat.big i { width: 14px; height: 14px; }
.heat.big i { border-radius: 3px; background: var(--c-hover); display: block; }
.heat.big i.l1 { background: color-mix(in srgb, var(--c-primary) 25%, transparent); } .heat.big i.l2 { background: color-mix(in srgb, var(--c-primary) 45%, transparent); }
.heat.big i.l3 { background: color-mix(in srgb, var(--c-primary) 70%, transparent); } .heat.big i.l4 { background: var(--c-primary); }
.heat.big i.t { outline: 1.5px solid var(--c-text-2); outline-offset: 1px; } .heat.big i.f { opacity: .3; }
.st-card .hist-row2 { padding: 11px 4px; }
@media (max-width: 1260px) { .tiles6 { grid-template-columns: repeat(3, 1fr); } }
</style>
