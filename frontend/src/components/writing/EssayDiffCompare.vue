<script setup lang="ts">
// 商业付费级原文 vs 升档改写范文智能 Diff 对比组件
// 支持「双栏对照 / 行内修改 / 纯净范文」三视图、升档变化统计、一键复制范文与高频提分表达
import { computed, ref } from "vue";
import Icon from "@/components/ui/Icon.vue";
import { toast } from "@/lib/overlay";
import { computeEssayDiff, formatExpressionsForCopy } from "@/lib/writingDiff";

export type DiffViewMode = "split" | "inline" | "clean";

const props = withDefaults(
  defineProps<{
    original: string;
    rewrite: string;
    referenceExpressions?: { en: string; zh?: string }[];
    bandFrom?: number | null;
    initialMode?: DiffViewMode;
  }>(),
  {
    referenceExpressions: () => [],
    bandFrom: null,
    initialMode: "split"
  }
);

const mode = ref<DiffViewMode>(props.initialMode);
const copiedRewrite = ref(false);
const copiedExpr = ref(false);
const showAllExpr = ref(false);

const diff = computed(() => computeEssayDiff(props.original || "", props.rewrite || ""));
const wordDeltaText = computed(() => {
  const d = diff.value.stats.wordDelta;
  return d > 0 ? `+${d}` : String(d);
});
const copyExprText = computed(() => formatExpressionsForCopy(diff.value.upgrades, props.referenceExpressions));
const visibleUpgrades = computed(() => (showAllExpr.value ? diff.value.upgrades : diff.value.upgrades.slice(0, 8)));

