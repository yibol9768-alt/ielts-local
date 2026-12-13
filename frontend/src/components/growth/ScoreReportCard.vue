<script setup lang="ts">
// 官方 IELTS Test Report Form (TRF) 风格可打印成绩单组件
// 可直接传入 coach.profileAnalysis() 的 Analysis 或自定义模考结果，供 MockCenterView / StatsView 复用。
import { computed } from "vue";
import Icon from "@/components/ui/Icon.vue";
import type { Analysis, Bands } from "@/lib/coach";
import { fmtBand, shortDate, tidyNums } from "@/lib/format";
import { radarPolygonPoints, sanitizeNickname, type SkillBandKey } from "@/lib/shareCard";

export interface CustomScoreReport {
  title?: string;
  generatedAt?: string;
  overall: number | null;
  overallRange?: { low: number; high: number } | null;
  skills: Partial<Record<SkillBandKey, { band: number | null; basisZh?: string; low?: number | null; high?: number | null }>>;
  attempts?: number;
  questions?: number;
  strengths?: string[];
  weaknesses?: string[];
}

const props = withDefaults(
  defineProps<{
    analysis?: Analysis | null;
    customReport?: CustomScoreReport | null;
    targetBand?: Bands | null;
    examDate?: string | null;
    candidateName?: string | null;
    compact?: boolean;
    showActions?: boolean;
  }>(),
  {
    analysis: null,
    customReport: null,
    targetBand: null,
    examDate: null,
    candidateName: "备考同学",
    compact: false,
    showActions: true
  }
);

const emit = defineEmits<{
  share: [];
  print: [];
}>();

const SKILL_LIST: { key: SkillBandKey; zh: string; en: string; icon: string }[] = [
  { key: "listening", zh: "听力", en: "Listening", icon: "head" },
  { key: "reading", zh: "阅读", en: "Reading", icon: "book" },
  { key: "writing", zh: "写作", en: "Writing", icon: "pen" },
  { key: "speaking", zh: "口语", en: "Speaking", icon: "mic" }
];

const safeCandidate = computed(() => sanitizeNickname(props.candidateName, "备考同学"));

const reportTitle = computed(() => props.customReport?.title || "雅思练习成绩单");

const reportDate = computed(() => {
  const raw = props.customReport?.generatedAt || props.analysis?.generatedAt;
  if (!raw) {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) {
    const p = (n: number) => String(n).padStart(2, "0");
    return `${parsed.getFullYear()}-${p(parsed.getMonth() + 1)}-${p(parsed.getDate())}`;
  }
  return shortDate(raw);
});

const skillRows = computed(() => {
  return SKILL_LIST.map((meta) => {
    const fromCustom = props.customReport?.skills?.[meta.key];
    const fromAnalysis = props.analysis?.bands?.find((b) => b.skill === meta.key);
    const band = fromCustom ? fromCustom.band : (fromAnalysis?.band ?? null);
    const low = fromCustom ? (fromCustom.low ?? null) : (fromAnalysis?.low ?? null);
    const high = fromCustom ? (fromCustom.high ?? null) : (fromAnalysis?.high ?? null);
    const basisZh = fromCustom?.basisZh || fromAnalysis?.basisZh || (band == null ? "尚未完成该科评测" : "根据近期练习折算");
    const target = props.targetBand?.[meta.key] ?? props.targetBand?.overall ?? null;
    const gap = band != null && target != null ? Number((band - target).toFixed(1)) : null;
    return {
      ...meta,
      band,
      low,
      high,
      basisZh: tidyNums(basisZh),
      target,
      gap
    };
  });
});

const gradedSkills = computed(() => skillRows.value.filter((s) => s.band != null));
const missingSkillNames = computed(() => skillRows.value.filter((s) => s.band == null).map((s) => s.zh));

const overallBand = computed<number | null>(() => {
  if (props.customReport) return props.customReport.overall;
  if (props.analysis?.overall?.band != null) return props.analysis.overall.band;
  if (!gradedSkills.value.length) return null;
  const avg = gradedSkills.value.reduce((acc, s) => acc + (s.band || 0), 0) / gradedSkills.value.length;
  return Math.round(avg * 2) / 2;
});

