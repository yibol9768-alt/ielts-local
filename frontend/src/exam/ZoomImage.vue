<script setup lang="ts">
import { ref } from "vue";
import Modal from "@/components/ui/Modal.vue";
import Icon from "@/components/ui/Icon.vue";
defineProps<{ src: string }>();
const open = ref(false); const broken = ref(false); const scale = ref(1);
</script>
<template>
  <figure class="zimg">
    <div v-if="broken" class="zimg-missing"><Icon name="image" /><span>题图暂缺（题包里没有这张图）</span></div>
    <img v-else :src="src" alt="题图" draggable="false" @error="broken = true" @click="open = true; scale = 1" />
    <button v-if="!broken" class="zimg-btn" title="放大查看" @click="open = true; scale = 1"><Icon name="zoom" size="sm" /></button>
    <Modal v-if="open" title="题图" :width="980" @close="open = false">
      <div class="zimg-view"><img :src="src" alt="题图" :style="{ width: scale * 100 + '%' }" /></div>
      <template #footer>
        <button class="btn sm" @click="scale = Math.max(0.5, scale - 0.25)"><Icon name="minus" size="sm" />缩小</button>
        <button class="btn sm" @click="scale = 1">还原</button>
        <button class="btn sm" @click="scale = Math.min(3, scale + 0.25)"><Icon name="plus" size="sm" />放大</button>
        <button class="btn primary sm" @click="open = false">完成</button>
      </template>
    </Modal>
  </figure>
</template>
