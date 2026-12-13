<script setup lang="ts">
// AI 不可用时的统一引导（讲题侧栏、口语陪练、教练聊天等，LOGIN-UI-SPEC §5）：需要登录 / 登录已失效 / 旧码已停用 / 额度用完 / 离线 / 限流 / 暂时不可用
// 旧外壳（没有账号桥）仍是访问码文案。quota 传入 429 AI_QUOTA_EXCEEDED 的 data 时显示 S8 内联用尽块（不弹模态框）。
import { computed } from "vue";
import { useRouter } from "vue-router";
import Icon from "./ui/Icon.vue";
import { aiState, openAccessCode, refreshAi } from "@/lib/ai";
import { authState } from "@/lib/auth";
import { exhaustedText } from "@/lib/quota";
import { fmtDuration } from "@/lib/format";
const props = defineProps<{ feature?: string; compact?: boolean; quota?: { feature?: string; used?: number; limit?: number; resetAt?: string } | null }>();
const router = useRouter();
const view = computed(() => {
  const f = props.feature || "AI";
  if (props.quota) return { icon: "clock", title: "今天的额度用完了", body: exhaustedText(props.quota), act: "quota" };
  switch (aiState.status) {
    case "needs_login": return authState.status === "expired"
      ? { icon: "user", title: "登录已失效", body: "请重新登录后继续使用 AI。你在这台电脑上的练习记录、作答和笔记都还在。", act: "login" }
      : { icon: "user", title: `登录后使用${f === "AI" ? " AI" : f}`, body: "AI 讲题、改作文、口语评分和教练聊天需要登录。题库下载和离线练习不用登录。", act: "login" };
    case "legacy_retired": return { icon: "key", title: "访问码已停用", body: "访问码已停用，请登录账号使用 AI。练习本身不受影响。", act: "login" };
    case "offline": return { icon: "offline", title: "离线了", body: "AI 需要联网才能用，已装题包的练习、录音回放、单词和计划都可以照常使用。", act: "retry" };
    case "needs_code": return { icon: "key", title: `填访问码即可使用${f === "AI" ? " AI" : f}`, body: "当前版本还不支持账号登录。没有访问码时，离线练习照常可用。", act: "code" };
    case "invalid_code": return { icon: "key", title: "访问码无效", body: "已保存的访问码不正确或已失效，重新填写后 AI 就能用。", act: "code" };
    case "rate_limited": return { icon: "clock", title: "用的人有点多", body: `${aiState.retryAfter ? `${fmtDuration(aiState.retryAfter)}后` : "稍后"}再试。练习本身不受影响。`, act: "retry" };
    default: return { icon: "offline", title: "AI 暂时不可用", body: "可能是网络或服务暂时有问题。离线练习不受影响，稍后重试即可。", act: "retry" };
  }
});
</script>
<template>
  <div class="ai-gate" :class="{ compact, quota: !!quota }">
    <div class="ai-empty-ic"><Icon :name="view.icon" size="lg" /></div>
    <h4 class="serif">{{ view.title }}</h4>
    <p>{{ view.body }}</p>
    <div class="row gap-2">
      <button v-if="view.act === 'login'" class="btn primary sm" @click="openAccessCode"><Icon name="user" size="sm" />{{ authState.status === "expired" || aiState.status === "legacy_retired" ? "登录" : "登录 / 注册" }}</button>
      <button v-else-if="view.act === 'code'" class="btn primary sm" @click="openAccessCode"><Icon name="key" size="sm" />填访问码</button>
      <template v-else-if="view.act === 'quota'"><button class="btn ghost sm" @click="router.push('/settings?section=account')">查看额度</button></template>
      <button v-else class="btn sm" @click="refreshAi"><Icon name="refresh" size="sm" />重试</button>
      <slot />
    </div>
  </div>
</template>
<style>
.ai-gate { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 20px 26px; gap: 8px; }
.ai-gate .ai-empty-ic { width: 46px; height: 46px; border-radius: 15px; background: var(--c-primary-soft); color: var(--c-primary-text); display: grid; place-items: center; margin-bottom: 4px; }
.ai-gate.quota .ai-empty-ic { background: var(--c-warn-soft); color: var(--c-warn-text); }
.ai-gate h4 { font-size: 18px; font-weight: 500; }
.ai-gate p { font-family: var(--font-read); font-size: 14.5px; line-height: 1.7; color: var(--c-text-2); margin-bottom: 6px; max-width: 380px; text-wrap: balance; }
.ai-gate.compact { padding: 12px; flex: none; }
.ai-gate.compact h4 { font-size: 16px; }
.ai-gate.compact p { font-size: 13.5px; }
</style>
