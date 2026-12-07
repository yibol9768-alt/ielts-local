<script setup lang="ts">
import { useRoute, useRouter } from "vue-router";
const route = useRoute(); const router = useRouter();
defineProps<{ hideTabs?: boolean }>();
const tabs = [{ to: "/today", label: "今天" }, { to: "/plan", label: "计划全貌" }, { to: "/diagnosis", label: "强弱项" }, { to: "/coach", label: "教练" }];
</script>
<template>
  <div class="toolbar drag">
    <h1 class="serif">学习计划</h1>
    <div v-if="!hideTabs" class="seg sm"><button v-for="t in tabs" :key="t.to" :class="{ on: route.path === t.to }" @click="router.push(t.to)">{{ t.label }}</button></div>
    <span class="grow" />
    <slot />
  </div>
</template>
