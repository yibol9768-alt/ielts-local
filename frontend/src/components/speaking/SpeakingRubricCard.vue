<script setup lang="ts">
// 雅思口语四维评分卡（FC / LR / GRA / PR）+ 高分改写对比 + 一键导出 Markdown / 打印复习卡片。
// 同时兼容：1) 应用内单题 AI 评分（Grade）；2) 口语任务复盘页的多条记录（贴回的 ChatGPT 反馈 + 应用内逐题评分）。
import { computed } from "vue";
import Icon from "@/components/ui/Icon.vue";
import { BAND_NOTE, bandLine, critText, fmtBand, rangeText } from "@/lib/band";
import { cleanLimits } from "@/lib/aiLimits";
import { isPasted, parseFeedback, SOURCE_ZH, sourceOf } from "@/lib/speakback";
import type { Grade } from "@/lib/ai";
import type { SpeakingRecord } from "@/lib/speakingRecords";
import { toast } from "@/lib/overlay";

const props = withDefaults(defineProps<{
  title?: string;
  dateLabel?: string;
  sourceLabel?: string;
  grade?: (Grade & Record<string, any>) | null;
  records?: SpeakingRecord[];
  transcript?: string;
  question?: string;
  part?: number;
  compact?: boolean;
}>(), {
  title: "雅思口语复盘",
  dateLabel: "",
  sourceLabel: "",
  grade: null,
  records: () => [],
  transcript: "",
  question: "",
  part: 0,
  compact: false
});

const emit = defineEmits<{
  exportMarkdown: [payload: { filename: string; markdown: string }];
  printCard: [];
}>();

type DimKey = "fluencyAndCoherence" | "lexicalResource" | "grammaticalRangeAndAccuracy" | "pronunciation";

interface DimCard {
  key: DimKey;
  code: "FC" | "LR" | "GRA" | "PR";
  title: string;
  en: string;
  score: number | null;
  comment: string;
  nextAction: string;
  evidence: string;
  isPronunciation: boolean;
  refTag?: string;
}

interface ComparePair {
  id: string;
  part?: number;
  question: string;
  original: string;
  rewrite: string;
  band?: number | null;
}

function roundHalf(n: number): number {
  return Math.round(n * 2 + 1e-9) / 2;
}

function toValidScore(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 9) return null;
  return roundHalf(n);
}

function extractRecordScores(r: SpeakingRecord): {
  overall: number | null;
  scores: Record<DimKey, number | null>;
  inferredPr: boolean;
} {
  const g = r.grade as Record<string, any> | null | undefined;
  const rawScores = (g?.scores && typeof g.scores === "object" ? g.scores : {}) as Record<string, unknown>;
  let fc = toValidScore(rawScores.fluencyAndCoherence ?? rawScores.fc);
  let lr = toValidScore(rawScores.lexicalResource ?? rawScores.lr);
  let gra = toValidScore(rawScores.grammaticalRangeAndAccuracy ?? rawScores.gra);
  let pr = toValidScore(rawScores.pronunciation ?? rawScores.p ?? rawScores.pr);
  let overall = toValidScore(r.band ?? g?.overallBand);
  let inferredPr = Boolean(g?.pronunciationInferred) || sourceOf(r) === "app-ai" || sourceOf(r) === "app-ai-transcript";

  if ((fc == null || lr == null || gra == null || pr == null || overall == null) && r.feedback) {
    const parsed = parseFeedback(r.feedback);
    fc = fc ?? parsed.scores.fc;
    lr = lr ?? parsed.scores.lr;
    gra = gra ?? parsed.scores.gra;
    pr = pr ?? parsed.scores.p;
    overall = overall ?? parsed.overall;
    if (sourceOf(r) === "chatgpt" || sourceOf(r) === "chatgpt-self-reported") {
      inferredPr = Boolean(g?.pronunciationInferred);
    }
  }

  return {
    overall,
    scores: {
      fluencyAndCoherence: fc,
      lexicalResource: lr,
      grammaticalRangeAndAccuracy: gra,
      pronunciation: pr
    },
    inferredPr
  };
}