async function copyText(text: string): Promise<boolean> {
  if (!text.trim()) return false;
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* 退回 textarea 复制 */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

async function copyRewrite() {
  const ok = await copyText(props.rewrite.trim());
  if (ok) {
    copiedRewrite.value = true;
    toast("已复制升档范文", "ok");
    setTimeout(() => { copiedRewrite.value = false; }, 1800);
  } else {
    toast("复制失败，请手动选中文字复制", "error");
  }
}

async function copyExpressions() {
  const text = copyExprText.value;
  if (!text) {
    toast("暂无可复制的提分表达", "info");
    return;
  }
  const ok = await copyText(text);
  if (ok) {
    copiedExpr.value = true;
    toast("已复制高频提分表达", "ok");
    setTimeout(() => { copiedExpr.value = false; }, 1800);
  } else {
    toast("复制失败，请稍后重试", "error");
  }
}
</script>

<template>
  <section class="card g-sec wdiff-card" aria-label="原文与升档改写范文对比">
    <div class="wdiff-head">
      <div class="wdiff-title-wrap">
        <div class="label wdiff-title">
          升档改写对照
          <span class="wdiff-sub">保持原意，升一档</span>
        </div>
        <span v-if="bandFrom != null" class="tag primary wdiff-band-badge num">
          约 {{ Number(bandFrom).toFixed(1) }} → {{ Math.min(9, Number(bandFrom) + 0.5).toFixed(1) }}+
        </span>
      </div>
      <div class="seg sm wdiff-modes" role="tablist" aria-label="改写对比视图">
        <button
          type="button"
          role="tab"
          :aria-selected="mode === 'split'"
          :class="{ on: mode === 'split' }"
          data-wdiff-mode="split"
          @click="mode = 'split'"
        >
          双栏对照
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="mode === 'inline'"
          :class="{ on: mode === 'inline' }"
          data-wdiff-mode="inline"
          @click="mode = 'inline'"
        >
          行内修改
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="mode === 'clean'"
          :class="{ on: mode === 'clean' }"
          data-wdiff-mode="clean"
          @click="mode = 'clean'"
        >
          纯净范文
        </button>
      </div>
    </div>

    <!-- 升档变化指标条 -->
    <div class="wdiff-metrics" aria-label="升档改写变化统计">
      <div class="wdiff-stat">
        <span class="wdiff-stat-k">词数变化</span>
        <b class="wdiff-stat-v num">
          {{ diff.stats.origWords }} → {{ diff.stats.rewWords }} 词
          <em :class="{ up: diff.stats.wordDelta > 0, down: diff.stats.wordDelta < 0 }">({{ wordDeltaText }})</em>
        </b>
      </div>
      <div class="wdiff-stat">
        <span class="wdiff-stat-k">新增学术替换词</span>
        <b class="wdiff-stat-v num wdiff-stat-accent">+{{ diff.stats.addedAcademicWords }} 词</b>
      </div>
      <div class="wdiff-stat">
        <span class="wdiff-stat-k">句子结构改写</span>
        <b class="wdiff-stat-v num">{{ diff.stats.restructuredParagraphs }} / {{ diff.stats.totalParagraphs }} 段</b>
      </div>
    </div>

    <!-- 图例 + 快捷复制操作 -->
    <div class="wdiff-toolbar">
      <div v-if="mode !== 'clean'" class="wdiff-legend">
        <span class="wdiff-lg-item"><i class="wdiff-dot del" />原文精简/替换</span>
        <span class="wdiff-lg-item"><i class="wdiff-dot ins" />升档新增/升级</span>
      </div>
      <span v-else class="wdiff-legend muted">适合通读背诵与结构模仿</span>
      <div class="wdiff-actions">
        <button type="button" class="btn sm wdiff-act-btn" data-wdiff-copy="rewrite" @click="copyRewrite">
          <Icon :name="copiedRewrite ? 'check' : 'text'" size="xs" />
          {{ copiedRewrite ? "已复制范文" : "一键复制升档范文" }}
        </button>
        <button
          type="button"
          class="btn sm soft wdiff-act-btn"
          data-wdiff-copy="expressions"
          :disabled="!copyExprText"
          @click="copyExpressions"
        >
          <Icon :name="copiedExpr ? 'check' : 'spark'" size="xs" />
          {{ copiedExpr ? "已复制表达" : "复制高频提分表达" }}
        </button>
      </div>
    </div>

    <!-- 视图 1：双栏对照 -->
    <div v-if="mode === 'split'" class="wdiff-split selectable" data-wdiff-view="split">
      <div class="wdiff-col-heads" aria-hidden="true">
        <span>我的原文</span>
        <span>升档改写范文</span>
      </div>
      <div
        v-for="p in diff.paragraphs"
        :key="p.index"
        class="wdiff-pair"
        :class="{ restructured: p.restructured }"
      >
        <div class="wdiff-pane wdiff-pane-orig">
          <div class="wdiff-pane-tag">
            <span>原文 · 第 {{ p.index + 1 }} 段</span>
          </div>
          <p v-if="p.originalText" class="wdiff-text">
            <template v-for="(seg, si) in p.original" :key="si">
              <del v-if="seg.op === 'del'" class="wdiff-del">{{ seg.text }}</del>
              <template v-else>{{ seg.text }}</template>
            </template>
          </p>
          <p v-else class="wdiff-empty-para">（原文无此段，范文补充展开）</p>
        </div>

        <div class="wdiff-pane wdiff-pane-rew">
          <div class="wdiff-pane-tag">
            <span>升档 · 第 {{ p.index + 1 }} 段</span>
            <span v-if="p.restructured" class="wdiff-pill">结构重构</span>
          </div>
          <p v-if="p.rewriteText" class="wdiff-text">
            <template v-for="(seg, si) in p.rewrite" :key="si">
              <ins v-if="seg.op === 'ins'" class="wdiff-ins">{{ seg.text }}</ins>
              <template v-else>{{ seg.text }}</template>
            </template>
          </p>
          <p v-else class="wdiff-empty-para">（此段已合并精简）</p>
        </div>
      </div>
    </div>

    <!-- 视图 2：行内修改 -->
    <div v-else-if="mode === 'inline'" class="wdiff-inline selectable" data-wdiff-view="inline">
      <div v-for="p in diff.paragraphs" :key="p.index" class="wdiff-inline-para">
        <div class="wdiff-para-meta">
          <span>第 {{ p.index + 1 }} 段</span>
          <span v-if="p.restructured" class="wdiff-pill">结构重构</span>
        </div>
        <p class="wdiff-text">
          <template v-for="(seg, si) in p.inline" :key="si">
            <del v-if="seg.op === 'del'" class="wdiff-del">{{ seg.text }}</del>
            <ins v-else-if="seg.op === 'ins'" class="wdiff-ins">{{ seg.text }}</ins>
            <template v-else>{{ seg.text }}</template>
          </template>
        </p>
      </div>
    </div>

    <!-- 视图 3：纯净范文 -->
    <div v-else class="wdiff-clean selectable" data-wdiff-view="clean">
      <p v-for="(p, idx) in diff.paragraphs.filter((x) => x.rewriteText)" :key="idx" class="wdiff-text wdiff-clean-p">
        {{ p.rewriteText }}
      </p>
    </div>

    <!-- 高频提分表达胶囊 -->
    <div v-if="diff.upgrades.length" class="wdiff-exprs">
      <div class="wdiff-exprs-head">
        <span class="wdiff-exprs-label">本次升档高频表达（{{ diff.upgrades.length }}）</span>
        <button
          v-if="diff.upgrades.length > 8"
          type="button"
          class="btn ghost sm wdiff-exprs-more"
          @click="showAllExpr = !showAllExpr"
        >
          {{ showAllExpr ? "收起" : `展开全部 ${diff.upgrades.length} 条` }}
        </button>
      </div>
      <div class="wdiff-chips selectable">
        <span v-for="(u, i) in visibleUpgrades" :key="i" class="wdiff-chip">
          <template v-if="u.from">
            <span class="wdiff-chip-from">{{ u.from }}</span>
            <span class="wdiff-chip-arrow" aria-hidden="true">→</span>
          </template>
          <b class="wdiff-chip-to">{{ u.to }}</b>
        </span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.wdiff-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.wdiff-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.wdiff-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.wdiff-title {
  margin: 0 !important;
  color: var(--c-text);
  font-weight: var(--fw-semibold);
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
}

.wdiff-sub {
  font-size: var(--fs-11);
  font-weight: var(--fw-regular);
  color: var(--c-text-3);
}

.wdiff-band-badge {
  font-weight: var(--fw-semibold);
}

.wdiff-modes {
  flex: none;
}

.wdiff-metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: var(--c-surface-2);
  border: 1px solid var(--c-divider);
}

