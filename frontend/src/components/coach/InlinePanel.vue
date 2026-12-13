<script setup lang="ts">
// 和 Modal 同样的接口（标题、副标题、内容、底栏），但直接嵌在页面里。用于在「问教练」抽屉里内嵌调整计划流程。
withDefaults(defineProps<{ title?: string; subtitle?: string; width?: number; closable?: boolean }>(), { closable: true });
const emit = defineEmits<{ close: [] }>();
</script>
<template>
  <section class="co-panel">
    <header v-if="title" class="co-panel-head">
      <div class="grow"><h3>{{ title }}</h3><p v-if="subtitle">{{ subtitle }}</p></div>
      <button v-if="closable !== false" class="btn ghost sm" @click="emit('close')">返回聊天</button>
    </header>
    <div class="co-panel-body"><slot /></div>
    <footer v-if="$slots.footer" class="co-panel-foot"><slot name="footer" /></footer>
  </section>
</template>