const resolved = computed(() => {
  if (props.grade) {
    const g = props.grade;
    const raw = (g.scores || {}) as Record<string, unknown>;
    const scores: Record<DimKey, number | null> = {
      fluencyAndCoherence: toValidScore(raw.fluencyAndCoherence ?? raw.fc),
      lexicalResource: toValidScore(raw.lexicalResource ?? raw.lr),
      grammaticalRangeAndAccuracy: toValidScore(raw.grammaticalRangeAndAccuracy ?? raw.gra),
      pronunciation: toValidScore(raw.pronunciation ?? raw.p ?? raw.pr)
    };
    const overall = toValidScore(g.overallBand);
    const cf = (g.criterionFeedback || {}) as Record<string, { band?: number; comment?: string; nextBandAction?: string; evidence?: string }>;
    const checklist = Array.isArray(g.improvementChecklist) ? g.improvementChecklist.filter(Boolean) : [];
    const strengths = Array.isArray(g.strengths) ? g.strengths.filter(Boolean) : [];
    const pairs: ComparePair[] = [];
    if (g.rewrite || props.transcript.trim()) {
      pairs.push({
        id: "single",
        part: props.part || undefined,
        question: props.question || props.title,
        original: props.transcript.trim(),
        rewrite: String(g.rewrite || "").trim(),
        band: overall
      });
    }
    return {
      hasScore: overall != null || Object.values(scores).some((v) => v != null),
      overall,
      scores,
      criterionFeedback: cf,
      checklist,
      strengths,
      pairs,
      primaryGrade: g as Grade,
      sourceText: props.sourceLabel || "应用内 AI 评分",
      prNote: scores.pronunciation == null
        ? "基于转写参考 · 纯文本作答未直接评估语音语调"
        : g.pronunciationInferred
          ? "基于转写参考 · 按文本节奏与停顿推断"
          : "基于转写参考 · 建议配合原声回放核对连读与重音",
      disclaimer: g.disclaimer || "AI 评分仅供参考",
      limitations: cleanLimits(g.limitations),
      pastedFeedbacks: [] as { at: string; title: string; source: string; text: string }[]
    };
  }

  // Aggregate from SpeakingRecord[]
  const recs = props.records || [];
  const pasted = recs.filter((r) => isPasted(r));
  const inApp = recs.filter((r) => !isPasted(r));
  const parsedList = recs.map((r) => ({ rec: r, data: extractRecordScores(r) }));

  // Prefer pasted ChatGPT full-session rubric if present, otherwise average in-app AI grades
  const rubricSource = parsedList.filter((x) => isPasted(x.rec) && (x.data.overall != null || Object.values(x.data.scores).some((v) => v != null)));
  const pool = rubricSource.length
    ? rubricSource
    : parsedList.filter((x) => x.data.overall != null || Object.values(x.data.scores).some((v) => v != null));

  const avgOf = (nums: number[]) => (nums.length ? roundHalf(nums.reduce((a, b) => a + b, 0) / nums.length) : null);

  const dimKeys: DimKey[] = ["fluencyAndCoherence", "lexicalResource", "grammaticalRangeAndAccuracy", "pronunciation"];
  const scores: Record<DimKey, number | null> = {
    fluencyAndCoherence: null,
    lexicalResource: null,
    grammaticalRangeAndAccuracy: null,
    pronunciation: null
  };
  for (const k of dimKeys) {
    const vals = pool.map((x) => x.data.scores[k]).filter((v): v is number => v != null);
    scores[k] = avgOf(vals);
  }
  const overallVals = pool.map((x) => x.data.overall).filter((v): v is number => v != null);
  const overall = avgOf(overallVals);

  const firstWithCf = pool.find((x) => x.rec.grade && typeof (x.rec.grade as any).criterionFeedback === "object")?.rec.grade as Grade | undefined;
  const primaryGrade = (pool[0]?.rec.grade as Grade | undefined) || null;

  const checklistSet = new Set<string>();
  const strengthsSet = new Set<string>();
  const pairs: ComparePair[] = [];
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    const g = r.grade as Record<string, any> | null | undefined;
    if (Array.isArray(g?.improvementChecklist)) {
      for (const item of g.improvementChecklist) if (typeof item === "string" && item.trim()) checklistSet.add(item.trim());
    }
    if (Array.isArray(g?.strengths)) {
      for (const item of g.strengths) if (typeof item === "string" && item.trim()) strengthsSet.add(item.trim());
    }
    const rewrite = typeof g?.rewrite === "string" ? g.rewrite.trim() : "";
    const orig = typeof r.transcript === "string" ? r.transcript.trim() : "";
    if (rewrite || orig) {
      pairs.push({
        id: r.id || `rec-${i}`,
        part: r.part || undefined,
        question: r.question || `题目 ${i + 1}`,
        original: orig,
        rewrite,
        band: r.band ?? null
      });
    }
  }

  const pastedFeedbacks = pasted
    .filter((r) => typeof r.feedback === "string" && r.feedback.trim())
    .map((r) => ({
      at: r.at,
      title: r.question || props.title,
      source: SOURCE_ZH[sourceOf(r)],
      text: String(r.feedback).trim()
    }));

  const srcParts: string[] = [];
  if (pasted.length) srcParts.push(`${SOURCE_ZH[sourceOf(pasted[0])]} ×${pasted.length}`);
  if (inApp.length) srcParts.push(`应用内作答 ×${inApp.length}`);

  return {
    hasScore: overall != null || Object.values(scores).some((v) => v != null),
    overall,
    scores,
    criterionFeedback: ((firstWithCf as any)?.criterionFeedback || {}) as Record<string, { band?: number; comment?: string; nextBandAction?: string; evidence?: string }>,
    checklist: [...checklistSet].slice(0, 8),
    strengths: [...strengthsSet].slice(0, 6),
    pairs,
    primaryGrade,
    sourceText: props.sourceLabel || srcParts.join(" · ") || "口语复盘",
    prNote: scores.pronunciation == null
      ? "基于转写参考 · 纯文本转写未直接评判语音语调"
      : "基于转写参考 · 结合反馈提取，建议搭配录音自查重音与连读",
    disclaimer: (primaryGrade as any)?.disclaimer || "评分与提分建议仅供备考参考",
    limitations: cleanLimits((primaryGrade as any)?.limitations),
    pastedFeedbacks
  };
});

