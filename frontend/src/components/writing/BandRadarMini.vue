<script setup lang="ts">
// 官方四项标准（TR/TA · CC · LR · GRA）矢量 SVG 四维能力雷达与短板聚焦组件
import { computed } from "vue";
import Icon from "@/components/ui/Icon.vue";
import type { Grade } from "@/lib/ai";
import { critText, fmtBand } from "@/lib/band";
import { buildCriteriaProfile, type CriterionAxis } from "@/lib/writingDiff";

const props = withDefaults(
  defineProps<{
    scores: Record<string, number | null>;
    task: "task1" | "task2";
    overallBand?: number | null;
    targetBand?: number | null;
    criterionFeedback?: Grade["criterionFeedback"];
  }>(),
  {
    overallBand: null,
    targetBand: null,
    criterionFeedback: undefined
  }
);

const CX = 150;
const CY = 118;
const MAX_R = 66;
const GRID_LEVELS = [3, 5, 7, 9];

// 四个坐标轴单位方向：上(TR/TA)、右(CC)、下(LR)、左(GRA)
const DIRS: ReadonlyArray<[number, number]> = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0]
];

const profile = computed(() =>
  buildCriteriaProfile(props.scores, props.task, props.criterionFeedback, props.targetBand)
);

function clampBand(v: number | null): number {
  if (v == null || !Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(9, v));
}

function pointAt(axisIdx: number, band: number): { x: number; y: number } {
  const [dx, dy] = DIRS[axisIdx];
  const r = (clampBand(band) / 9) * MAX_R;
  return {
    x: Number((CX + dx * r).toFixed(2)),
    y: Number((CY + dy * r).toFixed(2))
  };
}

function polygonPoints(bands: number[]): string {
  return bands
    .map((b, i) => {
      const p = pointAt(i, b);
      return `${p.x},${p.y}`;
    })
    .join(" ");
}

const gridPolygons = GRID_LEVELS.map((lvl) => ({
  level: lvl,
  points: polygonPoints([lvl, lvl, lvl, lvl])
}));

const targetPolygon = computed(() => {
  const t = profile.value.targetBand;
  if (t == null) return "";
  return polygonPoints([t, t, t, t]);
});

const scorePoints = computed(() =>
  profile.value.axes.map((ax, i) => {
    const p = pointAt(i, ax.band ?? 0);
    const isWeak = !profile.value.allEqual && profile.value.weakest?.key === ax.key;
    return { ax, x: p.x, y: p.y, isWeak };
  })
);

const scorePolygon = computed(() =>
  scorePoints.value.map((p) => `${p.x},${p.y}`).join(" ")
);

const hasAnyScore = computed(() => profile.value.axes.some((a) => a.band != null));

function labelMeta(ax: CriterionAxis, idx: number) {
  if (idx === 0) return { x: CX, y1: 18, y2: 34, anchor: "middle" as const, title: `${ax.shortCode} · ${ax.shortLabel}` };
  if (idx === 1) return { x: CX + MAX_R + 12, y1: CY - 5, y2: CY + 13, anchor: "start" as const, title: `${ax.shortCode} · ${ax.shortLabel}` };
  if (idx === 2) return { x: CX, y1: CY + MAX_R + 20, y2: CY + MAX_R + 36, anchor: "middle" as const, title: `${ax.shortCode} · ${ax.shortLabel}` };
  return { x: CX - MAX_R - 12, y1: CY - 5, y2: CY + 13, anchor: "end" as const, title: `${ax.shortCode} · ${ax.shortLabel}` };
}

const gapSummary = computed(() => {
  const g = profile.value.weakestGap;
  const t = profile.value.targetBand;
  if (g == null || t == null) return "";
  if (g <= 0) return `已达目标 ${fmtBand(t)}`;
  return `距目标 ${fmtBand(t)} 差 ${g.toFixed(1)} 分`;
});
</script>

