<script setup lang="ts">
// 选区浮层（做题页 / 解析页共用）：4 色高亮、下划线、波浪线、批注、清除；查词；「不会」（单词 → 单词本，整句 → 句库）。
// 都是一键生效、不弹窗；按钮处于“开”的状态时再点一次就是取消。
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import Icon from "@/components/ui/Icon.vue";
import { clampAnnoMenuPos, HL_COLORS, viewportBounds, type HlColor, type SelCtx, type SelFlags } from "./annoKit";

const props = withDefaults(defineProps<{ sel: SelCtx; on: SelFlags; sentAvail: boolean; sentHint?: string; tools?: boolean }>(), { tools: true, sentHint: "" });
const emit = defineEmits<{ hl: [c: HlColor]; ul: []; wavy: []; note: []; clear: []; lookup: []; word: []; sentence: []; close: [] }>();
const n = () => props.sel.sents.length;
const root = ref<HTMLElement | null>(null);
const pos = ref({ left: 8, top: 8, below: false });

function reposition() {
  const vp = viewportBounds();
  const rect = root.value?.getBoundingClientRect();
  const width = rect && rect.width > 0 ? rect.width : Math.min(300, Math.max(160, vp.width - 16));
  const height = rect && rect.height > 0 ? rect.height : 84;
  pos.value = clampAnnoMenuPos(
    { x: props.sel.x, y: props.sel.y, top: props.sel.top, bottom: props.sel.bottom, below: props.sel.below },
    { width, height },
    vp,
    8,
    8
  );
}
reposition();

let ro: ResizeObserver | null = null;
onMounted(() => {
  reposition();
  nextTick(reposition);
  window.addEventListener("resize", reposition);
  window.addEventListener("orientationchange", reposition);
  window.visualViewport?.addEventListener("resize", reposition);
  window.visualViewport?.addEventListener("scroll", reposition);
  if (typeof ResizeObserver !== "undefined" && root.value) {
    ro = new ResizeObserver(reposition);
    ro.observe(root.value);
  }
});
onBeforeUnmount(() => {
  ro?.disconnect();
  ro = null;
  window.removeEventListener("resize", reposition);
  window.removeEventListener("orientationchange", reposition);
  window.visualViewport?.removeEventListener("resize", reposition);
  window.visualViewport?.removeEventListener("scroll", reposition);
});
watch(
  () => [props.sel.x, props.sel.y, props.sel.top, props.sel.bottom, props.sel.below, props.on.any, props.sentAvail, props.tools, props.sel.word, props.sel.phrase, props.sel.sents.length],
  () => {
    reposition();
    nextTick(reposition);
  }
);
</script>

<template>
  <div ref="root" class="pop anno-menu" :class="{ below: pos.below }" role="toolbar" aria-label="选中文字的操作" :style="{ left: pos.left + 'px', top: pos.top + 'px' }"
    @mousedown.prevent @keydown.esc.stop="emit('close')">
    <div v-if="tools && sel.info" class="am-row">
      <button v-for="c in HL_COLORS" :key="c.key" type="button" class="am-dot" :class="[`c-${c.key}`, { on: on.hl === c.key }]" :aria-pressed="on.hl === c.key"
        :aria-label="on.hl === c.key ? `取消${c.label}色高亮` : `${c.label}色高亮`" :title="on.hl === c.key ? `取消${c.label}色高亮` : `${c.label}色高亮`" @click="emit('hl', c.key)" />
      <span class="am-sep" />
      <button type="button" class="am-tool" :class="{ on: on.ul }" :aria-pressed="on.ul" :aria-label="on.ul ? '取消下划线' : '下划线'" :title="on.ul ? '取消下划线' : '下划线'" @click="emit('ul')"><span class="am-glyph ul">U</span></button>
      <button type="button" class="am-tool" :class="{ on: on.wavy }" :aria-pressed="on.wavy" :aria-label="on.wavy ? '取消波浪线' : '波浪线'" :title="on.wavy ? '取消波浪线' : '波浪线'" @click="emit('wavy')"><span class="am-glyph wv">U</span></button>
      <button type="button" class="am-tool" :class="{ on: !!on.note }" :aria-label="on.note ? '查看批注' : '加批注'" :title="on.note ? '查看批注' : '加批注'" @click="emit('note')"><Icon name="note" size="sm" /></button>
      <button v-if="on.any" type="button" class="am-tool" aria-label="清除这里的标注" title="清除这里的标注" @click="emit('clear')"><Icon name="x" size="sm" /></button>
    </div>
    <div class="am-row">
      <button v-if="sel.word" type="button" class="am-btn" @click="emit('lookup')"><Icon name="search" size="sm" />查词</button>
      <button v-if="sel.phrase" type="button" class="am-btn uk-btn" :class="{ on: !!on.wordUk, lead: !sel.sentFocus }" :aria-pressed="!!on.wordUk"
        :aria-label="on.wordUk ? '取消不会标记' : '标记为不会并加入单词本'" :title="on.wordUk ? '取消“不会”，移出单词本' : '标记为不会，并加入单词本'" @click="emit('word')">
        <Icon name="words" size="sm" />{{ on.wordUk ? "取消不会" : "不会" }}</button>
      <button v-if="n()" type="button" class="am-btn uks-btn" :class="{ on: on.sentUk, lead: sel.sentFocus || !sel.phrase, off: !sentAvail }" :aria-pressed="on.sentUk"
        :aria-label="on.sentUk ? '取消难句并移出句库' : '整句标为不会并加入句库'" :title="!sentAvail ? (sentHint || '句库暂不可用') : on.sentUk ? '取消难句，移出句库' : '整句标为不会，加入句库'" @click="emit('sentence')">
        <Icon name="text" size="sm" />{{ on.sentUk ? (n() > 1 ? `取消这 ${n()} 句` : "取消难句") : n() > 1 ? `这 ${n()} 句不会` : "整句不会" }}</button>
    </div>
    <p v-if="n() && !sentAvail" class="am-hint">{{ sentHint || "句库暂不可用" }}</p>
  </div>
</template>
