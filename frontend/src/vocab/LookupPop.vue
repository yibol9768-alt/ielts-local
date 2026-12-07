<script setup lang="ts">
// 划词查词弹层（做题页、解析页）：同款详情卡，一键加入生词本
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import Icon from "@/components/ui/Icon.vue";
import WordCard from "./WordCard.vue";
import { loadVocab, lookupWord, toggleStar, isStarred, vs } from "@/lib/vocab/store";
import { toast } from "@/lib/overlay";

const props = defineProps<{ word: string; x: number; y: number; source?: { title?: string; unitId?: string; text?: string } }>();
const emit = defineEmits<{ close: [] }>();
const ready = ref(false);
onMounted(async () => { await loadVocab().catch(() => null); ready.value = true; document.addEventListener("mousedown", out, true); window.addEventListener("keydown", esc, true); });
onBeforeUnmount(() => { document.removeEventListener("mousedown", out, true); window.removeEventListener("keydown", esc, true); });
function out(e: MouseEvent) { if (!(e.target as HTMLElement).closest(".lookup-pop, .modal-scrim")) emit("close"); }
function esc(e: KeyboardEvent) { if (e.key === "Escape") { e.stopPropagation(); emit("close"); } }
const entry = computed(() => (ready.value ? lookupWord(props.word) : null));
const pos = computed(() => {
  const w = 440, h = Math.min(560, innerHeight - 40);
  let left = Math.min(Math.max(16, props.x - w / 2), innerWidth - w - 16);
  let top = props.y + 16; if (top + h > innerHeight - 16) top = Math.max(16, props.y - h - 16);
  return { left: left + "px", top: top + "px", width: w + "px", maxHeight: h + "px" };
});
function starRaw() { const on = toggleStar(props.word, null, props.source); toast(on ? `已加入生词本：${props.word}` : "已移出生词本", "ok"); }
</script>
<template>
  <Teleport to="body">
    <div class="pop lookup-pop" :style="pos">
      <button class="btn ghost sm icon lp-x" aria-label="关闭" @click="emit('close')"><Icon name="x" size="sm" /></button>
      <div v-if="!ready" class="lp-pad"><div class="skel" style="height: 32px; width: 50%" /><div class="skel" style="height: 14px; width: 80%; margin-top: 12px" /></div>
      <div v-else-if="entry" class="lp-pad"><WordCard :entry="entry" compact :source="source" /></div>
      <div v-else class="lp-pad lp-miss">
        <h3 class="serif">{{ word }}</h3>
        <p class="muted-2">{{ vs.books.length ? "已安装的词书里没有这个词。" : "还没有安装词书，装上后可以离线查词。" }}</p>
        <div class="row gap-2"><button class="btn sm" @click="starRaw"><Icon name="plus" size="sm" />{{ isStarred(null, word) ? "已在生词本" : "仍然加入生词本" }}</button>
          <RouterLink v-if="!vs.books.length" to="/downloads?cat=词表" class="btn ghost sm">去下载词书</RouterLink></div>
      </div>
    </div>
  </Teleport>
</template>
<style>
.lookup-pop { overflow: auto; z-index: 120; }
.lp-pad { padding: 18px 20px 16px; }
.lp-x { position: absolute; right: 8px; top: 8px; z-index: 2; }
.lookup-pop .wc-word { padding-right: 30px; }
.lookup-pop .wc-side { margin-top: 30px; }
.lp-miss h3 { font-size: 26px; font-weight: 500; margin-bottom: 6px; }
.lp-miss p { margin-bottom: 14px; }
</style>
