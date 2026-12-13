<script setup lang="ts">
// 计划页底部「分数走势」：四科每周估分 + 总分（粗线）+ 目标分虚线 + 考试日竖线。
// 估分序列在 lib/coach/trend.ts 里算（前端按已有记录回溯，不插值、不外推）；这里只负责取数和画图。
// 颜色是本图专用的四色（已跑 dataviz 校验：浅色/深色各自全配对通过），另加点形状作第二编码；样本少用空心点。
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { api } from "@/lib/api";
import { kvGet } from "@/lib/kv";
import { history as writingHistory } from "@/lib/writing";
import { addDays, mdShort } from "@/lib/coach/dates";
import { deltaOf, fmtDelta, loadTrend, MIN_SAMPLES, smoothPath, TREND_SKILLS, yDomain, type Trend, type TrendInput, type WeekRow } from "@/lib/coach/trend";
import type { Skill } from "@/lib/coach/types";

const props = defineProps<{ start: string; today: string; end?: string | null; target?: number | null; examLabel?: string }>();
type Key = Skill | "total";
const ZH: Record<Key, string> = { listening: "听力", reading: "阅读", writing: "写作", speaking: "口语", total: "总分" };
const SHAPE: Record<Key, "circle" | "square" | "triangle" | "diamond"> = { listening: "circle", reading: "square", writing: "triangle", speaking: "diamond", total: "circle" };
const UNIT: Record<Skill, string> = { listening: "套", reading: "篇", writing: "篇", speaking: "题" };
const EMPTY_HINT: Record<Skill, string> = { listening: "做 1–2 套听力后出现", reading: "做 1–2 篇阅读后出现", writing: "写几篇并 AI 改卷后出现", speaking: "练几题并 AI 评分后出现" };
const KEYS: Key[] = ["total", ...TREND_SKILLS];

const st = reactive({ loading: true, trend: null as Trend | null, hidden: {} as Record<string, boolean>, idx: -1, pinned: false });
// 本机记录（旧主进程没有 coach.scoreHistory 时的后备数据）
async function localInput(): Promise<TrendInput> {
  const [records, writing, speaking] = await Promise.all([
    api.get<{ records?: any[]; list?: any[] }>("/practice/v1/me/practice-history/records", { pageNo: 1, pageSize: 300 }).then((r) => r.records || r.list || []).catch(() => []),
    writingHistory().catch(() => []),
    kvGet<{ at: string; band?: number | null }[]>("speaking-history", [])
  ]);
  return { records, writing, speaking };
}
let seq = 0;
async function load() {
  const my = ++seq;
  st.loading = !st.trend;
  const coach = (window.trainer as any)?.coach;
  const scoreHistory = typeof coach?.scoreHistory === "function" ? (q: any) => coach.scoreHistory(q) : null;
  const { trend: t } = await loadTrend({ start: props.start, today: props.today, end: props.end }, { scoreHistory, local: localInput });
  if (my !== seq) return;
  st.trend = t; st.loading = false;
}
const trend = computed(() => st.trend);
const weeks = computed(() => trend.value?.weeks || []);
const has = (k: Key) => (trend.value?.count[k] || 0) > 0;
const anyData = computed(() => TREND_SKILLS.some(has));
const shown = (k: Key) => has(k) && !st.hidden[k];
const valOf = (w: WeekRow, k: Key) => (k === "total" ? w.total : w.s[k]);
const latest = (k: Key) => { for (let i = weeks.value.length - 1; i >= 0; i--) { const p = valOf(weeks.value[i], k); if (p) return { ...p, i }; } return null; };
const first = (k: Key) => { for (let i = 0; i < weeks.value.length; i++) { const p = valOf(weeks.value[i], k); if (p) return { ...p, i }; } return null; };

