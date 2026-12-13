<script setup lang="ts">
// 口语资料包的三步用法：复制 → 打开 ChatGPT App 粘贴发送 → 点语音按钮开练；结束时说的那句话可一键复制
import Icon from "@/components/ui/Icon.vue";
import { lastPack, writeClipboard } from "@/lib/speakpack";
import { toast } from "@/lib/overlay";
defineProps<{ compact?: boolean }>();
const END = "That's the end of the test. Please give me feedback.";
async function copyEnd() { toast((await writeClipboard(END)) ? "已复制结束语" : "没能写入剪贴板", "ok"); }
</script>

<template>
  <ol class="spk-steps" :class="{ 'spk-steps-compact': compact }">
    <li :class="{ 'spk-step-done': lastPack.ok }"><span class="spk-step-n"><Icon v-if="lastPack.ok" name="check" size="xs" /><template v-else>1</template></span><div><b>复制资料</b><p>选好内容，点「复制」</p></div></li>
    <li><span class="spk-step-n">2</span><div><b>打开 ChatGPT App</b><p>新建对话，粘贴并发送</p></div></li>
    <li><span class="spk-step-n">3</span><div><b>点语音按钮开练</b><p>考官会直接开始提问</p></div></li>
    <li class="spk-step-end"><span class="spk-step-n"><Icon name="flag" size="xs" /></span><div><b>结束时说</b><p><button class="spk-end-say" title="点击复制这句话" @click="copyEnd">“{{ END }}”</button></p></div></li>
  </ol>
</template>

<style>
.spk-steps { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)) minmax(0, 1.5fr); gap: 8px; }
.spk-steps > li { display: flex; gap: 10px; align-items: flex-start; padding: 12px 14px; border-radius: 14px; background: var(--c-surface-2); border: 1px solid var(--c-divider); min-width: 0; }
.spk-steps b { display: block; font-size: var(--fs-13); font-weight: 600; color: var(--c-text); }
.spk-steps p { font-size: var(--fs-12); color: var(--c-text-3); line-height: 1.5; margin-top: 2px; }
.spk-step-n { width: 22px; height: 22px; flex: none; border-radius: 50%; display: grid; place-items: center; font-size: 11px; font-weight: 700; background: var(--c-primary-soft); color: var(--c-primary-text); margin-top: 1px; }
.spk-step-done .spk-step-n { background: var(--c-correct-fill); color: #fff; }
.spk-step-end { background: var(--c-primary-soft) !important; border-color: transparent !important; }
.spk-step-end .spk-step-n { background: var(--c-primary-fill); color: var(--c-on-primary); }
.spk-end-say { border: 0; background: none; padding: 0; text-align: left; font-family: var(--font-read); font-size: 13.5px; color: var(--c-text); line-height: 1.5; cursor: pointer; }
.spk-end-say:hover { text-decoration: underline; text-underline-offset: 3px; }
.spk-steps-compact > li { padding: 9px 12px; }
.spk-steps-compact p { display: none; }
.spk-steps-compact .spk-step-end p { display: block; }
@media (max-width: 1180px) { .spk-steps { grid-template-columns: repeat(3, minmax(0, 1fr)); } .spk-step-end { grid-column: 1 / -1; } }
/* 手机竖屏：四步竖排 */
@media (max-width: 720px) { .spk-steps { grid-template-columns: minmax(0, 1fr); } .spk-steps > li { padding: 10px 12px; } }
</style>
