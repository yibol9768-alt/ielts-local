<script setup lang="ts">
// 口语考官实时阶段计时 HUD：自由练习 vs 全真考官模拟模式切换、Part 1/2/3 建议时长区间进度条、
// Part 2 1分钟准备/2分钟作答达标线标记、Web Audio 实时电平条（无麦克风/不支持时静默降级）及复盘语速提示。
import { computed } from "vue";
import Icon from "@/components/ui/Icon.vue";

const props = withDefaults(defineProps<{
  part: 1 | 2 | 3;
  phase: "ask" | "prep" | "rec" | "review";
  simMode: boolean;
  recording: boolean;
  waiting?: boolean;
  elapsedSec: number;
  remainingSec: number;
  prepWait?: boolean;
  levels?: number[];
  audioLevel?: number;
  audioSupported?: boolean;
  transcript?: string;
  recordedSec?: number;
  showToggle?: boolean;
}>(), {
  waiting: false,
  prepWait: false,
  levels: () => [],
  audioLevel: 0,
  audioSupported: true,
  transcript: "",
  recordedSec: 0,
  showToggle: true
});

const emit = defineEmits<{ toggleMode: [sim: boolean] }>();

function mmss(n: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(n) ? n : 0));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
}

const activeSec = computed(() => {
  if (props.phase === "review") return Math.max(0, props.recordedSec || 0);
  if (props.phase === "prep") return Math.max(0, 60 - Math.max(0, props.remainingSec));
  return Math.max(0, props.elapsedSec || 0);
});

const stageLabel = computed(() => {
  if (props.part === 2) {
    if (props.phase === "prep") return props.prepWait ? "Part 2 · 考官读题中" : "Part 2 · 1 分钟准备";
    if (props.phase === "review") return "Part 2 · 陈述复盘";
    return "Part 2 · 2 分钟连续陈述";
  }
  if (props.part === 3) {
    return props.phase === "review" ? "Part 3 · 讨论复盘" : "Part 3 · 深入讨论";
  }
  return props.phase === "review" ? "Part 1 · 问答复盘" : "Part 1 · 日常问答";
});

interface BarSpec {
  maxSec: number;
  minTarget: number;
  maxTarget: number;
  warnSec: number;
  zoneLeftPct: number;
  zoneWidthPct: number;
  markerSec?: number;
  markerPct?: number;
  markerLabel?: string;
  rangeLabel: string;
}

const barSpec = computed<BarSpec>(() => {
  if (props.part === 2 && props.phase === "prep") {
    return {
      maxSec: 60,
      minTarget: 0,
      maxTarget: 60,
      warnSec: 50,
      zoneLeftPct: 0,
      zoneWidthPct: 100,
      rangeLabel: "1:00 准备倒计时"
    };
  }
  if (props.part === 2) {
    return {
      maxSec: 120,
      minTarget: 60,
      maxTarget: 120,
      warnSec: 105,
      zoneLeftPct: 50,
      zoneWidthPct: 50,
      markerSec: 60,
      markerPct: 50,
      markerLabel: "1:00 达标线",
      rangeLabel: "1:00–2:00 连续作答"
    };
  }
  if (props.part === 3) {
    return {
      maxSec: 75,
      minTarget: 30,
      maxTarget: 60,
      warnSec: 60,
      zoneLeftPct: (30 / 75) * 100,
      zoneWidthPct: (30 / 75) * 100,
      markerSec: 60,
      markerPct: (60 / 75) * 100,
      markerLabel: "1:00 收尾线",
      rangeLabel: "建议 30–60 秒"
    };
  }
  return {
    maxSec: 50,
    minTarget: 15,
    maxTarget: 30,
    warnSec: 45,
    zoneLeftPct: (15 / 50) * 100,
    zoneWidthPct: (15 / 50) * 100,
    markerSec: 45,
    markerPct: (45 / 50) * 100,
    markerLabel: "0:45 收尾线",
    rangeLabel: "建议 15–30 秒"
  };
});

const fillPct = computed(() => {
  const max = barSpec.value.maxSec || 1;
  return Math.max(0, Math.min(100, (activeSec.value / max) * 100));
});

type CueTone = "idle" | "short" | "ok" | "warn" | "over";