// ---- 尺寸（按容器实际宽度画，文字不随缩放变形）
const box = ref<HTMLElement | null>(null);
const W = ref(720);
const narrow = computed(() => W.value < 560);
const H = computed(() => (narrow.value ? 220 : 260));
const pad = computed(() => ({ l: 34, r: narrow.value ? 54 : 64, t: 14, b: 26 }));
let ro: ResizeObserver | null = null;
// 图区在数据读完后才渲染（v-else 里），所以盯住 ref 的变化再观察宽度
watch(box, (el, old) => { if (old) ro?.unobserve(old); if (el) { W.value = Math.max(280, Math.round(el.clientWidth)) || W.value; ro?.observe(el); } });
onMounted(() => {
  if (typeof ResizeObserver !== "undefined") ro = new ResizeObserver(([e]) => (W.value = Math.max(280, Math.round(e.contentRect.width))));
  load();
  window.addEventListener("pointerdown", unpin);
});
onBeforeUnmount(() => { ro?.disconnect(); window.removeEventListener("pointerdown", unpin); });
watch(() => [props.start, props.today, props.end], () => { st.idx = -1; load(); });

// ---- 比例尺：横轴按日期连续；每周的点放在这一周的中间（周四），本周也一样（读数里写「截至今天」）
const t0 = computed(() => weeks.value[0]?.from || props.start);
const t1 = computed(() => weeks.value[weeks.value.length - 1]?.to || props.today);
const dnum = (k: string) => { const [y, m, d] = k.split("-").map(Number); return Date.UTC(y, m - 1, d) / 86400000; };
const x = (k: string) => { const a = dnum(t0.value), b = dnum(t1.value); return pad.value.l + ((dnum(k) - a) / Math.max(1, b - a)) * (W.value - pad.value.l - pad.value.r); };
const values = computed(() => weeks.value.flatMap((w) => KEYS.filter(shown).map((k) => valOf(w, k)?.band)).filter((v): v is number => v != null));
const dom = computed(() => yDomain(values.value, props.target ?? null));
const y = (v: number) => { const [lo, hi] = dom.value; return pad.value.t + (1 - (v - lo) / (hi - lo)) * (H.value - pad.value.t - pad.value.b); };
const yTicks = computed(() => { const [lo, hi] = dom.value; const step = (H.value - pad.value.t - pad.value.b) / ((hi - lo) * 2) >= 16 ? 0.5 : 1; const out: number[] = []; for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Math.round(v * 2) / 2); return out; });
// 横轴刻度：每周一的日期，太挤时隔几周标一次
const mid = (w: WeekRow) => x(addDays(w.from, 3));
const xTicks = computed(() => { const n = weeks.value.length; const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor((W.value - pad.value.l - pad.value.r) / 54)))); return weeks.value.filter((_, i) => i % every === 0).map((w) => ({ x: mid(w), label: mdShort(w.from) })); });
// 同分的线会完全重叠（分数都是 0.5 的倍数），画的时候按科目上下错开几像素；读数和数据表是准确值
const DODGE: Record<Key, number> = { total: 0, listening: -6, reading: -3, writing: 3, speaking: 6 };

// ---- 线：连续有点的周连成平滑曲线；中间断开的周用淡点线接上（表示这几周没有练习，不是数据）
const series = computed(() => KEYS.filter(shown).map((k) => {
  const pts = weeks.value.map((w, i) => { const p = valOf(w, k); return p ? { i, x: mid(w), y: y(p.band) + DODGE[k], low: p.low, band: p.band } : null; });
  const segs: { x: number; y: number }[][] = []; const gaps: { a: { x: number; y: number }; b: { x: number; y: number } }[] = [];
  let cur: { x: number; y: number }[] = []; let prev: { x: number; y: number } | null = null;
  for (const p of pts) {
    if (!p) { if (cur.length) segs.push(cur); cur = []; continue; }
    if (!cur.length && prev) gaps.push({ a: prev, b: p });
    cur.push(p); prev = p;
  }
  if (cur.length) segs.push(cur);
  return { k, paths: segs.map(smoothPath), gaps, dots: pts.filter(Boolean) as NonNullable<(typeof pts)[number]>[] };
}));
const lastPast = computed(() => { let j = -1; weeks.value.forEach((w, i) => { if (!w.future) j = i; }); return j; });
const examX = computed(() => (props.end && props.end >= t0.value && props.end <= t1.value ? x(props.end) : null));
// 未开始的周：从本周之后的那个周一起
const futureX = computed(() => { const w = weeks.value.find((v) => v.future); return w ? x(w.from) - (x(addDays(w.from, 1)) - x(w.from)) / 2 : null; });
const targetY = computed(() => (props.target != null ? y(props.target) : null));
const totalEnd = computed(() => { const l = latest("total"); return l && shown("total") ? { x: mid(weeks.value[l.i]), y: y(l.band), band: l.band } : null; });

