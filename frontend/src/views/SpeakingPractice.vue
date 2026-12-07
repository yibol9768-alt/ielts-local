<script setup lang="ts">
// 口语练习页（专注模式，无侧栏）：?topic=<id>&start=<n> 练一个话题；?set=<setId>&part=0..3 老套题；?mock=random 随机整套
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import SpeakRun from "@/components/speaking/SpeakRun.vue";
import { loadSpeaking, randomMock, setQueue, spk, topicQs, type RunQ } from "@/lib/speaking";

const route = useRoute(); const router = useRouter();
const queue = ref<RunQ[]>([]); const title = ref("口语练习"); const ready = ref(false);
const back = computed(() => (route.query.from === "today" || route.query.from === "diagnosis" ? `/${route.query.from}` : route.query.topic ? `/speaking/t/${encodeURIComponent(String(route.query.topic))}` : "/speaking?tab=mock"));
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
</script>
<template>
  <div class="spk-practice">
    <header class="exam-bar drag">
      <div class="who"><b>Speaking</b><span class="ellipsis">{{ title }}</span></div>
      <div class="center" />
      <div class="right"><button class="bar-btn" @click="router.push(back)"><Icon name="arrow-l" />退出</button></div>
    </header>
    <div class="spk-scroll">
      <SpeakRun v-if="ready && queue.length" :queue="queue" :title="title" :start="Number(route.query.start || 0)" @exit="router.push(back)" />
      <EmptyState v-else-if="ready" icon="info" title="没有可练的题目" body="对应的口语题包可能已停用或删除。"><RouterLink to="/speaking" class="btn primary">返回口语题库</RouterLink></EmptyState>
    </div>
  </div>
</template>
<style>
.spk-practice { height: 100%; display: flex; flex-direction: column; background: var(--c-bg); }
</style>