.wdiff-stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.wdiff-stat-k {
  font-size: var(--fs-11);
  color: var(--c-text-3);
  white-space: nowrap;
}

.wdiff-stat-v {
  font-size: var(--fs-13);
  font-weight: var(--fw-semibold);
  color: var(--c-text);
  line-height: 1.35;
}

.wdiff-stat-v em {
  font-style: normal;
  font-weight: var(--fw-medium);
  color: var(--c-text-2);
  margin-left: 2px;
}

.wdiff-stat-v em.up {
  color: var(--c-correct-text);
}

.wdiff-stat-v em.down {
  color: var(--c-warn-text);
}

.wdiff-stat-accent {
  color: var(--c-primary-text);
}

.wdiff-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 10px;
  flex-wrap: wrap;
}

.wdiff-legend {
  display: inline-flex;
  align-items: center;
  gap: 12px;
  font-size: var(--fs-12);
  color: var(--c-text-3);
  flex-wrap: wrap;
}

.wdiff-lg-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.wdiff-dot {
  width: 9px;
  height: 9px;
  border-radius: 3px;
  display: inline-block;
}

.wdiff-dot.del {
  background: var(--c-wrong-soft);
  border: 1px solid var(--c-wrong);
}

.wdiff-dot.ins {
  background: var(--c-correct-soft);
  border: 1px solid var(--c-correct);
}

.wdiff-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.wdiff-col-heads {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  padding: 0 2px 4px;
  font-size: var(--fs-11);
  font-weight: var(--fw-semibold);
  color: var(--c-text-3);
  letter-spacing: 0.02em;
}

