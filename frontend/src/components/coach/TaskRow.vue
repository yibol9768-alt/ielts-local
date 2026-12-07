<script setup lang="ts">
import { computed } from "vue";
import { useRouter } from "vue-router";
import Icon from "../ui/Icon.vue";
import { KIND, type Task } from "@/lib/coach";
import { openTask } from "@/lib/coach/nav";
const props = defineProps<{ task: Task; readonly?: boolean }>();
const router = useRouter();
const k = computed(() => KIND[props.task.kind] || KIND.review);
const busy = defineModel<boolean>("busy", { default: false });
async function go() { if (props.readonly || busy.value) return; busy.value = true; try { await openTask(router, props.task); } finally { busy.value = false; } }
const parts = computed(() => {
  const t = props.task; const g = t.target || {};
  const out: string[] = [k.value.zh, `${t.minutes} 分钟`];
  if (t.detailZh) out.push(t.detailZh);
  if (g.questionTypeZh) out.push(`专项：${g.questionTypeZh}`);
  if (t.kind === "vocab" && g.reviewWords) out.push(`复习至多 ${g.reviewWords} 个`);
  if (t.kind === "mock") out.push("计时整套，交卷看整套解析");
  return out;
});
</script>
<template>
  <button class="task" :class="[task.status, k.cls]" :title="readonly ? '' : '点击开始'" @click="go">
    <span class="kind-ic"><Icon :name="k.icon" /></span>
    <span class="t-main">
      <span class="t-title ellipsis" style="display: block">{{ task.titleZh }}</span>
      <span class="t-sub">
        <template v-for="(p, i) in parts" :key="i"><span>{{ p }}</span><span v-if="i < parts.length - 1" aria-hidden="true">·</span></template>
        <template v-if="task.progress && task.progress.total && task.status !== 'done'"><span class="bar"><i :style="{ width: (task.progress.done / task.progress.total) * 100 + '%' }" /></span><span class="num">{{ task.progress.done }}/{{ task.progress.total }}</span></template>
        <span v-if="task.status === 'partial' && !task.progress" class="tag warn">做了一部分</span>
      </span>
    </span>
    <span v-if="!readonly && task.status !== 'done'" class="t-go">{{ busy ? "打开中…" : "开始" }}<Icon name="chev-r" size="xs" /></span>
    <span class="t-check" :title="task.status === 'done' ? '已完成（按练习记录自动打勾）' : task.status === 'partial' ? '完成了一部分' : '未完成'"><Icon name="check" size="xs" /></span>
  </button>
</template>
