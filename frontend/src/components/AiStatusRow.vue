<script setup lang="ts">
// 设置 → 账号下的 AI 状态行（LOGIN-UI-SPEC §5、S4-22/23）：账号态 + 迁移 banner；只有一个操作（登录 / 重试）
import { computed, onMounted } from "vue";
import Icon from "./ui/Icon.vue";
import LegacyBindCard from "./account/LegacyBindCard.vue";
import { aiState, openAccessCode, refreshAi } from "@/lib/ai";
import { authState } from "@/lib/auth";
import { fmtDuration } from "@/lib/format";
onMounted(refreshAi);
// 网关按能力分别报状态：对话不可用时，录音转写/拍照识别可能仍可用
const partial = computed(() => aiState.status === "unavailable" && !aiState.caps.chat && !!(aiState.caps.transcribe || aiState.caps.vision));
const v = computed(() => {
  switch (aiState.status) {
    case "checking": return { cls: "", icon: "refresh", text: "正在检查…", sub: "", act: "" };
    case "ready": return { cls: "ok", icon: "check", text: "AI 已就绪", sub: authState.supported ? "讲题、改作文、口语评分和教练聊天都可以用，今天还能用几次见上面的「今日额度」。" : "访问码有效，AI 讲题、改作文、口语评分与陪练、学习教练都可以用。", act: "" };
    case "legacy": return { cls: "ok", icon: "check", text: "AI 已就绪（旧访问码）", sub: "当前用的是旧访问码，额度按访问码单独计算。登录后额度跟账号走。", act: "" };
    case "needs_login": return authState.status === "expired"
      ? { cls: "warn", icon: "user", text: "登录已失效", sub: "登录已失效，请重新登录后继续使用 AI。", act: "login" }
      : { cls: "warn", icon: "user", text: "登录后使用 AI", sub: "登录后可用 AI 教练、改卷和口语评分。题库和练习不需要登录。", act: "login" };
    case "legacy_retired": return { cls: "bad", icon: "key", text: "访问码已停用", sub: "访问码已停用，请登录账号使用 AI。", act: "login" };
    case "offline": return { cls: "warn", icon: "offline", text: "离线", sub: "离线了。AI 需要联网才能用，已装题包的练习、录音回放、单词和计划都可以照常使用。", act: "retry" };
    case "needs_code": return { cls: "warn", icon: "key", text: "需要访问码", sub: "当前版本还不支持账号登录，填访问码即可使用 AI。", act: "code" };
    case "invalid_code": return { cls: "bad", icon: "key", text: "访问码无效", sub: "已保存的访问码不正确或已失效，请重新填写。", act: "code" };
    case "rate_limited": return { cls: "warn", icon: "clock", text: "用的人有点多", sub: `${aiState.retryAfter ? `${fmtDuration(aiState.retryAfter)}后` : "稍后"}再试。`, act: "retry" };
    default: return partial.value
      ? { cls: "warn", icon: "info", text: "部分可用", sub: "对话、讲题与改卷暂时不可用；下面标绿的功能仍可使用，其余稍后重试。", act: "retry" }
      : { cls: "bad", icon: "offline", text: "服务暂时不可用", sub: "可能是网络或服务暂时有问题，稍后重试。", act: "retry" };
  }
});
const caps = computed(() => [
  { k: "对话与改卷", on: aiState.caps.chat }, { k: "录音转文字", on: aiState.caps.transcribe }, { k: "拍照识别", on: aiState.caps.vision }
]);
</script>
<template>
  <div class="ai-row">
    <span class="ai-dot" :class="v.cls"><Icon :name="v.icon" size="sm" /></span>
    <div class="grow">
      <b>{{ v.text }}</b>
      <p>{{ v.sub }}</p>
      <div v-if="(aiState.status === 'ready' || aiState.status === 'legacy' || partial) && caps.some((c) => !c.on)" class="ai-caps"><span v-for="c in caps" :key="c.k" class="tag" :class="c.on ? 'ok' : ''">{{ c.k }}{{ c.on ? "" : " · 暂不可用" }}</span></div>
      <LegacyBindCard v-if="aiState.status === 'legacy' || aiState.status === 'legacy_retired'" class="ai-row-banner" />
    </div>
    <button v-if="v.act === 'login'" class="btn primary sm" @click="openAccessCode"><Icon name="user" size="sm" />登录 / 注册</button>
    <button v-else-if="v.act === 'code'" class="btn primary sm" @click="openAccessCode"><Icon name="key" size="sm" />去填访问码</button>
    <button v-else-if="v.act === 'retry'" class="btn sm" @click="refreshAi"><Icon name="refresh" size="sm" />重试</button>
  </div>
  <p class="ai-foot">{{ authState.supported ? "AI 由我们的服务提供，登录后使用；作答内容只用于生成本次回答。AI 评分仅供参考。" : "AI 由我们的服务提供，凭访问码使用；作答内容只用于生成本次回答。AI 评分仅供参考。" }}</p>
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
.ai-row-banner { margin-top: 10px; }
.ai-foot { font-size: var(--fs-11); color: var(--c-text-3); padding: 0 18px 14px 60px; line-height: 1.6; }
</style>