const pacingStatus = computed<{ tone: CueTone; badge: string; hint: string }>(() => {
  const sec = activeSec.value;
  if (props.part === 2 && props.phase === "prep") {
    if (props.prepWait) {
      return {
        tone: "idle",
        badge: "考官读题",
        hint: "考官正在读题卡，读完后自动开始 1 分钟准备倒计时，也可立即开始准备。"
      };
    }
    if (props.remainingSec <= 10) {
      return {
        tone: "warn",
        badge: `剩余 ${props.remainingSec}s`,
        hint: "准备时间即将结束，默念开头第一句，倒计时归零后自动进入 2 分钟作答。"
      };
    }
    return {
      tone: "ok",
      badge: "备考记要点",
      hint: "在下方 3 要点草稿板记关键词（人物/细节/感受），不写整句，录音时卡片会保留显示。"
    };
  }

  if (props.phase === "review") {
    if (sec <= 0) {
      return {
        tone: "idle",
        badge: "文字作答",
        hint: "本次未录音，可查看下方预估作答时长，或点击重答进入语音计时模式。"
      };
    }
    if (props.part === 1) {
      if (sec < 15) return { tone: "short", badge: "偏短", hint: `本次用时 ${sec} 秒（低于 15 秒），建议下次补充 1 个具体细节或原因。` };
      if (sec <= 30) return { tone: "ok", badge: "时长达标", hint: `本次用时 ${sec} 秒，落在 Part 1 理想区间（15–30 秒）。` };
      if (sec <= 45) return { tone: "warn", badge: "展开充分", hint: `本次用时 ${sec} 秒，内容完整，真实考场建议控制在 30–40 秒内更干练。` };
      return { tone: "over", badge: "偏长", hint: `本次用时 ${sec} 秒（超过 45 秒），考官可能会温和打断以保证后续题目时间。` };
    }
    if (props.part === 2) {
      if (sec < 60) return { tone: "short", badge: "未满 1 分钟", hint: `本次用时 ${mmss(sec)}，未达到 Part 2 1 分钟达标线，建议按 3 要点补充故事细节。` };
      if (sec < 120) return { tone: "ok", badge: "时长达标", hint: `本次用时 ${mmss(sec)}，已稳定越过 1 分钟达标线，节奏稳健。` };
      return { tone: "ok", badge: "满 2 分钟收尾", hint: "已完成 2 分钟连续陈述，符合真实考官“Thank you, that's two minutes.”节奏。" };
    }
    if (sec < 30) return { tone: "short", badge: "偏短", hint: `本次用时 ${sec} 秒（低于 30 秒），Part 3 建议加入原因分析或对比视角展开。` };
    if (sec <= 60) return { tone: "ok", badge: "时长达标", hint: `本次用时 ${sec} 秒，落在 Part 3 理想讨论区间（30–60 秒）。` };
    return { tone: "over", badge: "偏长", hint: `本次用时 ${sec} 秒（超过 60 秒），可精炼收束观点，留出考官追问空间。` };
  }

  if (!props.recording) {
    if (props.waiting) {
      return { tone: "idle", badge: "准备收音", hint: "正在等待麦克风就绪，就绪后自动开始考官计时。" };
    }
    if (props.part === 1) {
      return { tone: "idle", badge: "等待作答", hint: "Part 1 建议 15–30 秒：直接回应问题 + 补充 1–2 个生活细节，超过 45 秒温和提醒收尾。" };
    }
    if (props.part === 2) {
      return { tone: "idle", badge: "准备陈述", hint: "Part 2 连续陈述 1–2 分钟：绿色标记为 1 分钟达标线，满 2 分钟考官自动温和收尾。" };
    }
    return { tone: "idle", badge: "等待讨论", hint: "Part 3 深入讨论建议 30–60 秒：观点 → 原因/对比 → 社会或生活举例。" };
  }

  // Recording live guidance
  if (props.part === 1) {
    if (sec < 15) return { tone: "short", badge: "继续展开", hint: `已说 ${sec} 秒 · 距离 15 秒达标线还差 ${15 - sec} 秒，可补充一个具体例子或原因。` };
    if (sec <= 30) return { tone: "ok", badge: "时长达标", hint: `已说 ${sec} 秒 · 正处 15–30 秒黄金区间，表达自然即可随时收尾。` };
    if (sec <= 45) return { tone: "warn", badge: "准备收尾", hint: `已说 ${sec} 秒 · 细节已很充分，可以总结一句结束本题。` };
    return { tone: "over", badge: "建议收尾", hint: `已超过 45 秒（当前 ${sec} 秒）· 考官温和提醒：请用一句话自然收尾，避免影响后续节奏。` };
  }
  if (props.part === 2) {
    if (sec < 60) return { tone: "short", badge: "冲向 1 分钟", hint: `已说 ${mmss(sec)} · 距离 1 分钟达标线还差 ${60 - sec} 秒，顺着草稿要点继续展开细节。` };
    if (sec < 105) return { tone: "ok", badge: "已过 1 分钟线", hint: `已说 ${mmss(sec)} · 已越过绿色 1 分钟达标线，保持连贯自然，剩余 ${mmss(props.remainingSec)}。` };
    if (sec < 120) return { tone: "warn", badge: "即将收尾", hint: `剩余 ${props.remainingSec} 秒 · 考官将在 2:00 温和收尾，准备一句总结感受。` };
    return { tone: "over", badge: "考官收尾", hint: "Thank you, that's two minutes. 已达 2 分钟考官收尾时间。" };
  }
  // Part 3
  if (sec < 30) return { tone: "short", badge: "深入展开", hint: `已说 ${sec} 秒 · 距离 30 秒建议区间还差 ${30 - sec} 秒，可补充原因对比或具体案例。` };
  if (sec <= 60) return { tone: "ok", badge: "时长达标", hint: `已说 ${sec} 秒 · 正处 Part 3 理想讨论区间（30–60 秒），结构清晰可自然收尾。` };
  return { tone: "over", badge: "建议收尾", hint: `已超过 60 秒（当前 ${sec} 秒）· 考官温和提示：可简明收束观点，准备下一道追问。` };
});