// ---- 悬停 / 点按：找最近的已过去的周
function pick(e: PointerEvent) {
  const svg = (e.currentTarget as SVGElement).getBoundingClientRect(); const px = e.clientX - svg.left;
  let best = -1, bd = Infinity;
  weeks.value.forEach((w, i) => { if (w.future) return; const d = Math.abs(mid(w) - px); if (d < bd) { bd = d; best = i; } });
  return best;
}
function onMove(e: PointerEvent) { if (e.pointerType === "mouse" && !st.pinned) st.idx = pick(e); }
function onDown(e: PointerEvent) { st.idx = pick(e); st.pinned = e.pointerType !== "mouse"; }
function onLeave(e: PointerEvent) { if (e.pointerType === "mouse" && !st.pinned) st.idx = -1; }
function unpin(e: PointerEvent) { if (st.pinned && !(e.target as HTMLElement)?.closest?.(".st-plot")) { st.pinned = false; st.idx = -1; } }
function onKey(e: KeyboardEvent) {
  if (lastPast.value < 0) return;
  if (e.key === "ArrowLeft") { st.idx = Math.max(0, (st.idx < 0 ? lastPast.value + 1 : st.idx) - 1); e.preventDefault(); }
  else if (e.key === "ArrowRight") { st.idx = Math.min(lastPast.value, st.idx + 1); e.preventDefault(); }
  else if (e.key === "Escape") st.idx = -1;
}
const tip = computed(() => {
  const w = weeks.value[st.idx]; if (!w || w.future) return null;
  const cur = w.asOf === props.today && w.to > props.today;
  // 变化只写不为 0 的（全是「持平」读起来太吵）
  const rows = KEYS.filter((k) => has(k)).map((k) => { const p = valOf(w, k); const d = deltaOf(weeks.value, st.idx, k); return { k, p, d: d ? fmtDelta(d) : "", off: !!st.hidden[k] }; });
  const tx = mid(w);
  return { title: cur ? `本周 · 截至 ${mdShort(props.today)}` : `第 ${w.i} 周 · ${mdShort(w.from)}–${mdShort(w.to)}`, rows, x: tx, right: tx > W.value * 0.58, gap: w.total && props.target != null ? props.target - w.total.band : null };
});
const sampleText = (k: Key, p: { n?: number; low: boolean }) => (k === "total" ? (p.low ? "含样本少的科目" : "") : `${p.n} ${UNIT[k as Skill]}${p.low ? " · 样本少" : ""}`);

// ---- 顶部徽标：总分起点→最近，距目标还差多少；没有总分时说缺哪科（各科的变化在图例里）
const badge = computed(() => {
  const t = trend.value; if (!t) return null;
  const lt = latest("total"); const target = props.target ?? null;
  const gap = lt && target != null ? target - lt.band : null;
  const gapText = gap == null ? "" : gap <= 0 ? `已到目标 ${target!.toFixed(1)}` : `距目标还差 ${gap.toFixed(1)}`;
  if (t.totalChange && t.totalChange.fromWeek !== t.totalChange.toWeek) { const d = t.totalChange.to - t.totalChange.from; return { main: `总分 ${t.totalChange.from.toFixed(1)} → ${t.totalChange.to.toFixed(1)}`, delta: fmtDelta(d), up: d > 0, gapText }; }
  if (lt) return { main: `总分 ${lt.band.toFixed(1)}`, delta: "", up: false, gapText, note: "第一次四科齐全，之后每周对比" };
  const miss = TREND_SKILLS.filter((k) => !latest(k)).map((k) => ZH[k]);
  return { main: "", delta: "", up: false, gapText: "", note: miss.length < 4 ? `还缺${miss.join("、")}的估分，四科都有后出现总分` : "" };
});
/** 某科第一个点 → 最近一个点的变化（图例里显示） */
const chip = (k: Key) => { const a = first(k), b = latest(k); return a && b && a.i !== b.i ? { from: a.band, to: b.band, d: fmtDelta(b.band - a.band), up: b.band > a.band } : null; };
const anyLow = computed(() => weeks.value.some((w) => KEYS.some((k) => shown(k) && valOf(w, k)?.low)));
const anyGap = computed(() => series.value.some((s) => s.gaps.length));
const table = ref(false);