<template>
  <section v-if="hasAnyScore" class="card g-sec wrad-card" aria-label="雅思写作四项能力雷达与短板提示">
    <div class="wrad-head">
      <div class="label wrad-title">四维评分雷达 · 短板定位</div>
      <div class="wrad-legend">
        <span class="wrad-lg"><i class="wrad-sw cur" />本次估分</span>
        <span v-if="profile.targetBand != null" class="wrad-lg">
          <i class="wrad-sw target" />目标 {{ fmtBand(profile.targetBand) }}
        </span>
      </div>
    </div>

    <div class="wrad-body">
      <div class="wrad-svg-wrap">
        <svg
          class="wrad-svg"
          viewBox="0 0 300 236"
          role="img"
          :aria-label="`雅思写作四项雷达图：${profile.axes.map((a) => `${a.shortCode} ${fmtBand(a.band)}`).join('，')}`"
        >
          <!-- 同心网格菱形（3 / 5 / 7 / 9） -->
          <polygon
            v-for="g in gridPolygons"
            :key="g.level"
            :points="g.points"
            class="wrad-grid"
            :class="{ outer: g.level === 9 }"
          />

          <!-- 十字轴线 -->
          <line :x1="CX" :y1="CY - MAX_R" :x2="CX" :y2="CY + MAX_R" class="wrad-axis" />
          <line :x1="CX - MAX_R" :y1="CY" :x2="CX + MAX_R" :y2="CY" class="wrad-axis" />

          <!-- 刻度标记（5 / 7 / 9） -->
          <text
            v-for="tick in [5, 7, 9]"
            :key="tick"
            :x="CX + 4"
            :y="CY - (tick / 9) * MAX_R + 3"
            class="wrad-tick num"
          >
            {{ tick }}
          </text>

          <!-- 目标分数线（虚线多边形） -->
          <polygon
            v-if="targetPolygon"
            :points="targetPolygon"
            class="wrad-target-poly"
            data-wrad-target
          />

          <!-- 本次四维得分多边形 -->
          <polygon :points="scorePolygon" class="wrad-score-poly" />

          <!-- 四个顶点圆点（最弱项放大高亮） -->
          <g v-for="(pt, idx) in scorePoints" :key="pt.ax.key">
            <circle
              v-if="pt.isWeak"
              :cx="pt.x"
              :cy="pt.y"
              r="8.5"
              class="wrad-weak-halo"
            />
            <circle
              :cx="pt.x"
              :cy="pt.y"
              :r="pt.isWeak ? 4.6 : 3.6"
              class="wrad-dot"
              :class="{ weak: pt.isWeak }"
              :data-wrad-axis="pt.ax.shortCode"
            />

            <!-- 轴标题与分值 -->
            <text
              :x="labelMeta(pt.ax, idx).x"
              :y="labelMeta(pt.ax, idx).y1"
              :text-anchor="labelMeta(pt.ax, idx).anchor"
              class="wrad-ax-lbl"
              :class="{ weak: pt.isWeak }"
            >
              {{ labelMeta(pt.ax, idx).title }}
            </text>
            <text
              :x="labelMeta(pt.ax, idx).x"
              :y="labelMeta(pt.ax, idx).y2"
              :text-anchor="labelMeta(pt.ax, idx).anchor"
              class="wrad-ax-val num"
              :class="{ weak: pt.isWeak }"
            >
              {{ critText(pt.ax.band) }}
            </text>
          </g>
        </svg>
      </div>

      <!-- 短板聚焦卡片 -->
      <div v-if="profile.weakest" class="wrad-focus" data-wrad-weakest>
        <div class="wrad-focus-top">
          <span class="tag" :class="profile.allEqual ? 'primary' : 'bad'">
            <Icon name="target" size="xs" />
            {{ profile.allEqual ? "四项均衡" : "最拖分项" }}
          </span>
          <b class="wrad-focus-name">
            {{ profile.weakest.label }}（{{ profile.weakest.shortCode }}）
          </b>
          <span class="wrad-focus-band num">{{ critText(profile.weakest.band) }}</span>
        </div>

        <div v-if="gapSummary" class="wrad-gap num" :class="{ ok: (profile.weakestGap ?? 1) <= 0 }">
          {{ gapSummary }}
        </div>

        <p class="wrad-action">
          <b>优先提分动作：</b>{{ profile.weakestAction }}
        </p>

        <div class="wrad-mini-list">
          <div
            v-for="ax in profile.axes"
            :key="ax.key"
            class="wrad-mini-item"
            :class="{ weak: !profile.allEqual && profile.weakest?.key === ax.key }"
          >
            <span class="wrad-mini-code">{{ ax.shortCode }}</span>
            <span class="wrad-mini-val num">{{ fmtBand(ax.band) }}</span>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.wrad-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.wrad-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.wrad-title {
  margin: 0 !important;
  color: var(--c-text-2);
  font-weight: var(--fw-semibold);
}