const timerDisplay = computed(() => {
  if (props.part === 2 && props.phase === "prep") {
    return { primary: mmss(props.remainingSec), sub: props.prepWait ? "待开始" : "准备倒计时" };
  }
  if (props.part === 2 && props.recording) {
    return { primary: mmss(props.elapsedSec), sub: `剩余 ${mmss(props.remainingSec)}` };
  }
  if (props.phase === "review") {
    return { primary: props.recordedSec > 0 ? mmss(props.recordedSec) : "—", sub: props.recordedSec > 0 ? "作答用时" : "文字模式" };
  }
  return { primary: mmss(props.elapsedSec), sub: barSpec.value.rangeLabel };
});

// Speech rate calculation for review
const wordCount = computed(() => {
  const t = (props.transcript || "").trim();
  if (!t) return 0;
  return (t.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) || []).length;
});

const speechRate = computed<{ label: string; detail: string; tone: "ok" | "warn" | "idle" } | null>(() => {
  if (props.phase !== "review" || wordCount.value === 0) return null;
  if (props.recordedSec > 0) {
    const wpm = Math.round((wordCount.value / props.recordedSec) * 60);
    if (wpm < 95) return { label: `语速约 ${wpm} 词/分`, detail: `${wordCount.value} 词 · 略慢，减少停顿更易冲高流利度`, tone: "warn" };
    if (wpm <= 165) return { label: `语速约 ${wpm} 词/分`, detail: `${wordCount.value} 词 · 处于自然口语区间（110–155 词/分）`, tone: "ok" };
    return { label: `语速约 ${wpm} 词/分`, detail: `${wordCount.value} 词 · 偏快，注意意群停顿与发音清晰`, tone: "warn" };
  }
  const estSec = Math.max(1, Math.round((wordCount.value / 130) * 60));
  return { label: `共 ${wordCount.value} 词`, detail: `按自然语速折合约 ${estSec} 秒`, tone: "idle" };
});

// Real-time audio level meter (20 bars)
const BAR_COUNT = 20;
const meterBars = computed(() => {
  const src = props.levels || [];
  if (!props.recording || !props.audioSupported) {
    return Array.from({ length: BAR_COUNT }, (_, i) => (props.recording ? 0.18 + ((i % 4) * 0.06) : 0.08));
  }
  const slice = src.slice(-BAR_COUNT);
  const pad = Math.max(0, BAR_COUNT - slice.length);
  const out: number[] = [];
  for (let i = 0; i < pad; i++) out.push(0.08);
  for (const v of slice) {
    const clamped = Math.max(0.08, Math.min(1, Number.isFinite(v) ? v * 2.4 : 0.08));
    out.push(clamped);
  }
  return out;
});