const overallRangeText = computed(() => {
  const lo = props.customReport?.overallRange?.low ?? props.analysis?.overall?.low ?? null;
  const hi = props.customReport?.overallRange?.high ?? props.analysis?.overall?.high ?? null;
  if (lo == null || hi == null || lo === hi) return "";
  return `大致区间 ${fmtBand(lo)} – ${fmtBand(hi)}`;
});

const targetOverall = computed<number | null>(() => {
  const t = props.targetBand?.overall;
  return typeof t === "number" && Number.isFinite(t) && t > 0 ? t : null;
});

const overallGap = computed(() => {
  if (overallBand.value == null || targetOverall.value == null) return null;
  return Number((targetOverall.value - overallBand.value).toFixed(1));
});

const goalProgressPct = computed(() => {
  if (overallBand.value == null || targetOverall.value == null || targetOverall.value <= 0) return 0;
  return Math.max(8, Math.min(100, Math.round((overallBand.value / targetOverall.value) * 100)));
});

const countdownDays = computed<number | null>(() => {
  if (!props.examDate) return null;
  const t = Date.parse(`${props.examDate.slice(0, 10)}T00:00:00`);
  if (!Number.isFinite(t)) return null;
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const diff = Math.ceil((t - now.getTime()) / 86400000);
  return diff >= 0 ? diff : null;
});

const attemptsCount = computed(() => props.customReport?.attempts ?? props.analysis?.attempts ?? 0);
const questionsCount = computed(() => props.customReport?.questions ?? props.analysis?.questions ?? 0);

const strengths = computed(() => {
  if (props.customReport?.strengths?.length) return props.customReport.strengths.slice(0, 3);
  return (props.analysis?.strengths || []).slice(0, 3).map((x) => x.labelZh);
});

const weaknesses = computed(() => {
  if (props.customReport?.weaknesses?.length) return props.customReport.weaknesses.slice(0, 3);
  return (props.analysis?.weaknesses || []).slice(0, 3).map((x) => x.labelZh);
});

const radarSkills = computed<Partial<Record<SkillBandKey, number | null>>>(() => ({
  listening: skillRows.value[0]?.band ?? null,
  reading: skillRows.value[1]?.band ?? null,
  writing: skillRows.value[2]?.band ?? null,
  speaking: skillRows.value[3]?.band ?? null
}));

const RADAR_CX = 130;
const RADAR_CY = 122;
const RADAR_R = 82;

const radar = computed(() => radarPolygonPoints(radarSkills.value, RADAR_CX, RADAR_CY, RADAR_R));

const targetRadarPoints = computed(() => {
  if (targetOverall.value == null) return "";
  const r = (Math.min(9, targetOverall.value) / 9) * RADAR_R;
  return `${RADAR_CX},${(RADAR_CY - r).toFixed(1)} ${(RADAR_CX + r).toFixed(1)},${RADAR_CY} ${RADAR_CX},${(RADAR_CY + r).toFixed(1)} ${(RADAR_CX - r).toFixed(1)},${RADAR_CY}`;
});

function ringPoints(bandVal: number): string {
  const r = (bandVal / 9) * RADAR_R;
  return `${RADAR_CX},${(RADAR_CY - r).toFixed(1)} ${(RADAR_CX + r).toFixed(1)},${RADAR_CY} ${RADAR_CX},${(RADAR_CY + r).toFixed(1)} ${(RADAR_CX - r).toFixed(1)},${RADAR_CY}`;
}

function deltaLabel(gap: number | null): string {
  if (gap == null) return "";
  if (gap >= 0) return gap === 0 ? "已达标" : `+${gap.toFixed(1)}`;
  return `${gap.toFixed(1)}`;
}

function handlePrint() {
  emit("print");
  if (typeof window !== "undefined" && typeof window.print === "function") {
    window.print();
  }
}
</script>

