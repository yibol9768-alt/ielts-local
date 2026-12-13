<script setup lang="ts">
// 复制 / 下载后的反馈条：已复制多少词、下一步做什么；可展开“预览全文”（复制失败时自动展开，方便手动全选复制）
// 练完后从这里「贴回 ChatGPT 的反馈」：分数和反馈全文存进本机口语记录（SpkPasteBack）。
import { computed, ref, watch } from "vue";
import Icon from "@/components/ui/Icon.vue";
import SpkPasteBack from "./SpkPasteBack.vue";
import { lastPack } from "@/lib/speakpack";
import type { BackCtx, SpkRec } from "@/lib/speakback";
const emit = defineEmits<{ saved: [rec: SpkRec] }>();
const open = ref(false);
const back = ref(false);
const savedAt = ref(0);
const ctx = computed<BackCtx>(() => ({ title: lastPack.title || "口语练习", kind: lastPack.src?.kind, ...(lastPack.ctx || {}) }));
function onSaved(rec: SpkRec) { savedAt.value = lastPack.at; emit("saved", rec); }
watch(() => lastPack.at, () => { open.value = !lastPack.ok; });
const fmt = (n: number) => n.toLocaleString("en-US");
</script>

<template>
  <section v-if="lastPack.at" class="spk-copied" :class="{ 'spk-copied-bad': !lastPack.ok }" aria-live="polite">
    <div class="spk-copied-head">
      <span class="spk-copied-ic"><Icon :name="lastPack.ok ? 'check' : 'info'" size="sm" /></span>
      <div class="grow">
        <b v-if="!lastPack.ok">没能写入剪贴板，请在下面的全文里全选（{{ "Ctrl/⌘ + A" }}）后复制</b>
        <b v-else-if="lastPack.action === 'copy'">已复制，约 {{ fmt(lastPack.words) }} 词，去 ChatGPT 粘贴吧</b>
        <b v-else>已生成 .md 文件，约 {{ fmt(lastPack.words) }} 词。可以把文件直接发给 ChatGPT，或打开后复制全文</b>
        <p>{{ lastPack.title }} · 粘贴发送后点语音按钮开始，考官会先打招呼并提第一个问题</p>
      </div>
      <button class="btn ghost sm" :aria-expanded="open" @click="open = !open"><Icon :name="open ? 'chev-u' : 'eye'" size="sm" />{{ open ? "收起全文" : "预览全文" }}</button>
    </div>
    <div v-if="lastPack.ok" class="spk-back-row">
      <span class="grow muted">{{ savedAt === lastPack.at ? "这次的反馈已保存，可以在口语记录里查看" : "在 ChatGPT 练完后，把整段对话复制回来，由应用的 AI 打分，记进口语记录" }}</span>
      <button class="btn sm" :class="savedAt === lastPack.at ? 'soft' : 'primary'" @click="back = true"><Icon :name="savedAt === lastPack.at ? 'check' : 'history'" size="sm" />{{ savedAt === lastPack.at ? "再贴一次" : "练完了？贴回对话，AI 打分" }}</button>
    </div>
    <SpkPasteBack v-if="back" :ctx="ctx" @close="back = false" @saved="onSaved" />
    <textarea v-if="open" class="textarea spk-copied-pre" aria-label="资料全文（可全选复制）" lang="en" readonly rows="14" :value="lastPack.text" @focus="($event.target as HTMLTextAreaElement).select()" />
  </section>
</template>

<style>
.spk-copied { border-radius: 16px; background: var(--c-correct-soft); padding: 12px 14px 12px 16px; display: flex; flex-direction: column; gap: 10px; animation: spk-copied-in var(--dur) var(--ease); }
@keyframes spk-copied-in { from { opacity: 0; transform: translateY(-4px); } }
.spk-copied-bad { background: var(--c-warn-soft); }
.spk-copied-head { display: flex; align-items: center; gap: 12px; }
.spk-copied-head b { font-size: var(--fs-14); font-weight: 600; color: var(--c-text); }
.spk-copied-head p { font-size: var(--fs-12); color: var(--c-text-2); margin-top: 2px; }
.spk-copied-ic { width: 28px; height: 28px; border-radius: 50%; display: grid; place-items: center; flex: none; background: var(--c-correct-fill); color: #fff; }
.spk-copied-bad .spk-copied-ic { background: var(--c-warn); }
.spk-back-row { display: flex; align-items: center; gap: 10px; padding-top: 10px; border-top: 1px solid color-mix(in srgb, var(--c-correct-text) 18%, transparent); font-size: var(--fs-12); }
.spk-back-row .btn { flex: none; }
@media (max-width: 720px) { .spk-back-row { flex-wrap: wrap; } .spk-back-row .grow { flex: 1 0 100%; } .spk-back-row .btn { flex: 1; justify-content: center; } }
.spk-copied-pre { font-family: var(--font-mono); font-size: 12px; line-height: 1.55; background: var(--c-surface); }
</style>