const micSignal = computed(() => {
  if (props.waiting) return { text: "麦克风连接中…", cls: "spksim-sig-wait" };
  if (!props.recording) return { text: "待机收音", cls: "spksim-sig-idle" };
  if (!props.audioSupported) return { text: "电平静默降级 · 正常计时", cls: "spksim-sig-idle" };
  const lv = props.audioLevel || 0;
  if (lv >= 0.055) return { text: "收音清晰", cls: "spksim-sig-good" };
  if (lv > 0.015) return { text: "音量偏轻", cls: "spksim-sig-low" };
  return { text: "等待开口", cls: "spksim-sig-idle" };
});
</script>

<template>
  <section
    class="spksim-hud"
    :class="[
      simMode ? 'spksim-sim' : 'spksim-free',
      `spksim-tone-${pacingStatus.tone}`,
      { 'spksim-live': recording }
    ]"
    aria-label="考官实时节奏与计时面板"
  >
    <div class="spksim-top">
      <div class="spksim-stage">
        <span class="spksim-pill" :class="{ 'spksim-pill-sim': simMode }">
          <Icon :name="simMode ? 'clock' : 'mic'" size="xs" />
          {{ simMode ? "全真考官模拟" : "自由练习" }}
        </span>
        <span class="spksim-stage-name">{{ stageLabel }}</span>
        <span class="spksim-badge" :class="`spksim-badge-${pacingStatus.tone}`">{{ pacingStatus.badge }}</span>
      </div>

      <div v-if="showToggle" class="spksim-mode-switch" role="group" aria-label="切换练习模式">
        <button
          type="button"
          class="spksim-sw-btn"
          :class="{ 'spksim-sw-on': !simMode }"
          :aria-pressed="!simMode"
          @click="emit('toggleMode', false)"
        >自由练习</button>
        <button
          type="button"
          class="spksim-sw-btn"
          :class="{ 'spksim-sw-on': simMode }"
          :aria-pressed="simMode"
          @click="emit('toggleMode', true)"
        >考官模拟</button>
      </div>
    </div>

    <div class="spksim-main">
      <div class="spksim-time-col">
        <b class="spksim-clock num serif">{{ timerDisplay.primary }}</b>
        <span class="spksim-clock-sub num">{{ timerDisplay.sub }}</span>
      </div>

      <div class="spksim-track-col">
        <div
          class="spksim-track"
          role="progressbar"
          :aria-valuenow="Math.round(fillPct)"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-label="`${stageLabel} 进度`"
        >
          <span
            class="spksim-zone"
            :style="{ left: `${barSpec.zoneLeftPct}%`, width: `${barSpec.zoneWidthPct}%` }"
            aria-hidden="true"
          />
          <span
            class="spksim-fill"
            :class="`spksim-fill-${pacingStatus.tone}`"
            :style="{ width: `${fillPct}%` }"
          />
          <span
            v-if="barSpec.markerPct != null"
            class="spksim-marker"
            :class="{ 'spksim-marker-pass': part === 2 && phase !== 'prep' && activeSec >= (barSpec.markerSec || 60), 'spksim-marker-green': part === 2 && phase !== 'prep' }"
            :style="{ left: `${barSpec.markerPct}%` }"
            :title="barSpec.markerLabel"
          >
            <em>{{ barSpec.markerLabel }}</em>
          </span>
        </div>

        <div class="spksim-scale num" aria-hidden="true">
          <span>0:00</span>
          <span class="spksim-scale-target">{{ barSpec.rangeLabel }}</span>
          <span>{{ mmss(barSpec.maxSec) }}</span>
        </div>
      </div>

      <div v-if="phase !== 'review'" class="spksim-meter-col" :aria-label="`实时麦克风电平：${micSignal.text}`">
        <div class="spksim-meter" aria-hidden="true">
          <i
            v-for="(lv, idx) in meterBars"
            :key="idx"
            class="spksim-bar"
            :class="{ 'spksim-bar-on': recording && audioSupported, 'spksim-bar-fallback': recording && !audioSupported }"
            :style="{ height: `${Math.round(14 + lv * 86)}%` }"
          />
        </div>
        <span class="spksim-sig" :class="micSignal.cls">{{ micSignal.text }}</span>
      </div>

      <div v-else-if="speechRate" class="spksim-rate-col">
        <span class="spksim-rate-val num" :class="`spksim-rate-${speechRate.tone}`">{{ speechRate.label }}</span>
        <span class="spksim-rate-detail">{{ speechRate.detail }}</span>
      </div>
    </div>

    <p class="spksim-hint" role="status" aria-live="polite">
      <Icon :name="pacingStatus.tone === 'ok' ? 'check' : 'info'" size="xs" />
      <span>{{ pacingStatus.hint }}</span>
    </p>
  </section>
