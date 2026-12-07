<script setup lang="ts">
// 去专项练习：按题型从已装题包挑几篇（没做过的、正确率低的优先），点哪篇做哪篇；写作/口语弱项直接去对应页面
import { onMounted, reactive } from "vue";
import { useRouter } from "vue-router";
import Modal from "../ui/Modal.vue";
import Icon from "../ui/Icon.vue";
import EmptyState from "../ui/EmptyState.vue";
import { coach, type Finding, type PracticeItem } from "@/lib/coach";
import { pct } from "@/lib/format";

const props = defineProps<{ finding: Finding; back?: "today" | "diagnosis" }>();
const emit = defineEmits<{ close: [] }>();
const router = useRouter();
const s = reactive({ loading: true, items: [] as PracticeItem[], err: "", total: null as number | null });
const back = props.back || "diagnosis";
onMounted(async () => {
  const f = props.finding;
  if (f.channel === "writing") { emit("close"); router.push({ path: "/writing" }); return; }
  if (f.channel === "speaking") { emit("close"); router.push({ path: "/speaking" }); return; }
  try { const r = await coach.practiceByType({ questionType: f.questionType || "", channel: f.channel, count: 6 }); s.items = r.items || []; s.total = (r as any).total ?? null; }
  catch (e: any) { s.err = e?.message || "没有找到题目"; }
  s.loading = false;
});
function open(it: PracticeItem) {
  emit("close");
  const qid = it.questionIds?.[0] || it.questionId;
  router.push({ name: "exam", params: { unitId: it.unitId }, query: { ...(it.albumId ? { albumId: it.albumId } : {}), ...(qid ? { questionId: String(qid) } : it.qNumber ? { q: String(it.qNumber) } : {}), from: back } });
}
</script>
<template>
  <Modal :title="`专项练习 · ${finding.labelZh}`" :subtitle="`${finding.evidenceZh}。下面这些篇目都包含这类题，没做过的和正确率低的排在前面。`" :width="580" @close="emit('close')">
    <div v-if="s.loading" class="msg-skel"><div class="skel" style="height: 44px" /><div class="skel" style="height: 44px" /><div class="skel" style="height: 44px" /></div>
    <EmptyState v-else-if="!s.items.length" icon="info" title="已装题包里没有这类题" :body="s.err || '去下载中心多装几个题包，再回来练。'"><RouterLink to="/downloads" class="btn primary" @click="emit('close')">去下载中心</RouterLink></EmptyState>
    <div v-else class="pr-list">
      <button v-for="(it, i) in s.items" :key="it.unitId + (it.qNumber || i)" class="pr-item" @click="open(it)">
        <span class="pr-no">{{ i + 1 }}</span>
        <span class="grow"><b class="ellipsis">{{ it.titleZh }}</b><span>{{ it.channel === "listening" ? "听力" : "阅读" }}<template v-if="it.qNumber"> · 第 {{ it.qNumber }} 题{{ (it.questionCount || 1) > 1 ? ` 起共 ${it.questionCount} 题` : "" }}</template>{{ it.done ? ` · 做过，我的正确率 ${pct(it.myAccuracy)}` : " · 没做过" }}</span></span>
        <span class="t-go" style="opacity: 1">开始<Icon name="chev-r" size="xs" /></span>
      </button>
    </div>
    <template #footer><button class="btn" @click="emit('close')">关闭</button><button v-if="s.items.length" class="btn primary" @click="open(s.items[0])"><Icon name="play" size="sm" />从第一篇开始</button></template>
  </Modal>
</template>
<style>
.pr-list { display: flex; flex-direction: column; border: 1px solid var(--c-border); border-radius: 14px; overflow: hidden; }
.pr-item { display: flex; align-items: center; gap: 12px; padding: 11px 14px; border: 0; background: transparent; text-align: left; min-width: 0; }
.pr-item + .pr-item { border-top: 1px solid var(--c-divider); }
.pr-item:hover { background: var(--c-hover); }
.pr-item b { display: block; font-weight: 500; font-size: var(--fs-13); }
.pr-item .grow > span { font-size: var(--fs-12); color: var(--c-text-3); }
.pr-no { width: 24px; height: 24px; border-radius: 8px; background: var(--c-surface-3); display: grid; place-items: center; font-size: 11px; font-weight: 600; flex: none; }
.pr-item .t-go { color: var(--c-primary-text); font-size: var(--fs-12); font-weight: 600; display: inline-flex; align-items: center; gap: 2px; }
</style>