<template>
  <article class="srcard-sheet" :class="{ 'srcard-compact': compact }" aria-label="雅思练习成绩单">
    <div class="srcard-frame">
      <!-- TRF Header -->
      <header class="srcard-head">
        <div class="srcard-brand">
          <div class="srcard-seal" aria-hidden="true">雅</div>
          <div>
            <p class="srcard-eyebrow">IELTS PRACTICE TEST REPORT FORM</p>
            <h2 class="serif srcard-title">{{ reportTitle }}</h2>
          </div>
        </div>
        <div class="srcard-meta-grid">
          <div class="srcard-meta-item">
            <span class="srcard-meta-k">考生昵称</span>
            <b class="srcard-meta-v">{{ safeCandidate }}</b>
          </div>
          <div class="srcard-meta-item">
            <span class="srcard-meta-k">生成日期</span>
            <b class="srcard-meta-v num">{{ reportDate }}</b>
          </div>
          <div class="srcard-meta-item">
            <span class="srcard-meta-k">评估口径</span>
            <b class="srcard-meta-v">
              {{ gradedSkills.length === 4 ? "四科完整" : gradedSkills.length > 0 ? `已测 ${gradedSkills.length}/4 科` : "待评测" }}
            </b>
          </div>
        </div>
      </header>

      <!-- Score Matrix: Overall + 4 Skills -->
      <section class="srcard-scores" aria-label="总分与四科成绩">
        <div class="srcard-overall" :class="{ 'srcard-empty-score': overallBand == null }">
          <span class="srcard-box-label">OVERALL BAND SCORE</span>
          <span class="srcard-box-sublabel">总分估计</span>
          <strong class="serif num srcard-overall-num">{{ fmtBand(overallBand) }}</strong>
          <span v-if="overallRangeText" class="srcard-range num">{{ overallRangeText }}</span>
          <p class="srcard-overall-note">
            <template v-if="overallBand == null">完成任意模考或练习后自动生成估分</template>
            <template v-else-if="missingSkillNames.length">
              暂缺{{ missingSkillNames.join("、") }}，按已测科目平均折算
            </template>
            <template v-else>四科均分按 0.5 档位取整</template>
          </p>
        </div>

        <div class="srcard-skills-grid">
          <div
            v-for="sk in skillRows"
            :key="sk.key"
            class="srcard-skill-box"
            :class="{ 'srcard-skill-missing': sk.band == null }"
          >
            <div class="srcard-skill-top">
              <span class="srcard-skill-name">
                <Icon :name="sk.icon" size="xs" />
                <b>{{ sk.zh }}</b>
                <small>{{ sk.en }}</small>
              </span>
              <span
                v-if="sk.band != null && sk.gap != null"
                class="tag srcard-delta"
                :class="sk.gap >= 0 ? 'ok' : sk.gap <= -1 ? 'bad' : 'warn'"
              >
                {{ deltaLabel(sk.gap) }}
              </span>
              <span v-else-if="sk.band == null" class="tag srcard-delta">待测</span>
            </div>
            <div class="srcard-skill-val">
              <b class="serif num">{{ fmtBand(sk.band) }}</b>
              <span v-if="sk.target != null" class="srcard-skill-target num">目标 {{ fmtBand(sk.target) }}</span>
            </div>
            <p class="srcard-skill-basis">{{ sk.basisZh }}</p>
          </div>
        </div>
      </section>

      <!-- Radar + Target Readiness + Strengths/Weaknesses -->
      <section class="srcard-analytics">
        <div class="srcard-radar-panel">
          <div class="srcard-panel-head">
            <h3 class="serif">四科能力雷达</h3>
            <div class="srcard-legend">
              <span><i class="srcard-lg-cur" />当前估分</span>
              <span v-if="targetOverall != null"><i class="srcard-lg-target" />目标 {{ fmtBand(targetOverall) }}</span>
            </div>
          </div>
          <svg viewBox="0 0 260 244" class="srcard-radar-svg" role="img" aria-label="听读写说四科能力雷达图">
            <polygon
              v-for="lv in [3, 6, 9]"
              :key="lv"
              :points="ringPoints(lv)"
              class="srcard-radar-ring"
              :class="{ 'srcard-radar-mid': lv === 6 }"
            />
            <line :x1="RADAR_CX" :y1="RADAR_CY - RADAR_R" :x2="RADAR_CX" :y2="RADAR_CY + RADAR_R" class="srcard-radar-axis" />
            <line :x1="RADAR_CX - RADAR_R" :y1="RADAR_CY" :x2="RADAR_CX + RADAR_R" :y2="RADAR_CY" class="srcard-radar-axis" />
            <polygon v-if="targetRadarPoints" :points="targetRadarPoints" class="srcard-radar-target" />
            <polygon :points="radar.points" class="srcard-radar-poly" />
            <circle
              v-for="v in radar.vertices"
              :key="v.key"
              :cx="v.x"
              :cy="v.y"
              :r="v.band != null ? 4.2 : 3"
              :class="v.band != null ? 'srcard-radar-dot' : 'srcard-radar-dot-muted'"
            />
            <text :x="RADAR_CX" :y="RADAR_CY - RADAR_R - 12" text-anchor="middle" class="srcard-radar-lbl">
              听力 {{ fmtBand(radarSkills.listening) }}
            </text>
            <text :x="RADAR_CX + RADAR_R + 10" :y="RADAR_CY + 4" text-anchor="start" class="srcard-radar-lbl">
              阅读 {{ fmtBand(radarSkills.reading) }}
            </text>
            <text :x="RADAR_CX" :y="RADAR_CY + RADAR_R + 22" text-anchor="middle" class="srcard-radar-lbl">
              写作 {{ fmtBand(radarSkills.writing) }}
            </text>
            <text :x="RADAR_CX - RADAR_R - 10" :y="RADAR_CY + 4" text-anchor="end" class="srcard-radar-lbl">
              口语 {{ fmtBand(radarSkills.speaking) }}
            </text>
          </svg>
        </div>

        <div class="srcard-summary-panel">
          <div class="srcard-goal-box">
            <div class="srcard-panel-head">
              <h3 class="serif">目标分差距与达标进度</h3>
              <span v-if="countdownDays != null" class="tag primary num">
                {{ countdownDays === 0 ? "今日上考场" : `距考试 ${countdownDays} 天` }}
              </span>
            </div>
            <template v-if="targetOverall != null">
              <div class="srcard-goal-row">
                <span class="srcard-goal-status">
                  <template v-if="overallGap == null">目标总分 {{ fmtBand(targetOverall) }}，待生成当前估分</template>
                  <template v-else-if="overallGap <= 0">已达到目标总分 {{ fmtBand(targetOverall) }}</template>
                  <template v-else>距离目标 {{ fmtBand(targetOverall) }} 还差 <b class="num">{{ overallGap.toFixed(1) }}</b> 分</template>
                </span>
                <b class="num srcard-goal-pct">{{ goalProgressPct }}%</b>
              </div>
              <div class="bar srcard-goal-bar" :class="{ ok: overallGap != null && overallGap <= 0 }">
                <i :style="{ width: `${goalProgressPct}%` }" />
              </div>
            </template>
            <p v-else class="srcard-muted-note">暂未设定目标分，可在「计划」页设置目标总分与考试日期。</p>
            <p v-if="attemptsCount || questionsCount" class="srcard-evidence num">
              统计样本：{{ attemptsCount }} 次练习 · {{ questionsCount }} 道已判分题目
            </p>
          </div>

          <div class="srcard-sw-grid">
            <div class="srcard-sw-col">
              <span class="srcard-sw-head srcard-sw-ok">优势巩固</span>
              <ul v-if="strengths.length" class="srcard-sw-list">
                <li v-for="item in strengths" :key="item">{{ item }}</li>
              </ul>
              <p v-else class="srcard-muted-note">多完成几套听读模考后自动识别强项。</p>
            </div>
            <div class="srcard-sw-col">
              <span class="srcard-sw-head srcard-sw-weak">优先提分项</span>
              <ul v-if="weaknesses.length" class="srcard-sw-list">
                <li v-for="item in weaknesses" :key="item">{{ item }}</li>
              </ul>
              <p v-else class="srcard-muted-note">暂无明显短板，继续保持整套限时节奏。</p>
            </div>
          </div>
        </div>
      </section>

      <!-- Footer + Disclaimer + Actions -->
      <footer class="srcard-foot">
        <p class="srcard-disclaimer">
          <Icon name="info" size="xs" />
          <span>本估分由练习记录生成，不代表官方考试成绩 · 雅思训练 IELTS Trainer</span>
        </p>
        <div v-if="showActions" class="srcard-actions srcard-noprint">
          <button type="button" class="btn sm" @click="handlePrint">
            <Icon name="download" size="sm" />打印 / 导出 PDF
          </button>
          <button type="button" class="btn primary sm" @click="emit('share')">
            <Icon name="image" size="sm" />一键生成分享海报
          </button>
        </div>
      </footer>
    </div>
  </article>
