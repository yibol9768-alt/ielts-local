<script setup lang="ts">
// ② 你的时间和水平：每天时长（滑动条）+ 每周哪几天 + 各科现在大概几分（默认“不确定”）。
import { computed } from "vue";
import DurationSlider from "../ui/DurationSlider.vue";
import WeekdayPicker from "../ui/WeekdayPicker.vue";
import LevelSlider from "../ui/LevelSlider.vue";
import Icon from "../ui/Icon.vue";
import { SKILLS } from "@/lib/coach";
import { timeSummary, type GoalForm } from "@/lib/firstrun";

const props = defineProps<{ form: GoalForm; compact?: boolean }>();
const f = props.form;
const allUnsure = computed(() => SKILLS.every((k) => f.cur[k.key] == null));
</script>

<template>
  <div class="ws" :class="{ compact }">
    <header v-if="!compact" class="ws-head">
      <h1 class="serif">每天能学多久？</h1>
      <p>按真实情况填，宁可少一点、天天坚持。每天的任务总时长会和这里对上。</p>
    </header>
    <h3 v-else class="ws-h3">时间和水平</h3>

    <section class="ws-sec">
      <DurationSlider v-model="f.minutes" :summary="timeSummary(f)" />
    </section>

    <section class="ws-sec">
      <div class="label ws-label">每周哪几天学</div>
      <WeekdayPicker v-model="f.days" />
    </section>

    <section class="ws-sec">
      <div class="label ws-label">各科现在大概几分</div>
      <div class="ws-skills">
        <LevelSlider v-for="k in SKILLS" :key="k.key" v-model="f.cur[k.key]" :label="k.zh" />
      </div>
      <p class="ws-note" style="margin-top: 8px">考过雅思就填真实成绩；没考过可以空着，点一下轨道就能估。</p>
      <p v-if="allUnsure" class="ws-tip"><Icon name="target" size="sm" /><span>没关系。第一天会先安排一套听力和一套阅读的诊断，做完我会按真实对错调整计划。</span></p>
    </section>
  </div>
</template>
