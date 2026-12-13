<script setup lang="ts">
// 资料包选项：练习模式、反馈语言、目标分（默认取学习计划，没有就 6.5；记住上次选择）
import { onMounted } from "vue";
import { applyPlanTarget, packOpts, setPackOpt } from "@/lib/speakpack";
import { coach, cs } from "@/lib/coach";
const BANDS = [5.5, 6, 6.5, 7, 7.5, 8];
onMounted(async () => { applyPlanTarget(cs.profile || (await coach.getProfile().catch(() => null))); });
</script>

<template>
  <div class="spk-opts">
    <div class="spk-opt">
      <span class="spk-opt-k">练习模式</span>
      <div class="seg sm"><button :class="{ on: packOpts.mode === 'exam' }" @click="setPackOpt('mode', 'exam')">考试模拟</button><button :class="{ on: packOpts.mode === 'coach' }" @click="setPackOpt('mode', 'coach')">教练模式</button></div>
      <em>{{ packOpts.mode === "exam" ? "全程不打断，结束后统一反馈" : "每答完一题给一句建议" }}</em>
    </div>
    <div class="spk-opt">
      <span class="spk-opt-k">反馈语言</span>
      <div class="seg sm"><button :class="{ on: packOpts.lang === 'zh' }" @click="setPackOpt('lang', 'zh')">中文</button><button :class="{ on: packOpts.lang === 'en' }" @click="setPackOpt('lang', 'en')">英文</button></div>
    </div>
    <div class="spk-opt">
      <span class="spk-opt-k">目标分</span>
      <div class="seg sm"><button v-for="b in BANDS" :key="b" :class="{ on: packOpts.target === b }" @click="setPackOpt('target', b)">{{ b.toFixed(1) }}</button></div>
      <em v-if="packOpts.targetFrom === 'plan'">取自学习计划</em>
    </div>
  </div>
</template>

<style>
.spk-opts { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 26px; }
.spk-opt { display: flex; align-items: center; gap: 10px; font-size: var(--fs-13); }
.spk-opt-k { color: var(--c-text-2); }
.spk-opt em { font-style: normal; font-size: var(--fs-12); color: var(--c-text-3); }
/* 手机竖屏：标签在上，选项在下 */
@media (max-width: 720px) {
  .spk-opts { flex-direction: column; align-items: stretch; gap: 12px; }
  .spk-opt { flex-wrap: wrap; gap: 6px 10px; }
  .spk-opt-k { flex: 1 0 100%; }
}
</style>
