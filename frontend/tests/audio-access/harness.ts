import { computed, createApp, defineComponent, h, ref } from "vue";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";

// Production global stylesheet stack (exact same order as src/main.ts + App.vue)
import "@/styles/tokens.css";
import "@/styles/base.css";
import "@/styles/exam.css";
import "@/styles/ai.css";
import "@/styles/review.css";
import "@/styles/speaking.css";
import "@/styles/coach.css";
import "@/styles/setup.css";

import IconSprite from "@/components/ui/IconSprite.vue";
import OverlayHost from "@/components/ui/OverlayHost.vue";
import MiniAudio from "@/components/MiniAudio.vue";
import SampleAnswer from "@/components/speaking/SampleAnswer.vue";
import SpeakRun from "@/components/speaking/SpeakRun.vue";
import SpeakingTopic from "@/views/SpeakingTopic.vue";
import AiChat from "@/components/AiChat.vue";
import {
  AUDIO_URLS,
  SYNTHETIC_AI_ACTIONS,
  SYNTHETIC_RUN_QUEUE,
  SYNTHETIC_SAMPLE_BROKEN_404,
  SYNTHETIC_SAMPLE_CORRUPT,
  SYNTHETIC_SAMPLE_VALID,
  SYNTHETIC_TOPIC_AUDIO
} from "./fixtures";

declare global {
  interface Window {
    __audioHarness: {
      ready: boolean;
      scenario: string;
      endedEvents: string[];
      sentenceEvents: number[];
      chatRequests: number;
      getTopics?: () => Promise<unknown[]>;
      setSampleMode?: ((mode: "valid" | "broken404" | "corrupt" | "tts") => void) | null;
      setStandaloneSrc?: ((src: string | null) => void) | null;
    };
  }
}

window.__audioHarness.getTopics = async () => [SYNTHETIC_TOPIC_AUDIO];

const params = new URLSearchParams(window.location.search);
const scenario = params.get("scenario") || "audio-lab";

// Scenario 1: Real SampleAnswer + MiniAudio lab inside production .spk-panel.spk-fb-card container
const AudioLabScene = defineComponent({
  name: "AudioLabScene",
  setup() {
    const sampleMode = ref<"valid" | "broken404" | "corrupt" | "tts">(
      (params.get("sampleMode") as "valid" | "broken404" | "corrupt" | "tts") || "valid"
    );
    const sample = computed(() => {
      if (sampleMode.value === "broken404") return SYNTHETIC_SAMPLE_BROKEN_404;
      if (sampleMode.value === "corrupt") return SYNTHETIC_SAMPLE_CORRUPT;
      if (sampleMode.value === "tts") return { ...SYNTHETIC_SAMPLE_VALID, audio: null };
      return SYNTHETIC_SAMPLE_VALID;
    });

    const recoverableSrc = ref<string | null>(AUDIO_URLS.broken404);

    window.__audioHarness.setSampleMode = (mode) => {
      sampleMode.value = mode;
    };
    window.__audioHarness.setStandaloneSrc = (src) => {
      recoverableSrc.value = src;
    };

    return () =>
      h("div", { class: "spk-practice", style: "height: 100%; display: flex; flex-direction: column; background: var(--c-bg);" }, [
        h("div", { class: "spk-scroll", style: "padding: 14px;" }, [
          h("div", { style: "max-width: 860px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px;" }, [
            h("section", { class: "spk-panel", style: "padding: 16px 14px;", "data-testid": "sample-card" }, [
              h(SampleAnswer, { sample: sample.value, source: "合成音频回归" })
            ]),
            h("section", { class: "spk-panel", style: "padding: 14px; display: flex; flex-direction: column; gap: 12px;", "data-testid": "pair-card" }, [
              h("div", { class: "label" }, "双音频互斥与播完事件"),
              h("div", { "data-testid": "mini-primary" }, [
                h(MiniAudio, {
                  src: AUDIO_URLS.sample12s,
                  text: "Primary sample audio.",
                  label: "主音频 12 秒",
                  onEnded: () => window.__audioHarness.endedEvents.push("primary")
                })
              ]),
              h("div", { "data-testid": "mini-short" }, [
                h(MiniAudio, {
                  src: AUDIO_URLS.short06s,
                  text: "Short ending audio.",
                  label: "短音频 0.6 秒",
                  onEnded: () => window.__audioHarness.endedEvents.push("short")
                })
              ]),
              h("div", { "data-testid": "mini-recoverable" }, [
                h(MiniAudio, {
                  src: recoverableSrc.value,
                  text: "Recoverable fallback speech text.",
                  label: "可恢复音频",
                  onEnded: () => window.__audioHarness.endedEvents.push("recoverable")
                })
              ])
            ])
          ])
        ])
      ]);
  }
});