// 点形状（以 cx,cy 为中心，约 8px）
function shapePath(s: string, cx: number, cy: number, r = 4.2) {
  if (s === "square") return `M${cx - r * 0.9},${cy - r * 0.9}h${r * 1.8}v${r * 1.8}h${-r * 1.8}Z`;
  if (s === "triangle") return `M${cx},${cy - r * 1.15}L${cx + r * 1.1},${cy + r * 0.85}L${cx - r * 1.1},${cy + r * 0.85}Z`;
  if (s === "diamond") return `M${cx},${cy - r * 1.2}L${cx + r * 1.2},${cy}L${cx},${cy + r * 1.2}L${cx - r * 1.2},${cy}Z`;
  return `M${cx - r},${cy}a${r},${r} 0 1,0 ${r * 2},0a${r},${r} 0 1,0 ${-r * 2},0`;
}
</script>

<template>
  <section class="card pl-sec st-card">
    <div class="card-head"><h3>分数走势</h3><span class="meta">每周估分，按最近的练习推算</span></div>
    <div class="st-body">
      <p v-if="st.loading" class="muted st-note">正在读取练习记录…</p>
      <template v-else>
        <div v-if="badge && (badge.main || badge.note)" class="st-badges">
          <span v-if="badge.main" class="st-badge"><b class="num">{{ badge.main }}</b><span v-if="badge.delta" class="st-delta" :class="{ up: badge.up }">{{ badge.delta }}</span><span v-if="badge.gapText" class="st-gap">{{ badge.gapText }}</span></span>
          <span v-if="badge.note" class="st-sub">{{ badge.note }}</span>
        </div>

        <div v-if="anyData" class="st-legend" role="group" aria-label="显示或隐藏曲线">
          <button v-for="k in KEYS" :key="k" class="st-lg" :class="[`st-c-${k}`, { off: st.hidden[k], none: !has(k) }]" :disabled="!has(k)" :aria-pressed="has(k) && !st.hidden[k]" :title="has(k) ? (st.hidden[k] ? `显示${ZH[k]}` : `隐藏${ZH[k]}`) : ''" @click="st.hidden[k] = !st.hidden[k]">
            <svg width="22" height="12" aria-hidden="true"><line x1="1" y1="6" x2="21" y2="6" class="st-ln" :class="{ 'st-ln-total': k === 'total' }" /><path :d="shapePath(SHAPE[k], 11, 6, k === 'total' ? 3.6 : 3.4)" class="st-mk" /></svg>
            <span class="st-lg-name">{{ ZH[k] }}</span>
            <b v-if="latest(k)" class="num">{{ latest(k)!.band.toFixed(1) }}</b>
            <span v-if="k !== 'total' && chip(k) && chip(k)!.up !== null && chip(k)!.from !== chip(k)!.to" class="st-delta" :class="{ up: chip(k)!.up }" :title="`从 ${chip(k)!.from.toFixed(1)} 到 ${chip(k)!.to.toFixed(1)}`">{{ chip(k)!.d }}</span>
            <span v-if="!latest(k)" class="st-lg-hint">{{ k === "total" ? "四科齐全后出现" : EMPTY_HINT[k as Skill] }}</span>
          </button>
          <span v-if="target != null" class="st-lg st-lg-target"><svg width="22" height="12" aria-hidden="true"><line x1="1" y1="6" x2="21" y2="6" class="st-target" /></svg><span class="st-lg-name">目标</span><b class="num">{{ target.toFixed(1) }}</b></span>
        </div>

        <div ref="box" class="st-plot" :class="{ 'st-nodata': !anyData }">
          <svg :width="W" :height="H" :viewBox="`0 0 ${W} ${H}`" role="img" :aria-label="`分数走势图，${weeks.length} 周`" tabindex="0" @pointermove="onMove" @pointerdown="onDown" @pointerleave="onLeave" @keydown="onKey" @blur="!st.pinned && (st.idx = -1)">
            <!-- 网格与纵轴 -->
            <g class="st-grid">
              <line v-for="v in yTicks" :key="'g' + v" :x1="pad.l" :x2="W - pad.r" :y1="y(v)" :y2="y(v)" />
              <text v-for="v in yTicks" :key="'t' + v" :x="pad.l - 8" :y="y(v) + 4" text-anchor="end">{{ v.toFixed(1) }}</text>
            </g>
            <g class="st-xaxis">
              <text v-for="t in xTicks" :key="t.label" :x="t.x" :y="H - 6" text-anchor="middle">{{ t.label }}</text>
            </g>
            <!-- 今天之后的区域淡底 -->
            <rect v-if="futureX != null && futureX < W - pad.r" class="st-future" :x="futureX" :y="pad.t" :width="W - pad.r - futureX" :height="H - pad.t - pad.b" />
            <!-- 目标分虚线 -->
            <g v-if="targetY != null" class="st-target-g">
              <line class="st-target" :x1="pad.l" :x2="W - pad.r" :y1="targetY" :y2="targetY" />
              <text class="st-target-lb" :x="W - pad.r + 6" :y="targetY + 4">目标 {{ target!.toFixed(1) }}</text>
            </g>
            <!-- 考试日竖线 -->
            <g v-if="examX != null" class="st-exam">
              <line :x1="examX" :x2="examX" :y1="pad.t" :y2="H - pad.b" />
              <text :x="examX - 4" :y="pad.t + 11" text-anchor="end">{{ examLabel || "考试" }} {{ mdShort(end!) }}</text>
            </g>
            <!-- 曲线 -->
            <g v-for="s in series" :key="s.k" :class="`st-c-${s.k}`">
              <line v-for="(g, gi) in s.gaps" :key="'gap' + gi" class="st-gapln" :x1="g.a.x" :y1="g.a.y" :x2="g.b.x" :y2="g.b.y" />
              <path v-for="(d, di) in s.paths" :key="di" :d="d" class="st-ln" :class="{ 'st-ln-total': s.k === 'total' }" />
              <path v-for="p in s.dots" :key="p.i" :d="shapePath(SHAPE[s.k], p.x, p.y, s.k === 'total' ? 4.6 : 4.2)" class="st-mk st-dot" :class="{ low: p.low, on: p.i === st.idx }" />
            </g>
            <text v-if="totalEnd" class="st-total-lb" :x="totalEnd.x + 8" :y="totalEnd.y - 8">{{ totalEnd.band.toFixed(1) }}</text>
            <!-- 准星 -->
            <line v-if="tip" class="st-cross" :x1="tip.x" :x2="tip.x" :y1="pad.t" :y2="H - pad.b" />
          </svg>
          <div v-if="tip" class="st-tip" :class="{ right: tip.right, below: narrow }" :style="narrow ? undefined : { left: tip.x + 'px' }" role="status">
            <div class="st-tip-h">{{ tip.title }}</div>
            <div v-for="r in tip.rows" :key="r.k" class="st-tip-r" :class="[`st-c-${r.k}`, { off: r.off, total: r.k === 'total' }]">
              <svg width="16" height="10" aria-hidden="true"><line x1="0" y1="5" x2="16" y2="5" class="st-ln" :class="{ 'st-ln-total': r.k === 'total' }" /></svg>
              <b class="num">{{ r.p ? r.p.band.toFixed(1) : "—" }}</b>
              <span class="st-tip-n">{{ ZH[r.k] }}</span>
              <span v-if="r.p && r.d" class="st-delta" :class="{ up: r.d.startsWith('+') }">{{ r.d }}</span>
              <span v-if="r.p" class="st-tip-s">{{ sampleText(r.k, r.p) }}</span>
              <span v-else class="st-tip-s">这段时间没练</span>
            </div>
            <div v-if="tip.gap != null" class="st-tip-f">{{ tip.gap > 0 ? `距目标还差 ${tip.gap.toFixed(1)}` : "已到目标" }}</div>
          </div>
          <div v-if="!anyData" class="st-empty">
            <b>还没有可以估分的练习</b>
            <span>做一套听力或阅读、写一篇作文并 AI 改卷，这里会出现第一个点。之后每周更新一次。</span>
          </div>
        </div>

        <p class="st-note">
          <span>估分：听读按最近 14 天的正确率换算，写作口语按最近 28 天的 AI 评分平均；总分 = 四科平均，按雅思规则取到 0.5。</span>
          <span v-if="anyLow"> 空心点 = 样本少（听读少于 {{ MIN_SAMPLES.listening }} 套，写作少于 {{ MIN_SAMPLES.writing }} 篇，口语少于 {{ MIN_SAMPLES.speaking }} 题），只作参考。</span>
          <span v-if="anyGap"> 淡色点线 = 中间几周没有练习。</span>
          <button v-if="anyData" class="link st-tbl-btn" :aria-expanded="table" @click="table = !table">{{ table ? "收起数据表" : "查看数据表" }}</button>
        </p>
        <div v-if="table && anyData" class="st-table-wrap">
          <table class="st-table">
            <thead><tr><th>周</th><th v-for="k in KEYS" :key="k" class="r">{{ ZH[k] }}</th></tr></thead>
            <tbody>
              <template v-for="(w, i) in weeks" :key="w.i">
                <tr v-if="!w.future">
                  <td class="muted">{{ mdShort(w.from) }}–{{ mdShort(w.to) }}</td>
                  <td v-for="k in KEYS" :key="k" class="r num" :class="{ low: valOf(w, k)?.low }">{{ valOf(w, k) ? valOf(w, k)!.band.toFixed(1) : "—" }}<small v-if="valOf(w, k) && deltaOf(weeks, i, k)"> {{ fmtDelta(deltaOf(weeks, i, k)) }}</small></td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.st-card {
  --st-listening: #d25aa6; --st-reading: #2a6fd0; --st-writing: #b87300; --st-speaking: #0a8a78;
  --st-total: var(--c-text); --st-target: var(--c-text-3); --st-grid: var(--c-divider); --st-future: rgba(31, 30, 29, .025);
  --st-up: #1f7a3a;
}
:root[data-theme="dark"] .st-card {
  --st-listening: #dc72b4; --st-reading: #4d8ae8; --st-writing: #b4801c; --st-speaking: #00917e;
  --st-future: rgba(255, 255, 255, .03); --st-up: #6fc48a;
}
.st-c-listening { --c: var(--st-listening); } .st-c-reading { --c: var(--st-reading); } .st-c-writing { --c: var(--st-writing); } .st-c-speaking { --c: var(--st-speaking); } .st-c-total { --c: var(--st-total); }
.st-body { padding: 4px 20px 16px; }