.wdiff-split {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.wdiff-pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.wdiff-pane {
  padding: 12px 14px;
  border-radius: var(--r-md);
  border: 1px solid var(--c-divider);
  background: var(--c-surface-2);
  min-width: 0;
}

.wdiff-pane-rew {
  background: var(--n-0);
  border-color: var(--c-border);
}

.wdiff-pane-tag {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 6px;
  font-size: var(--fs-11);
  color: var(--c-text-3);
}

.wdiff-pill {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  border-radius: var(--r-full);
  background: var(--c-primary-soft);
  color: var(--c-primary-text);
  font-size: 10.5px;
  font-weight: var(--fw-medium);
  white-space: nowrap;
}

.wdiff-text {
  font-family: var(--font-read);
  font-size: calc(15px * var(--text-scale));
  line-height: 1.82;
  color: var(--c-text);
  margin: 0;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.wdiff-empty-para {
  font-size: var(--fs-12);
  color: var(--c-text-3);
  font-style: italic;
  margin: 4px 0 0;
}

.wdiff-del {
  background: var(--c-wrong-soft);
  color: var(--c-wrong-text);
  text-decoration: line-through;
  text-decoration-thickness: 1.5px;
  border-radius: 4px;
  padding: 1px 3px;
  box-decoration-break: clone;
  -webkit-box-decoration-break: clone;
}

.wdiff-ins {
  background: var(--c-correct-soft);
  color: var(--c-correct-text);
  text-decoration: none;
  font-weight: 500;
  border-radius: 4px;
  padding: 1px 3px;
  box-decoration-break: clone;
  -webkit-box-decoration-break: clone;
}

.wdiff-inline {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.wdiff-inline-para {
  padding: 12px 14px;
  border-radius: var(--r-md);
  background: var(--n-0);
  border: 1px solid var(--c-divider);
}

.wdiff-para-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
  font-size: var(--fs-11);
  color: var(--c-text-3);
}

.wdiff-clean {
  padding: 14px 16px;
  border-radius: var(--r-md);
  background: var(--n-0);
  border: 1px solid var(--c-divider);
}

.wdiff-clean-p + .wdiff-clean-p {
  margin-top: 12px;
}

.wdiff-exprs {
  padding-top: 10px;
  border-top: 1px solid var(--c-divider);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.wdiff-exprs-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.wdiff-exprs-label {
  font-size: var(--fs-12);
  font-weight: var(--fw-medium);
  color: var(--c-text-2);
}

.wdiff-exprs-more {
  height: 24px;
  padding: 0 8px;
  font-size: var(--fs-11);
}

.wdiff-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.wdiff-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  max-width: 100%;
  padding: 4px 9px;
  border-radius: var(--r-sm);
  background: var(--c-surface-2);
  border: 1px solid var(--c-border);
  font-size: var(--fs-12);
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.wdiff-chip-from {
  color: var(--c-text-3);
  text-decoration: line-through;
}

.wdiff-chip-arrow {
  color: var(--c-primary-text);
  font-size: var(--fs-11);
}

.wdiff-chip-to {
  font-family: var(--font-read);
  font-weight: var(--fw-semibold);
  color: var(--c-text);
}

/* 390px 手机端窄屏：自动单栏堆叠，指标自适应，绝不横向溢出 */
@media (max-width: 640px) {
  .wdiff-head {
    flex-direction: column;
    align-items: stretch;
  }

  .wdiff-modes {
    width: 100%;
    display: grid;
    grid-template-columns: repeat(3, 1fr);
  }

  .wdiff-modes button {
    padding: 4px 6px;
    text-align: center;
  }

  .wdiff-metrics {
    grid-template-columns: 1fr;
    gap: 8px;
  }

  .wdiff-stat {
    flex-direction: row;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
  }

  .wdiff-col-heads {
    display: none;
  }

  .wdiff-pair {
    grid-template-columns: 1fr;
    gap: 8px;
  }

  .wdiff-actions {
    width: 100%;
  }

  .wdiff-act-btn {
    flex: 1 1 140px;
  }
}

@media print {
  .wdiff-modes,
  .wdiff-actions,
  .wdiff-exprs-more {
    display: none !important;
  }

  .wdiff-pair {
    break-inside: avoid;
  }
}
</style>