</template>

<style scoped>
.spksim-hud {
  border-radius: var(--r-xl);
  border: 1px solid var(--c-border);
  background: var(--c-surface);
  padding: 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  transition: border-color var(--dur) var(--ease), box-shadow var(--dur) var(--ease);
}
.spksim-sim {
  border-color: var(--c-primary-soft-2);
  background: linear-gradient(180deg, color-mix(in srgb, var(--c-primary-soft) 42%, var(--c-surface)), var(--c-surface) 72%);
  box-shadow: var(--sh-2);
}
.spksim-live.spksim-tone-ok {
  border-color: color-mix(in srgb, var(--c-correct) 55%, var(--c-border));
}
.spksim-live.spksim-tone-over {
  border-color: color-mix(in srgb, var(--c-warn) 65%, var(--c-border));
}
.spksim-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.spksim-stage {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}
.spksim-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--r-full);
  background: var(--c-surface-3);
  color: var(--c-text-2);
  font-size: var(--fs-11);
  font-weight: var(--fw-semibold);
  white-space: nowrap;
}
.spksim-pill-sim {
  background: var(--c-primary-fill);
  color: var(--c-on-primary);
}
.spksim-stage-name {
  font-size: var(--fs-13);
  font-weight: var(--fw-semibold);
  color: var(--c-text);
}
.spksim-badge {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 6px;
  font-size: var(--fs-11);
  font-weight: var(--fw-semibold);
  white-space: nowrap;
}
.spksim-badge-idle { background: var(--c-surface-3); color: var(--c-text-2); }
.spksim-badge-short { background: var(--c-note-soft); color: var(--c-note-text); }
.spksim-badge-ok { background: var(--c-correct-soft); color: var(--c-correct-text); }
.spksim-badge-warn { background: var(--c-warn-soft); color: var(--c-warn-text); }
.spksim-badge-over { background: var(--c-wrong-soft); color: var(--c-wrong-text); }

.spksim-mode-switch {
  display: inline-flex;
  padding: 2px;
  border-radius: var(--r-md);
  background: var(--c-surface-3);
  border: 1px solid var(--c-border);
  gap: 2px;
  flex: none;
}
.spksim-sw-btn {
  border: 0;
  background: transparent;
  color: var(--c-text-2);
  font-size: var(--fs-12);
  font-weight: var(--fw-medium);
  padding: 4px 10px;
  border-radius: calc(var(--r-md) - 2px);
  cursor: pointer;
  white-space: nowrap;
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.spksim-sw-btn:hover { color: var(--c-text); }
.spksim-sw-on {
  background: var(--c-surface);
  color: var(--c-primary-text);
  font-weight: var(--fw-semibold);
  box-shadow: var(--sh-2);
}
:root[data-theme="dark"] .spksim-sw-on {
  background: var(--n-200);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .07), 0 1px 3px rgba(0, 0, 0, .42);
}

.spksim-main {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 14px;
}
.spksim-time-col {
  display: flex;
  flex-direction: column;
  min-width: 72px;
}
.spksim-clock {
  font-size: 26px;
  font-weight: 500;
  line-height: 1.05;
  color: var(--c-text);
}
.spksim-clock-sub {
  font-size: var(--fs-11);
  color: var(--c-text-3);
  margin-top: 2px;
  white-space: nowrap;
}

