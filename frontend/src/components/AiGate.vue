<script setup lang="ts">
// AI 不可用时的统一引导（讲题侧栏、口语陪练、教练聊天等）：需要访问码 / 访问码无效 / 限流 / 暂时不可用
import { computed } from "vue";
import Icon from "./ui/Icon.vue";
import { aiState, openAccessCode, refreshAi } from "@/lib/ai";
const props = defineProps<{ feature?: string; compact?: boolean }>();
const view = computed(() => {
  const f = props.feature || "AI";
  switch (aiState.status) {
    case "needs_code": return { icon: "key", title: `填访问码即可使用${f === "AI" ? " AI" : f}`, body: "访问码同时解锁全部题库和内置 AI，不需要自己找模型或填接口。没有访问码时，离线练习照常可用。", act: "code" };
    case "invalid_code": return { icon: "key", title: "访问码无效", body: "已保存的访问码不正确或已失效，重新填写后 AI 就能用。", act: "code" };
    case "rate_limited": return { icon: "clock", title: "用的人有点多", body: `${aiState.retryAfter ? `${aiState.retryAfter} 秒后` : "稍后"}再试。练习本身不受影响。`, act: "retry" };
    default: return { icon: "offline", title: "AI 暂时不可用", body: "可能是网络或服务暂时有问题。离线练习不受影响，稍后重试即可。", act: "retry" };
  }
});
</script>
<template>
  <div class="ai-gate" :class="{ compact }">
    <div class="ai-empty-ic"><Icon :name="view.icon" size="lg" /></div>
    <h4 class="serif">{{ view.title }}</h4>
    <p>{{ view.body }}</p>
    <div class="row gap-2">
      <button v-if="view.act === 'code'" class="btn primary sm" @click="openAccessCode"><Icon name="key" size="sm" />填访问码</button>
      <button v-else class="btn sm" @click="refreshAi"><Icon name="refresh" size="sm" />重试</button>
      <slot />
    </div>
  </div>
</template>
<style>
.ai-gate { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 20px 26px; gap: 8px; }
.ai-gate .ai-empty-ic { width: 46px; height: 46px; border-radius: 15px; background: var(--c-primary-soft); color: var(--c-primary); display: grid; place-items: center; margin-bottom: 4px; }
.ai-gate h4 { font-size: 18px; font-weight: 500; }
.ai-gate p { font-family: var(--font-read); font-size: 14.5px; line-height: 1.7; color: var(--c-text-2); margin-bottom: 6px; max-width: 380px; text-wrap: balance; }
.ai-gate.compact { padding: 12px; flex: none; }
.ai-gate.compact h4 { font-size: 16px; }
.ai-gate.compact p { font-size: 13.5px; }
</style>