.st-badges { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; margin-bottom: 12px; }
.st-badge { display: inline-flex; align-items: baseline; gap: 8px; padding: 6px 12px; border-radius: var(--r-md); background: var(--c-surface-2); border: 1px solid var(--c-border); }
.st-badge b { font-size: var(--fs-15); font-weight: 600; color: var(--c-text); }
.st-gap { font-size: var(--fs-12); color: var(--c-text-2); }
.st-sub { font-size: var(--fs-12); color: var(--c-text-3); }
.st-delta { font-size: var(--fs-12); font-weight: 600; color: var(--c-text-2); font-variant-numeric: tabular-nums; }
.st-delta.up { color: var(--st-up); }

.st-legend { display: flex; flex-wrap: wrap; gap: 4px 6px; margin-bottom: 6px; }
.st-lg { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 10px 0 6px; border-radius: var(--r-sm); border: 1px solid transparent; background: none; color: var(--c-text-2); font-size: var(--fs-12); cursor: pointer; }
.st-lg:hover:not(:disabled) { background: var(--c-hover); }
.st-lg:focus-visible { outline: 2px solid var(--c-primary); outline-offset: 1px; }
.st-lg b { color: var(--c-text); font-weight: 600; }
.st-lg.off { opacity: .45; } .st-lg.off .st-lg-name { text-decoration: line-through; }
.st-lg.none { cursor: default; opacity: .75; } .st-lg.none svg { opacity: .35; }
.st-lg-hint { color: var(--c-text-3); }
.st-lg-target { cursor: default; }

