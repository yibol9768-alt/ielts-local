import { createApp, defineComponent, h, ref } from "vue";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";

// Exact same global stylesheet stack as src/main.ts + App.vue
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
import SpeakRun from "@/components/speaking/SpeakRun.vue";
import SpeakingTopic from "@/views/SpeakingTopic.vue";
import AiChat from "@/components/AiChat.vue";
import { SYNTHETIC_CHAT_ACTIONS, SYNTHETIC_QUEUE, SYNTHETIC_TOPIC } from "./fixtures";

declare global {
  interface Window {
    __uiHarness: {
      micMode: string;
      micRequests: number;
      sentenceEvents: number[];
      resolveMic: (v: unknown) => void;
      setMicMode: (m: string) => void;
      getTopics?: () => Promise<unknown[]>;
      ready?: boolean;
      scenario?: string;
    };
  }
}

window.__uiHarness.getTopics = async () => [SYNTHETIC_TOPIC];

const params = new URLSearchParams(window.location.search);
const scenario = params.get("scenario") || "speak-run";
const startIdx = Number(params.get("start") || "0");
window.__uiHarness.scenario = scenario;

// Scenario 1: Real SpeakRun inside production SpeakingPractice scroll container
const SpeakRunScene = defineComponent({
  name: "SpeakRunScene",
  setup() {
    return () =>
      h("div", { class: "spk-practice", style: "height: 100%; display: flex; flex-direction: column; background: var(--c-bg);" }, [
        h("div", { class: "spk-scroll", "data-testid": "speak-run-scroll" }, [
          h(SpeakRun, {
            queue: SYNTHETIC_QUEUE,
            title: "Part 2 & 3 · 独立渲染验收",
            start: startIdx
          })
        ])
      ]);
  }
});

// Scenario 2: Real SpeakingTopic inside production app-main shell
const SpeakingTopicScene = defineComponent({
  name: "SpeakingTopicScene",
  setup() {
    return () =>
      h("div", { class: "app", style: "display: flex; height: 100%; overflow: clip;" }, [
        h("main", { class: "app-main", style: "flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; background: var(--c-surface); overflow: clip;" }, [
          h(SpeakingTopic)
        ])
      ]);
  }
});

// Scenario 3: Real AiChat nested inside production ReviewView .ai-panel + global .typing probe
const AiChatPanelScene = defineComponent({
  name: "AiChatPanelScene",
  setup() {
    const lastSentence = ref<number | null>(null);
    return () =>
      h("div", { class: "review", style: "height: 100%;" }, [
        h("div", { class: "rv-bar", style: "justify-content: space-between;" }, [
          h("h1", { class: "serif ellipsis" }, "AiChat 嵌套样式与表格验证"),
          h("div", { style: "display: block; white-space: nowrap;" }, [
            h("span", { class: "typing", id: "global-typing-probe", "data-testid": "global-typing-probe" }, [h("i"), h("i"), h("i")]),
            h("span", { id: "last-sentence-probe", "data-testid": "last-sentence-probe", style: "margin-left: 8px;" }, lastSentence.value == null ? "" : String(lastSentence.value))
          ])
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
              scope: "validation:markdown-table",
              actions: SYNTHETIC_CHAT_ACTIONS,
              placeholder: "可直接提问或测试长推荐按钮与表格。",
              onSentence: (si: number) => {
                lastSentence.value = si;
                window.__uiHarness.sentenceEvents.push(si);
              }
            })
          ])
        ])
      ]);
  }
});

// Scenario 4: All three real components mounted concurrently for CSS isolation & coexistence checks
const CoexistenceScene = defineComponent({
  name: "CoexistenceScene",
  setup() {
    return () =>
      h("div", { style: "height: 100%; overflow: auto; display: flex; flex-direction: column; gap: 24px; padding: 12px;" }, [
        h("section", { id: "coex-global-probe", style: "flex: none; padding: 8px; border: 1px solid var(--c-border);" }, [
          h("span", { id: "coex-global-typing", class: "typing" }, [h("i"), h("i"), h("i")])
        ]),
        h("section", { id: "coex-topic", style: "flex: none; height: 520px; display: flex; flex-direction: column; border: 1px solid var(--c-border); overflow: hidden;" }, [
          h(SpeakingTopic)
        ]),
        h("section", { id: "coex-run", style: "flex: none; border: 1px solid var(--c-border);" }, [
          h(SpeakRun, { queue: SYNTHETIC_QUEUE, title: "共存测试", start: 0 })
        ]),
        h("section", { id: "coex-chat", class: "ai-panel", style: "flex: none; position: static; width: 100%; height: 420px; border: 1px solid var(--c-border);" }, [
          h(AiChat, {
            scope: "validation:markdown-table",
            actions: SYNTHETIC_CHAT_ACTIONS
          })
        ])
      ]);
  }
});

const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: "/speak-run", component: SpeakRunScene },
    { path: "/speaking/t/:id", component: SpeakingTopicScene },
    { path: "/ai-chat-panel", component: AiChatPanelScene },
    { path: "/coexistence/:id", component: CoexistenceScene },
    { path: "/speaking", component: defineComponent({ render: () => h("div", "speaking-index") }) },
    { path: "/speaking/practice", component: defineComponent({ render: () => h("div", "speaking-practice") }) }
  ]
});

const initialPath =
  scenario === "speaking-topic"
    ? "/speaking/t/p2-long-card"
    : scenario === "ai-chat-panel"
      ? "/ai-chat-panel"
      : scenario === "coexistence"
        ? "/coexistence/p2-long-card"
        : "/speak-run";

const Root = defineComponent({
  name: "UiViewportHarnessRoot",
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
  window.__uiHarness.ready = true;
})();