function defaultComment(code: "FC" | "LR" | "GRA" | "PR", score: number | null): string {
  if (code === "PR") {
    if (score == null) return "发音维度需结合真实录音评估重音、连读与语调；当前仅基于转写文本提供节奏参考。";
    return score >= 7
      ? "反馈显示发音清晰度与语调较稳健（基于转写参考，建议结合原声复核重音与弱读）。"
      : "建议结合录音重点打磨词尾辅音、意群停顿与句子重音（基于转写参考）。";
  }
  if (score == null) return "本次暂无该维度细项分数，完成 AI 评分或贴回四维反馈后将自动展示。";
  if (code === "FC") {
    return score >= 7 ? "回答展开充分，衔接自然，能够围绕主题持续输出。" : "建议用自然过渡词衔接观点，并通过“观点 + 原因 + 细节”减少中途停顿。";
  }
  if (code === "LR") {
    return score >= 7 ? "话题词汇较精准，能自然使用地道搭配与同义替换。" : "建议针对高频话题积累 3–5 组精准动词搭配，减少笼统形容词重复。";
  }
  return score >= 7 ? "复合句与时态控制较稳，能清晰表达假设、对比或因果关系。" : "注意口语中过去时/第三人称单数一致性，并有意识穿插从句提升句式变化。";
}

const dims = computed<DimCard[]>(() => {
  const r = resolved.value;
  const cf = r.criterionFeedback;
  const build = (key: DimKey, code: "FC" | "LR" | "GRA" | "PR", title: string, en: string): DimCard => {
    const score = r.scores[key];
    const item = cf[key];
    return {
      key,
      code,
      title,
      en,
      score,
      comment: item?.comment || defaultComment(code, score),
      nextAction: item?.nextBandAction || "",
      evidence: item?.evidence || "",
      isPronunciation: key === "pronunciation",
      refTag: key === "pronunciation" ? "基于转写参考" : undefined
    };
  };
  return [
    build("fluencyAndCoherence", "FC", "流利度与连贯性", "Fluency & Coherence"),
    build("lexicalResource", "LR", "词汇多样性", "Lexical Resource"),
    build("grammaticalRangeAndAccuracy", "GRA", "语法多样性与准确性", "Grammatical Range & Accuracy"),
    build("pronunciation", "PR", "发音参考", "Pronunciation")
  ];
});

