<script setup lang="ts">
import { computed } from "vue";
import EmptyState from "@/components/ui/EmptyState.vue";
const props = defineProps<{ kind: "writing" | "speaking" | "vocab" | "stats" }>();
const meta = computed(() => ({
  writing: { t: "写作", icon: "pen", title: "写作练习在下一个版本加入", body: "小作文、大作文真题，计时写作、字数统计，并可接入 AI 按四项评分标准批改。" },
  speaking: { t: "口语", icon: "mic", title: "口语陪练在下一个版本加入", body: "AI 扮演考官，按真实考试节奏提问；录音在本机，转写后按四项标准给出建议。" },
  vocab: { t: "词表", icon: "words", title: "词表与听写在下一个版本加入", body: "听力填空高频词、按字母分组听写、错词复习，以及解析页里标注的生词。" },
  stats: { t: "统计", icon: "chart", title: "统计在下一个版本加入", body: "阅读、听力正确率走势，按 Part 和题型的薄弱点，练习日历与历次记录。" }
}[props.kind]));
</script>
<template>
  <div class="later">
    <div class="toolbar drag"><h1 class="serif">{{ meta.t }}</h1></div>
    <EmptyState :icon="meta.icon" :title="meta.title" :body="meta.body">
      <RouterLink to="/library" class="btn">回到题库</RouterLink>
    </EmptyState>
  </div>
</template>
<style>
.later { flex: 1; display: flex; flex-direction: column; }
.later .toolbar { padding-left: 28px; } .later .toolbar h1 { margin-left: 0; }
.later .empty { margin-top: 10vh; }
</style>