// Scenario 2: Real SpeakRun with valid sample WAV & embedded AiChat
const SpeakRunAudioScene = defineComponent({
  name: "SpeakRunAudioScene",
  setup() {
    return () =>
      h("div", { class: "spk-practice", style: "height: 100%; display: flex; flex-direction: column; background: var(--c-bg);" }, [
        h("div", { class: "spk-scroll", "data-testid": "speak-run-scroll" }, [
          h(SpeakRun, {
            queue: SYNTHETIC_RUN_QUEUE,
            title: "Part 2 · 深色与音频回归",
            start: 0
          })
        ])
      ]);
  }
});

// Scenario 3: Real SpeakingTopic with valid WAV on cue card + Part 3 + SampleAnswer
const SpeakingTopicAudioScene = defineComponent({
  name: "SpeakingTopicAudioScene",
  setup() {
    return () =>
      h("div", { class: "app", style: "display: flex; height: 100%; overflow: clip;" }, [
        h("main", { class: "app-main", style: "flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; background: var(--c-surface); overflow: clip;" }, [
          h(SpeakingTopic)
        ])
      ]);
  }
});

// Scenario 4: Real AiChat inside ReviewView .ai-panel (for dark theme contrast & .send::before hit-area testing)
const AiChatHitScene = defineComponent({
  name: "AiChatHitScene",
  setup() {
    return () =>
      h("div", { class: "review", style: "height: 100%;" }, [
        h("div", { class: "rv-bar", style: "justify-content: space-between;" }, [
          h("h1", { class: "serif ellipsis" }, "AiChat 深色主题与热区命中验证")
        ]),
        h("div", { class: "rv-body" }, [
          h("div", { class: "rv-passage", style: "padding: 16px;" }, [
            h("p", "Synthetic passage column for desktop split layout.")
          ]),
          h("aside", { class: "ai-panel", "data-testid": "ai-panel" }, [
            h("div", { class: "ai-top" }, [
              h("div", { class: "ai-head" }, [h("b", "问 AI")]),
              h("div", { class: "ai-ctx" }, "当前上下文：Part 2 建筑地标回答")
            ]),
            h(AiChat, {
              scope: "audio-access:dark-hit",
              actions: SYNTHETIC_AI_ACTIONS,
              placeholder: "可直接提问，验证深色对比度与发送键热区。",
              onSentence: (si: number) => {
                window.__audioHarness.sentenceEvents.push(si);
              }
            })
          ])
        ])
      ]);
  }
});

const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: "/audio-lab", component: AudioLabScene },
    { path: "/speak-run", component: SpeakRunAudioScene },
    { path: "/speaking/t/:id", component: SpeakingTopicAudioScene },
    { path: "/ai-chat", component: AiChatHitScene },
    { path: "/speaking", component: defineComponent({ render: () => h("div", "speaking-index") }) },
    { path: "/speaking/practice", component: defineComponent({ render: () => h("div", "speaking-practice") }) }
  ]
});

const initialPath =
  scenario === "speak-run"
    ? "/speak-run"
    : scenario === "speaking-topic"
      ? "/speaking/t/p2-audio-dark"
      : scenario === "ai-chat"
        ? "/ai-chat"
        : "/audio-lab";

const Root = defineComponent({
  name: "AudioAccessHarnessRoot",
  setup() {
    return () => [h(IconSprite), h(RouterView), h(OverlayHost)];
  }
});

(async () => {
  await router.push(initialPath);
  await router.isReady();
  const app = createApp(Root);
  app.use(router);
  app.mount("#app");
  window.__audioHarness.ready = true;
})();