const bandTier = computed(() => {
  const b = resolved.value.overall;
  if (b == null) return "";
  if (b >= 7.5) return "高分冲刺 · Very Good";
  if (b >= 6.5) return "良好水平 · Good User";
  if (b >= 5.5) return "稳步进阶 · Competent";
  return "夯实基础 · Modest";
});

const primaryRewritePairs = computed(() => resolved.value.pairs.filter((p) => p.rewrite));

function buildMarkdown(): string {
  const r = resolved.value;
  const lines: string[] = [];
  lines.push(`# 雅思口语复盘手册：${props.title}`);
  lines.push("");
  const meta: string[] = [];
  if (props.dateLabel) meta.push(`日期：${props.dateLabel}`);
  if (r.sourceText) meta.push(`来源：${r.sourceText}`);
  if (r.overall != null) meta.push(`综合估分：Band ${fmtBand(r.overall)}`);
  if (meta.length) {
    lines.push(`> ${meta.join(" · ")}`);
    lines.push("");
  }

  lines.push("## 一、雅思口语四维评分总览");
  lines.push("");
  lines.push("| 评分维度 | 代码 | 估分 | 说明 |");
  lines.push("| --- | :---: | :---: | --- |");
  for (const d of dims.value) {
    const scoreTxt = d.score == null ? (d.isPronunciation ? "不评（基于转写参考）" : "—") : `Band ${fmtBand(d.score)}${d.isPronunciation ? "（基于转写参考）" : ""}`;
    const note = [d.comment, d.nextAction ? `提分动作：${d.nextAction}` : ""].filter(Boolean).join(" ").replace(/\|/g, "｜");
    lines.push(`| ${d.title} | ${d.code} | ${scoreTxt} | ${note} |`);
  }
  lines.push("");

  if (r.checklist.length) {
    lines.push("## 二、提分行动清单");
    lines.push("");
    r.checklist.forEach((c, idx) => lines.push(`${idx + 1}. ${c}`));
    lines.push("");
  }

  if (r.pairs.length) {
    lines.push("## 三、原句作答与高分改写对比");
    lines.push("");
    for (const pair of r.pairs) {
      const head = pair.part ? `Part ${pair.part} · ${pair.question}` : pair.question;
      lines.push(`### ${head}${pair.band != null ? `（约 ${fmtBand(pair.band)} 分）` : ""}`);
      lines.push("");
      if (pair.original) {
        lines.push("**我的原句表达：**");
        lines.push("");
        lines.push(`> ${pair.original.replace(/\n/g, "\n> ")}`);
        lines.push("");
      }
      if (pair.rewrite) {
        lines.push("**高分地道改写示范：**");
        lines.push("");
        lines.push(pair.rewrite);
        lines.push("");
      }
    }
  }

  if (r.pastedFeedbacks.length) {
    lines.push("## 四、贴回的考官反馈全文");
    lines.push("");
    for (const fb of r.pastedFeedbacks) {
      lines.push(`### ${fb.title}（${fb.source}）`);
      lines.push("");
      lines.push(fb.text);
      lines.push("");
    }
  }

  lines.push("---");
  lines.push(`*${r.disclaimer}。注：发音参考（PR）如未结合原始音频，仅基于转写文本与反馈提供参考。*`);
  return lines.join("\n");
}

function safeFilename(): string {
  const base = (props.title || "ielts-speaking-review")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "-")
    .slice(0, 48)
    .replace(/^-+|-+$/g, "") || "ielts-speaking-review";
  return `口语复盘-${base}.md`;
}

function exportMarkdown() {
  const markdown = buildMarkdown();
  const filename = safeFilename();
  emit("exportMarkdown", { filename, markdown });
  try {
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
    const url = typeof URL !== "undefined" && typeof URL.createObjectURL === "function" ? URL.createObjectURL(blob) : "";
    if (url) {
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* noop */ } }, 500);
    }
    toast("已导出本次口语复盘（Markdown）", "ok", { ms: 2600 });
  } catch {
    toast("导出失败，请稍后重试", "error");
  }
}

function printCard() {
  emit("printCard");
  if (typeof window !== "undefined" && typeof window.print === "function") {
    try { window.print(); } catch { /* noop */ }
  }
}

defineExpose({ buildMarkdown });
</script>