.wrad-legend {
  display: inline-flex;
  align-items: center;
  gap: 12px;
  font-size: var(--fs-11);
  color: var(--c-text-3);
}

.wrad-lg {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.wrad-sw {
  width: 12px;
  height: 3px;
  border-radius: 2px;
  display: inline-block;
}

.wrad-sw.cur {
  background: var(--c-primary);
}

.wrad-sw.target {
  border-top: 2px dashed var(--c-correct);
  height: 0;
}

.wrad-body {
  display: grid;
  grid-template-columns: minmax(190px, 240px) minmax(0, 1fr);
  gap: 14px;
  align-items: center;
}

.wrad-svg-wrap {
  display: flex;
  justify-content: center;
  align-items: center;
  min-width: 0;
}

.wrad-svg {
  width: 100%;
  max-width: 256px;
  height: auto;
  overflow: visible;
}

.wrad-grid {
  fill: none;
  stroke: var(--c-divider);
  stroke-width: 1;
}

.wrad-grid.outer {
  stroke: var(--c-border-strong);
}

.wrad-axis {
  stroke: var(--c-divider);
  stroke-width: 1;
}

.wrad-tick {
  font-size: 9px;
  fill: var(--c-text-3);
}

.wrad-target-poly {
  fill: var(--c-correct);
  fill-opacity: 0.06;
  stroke: var(--c-correct);
  stroke-width: 1.5;
  stroke-dasharray: 4 3;
}

.wrad-score-poly {
  fill: var(--c-primary);
  fill-opacity: 0.18;
  stroke: var(--c-primary);
  stroke-width: 2.2;
  stroke-linejoin: round;
}

.wrad-weak-halo {
  fill: var(--c-wrong);
  fill-opacity: 0.18;
}

.wrad-dot {
  fill: var(--c-primary);
  stroke: var(--c-surface);
  stroke-width: 1.6;
}

.wrad-dot.weak {
  fill: var(--c-wrong);
}

.wrad-ax-lbl {
  font-size: 10.5px;
  font-weight: 500;
  fill: var(--c-text-2);
}

.wrad-ax-lbl.weak {
  fill: var(--c-wrong-text);
  font-weight: 700;
}

.wrad-ax-val {
  font-size: 11px;
  font-weight: 600;
  fill: var(--c-text);
}

.wrad-ax-val.weak {
  fill: var(--c-wrong-text);
}

.wrad-focus {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-radius: var(--r-md);
  background: var(--c-surface-2);
  border: 1px solid var(--c-divider);
  min-width: 0;
}

.wrad-focus-top {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.wrad-focus-name {
  font-size: var(--fs-13);
  font-weight: var(--fw-semibold);
  color: var(--c-text);
}

.wrad-focus-band {
  margin-left: auto;
  font-family: var(--font-display);
  font-size: 17px;
  font-weight: var(--fw-semibold);
  color: var(--c-wrong-text);
}

.wrad-gap {
  font-size: var(--fs-12);
  font-weight: var(--fw-medium);
  color: var(--c-primary-text);
}

.wrad-gap.ok {
  color: var(--c-correct-text);
}

.wrad-action {
  margin: 0;
  font-size: var(--fs-12);
  line-height: 1.65;
  color: var(--c-text-2);
  overflow-wrap: anywhere;
}

.wrad-action b {
  color: var(--c-text);
  font-weight: var(--fw-semibold);
}

.wrad-mini-list {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
  margin-top: 2px;
}

.wrad-mini-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 5px 4px;
  border-radius: var(--r-xs);
  background: var(--c-surface);
  border: 1px solid var(--c-divider);
}

.wrad-mini-item.weak {
  background: var(--c-wrong-soft);
  border-color: transparent;
}

.wrad-mini-code {
  font-size: 10.5px;
  font-weight: var(--fw-semibold);
  color: var(--c-text-3);
}

.wrad-mini-item.weak .wrad-mini-code,
.wrad-mini-item.weak .wrad-mini-val {
  color: var(--c-wrong-text);
}

.wrad-mini-val {
  font-size: var(--fs-13);
  font-weight: var(--fw-semibold);
  color: var(--c-text);
}

@media (max-width: 640px) {
  .wrad-body {
    grid-template-columns: 1fr;
    gap: 10px;
  }

  .wrad-svg {
    max-width: 240px;
  }
}

@media print {
  .wrad-card {
    break-inside: avoid;
  }
}
</style>