.st-plot { position: relative; width: 100%; touch-action: pan-y; }
.st-plot svg { display: block; overflow: visible; outline: none; }
.st-plot svg:focus-visible { outline: 2px solid var(--c-primary); outline-offset: 4px; border-radius: 4px; }
.st-grid line { stroke: var(--st-grid); stroke-width: 1; }
.st-grid text, .st-xaxis text { fill: var(--c-text-3); font-size: 11px; font-variant-numeric: tabular-nums; }
.st-future { fill: var(--st-future); }
.st-target { stroke: var(--st-target); stroke-width: 1.5; stroke-dasharray: 6 5; fill: none; }
.st-target-lb { fill: var(--c-text-2); font-size: 12px; font-weight: 600; }
.st-exam line { stroke: var(--c-primary); stroke-width: 1.5; stroke-dasharray: 2 3; }
.st-exam text { fill: var(--c-primary-text, var(--c-primary)); font-size: 11px; font-weight: 600; }
.st-ln { fill: none; stroke: var(--c); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; transition: d .45s ease; }
.st-ln-total { stroke-width: 3.5; }
.st-gapln { stroke: var(--c); stroke-width: 1.5; stroke-dasharray: 1 5; stroke-linecap: round; opacity: .55; }
.st-mk { fill: var(--c); stroke: var(--c-surface); stroke-width: 2; }
.st-dot { transition: d .45s ease; }
.st-dot.low { fill: var(--c-surface); stroke: var(--c); stroke-width: 1.75; }
.st-dot.on { stroke-width: 3; }
.st-total-lb { fill: var(--c-text); font-size: 13px; font-weight: 700; font-variant-numeric: tabular-nums; }
.st-cross { stroke: var(--c-text-3); stroke-width: 1; opacity: .6; pointer-events: none; }
.st-plot.st-nodata svg { opacity: .55; }
.st-plot.st-nodata .st-grid text { opacity: 0; }
.st-empty { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); width: min(440px, 88%); display: flex; flex-direction: column; gap: 4px; align-items: center; text-align: center; padding: 12px 16px; border-radius: var(--r-md); background: var(--c-surface); border: 1px dashed var(--c-border-strong); font-size: var(--fs-12); color: var(--c-text-2); }
.st-empty b { font-size: var(--fs-13); color: var(--c-text); }