<template>
  <section class="spkrub-card" :class="{ 'spkrub-compact': compact }" aria-label="雅思口语四维评分复盘卡">
    <header class="spkrub-head">
      <div class="spkrub-band-box">
        <span class="spkrub-band-k">综合估分</span>
        <b class="spkrub-band-v serif num">{{ fmtBand(resolved.overall) }}</b>
        <span v-if="resolved.primaryGrade && rangeText(resolved.primaryGrade)" class="spkrub-band-r num">{{ rangeText(resolved.primaryGrade) }}</span>
        <span v-else-if="bandTier" class="spkrub-band-tier">{{ bandTier }}</span>
      </div>

      <div class="spkrub-meta grow">
        <div class="spkrub-meta-top">
          <span class="spkrub-src">{{ resolved.sourceText }}</span>
          <span v-if="dateLabel" class="spkrub-date muted num">{{ dateLabel }}</span>
        </div>
        <h3 v-if="!compact" class="spkrub-title serif">{{ title }}</h3>
        <p class="spkrub-pr-banner">
          <Icon name="info" size="xs" />
          <span>{{ resolved.prNote }}</span>
        </p>
      </div>

      <div class="spkrub-acts">
        <button type="button" class="btn sm primary spkrub-export-btn" @click="exportMarkdown">
          <Icon name="download" size="sm" />导出本次口语复盘（Markdown）
        </button>
        <button type="button" class="btn sm ghost spkrub-print-btn" @click="printCard">
          <Icon name="note" size="sm" />打印复习卡片
        </button>
      </div>
    </header>

    <!-- 四维评分卡：FC / LR / GRA / PR -->
    <div class="spkrub-grid" role="list" aria-label="雅思口语四项评分维度">
      <article
        v-for="d in dims"
        :key="d.key"
        class="spkrub-dim"
        :class="{ 'spkrub-dim-pr': d.isPronunciation, 'spkrub-dim-empty': d.score == null }"
        role="listitem"
      >
        <div class="spkrub-dim-top">
          <div class="spkrub-dim-title">
            <span class="spkrub-code num">{{ d.code }}</span>
            <div>
              <b>{{ d.title }}</b>
              <span class="spkrub-en">{{ d.en }}</span>
            </div>
          </div>
          <div class="spkrub-dim-score">
            <b class="num serif" :title="d.score == null && d.isPronunciation ? '发音要听录音才能判断，只凭文字不评' : undefined">
              {{ d.score == null ? (d.isPronunciation ? "不评" : "—") : critText(d.score) }}
            </b>
          </div>
        </div>

        <span v-if="d.refTag" class="spkrub-ref-tag">{{ d.refTag }}</span>

        <div class="spkrub-bar" aria-hidden="true">
          <i :style="{ width: d.score != null ? `${Math.min(100, (d.score / 9) * 100)}%` : '0%' }" />
        </div>

        <p class="spkrub-dim-comment">{{ d.comment }}</p>
        <p v-if="d.nextAction" class="spkrub-dim-next"><span>提分动作：</span>{{ d.nextAction }}</p>
      </article>
    </div>

    <!-- 提分行动清单 -->
    <div v-if="resolved.checklist.length" class="spkrub-block">
      <div class="spkrub-sec-label">怎样说得更好 · 提分行动清单</div>
      <ol class="spk-check spkrub-check">
        <li v-for="(c, i) in resolved.checklist" :key="i">{{ c }}</li>
      </ol>
    </div>

    <!-- 高分改写对比 -->
    <div v-if="primaryRewritePairs.length" class="spkrub-block">
      <div class="spkrub-sec-label">高分改写对比</div>
      <div class="spkrub-compare-list">
        <div v-for="pair in primaryRewritePairs" :key="pair.id" class="spkrub-compare-item">
          <div v-if="primaryRewritePairs.length > 1 || (!compact && pair.question)" class="spkrub-compare-q">
            <span v-if="pair.part" class="spkrub-part-tag">Part {{ pair.part }}</span>
            <span class="ellipsis">{{ pair.question }}</span>
          </div>
          <div class="spkrub-compare" :class="{ 'spkrub-compare-single': !pair.original }">
            <div v-if="pair.original" class="spkrub-pane spkrub-pane-orig">
              <div class="spkrub-pane-k">你的原句表达</div>
              <p class="spkrub-orig selectable" lang="en">{{ pair.original }}</p>
            </div>
            <div class="spkrub-pane spkrub-pane-rewrite">
              <div class="spkrub-pane-k">高分地道改写示范</div>
              <p class="rewrite spkrub-rewrite selectable" lang="en">{{ pair.rewrite }}</p>
            </div>
          </div>
        </div>
      </div>
    </div>

    <footer class="spkrub-foot">
      <p v-if="resolved.primaryGrade" class="spkrub-note">
        <Icon name="info" size="xs" />
        <span>{{ bandLine(resolved.primaryGrade) }}。{{ BAND_NOTE }}。</span>
      </p>
      <p class="spkrub-disc">
        {{ resolved.disclaimer }}
        <template v-for="l in resolved.limitations" :key="l"> · {{ l }}</template>
      </p>
    </footer>
  </section>
