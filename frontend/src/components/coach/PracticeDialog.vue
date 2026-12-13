<script setup lang="ts">
// 去专项练习：按题型从题库挑几篇（没做过的、正确率低的优先），点哪篇做哪篇；写作/口语弱项直接去对应页面
import { stripVersion } from "@/lib/coach/title";
import { computed, onBeforeUnmount, onMounted, reactive } from "vue";
import { useRouter, type RouteLocationRaw } from "vue-router";
import Modal from "../ui/Modal.vue";
import Icon from "../ui/Icon.vue";
import EmptyState from "../ui/EmptyState.vue";
import { coach, type Finding, type PracticeItem } from "@/lib/coach";
import { isOfflineNow, isWebMode, resolvePracticeState, type GuidanceAction } from "@/lib/coach/practiceNav";
import { allUnits, lib, loadLibrary } from "@/lib/library";
import { pct } from "@/lib/format";

const props = defineProps<{ finding: Finding; back?: "today" | "plan" | "stats" | "diagnosis" }>();
const emit = defineEmits<{ close: [] }>();
const router = useRouter();
const s = reactive({ loading: true, items: [] as PracticeItem[], err: "", errCode: "", total: null as number | null });
const back = props.back === "diagnosis" ? "stats" : props.back || "stats";
let reqSeq = 0;
let unmounted = false;

async function load(forceLib = false) {
  const f = props.finding;
  if (f.channel === "writing") { emit("close"); router.push({ path: "/writing" }); return; }
  if (f.channel === "speaking") { emit("close"); router.push({ path: "/speaking" }); return; }
  const mySeq = ++reqSeq;
  s.loading = true;
  s.err = "";
  s.errCode = "";
  try {
    const r = await coach.practiceByType({ questionType: f.questionType || "", channel: f.channel, count: 6 });
    if (unmounted || mySeq !== reqSeq) return;
    s.items = r.items || [];
    s.total = (r as any).total ?? null;
    if (!s.items.length && (forceLib || !lib.loaded)) {
      await loadLibrary(forceLib).catch(() => null);
    }
  } catch (e: any) {
    if (unmounted || mySeq !== reqSeq) return;
    s.items = [];
    s.err = e?.message || "暂时加载不到专项练习";
    s.errCode = String(e?.code || "");
  }
  if (!unmounted && mySeq === reqSeq) s.loading = false;
}

onMounted(() => { void load(false); });
onBeforeUnmount(() => { unmounted = true; reqSeq++; });

const guidance = computed(() => {
  void lib.stamp;
  return resolvePracticeState(props.finding, {
    error: s.err,
    errorCode: s.errCode,
    snapshot: {
      isWeb: isWebMode(),
      online: !isOfflineNow(),
      libLoaded: lib.loaded,
      libError: lib.error,
      albums: lib.albums,
      units: allUnits()
    }
  });
});

const subtitle = computed(() =>
  s.loading || s.items.length
    ? `${props.finding.evidenceZh}。下面这些篇目都包含这类题，没做过的和正确率低的排在前面。`
    : props.finding.evidenceZh
);

function open(it: PracticeItem) {
  emit("close");
  const qid = it.questionIds?.[0] || it.questionId;
  router.push({ name: "exam", params: { unitId: it.unitId }, query: { ...(it.albumId ? { albumId: it.albumId } : {}), ...(qid ? { questionId: String(qid) } : it.qNumber ? { q: String(it.qNumber) } : {}), from: back } });
}

function goTo(to: RouteLocationRaw) {
  emit("close");
  router.push(to);
}

function isDownloadLink(act: GuidanceAction): boolean {
  return typeof act.to === "string" && act.to.startsWith("/downloads");
}
</script>
<template>
  <Modal :title="`专项练习 · ${finding.labelZh}`" :subtitle="subtitle" :width="580" @close="emit('close')">
    <div v-if="s.loading" class="msg-skel"><div class="skel" style="height: 44px" /><div class="skel" style="height: 44px" /><div class="skel" style="height: 44px" /></div>
    <div v-else-if="!s.items.length" class="pr-state" :role="guidance.alert ? 'alert' : undefined">
      <EmptyState :icon="guidance.icon" :title="guidance.title" :body="guidance.body">
        <template v-for="(act, idx) in guidance.actions" :key="idx">
          <button v-if="act.retry" type="button" class="btn" :class="{ primary: act.primary }" :disabled="s.loading" @click="load(true)"><Icon name="refresh" size="sm" />{{ act.label }}</button>
          <RouterLink v-else-if="act.to && isDownloadLink(act)" :to="act.to" class="btn" :class="{ primary: act.primary }" @click="emit('close')">{{ act.label }}</RouterLink>
          <button v-else-if="act.to" type="button" class="btn" :class="{ primary: act.primary }" @click="goTo(act.to)">{{ act.label }}</button>
        </template>
      </EmptyState>
    </div>
    <div v-else class="pr-list">
      <button v-for="(it, i) in s.items" :key="it.unitId + (it.qNumber || i)" type="button" class="pr-item" @click="open(it)">
        <span class="pr-no">{{ i + 1 }}</span>
        <span class="grow"><b class="ellipsis">{{ stripVersion(it.titleZh) }}</b><span>{{ it.channel === "listening" ? "听力" : "阅读" }}<template v-if="it.qNumber"> · 第 {{ it.qNumber }} 题{{ (it.questionCount || 1) > 1 ? ` 起共 ${it.questionCount} 题` : "" }}</template>{{ it.done ? ` · 做过，我的正确率 ${pct(it.myAccuracy)}` : " · 没做过" }}</span></span>
        <span class="t-go" style="opacity: 1">开始<Icon name="chev-r" size="xs" /></span>
      </button>
    </div>
    <template #footer><button type="button" class="btn" @click="emit('close')">关闭</button><button v-if="s.items.length" type="button" class="btn primary" @click="open(s.items[0])"><Icon name="play" size="sm" />从第一篇开始</button></template>
  </Modal>
</template>
<style>
.pr-list { display: flex; flex-direction: column; border: 1px solid var(--c-border); border-radius: 14px; overflow: hidden; }
.pr-item { display: flex; align-items: center; gap: 12px; padding: 11px 14px; border: 0; background: transparent; text-align: left; min-width: 0; width: 100%; }
.pr-item + .pr-item { border-top: 1px solid var(--c-divider); }
.pr-item:hover { background: var(--c-hover); }
.pr-item b { display: block; font-weight: 500; font-size: var(--fs-13); }
.pr-item .grow > span { font-size: var(--fs-12); color: var(--c-text-3); }
.pr-no { width: 24px; height: 24px; border-radius: 8px; background: var(--c-surface-3); display: grid; place-items: center; font-size: 11px; font-weight: 600; flex: none; }
.pr-item .t-go { color: var(--c-primary-text); font-size: var(--fs-12); font-weight: 600; display: inline-flex; align-items: center; gap: 2px; flex: none; }
.pr-state .empty { padding: 32px 12px; }
.pr-state .empty-act { flex-wrap: wrap; justify-content: center; }
</style>
