<script setup lang="ts">
import { computed } from "vue";
import type { Group, Part } from "@/lib/types";
import { mediaUrl } from "@/lib/api";
import { cleanHtml } from "@/lib/html";
import { useCtx } from "./ctx";
import HtmlBlanks from "./HtmlBlanks.vue";
import OptionBank from "./OptionBank.vue";
import ChoiceList from "./ChoiceList.vue";
import MapGrid from "./MapGrid.vue";
import ZoomImage from "./ZoomImage.vue";

const props = defineProps<{ group: Group; part: Part }>();
const ctx = useCtx();
const g = computed(() => props.group);
const desc = computed(() => cleanHtml(g.value.typeDescription || g.value.description || ""));
const range = computed(() => String(g.value.qRange || "").replace(/-/g, "–").trim());
const img = computed(() => (g.value.type === "map" || g.value.type === "contain" ? null : mediaUrl(g.value.image || g.value.imageUrl)));
const projected = computed(() => ctx.isProjected(g.value));
// 没有 contentHtml 的填空/匹配：按题目逐行合成
const synthetic = computed<Group>(() => {
  if (g.value.contentHtml) return g.value;
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
  const html = g.value.questions.map((q) => `<div class="syn-row"><strong>${q.qNumber}</strong> ${esc(String(q.question || ""))} <input placeholder="${q.qNumber}"></div>`).join("");
  return { ...g.value, contentHtml: html };
});
const kind = computed(() => g.value.type === "matching" ? "matching" : g.value.type);
const subtitle = computed(() => (g.value.questionSubtype === "reading_heading" ? "" : g.value.title2 || g.value.title1 || ""));
</script>
<template>
  <section class="qgroup" :id="`g-${group.id}`">
    <h3 class="serif">{{ range || "Questions" }}</h3>
    <div v-if="desc" class="ins" v-html="desc" />
    <h4 v-if="subtitle" class="qg-sub">{{ subtitle }}</h4>
    <ZoomImage v-if="img" :src="img" class="qg-img" />
    <template v-if="kind === 'fill-in-the-blank'">
      <HtmlBlanks :group="synthetic" kind="blank" :part-id="part.id" />
    </template>
    <template v-else-if="kind === 'matching'">
      <OptionBank :group="group" :variant="group.questionSubtype === 'reading_heading' ? 'heading' : 'letters'" />
      <HtmlBlanks v-if="!projected" :group="synthetic" kind="slot" :part-id="part.id" />
    </template>
    <ChoiceList v-else-if="kind === 'single-choice'" :group="group" />
    <ChoiceList v-else-if="kind === 'multiple-choice'" :group="group" multi />
    <MapGrid v-else-if="kind === 'map' || kind === 'contain'" :group="group" />
    <div v-else class="unknown-type">这种题型（{{ group.type }}）暂不支持作答，题目内容：<div v-html="cleanHtml(group.contentHtml)" /></div>
  </section>
</template>
