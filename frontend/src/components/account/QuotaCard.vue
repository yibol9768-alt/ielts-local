<script setup lang="ts">
// 「今天」页右栏额度卡（S7）：已登录显示四格 + 重置时间；未登录是登录卡；旧码模式说明额度按访问码单独计
import { computed } from "vue";
import Icon from "../ui/Icon.vue";
import QuotaChips from "./QuotaChips.vue";
import { authState, openAuth } from "@/lib/auth";
import { boosted, resetLine } from "@/lib/quota";
const signed = computed(() => authState.status === "signedIn" || authState.status === "offline");
const legacyMode = computed(() => !signed.value && authState.legacy.has && !authState.legacy.retired);
</script>
<template>
  <section v-if="authState.supported && authState.ready" class="card side-card quota-card">
    <template v-if="signed && authState.quota">
      <div class="label"><Icon name="spark" size="sm" />今日 AI 额度</div>
      <QuotaChips :quota="authState.quota" size="md" :stale="authState.quotaStale" />
      <p class="quota-reset">{{ resetLine(authState.quota) }}</p>
      <p v-if="boosted(authState.quota)" class="quota-reset ok">活动期间额度已上调。</p>
      <p v-if="authState.status === 'offline'" class="quota-reset warn">离线中，额度可能不是最新的。</p>
    </template>
    <template v-else-if="legacyMode">
      <div class="label"><Icon name="key" size="sm" />今日 AI 额度</div>
      <p class="quota-body">当前用的是旧访问码，额度按访问码单独计算。登录后额度跟账号走。</p>
      <button class="btn sm" @click="openAuth('login')"><Icon name="user" size="sm" />登录 / 注册</button>
    </template>
    <template v-else>
      <div class="label"><Icon name="spark" size="sm" />{{ authState.status === "expired" ? "登录已失效" : "登录解锁 AI" }}</div>
      <p class="quota-body">{{ authState.status === "expired" ? "请重新登录后继续使用 AI。你在这台电脑上的练习记录、作答和笔记都还在。" : "登录后每天可以改 5 篇作文、聊 50 条、做 20 次口语点评、拍 10 次图。北京时间 0 点重置。" }}</p>
      <button class="btn primary sm" @click="openAuth('login')"><Icon name="user" size="sm" />{{ authState.status === "expired" ? "重新登录" : "登录 / 注册" }}</button>
    </template>
  </section>
</template>