</template>

<style scoped>
.srcard-sheet {
  background: var(--c-surface);
  border: 1px solid var(--c-border-strong);
  border-radius: var(--r-xl);
  padding: 10px;
  box-shadow: var(--sh-2);
}

.srcard-frame {
  border: 1px solid var(--c-border);
  border-radius: calc(var(--r-xl) - 6px);
  padding: 22px 24px 18px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.srcard-compact .srcard-frame {
  padding: 16px 18px 14px;
  gap: 14px;
}

.srcard-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--c-divider);
  flex-wrap: wrap;
}

.srcard-brand {
  display: flex;
  align-items: center;
  gap: 12px;
}

.srcard-seal {
  width: 38px;
  height: 38px;
  border-radius: 10px;
  background: var(--c-primary-fill);
  color: var(--c-on-primary);
  display: grid;
  place-items: center;
  font-family: var(--font-display);
  font-size: 20px;
  font-weight: 700;
  flex: none;
}

.srcard-eyebrow {
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 1.2px;
  color: var(--c-text-3);
  line-height: 1.3;
}

.srcard-title {
  font-size: 21px;
  font-weight: 600;
  color: var(--c-text);
  margin-top: 2px;
}

.srcard-meta-grid {
  display: flex;
  gap: 18px;
  flex-wrap: wrap;
}

