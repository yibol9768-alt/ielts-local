<script setup lang="ts">
// 设置 → AI 助手：只显示状态和一个操作（不再有自定义接口）
import { computed, onMounted } from "vue";
import Icon from "./ui/Icon.vue";
import { aiState, openAccessCode, refreshAi } from "@/lib/ai";
onMounted(refreshAi);
// 网关按能力分别报状态：对话不可用时，录音转写/拍照识别可能仍可用
const partial = computed(() => aiState.status === "unavailable" && !aiState.caps.chat && !!(aiState.caps.transcribe || aiState.caps.vision));
const v = computed(() => {
  switch (aiState.status) {
    case "checking": return { cls: "", icon: "refresh", text: "正在检查…", sub: "", act: "" };
    case "ready": return { cls: "ok", icon: "check", text: "已启用", sub: "访问码有效，AI 讲题、改作文、口语评分与陪练、学习教练都可以用。", act: "" };
    case "needs_code": return { cls: "warn", icon: "key", text: "需要访问码", sub: "填访问码即可使用 AI，不需要自己配置模型。", act: "code" };
    case "invalid_code": return { cls: "bad", icon: "key", text: "访问码无效", sub: "已保存的访问码不正确或已失效，请重新填写。", act: "code" };
    case "rate_limited": return { cls: "warn", icon: "clock", text: "用的人有点多", sub: `${aiState.retryAfter ? `${aiState.retryAfter} 秒后` : "稍后"}再试。`, act: "retry" };
    default: return partial.value
      ? { cls: "warn", icon: "info", text: "部分可用", sub: "对话、讲题与改卷暂时不可用；下面标绿的功能仍可使用，其余稍后重试。", act: "retry" }
      : { cls: "bad", icon: "offline", text: "暂时不可用", sub: "可能是网络或服务暂时有问题，稍后重试。", act: "retry" };
  }
});
const caps = computed(() => [
  { k: "对话与改卷", on: aiState.caps.chat }, { k: "录音转写", on: aiState.caps.transcribe }, { k: "拍照识别", on: aiState.caps.vision }
]);
</script>
<template>
  <div class="ai-row">
    <span class="ai-dot" :class="v.cls"><Icon :name="v.icon" size="sm" /></span>
    <div class="grow">
      <b>{{ v.text }}</b>
      <p>{{ v.sub }}</p>
      <div v-if="(aiState.status === 'ready' || partial) && caps.some((c) => !c.on)" class="ai-caps"><span v-for="c in caps" :key="c.k" class="tag" :class="c.on ? 'ok' : ''">{{ c.k }}{{ c.on ? "" : " · 暂不可用" }}</span></div>
    </div>
    <button v-if="v.act === 'code'" class="btn primary sm" @click="openAccessCode"><Icon name="key" size="sm" />去填访问码</button>
    <button v-else-if="v.act === 'retry'" class="btn sm" @click="refreshAi"><Icon name="refresh" size="sm" />重试</button>
  </div>
  <p class="ai-foot">AI 由我们的服务提供，凭访问码使用；作答内容只用于生成本次回答。AI 评分仅供参考。</p>
</template>
<style>
.ai-row { display: flex; align-items: flex-start; gap: 12px; padding: 16px 18px 10px; }
.ai-dot { width: 30px; height: 30px; border-radius: 50%; display: grid; place-items: center; flex: none; background: var(--c-surface-3); color: var(--c-text-3); }
.ai-dot.ok { background: var(--c-correct-soft); color: var(--c-correct-text); }
.ai-dot.warn { background: var(--c-warn-soft); color: var(--c-warn-text); }
.ai-dot.bad { background: var(--c-wrong-soft); color: var(--c-wrong-text); }
.ai-row b { font-size: var(--fs-14); font-weight: 600; line-height: 1.4; }
.ai-row p { font-size: var(--fs-12); color: var(--c-text-3); margin-top: 2px; line-height: 1.55; }
.ai-caps { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
.ai-foot { font-size: var(--fs-11); color: var(--c-text-3); padding: 0 18px 14px 60px; line-height: 1.6; }
</style>
