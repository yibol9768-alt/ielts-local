<script setup lang="ts">
// 口语练习页（专注模式，无侧栏）：?topic=<id>&start=<n> 练一个话题；?set=<setId>&part=0..3 老套题；?mock=random 随机整套；?mode=sim 全真考官模拟模式
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import SpeakRun from "@/components/speaking/SpeakRun.vue";
import { loadSpeaking, randomMock, setQueue, spk, topicQs, type RunQ } from "@/lib/speaking";
import { speakingSession } from "@/lib/speakingSession";

const route = useRoute(); const router = useRouter();
const queue = ref<RunQ[]>([]); const title = ref("口语练习"); const ready = ref(false);
const simMode = ref(route.query.mode === "sim");
watch(() => route.query.mode, (m) => { simMode.value = m === "sim"; });
function setSimMode(v: boolean) {
  simMode.value = v;
  const nextQuery = { ...route.query };
  if (v) nextQuery.mode = "sim";
  else delete nextQuery.mode;
  void router.replace({ query: nextQuery }).catch(() => null);
}
const back = computed(() => {
  const from = String(route.query.from ?? "");
  if (["today", "plan", "stats", "library"].includes(from)) return `/${from}`;
  if (from === "diagnosis") return "/stats";
  return route.query.topic ? `/speaking/t/${encodeURIComponent(String(route.query.topic))}` : "/speaking?inapp=1";
});
onMounted(async () => {
  await loadSpeaking();
  if (route.query.topic) {
    const t = spk.topics.find((x) => x.id === String(route.query.topic));
    if (t) { queue.value = topicQs(t); title.value = `${t.part === 2 ? "Part 2 & 3" : "Part 1"} · ${t.titleZh || t.title}`; }
  } else if (route.query.set) {
    const st = spk.sets.find((x) => x.setId === String(route.query.set));
    const part = Number(route.query.part || 0) as 0 | 1 | 2 | 3;
    if (st) { queue.value = setQueue(st, part); title.value = `${st.packName} · ${part ? `Part ${part}` : "整套模考"}`; }
  } else if (route.query.mock) { queue.value = randomMock(); title.value = "随机模考 · Part 1–3"; }
  ready.value = true;
});
watch(() => speakingSession.epoch, () => { void loadSpeaking(true); });
</script>
<template>
  <div class="spk-practice">
    <header class="exam-bar drag spksim-bar">
      <div class="who"><b>Speaking</b><span class="ellipsis">{{ title }}</span></div>
      <div class="center spksim-bar-center">
        <div class="spksim-bar-seg" role="group" aria-label="口语练习模式切换">
          <button type="button" class="spksim-bar-opt" :class="{ 'spksim-bar-on': !simMode }" :aria-pressed="!simMode" @click="setSimMode(false)">自由练习模式</button>
          <button type="button" class="spksim-bar-opt" :class="{ 'spksim-bar-on': simMode }" :aria-pressed="simMode" @click="setSimMode(true)"><Icon name="clock" size="xs" />全真考官模拟</button>
        </div>
      </div>
      <div class="right"><button type="button" class="bar-btn" @click="router.push(back)"><Icon name="arrow-l" />退出</button></div>
    </header>
    <div class="spk-scroll">
      <SpeakRun
        v-if="ready && queue.length"
        :queue="queue"
        :title="title"
        :start="Number(route.query.start || 0)"
        :sim-mode="simMode"
        hide-mode-switch
        @update:sim-mode="setSimMode"
        @exit="router.push(back)"
      />
      <EmptyState v-else-if="ready" icon="info" title="没有可练的题目" body="对应的口语题包可能已停用或删除。"><RouterLink to="/speaking" class="btn primary">返回口语题库</RouterLink></EmptyState>
    </div>
  </div>
</template>
<style scoped>
.spk-practice { height: 100%; display: flex; flex-direction: column; background: var(--c-bg); }
.spksim-bar-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: var(--r-md);
  background: var(--c-surface-3);
  border: 1px solid var(--c-border);
  -webkit-app-region: no-drag;
}
.spksim-bar-opt {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  background: transparent;
  color: var(--c-text-2);
  font-size: var(--fs-12);
  font-weight: var(--fw-medium);
  padding: 5px 11px;
  border-radius: calc(var(--r-md) - 2px);
  cursor: pointer;
  white-space: nowrap;
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.spksim-bar-opt:hover { color: var(--c-text); }
.spksim-bar-on {
  background: var(--c-surface);
  color: var(--c-primary-text);
  font-weight: var(--fw-semibold);
  box-shadow: var(--sh-2);
}
:root[data-theme="dark"] .spksim-bar-on {
  background: var(--n-200);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .07), 0 1px 3px rgba(0, 0, 0, .42);
}
@media (max-width: 720px) {
  .spksim-bar {
    height: auto;
    min-height: 52px;
    flex-wrap: wrap;
    padding: 8px 12px;
    gap: 8px;
  }
  .spksim-bar .who { max-width: calc(100% - 96px); }
  .spksim-bar-center {
    position: static;
    transform: none;
    order: 3;
    flex: 1 0 100%;
    justify-content: center;
  }
  .spksim-bar-seg { width: 100%; }
  .spksim-bar-opt { flex: 1; justify-content: center; min-height: 34px; }
}
</style>