.srcard-meta-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 78px;
}

.srcard-meta-k {
  font-size: var(--fs-11);
  color: var(--c-text-3);
}

.srcard-meta-v {
  font-size: var(--fs-13);
  font-weight: 600;
  color: var(--c-text);
}

.srcard-scores {
  display: grid;
  grid-template-columns: 224px minmax(0, 1fr);
  gap: 14px;
}

.srcard-overall {
  border: 1px solid var(--c-border);
  border-radius: var(--r-lg);
  background: var(--c-surface-2);
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
}

.srcard-box-label {
  font-size: 10px;
  letter-spacing: 1px;
  font-weight: 600;
  color: var(--c-text-3);
}

.srcard-box-sublabel {
  font-size: var(--fs-12);
  color: var(--c-text-2);
}

.srcard-overall-num {
  font-size: 48px;
  line-height: 1.08;
  font-weight: 700;
  color: var(--c-primary-text);
  margin: 4px 0 2px;
}

.srcard-empty-score .srcard-overall-num {
  color: var(--c-text-3);
}

.srcard-range {
  font-size: var(--fs-12);
  color: var(--c-text-2);
}

.srcard-overall-note {
  font-size: var(--fs-11);
  color: var(--c-text-3);
  line-height: 1.45;
  margin-top: 4px;
}

.srcard-skills-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.srcard-skill-box {
  border: 1px solid var(--c-border);
  border-radius: var(--r-lg);
  background: var(--n-0);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.srcard-skill-missing {
  background: var(--c-surface-2);
  border-style: dashed;
}

.srcard-skill-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.srcard-skill-name {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--c-text);
  font-size: var(--fs-13);
}

.srcard-skill-name small {
  color: var(--c-text-3);
  font-size: var(--fs-11);
}

.srcard-delta {
  height: 20px;
  padding: 0 7px;
  font-size: 11px;
}

