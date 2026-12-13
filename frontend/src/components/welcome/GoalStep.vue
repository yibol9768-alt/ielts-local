<script setup lang="ts">
// ① 你的目标：目标总分（滑动条）+ 单科要求（可选）+ 考试日期 / 还没定 → 准备周数。首次使用和「修改目标」共用（compact = 嵌在修改目标里，标题变小）。
import { computed, watch } from "vue";
import BandSlider from "../ui/BandSlider.vue";
import DateField from "../ui/DateField.vue";
import { SKILLS } from "@/lib/coach";
import { addDays, dayKey } from "@/lib/coach/dates";
import type { GoalForm } from "@/lib/firstrun";

const props = defineProps<{ form: GoalForm; compact?: boolean }>();
const f = props.form;
// 单科开关打开时四科默认等于总分；没打开时跟着总分走
watch(() => f.overall, (v, old) => { for (const k of SKILLS) if (!f.perSkill || f.target[k.key] === old) f.target[k.key] = v; });
function togglePer() { if (!f.perSkill) for (const k of SKILLS) f.target[k.key] = f.overall; f.perSkill = !f.perSkill; }
const tooSoon = computed(() => !f.undecided && f.examDate < addDays(dayKey(), 7));
</script>

<template>
  <div class="ws" :class="{ compact }">
    <header v-if="!compact" class="ws-head">
      <h1 class="serif">你的目标是多少分？</h1>
      <p>按学校或签证要求填。拿不准就先选 6.5，以后随时能改。</p>
    </header>
    <h3 v-else class="ws-h3">目标分数</h3>

    <section class="ws-sec">
      <BandSlider v-model="f.overall" />
    </section>

    <section class="ws-sec">
      <div class="ws-switch">
        <div class="grow"><b>单科也有要求</b><p class="ws-note">比如“单项不低于 6.5”，或写作要求更高</p></div>
        <button type="button" class="switch" :class="{ on: f.perSkill }" role="switch" :aria-checked="f.perSkill" aria-label="单科也有要求" @click="togglePer" />
      </div>
      <div v-if="f.perSkill" class="ws-skills">
        <BandSlider v-for="k in SKILLS" :key="k.key" v-model="f.target[k.key]" size="sm" :label="k.zh" />
      </div>
    </section>

    <section class="ws-sec">
      <div class="label ws-label">考试日期</div>
      <DateField v-model="f.examDate" v-model:undecided="f.undecided" v-model:weeks="f.weeks" />
      <p v-if="tooSoon" class="ws-warn">离考试不到一周，计划会只排模考和错题回顾。</p>
    </section>
  </div>
</template>