.st-tip { position: absolute; top: 4px; transform: translateX(14px); min-width: 196px; max-width: 260px; padding: 9px 12px; border-radius: var(--r-md); background: var(--c-surface); box-shadow: var(--sh-pop); font-size: var(--fs-12); pointer-events: none; z-index: 2; }
.st-tip.right { transform: translateX(calc(-100% - 14px)); }
/* 窄卡（手机）：读数放在图下方整行，不遮曲线、不出卡 */
.st-tip.below { position: static; transform: none; max-width: none; margin-top: 8px; box-shadow: none; border: 1px solid var(--c-border); background: var(--c-surface-2); }
.st-tip-h { color: var(--c-text-3); margin-bottom: 6px; }
.st-tip-r { display: grid; grid-template-columns: 16px 30px auto auto 1fr; align-items: center; gap: 6px; line-height: 22px; }
.st-tip-r b { color: var(--c-text); font-size: var(--fs-13); }
.st-tip-r.total b { font-weight: 700; }
.st-tip-r.off { opacity: .5; }
.st-tip-n { color: var(--c-text-2); }
.st-tip-s { color: var(--c-text-3); text-align: right; white-space: nowrap; }
.st-tip-f { margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--c-divider); color: var(--c-text-2); }

.st-note { margin-top: 8px; font-size: var(--fs-11); color: var(--c-text-3); line-height: 1.6; }
.st-tbl-btn { margin-left: 6px; font-size: var(--fs-11); background: none; border: 0; padding: 0; cursor: pointer; }
.st-table-wrap { margin-top: 8px; overflow-x: auto; }
.st-table { width: 100%; border-collapse: collapse; font-size: var(--fs-12); }
.st-table th, .st-table td { padding: 5px 8px; border-bottom: 1px solid var(--c-divider); text-align: left; white-space: nowrap; }
.st-table th { color: var(--c-text-3); font-weight: 500; }
.st-table .r { text-align: right; }
.st-table td.low { color: var(--c-text-3); font-style: italic; }
.st-table small { color: var(--c-text-3); }

@media (max-width: 720px) {
  .st-body { padding: 2px 14px 14px; }
  .st-lg { height: 36px; padding: 0 8px 0 4px; }
  .st-tip { min-width: 172px; }
  .st-tip-r { grid-template-columns: 16px 28px auto auto 1fr; gap: 5px; }
}
@media (prefers-reduced-motion: reduce) { .st-ln, .st-dot { transition: none; } }
</style>