.srcard-skill-val {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.srcard-skill-val b {
  font-size: 28px;
  line-height: 1.15;
  font-weight: 600;
  color: var(--c-text);
}

.srcard-skill-missing .srcard-skill-val b {
  color: var(--c-text-3);
}

.srcard-skill-target {
  font-size: var(--fs-11);
  color: var(--c-text-3);
}

.srcard-skill-basis {
  font-size: var(--fs-11);
  color: var(--c-text-3);
  line-height: 1.4;
}

.srcard-analytics {
  display: grid;
  grid-template-columns: 272px minmax(0, 1fr);
  gap: 16px;
  align-items: stretch;
}

.srcard-radar-panel,
.srcard-summary-panel {
  border: 1px solid var(--c-border);
  border-radius: var(--r-lg);
  background: var(--c-surface-2);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.srcard-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.srcard-panel-head h3 {
  font-size: var(--fs-14);
  font-weight: 600;
  color: var(--c-text);
}

.srcard-legend {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: var(--fs-11);
  color: var(--c-text-3);
}

.srcard-legend span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.srcard-lg-cur,
.srcard-lg-target {
  display: inline-block;
  width: 10px;
  height: 3px;
  border-radius: 2px;
}

.srcard-lg-cur {
  background: var(--c-primary);
}

.srcard-lg-target {
  background: var(--c-correct);
}

.srcard-radar-svg {
  width: 100%;
  max-width: 244px;
  height: auto;
  margin: auto;
  display: block;
}

.srcard-radar-ring {
  fill: none;
  stroke: var(--c-border-strong);
  stroke-width: 1;
}

.srcard-radar-mid {
  stroke-dasharray: 4 3;
}

.srcard-radar-axis {
  stroke: var(--c-divider);
  stroke-width: 1;
}

.srcard-radar-target {
  fill: none;
  stroke: var(--c-correct);
  stroke-width: 1.5;
  stroke-dasharray: 4 3;
}

.srcard-radar-poly {
  fill: color-mix(in srgb, var(--c-primary) 22%, transparent);
  stroke: var(--c-primary);
  stroke-width: 2;
  stroke-linejoin: round;
}

.srcard-radar-dot {
  fill: var(--c-primary);
  stroke: var(--c-surface);
  stroke-width: 1.5;
}

.srcard-radar-dot-muted {
  fill: var(--c-text-3);
  stroke: var(--c-surface);
  stroke-width: 1.5;
}

.srcard-radar-lbl {
  font-size: 11px;
  font-weight: 500;
  fill: var(--c-text-2);
  font-family: var(--font-ui);
}

.srcard-goal-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--c-divider);
}

.srcard-goal-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--fs-13);
}

.srcard-goal-status {
  color: var(--c-text-2);
}

.srcard-goal-status b {
  color: var(--c-primary-text);
}

.srcard-goal-pct {
  font-size: var(--fs-13);
  color: var(--c-text);
}

.srcard-goal-bar {
  height: 8px;
}

.srcard-evidence,
.srcard-muted-note {
  font-size: var(--fs-12);
  color: var(--c-text-3);
  line-height: 1.45;
}

.srcard-sw-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  flex: 1;
}

.srcard-sw-col {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.srcard-sw-head {
  display: inline-flex;
  align-self: flex-start;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: var(--fs-11);
  font-weight: 600;
}

.srcard-sw-ok {
  background: var(--c-correct-soft);
  color: var(--c-correct-text);
}

.srcard-sw-weak {
  background: var(--c-primary-soft);
  color: var(--c-primary-text);
}

.srcard-sw-list {
  margin: 0;
  padding-left: 16px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--fs-12);
  color: var(--c-text-2);
  line-height: 1.45;
}

.srcard-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--c-divider);
  flex-wrap: wrap;
}

.srcard-disclaimer {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-11);
  color: var(--c-text-3);
}

.srcard-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

@media (max-width: 820px) {
  .srcard-scores,
  .srcard-analytics {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 560px) {
  .srcard-frame {
    padding: 14px;
  }
  .srcard-skills-grid,
  .srcard-sw-grid {
    grid-template-columns: 1fr;
  }
  .srcard-actions {
    width: 100%;
  }
  .srcard-actions .btn {
    flex: 1;
  }
}

@media print {
  @page {
    size: A4 portrait;
    margin: 12mm;
  }
  .srcard-sheet {
    background: #fdfcf9 !important;
    color: #1f1e1d !important;
    border: 1.5px solid #c9c5ba !important;
    box-shadow: none !important;
    border-radius: 10px !important;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .srcard-frame {
    border-color: #dedad0 !important;
    padding: 16px 18px !important;
  }
  .srcard-overall,
  .srcard-skill-box,
  .srcard-radar-panel,
  .srcard-summary-panel {
    background: #faf9f5 !important;
    border-color: #dedad0 !important;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .srcard-noprint {
    display: none !important;
  }
}
</style>
