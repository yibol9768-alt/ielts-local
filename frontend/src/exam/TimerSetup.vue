<script setup lang="ts">
import { ref } from "vue";
import Modal from "@/components/ui/Modal.vue";
import Icon from "@/components/ui/Icon.vue";

const props = defineProps<{ channel: string; session: "single" | "mixed"; defaultMinutes: number; autoAvailable: boolean; autoReason?: string; initial?: { mode: string; minutes: number }; backLabel?: string }>();
const emit = defineEmits<{ start: [mode: "timed" | "untimed" | "manual" | "auto_audio", minutes: number]; back: []; close: [] }>();
const listening = props.channel === "listening";
const mode = ref<string>(props.initial?.mode || (listening ? "manual" : "timed"));
const minutes = ref(props.initial?.minutes || props.defaultMinutes);
const step = (d: number) => { minutes.value = Math.min(60, Math.max(1, minutes.value + d)); };
</script>
<template>
  <Modal :title="listening ? '选择播放方式' : '设定时间'" :subtitle="`${listening ? '听力' : '阅读'} · ${session === 'mixed' ? '组卷练习' : '单篇练习'} · ${listening ? '进入考试前，先选择录音怎么播放。' : '进入考试前，先选择本次的计时方式。'}`" :width="520" @close="emit('close')">
    <div class="ts-cards">
      <template v-if="!listening">
        <button class="ts-card" :class="{ on: mode === 'untimed' }" @click="mode = 'untimed'">
          <span class="ts-ic"><Icon name="clock" /></span><b>不计时</b><span>不限时间，随时交卷</span>
        </button>
        <button class="ts-card" :class="{ on: mode === 'timed' }" @click="mode = 'timed'">
          <span class="ts-ic"><Icon name="clock" /></span><b>计时</b><span>倒计时，到时提醒交卷</span>
        </button>
      </template>
      <template v-else>
        <button class="ts-card" :class="{ on: mode === 'manual' }" @click="mode = 'manual'">
          <span class="ts-ic"><Icon name="head" /></span><b>手动播放</b><span>随时暂停、拖动，不限时间</span>
        </button>
        <button class="ts-card" :class="{ on: mode === 'auto_audio', disabled: !autoAvailable }" :disabled="!autoAvailable" @click="mode = 'auto_audio'">
          <span class="ts-ic"><Icon name="play" /></span><b>自动播放</b><span>{{ autoAvailable ? "像考场一样连续播放、不能拖动，播完提示交卷" : autoReason || "当前不可用" }}</span>
        </button>
      </template>
    </div>
    <div v-if="mode === 'timed'" class="ts-min">
      <span class="muted-2">时长</span>
      <div class="stepper">
        <button class="btn sm icon" aria-label="减少一分钟" :disabled="minutes <= 1" @click="step(-1)"><Icon name="minus" size="sm" /></button>
        <b class="num">{{ minutes }}</b><span class="muted">分钟</span>
        <button class="btn sm icon" aria-label="增加一分钟" :disabled="minutes >= 60" @click="step(1)"><Icon name="plus" size="sm" /></button>
      </div>
      <span class="muted ts-note">剩 30、15、5、1 分钟时提醒</span>
    </div>
    <p v-else-if="mode === 'auto_audio'" class="ts-note2 muted-2">自动播放时不能拖动进度或用播放键暂停；需要暂停请用顶部的“暂停”，页面会锁定。</p>
    <template #footer>
      <button class="btn" @click="emit('back')"><Icon name="arrow-l" size="sm" />{{ backLabel || "返回题库" }}</button>
      <button class="btn primary" @click="emit('start', mode as any, minutes)">开始考试<Icon name="chev-r" size="sm" /></button>
    </template>
  </Modal>
</template>
