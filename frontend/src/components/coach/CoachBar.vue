<script setup lang="ts">
// 教练类页面的顶栏：只放本页标题和本页操作（入口统一在侧栏，不再放「今天 / 计划全貌 / 强弱项 / 教练」页签）
defineProps<{ title: string }>();
</script>
<template>
  <div class="toolbar drag">
    <h1 class="serif">{{ title }}</h1>
    <span class="grow" />
    <slot />
  </div>
</template>
