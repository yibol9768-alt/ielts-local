<script setup lang="ts">
import { computed, useId } from "vue";

export type BrandMarkSize = "xs" | "sm" | "md" | "lg";

const props = withDefaults(
  defineProps<{
    size?: BrandMarkSize;
    /** 是否展示品牌文字标「雅思训练 / IELTS Trainer」 */
    wordmark?: boolean;
    /** 展示文字标时是否显示英文副标 IELTS Trainer */
    showSubtitle?: boolean;
    /** 纵向居中排布（登录页、欢迎页等大视觉场景） */
    stacked?: boolean;
    /** 纯装饰模式：对读屏隐藏 */
    decorative?: boolean;
  }>(),
  {
    size: "md",
    wordmark: false,
    showSubtitle: true,
    stacked: false,
    decorative: false
  }
);

const uid = useId();
const bubbleGradId = computed(() => `bmark-bubble-${uid}`);

const pxMap: Record<BrandMarkSize, number> = {
  xs: 20,
  sm: 28,
  md: 36,
  lg: 48
};
const iconPx = computed(() => pxMap[props.size] ?? 36);
</script>

<template>
  <span
    class="bmark-root"
    :class="[`bmark-${size}`, { 'bmark-stacked': stacked, 'bmark-has-text': wordmark }]"
    :aria-hidden="decorative ? 'true' : undefined"
    :role="!decorative && !wordmark ? 'img' : undefined"
    :aria-label="!decorative && !wordmark ? '雅思训练 IELTS Trainer' : undefined"
  >
    <svg
      class="bmark-svg"
      :width="iconPx"
      :height="iconPx"
      viewBox="204 250 616 568"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <defs>
        <linearGradient :id="bubbleGradId" x1="0" y1="0" x2="0.35" y2="1">
          <stop offset="0" stop-color="#DA7B55" />
          <stop offset="1" stop-color="#B5573A" />
        </linearGradient>
      </defs>
      <!-- 陶土橙对话气泡（听说） -->
      <path
        :fill="`url(#${bubbleGradId})`"
        d="M330 262 H694 A110 110 0 0 1 804 372 V604 A110 110 0 0 1 694 714 H470 L366 800 C356 808 342 801 344 788 L356 714 H330 A110 110 0 0 1 220 604 V372 A110 110 0 0 1 330 262 Z"
      />
      <!-- 打开的书（象牙纸面线条：读写） -->
      <g fill="none" stroke="#FBF6EC" stroke-linecap="round" stroke-linejoin="round">
        <path
          d="M512 404 C466 372 398 364 330 372 V586 C398 578 466 586 512 618 C558 586 626 578 694 586 V372 C626 364 558 372 512 404 Z"
          stroke-width="30"
          fill="#FBF6EC"
          fill-opacity=".14"
        />
        <path d="M512 404 V610" stroke-width="22" />
      </g>
      <g stroke="#FBF6EC" stroke-opacity=".72" stroke-width="16" stroke-linecap="round" fill="none">
        <path d="M384 440 C414 438 442 444 466 456" />
        <path d="M384 500 C414 498 442 504 466 516" />
        <path d="M558 456 C582 444 610 438 640 440" />
        <path d="M558 516 C582 504 610 498 640 500" />
      </g>
    </svg>

    <span v-if="wordmark" class="bmark-text">
      <strong class="bmark-title">雅思训练</strong>
      <span v-if="showSubtitle" class="bmark-sub">IELTS Trainer</span>
    </span>
  </span>
</template>

<style scoped>
.bmark-root {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  vertical-align: middle;
  user-select: none;
  flex: none;
  color: var(--c-text);
}

.bmark-stacked {
  flex-direction: column;
  text-align: center;
  gap: 10px;
}

.bmark-svg {
  display: block;
  flex: none;
}

.bmark-text {
  display: flex;
  flex-direction: column;
  line-height: 1.18;
  min-width: 0;
}

.bmark-title {
  font-family: var(--font-display);
  font-weight: 500;
  color: var(--c-text);
  letter-spacing: -0.01em;
}

.bmark-sub {
  color: var(--c-text-3);
  letter-spacing: 0.03em;
}

.bmark-xs .bmark-title { font-size: 13px; }
.bmark-xs .bmark-sub { font-size: 10px; }
.bmark-sm .bmark-title { font-size: 16.5px; }
.bmark-sm .bmark-sub { font-size: 11px; }
.bmark-md .bmark-title { font-size: 18px; }
.bmark-md .bmark-sub { font-size: 11.5px; }
.bmark-lg .bmark-title { font-size: 21px; }
.bmark-lg .bmark-sub { font-size: 12px; }
</style>