.spksim-track-col {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}
.spksim-track {
  position: relative;
  height: 10px;
  border-radius: var(--r-full);
  background: var(--c-surface-3);
  overflow: visible;
}
.spksim-zone {
  position: absolute;
  top: 0;
  bottom: 0;
  background: color-mix(in srgb, var(--c-correct) 22%, transparent);
  border-radius: var(--r-full);
  pointer-events: none;
}
.spksim-fill {
  position: absolute;
  top: 0;
  left: 0;
  bottom: 0;
  border-radius: var(--r-full);
  background: var(--c-primary);
  transition: width 220ms linear, background var(--dur-fast) var(--ease);
}
.spksim-fill-ok { background: var(--c-correct); }
.spksim-fill-warn { background: var(--c-warn); }
.spksim-fill-over { background: var(--c-wrong); }

.spksim-marker {
  position: absolute;
  top: -4px;
  bottom: -4px;
  width: 2px;
  background: var(--c-warn);
  border-radius: 2px;
  transform: translateX(-50%);
  pointer-events: none;
}
.spksim-marker-green {
  background: var(--c-correct);
}
.spksim-marker-pass {
  box-shadow: 0 0 0 3px var(--c-correct-soft);
}
.spksim-marker em {
  position: absolute;
  top: -17px;
  left: 50%;
  transform: translateX(-50%);
  font-style: normal;
  font-size: 10px;
  font-weight: var(--fw-semibold);
  color: var(--c-text-2);
  white-space: nowrap;
  background: var(--c-surface);
  padding: 0 4px;
  border-radius: 4px;
}
.spksim-marker-green em {
  color: var(--c-correct-text);
}

.spksim-scale {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: var(--fs-11);
  color: var(--c-text-3);
}
.spksim-scale-target {
  color: var(--c-text-2);
  font-weight: var(--fw-medium);
}

.spksim-meter-col {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
  min-width: 112px;
}
.spksim-meter {
  display: flex;
  align-items: flex-end;
  gap: 2px;
  height: 26px;
  width: 104px;
  padding: 2px 4px;
  border-radius: 8px;
  background: var(--c-surface-2);
  border: 1px solid var(--c-divider);
}
.spksim-bar {
  flex: 1 1 0;
  border-radius: 2px;
  background: var(--c-border-strong);
  transition: height 90ms linear, background var(--dur-fast) var(--ease);
}
.spksim-bar-on {
  background: var(--c-primary);
}
.spksim-bar-fallback {
  background: color-mix(in srgb, var(--c-primary) 50%, var(--c-border-strong));
}
.spksim-sig {
  font-size: var(--fs-11);
  white-space: nowrap;
}
.spksim-sig-good { color: var(--c-correct-text); font-weight: var(--fw-medium); }
.spksim-sig-low { color: var(--c-warn-text); font-weight: var(--fw-medium); }
.spksim-sig-wait { color: var(--c-primary-text); }
.spksim-sig-idle { color: var(--c-text-3); }

.spksim-rate-col {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
  max-width: 200px;
  text-align: right;
}
.spksim-rate-val {
  font-size: var(--fs-12);
  font-weight: var(--fw-semibold);
}
.spksim-rate-ok { color: var(--c-correct-text); }
.spksim-rate-warn { color: var(--c-warn-text); }
.spksim-rate-idle { color: var(--c-text-2); }
.spksim-rate-detail {
  font-size: var(--fs-11);
  color: var(--c-text-3);
  line-height: 1.4;
}

.spksim-hint {
  margin: 0;
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: var(--fs-12);
  line-height: 1.55;
  color: var(--c-text-2);
  padding-top: 8px;
  border-top: 1px solid var(--c-divider);
}
.spksim-hint > .ic {
  flex: none;
  margin-top: 2px;
  color: var(--c-primary-text);
}
.spksim-tone-ok .spksim-hint > .ic { color: var(--c-correct-text); }
.spksim-tone-over .spksim-hint > .ic { color: var(--c-warn-text); }

@media (max-width: 720px) {
  .spksim-hud { padding: 12px; gap: 8px; }
  .spksim-main {
    grid-template-columns: auto minmax(0, 1fr);
    gap: 10px 12px;
  }
  .spksim-meter-col,
  .spksim-rate-col {
    grid-column: 1 / -1;
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    min-width: 0;
    max-width: none;
    text-align: left;
    gap: 8px;
  }
  .spksim-meter { flex: 1; width: auto; max-width: 180px; }
  .spksim-clock { font-size: 22px; }
  .spksim-mode-switch { width: 100%; }
  .spksim-sw-btn { flex: 1; text-align: center; min-height: 32px; }
  .spksim-marker em { font-size: 9.5px; }
}
</style>