</template>

<style scoped>
.spkrub-card {
  display: flex;
  flex-direction: column;
  gap: 16px;
  border-radius: var(--r-xl);
  border: 1px solid var(--c-border);
  background: var(--c-surface);
  padding: 20px 22px;
}
.spkrub-compact {
  border: 0;
  border-radius: 0;
  padding: 0;
  background: transparent;
}
.spkrub-head {
  display: flex;
  align-items: flex-start;
  gap: 18px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--c-divider);
  flex-wrap: wrap;
}
.spkrub-band-box {
  flex: none;
  min-width: 96px;
  padding: 10px 14px;
  border-radius: var(--r-lg);
  background: var(--c-primary-soft);
  border: 1px solid var(--c-primary-soft-2);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 2px;
}
.spkrub-band-k {
  font-size: var(--fs-11);
  color: var(--c-primary-text);
  font-weight: var(--fw-semibold);
}
.spkrub-band-v {
  font-size: 40px;
  font-weight: 500;
  line-height: 1.05;
  color: var(--c-primary);
}
.spkrub-band-r,
.spkrub-band-tier {
  font-size: var(--fs-11);
  color: var(--c-text-2);
  white-space: nowrap;
}
.spkrub-meta {
  min-width: 200px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.spkrub-meta-top {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.spkrub-src {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--r-full);
  background: var(--c-surface-3);
  color: var(--c-text-2);
  font-size: var(--fs-11);
  font-weight: var(--fw-semibold);
}
.spkrub-date {
  font-size: var(--fs-12);
}
.spkrub-title {
  font-size: 20px;
  font-weight: 500;
  line-height: 1.3;
  margin: 0;
  color: var(--c-text);
}
.spkrub-pr-banner {
  margin: 0;
  display: flex;
  align-items: flex-start;
  gap: 5px;
  font-size: var(--fs-12);
  line-height: 1.5;
  color: var(--c-text-2);
}
.spkrub-pr-banner > .ic {
  flex: none;
  margin-top: 2px;
  color: var(--c-primary-text);
}
.spkrub-acts {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-left: auto;
}

.spkrub-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.spkrub-dim {
  border-radius: var(--r-lg);
  border: 1px solid var(--c-border);
  background: var(--c-surface-2);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.spkrub-dim-pr {
  border-style: dashed;
  border-color: var(--c-border-strong);
}
.spkrub-dim-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}
.spkrub-dim-title {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;
}
.spkrub-code {
  flex: none;
  display: inline-grid;
  place-items: center;
  min-width: 34px;
  height: 24px;
  padding: 0 6px;
  border-radius: 6px;
  background: var(--c-primary-soft);
  color: var(--c-primary-text);
  font-size: var(--fs-11);
  font-weight: var(--fw-bold);
}
.spkrub-dim-pr .spkrub-code {
  background: var(--c-note-soft);
  color: var(--c-note-text);
}
.spkrub-dim-title b {
  display: block;
  font-size: var(--fs-13);
  font-weight: var(--fw-semibold);
  color: var(--c-text);
  line-height: 1.3;
}
.spkrub-en {
  display: block;
  font-size: var(--fs-11);
  color: var(--c-text-3);
  line-height: 1.3;
}
.spkrub-dim-score b {
  font-size: 18px;
  font-weight: 500;
  color: var(--c-primary-text);
  white-space: nowrap;
}
.spkrub-dim-empty .spkrub-dim-score b {
  color: var(--c-text-3);
  font-family: var(--font-ui);
  font-size: var(--fs-12);
}
.spkrub-ref-tag {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: var(--r-full);
  background: var(--c-note-soft);
  color: var(--c-note-text);
  font-size: 11px;
  font-weight: var(--fw-semibold);
}
.spkrub-bar {
  height: 6px;
  border-radius: var(--r-full);
  background: var(--c-surface-3);
  overflow: hidden;
}
.spkrub-bar i {
  display: block;
  height: 100%;
  border-radius: var(--r-full);
  background: linear-gradient(90deg, var(--c-primary), color-mix(in srgb, var(--c-primary) 55%, var(--c-primary-soft-2)));
  transition: width var(--dur) var(--ease);
}
.spkrub-dim-pr .spkrub-bar i {
  background: var(--c-note);
}
.spkrub-dim-comment {
  margin: 0;
  font-size: var(--fs-12);
  line-height: 1.6;
  color: var(--c-text-2);
  overflow-wrap: anywhere;
}
.spkrub-dim-next {
  margin: 0;
  font-size: var(--fs-12);
  line-height: 1.55;
  color: var(--c-correct-text);
  overflow-wrap: anywhere;
}
.spkrub-dim-next span {
  font-weight: var(--fw-semibold);
}

.spkrub-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.spkrub-sec-label {
  font-size: var(--fs-12);
  font-weight: var(--fw-semibold);
  color: var(--c-text-2);
  letter-spacing: .01em;
}
.spkrub-check {
  margin: 0;
  padding-left: 20px;
  font-size: var(--fs-13);
  line-height: 1.75;
  color: var(--c-text);
  overflow-wrap: anywhere;
}
.spkrub-check li + li {
  margin-top: 4px;
}

.spkrub-compare-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.spkrub-compare-item {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.spkrub-compare-q {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--fs-13);
  font-weight: var(--fw-medium);
  color: var(--c-text);
  min-width: 0;
}
.spkrub-part-tag {
  flex: none;
  font-size: var(--fs-11);
  font-weight: var(--fw-semibold);
  padding: 1px 7px;
  border-radius: 6px;
  background: var(--c-primary-soft);
  color: var(--c-primary-text);
}
.spkrub-compare {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.spkrub-compare-single {
  grid-template-columns: minmax(0, 1fr);
}
.spkrub-pane {
  border-radius: var(--r-md);
  padding: 12px 14px;
  border: 1px solid var(--c-border);
  background: var(--c-surface-2);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.spkrub-pane-rewrite {
  background: color-mix(in srgb, var(--c-correct-soft) 55%, var(--c-surface));
  border-color: color-mix(in srgb, var(--c-correct) 35%, var(--c-border));
}
.spkrub-pane-k {
  font-size: var(--fs-11);
  font-weight: var(--fw-semibold);
  color: var(--c-text-3);
}
.spkrub-pane-rewrite .spkrub-pane-k {
  color: var(--c-correct-text);
}
.spkrub-orig,
.spkrub-rewrite {
  margin: 0;
  font-family: var(--font-read);
  font-size: calc(14.5px * var(--text-scale));
  line-height: 1.75;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--c-text);
}

.spkrub-foot {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 10px;
  border-top: 1px solid var(--c-divider);
}
.spkrub-note {
  margin: 0;
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: var(--fs-12);
  line-height: 1.55;
  color: var(--c-text-3);
}
.spkrub-note > .ic {
  flex: none;
  margin-top: 2px;
}
.spkrub-disc {
  margin: 0;
  font-size: var(--fs-11);
  color: var(--c-text-3);
  line-height: 1.55;
}

@media (max-width: 720px) {
  .spkrub-card { padding: 14px; gap: 12px; }
  .spkrub-compact { padding: 0; }
  .spkrub-head { gap: 12px; padding-bottom: 12px; }
  .spkrub-band-box {
    width: 100%;
    flex-direction: row;
    justify-content: center;
    align-items: baseline;
    gap: 10px;
    padding: 10px 12px;
  }
  .spkrub-band-v { font-size: 32px; }
  .spkrub-acts {
    width: 100%;
    margin-left: 0;
  }
  .spkrub-acts .btn {
    flex: 1 1 auto;
    justify-content: center;
    min-height: 38px;
  }
  .spkrub-grid,
  .spkrub-compare {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media print {
  .spkrub-acts { display: none !important; }
  .spkrub-card {
    border: 1px solid #bbb;
    box-shadow: none;
    break-inside: avoid;
  }
}
</style>
