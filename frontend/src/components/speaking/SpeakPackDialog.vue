<script setup lang="ts">
// 「复制给 AI 陪练 / 下载资料」：选练习模式、反馈语言、目标分 → 复制或下载 .md，粘贴到 ChatGPT 等 App 用语音模式练
import { computed, onMounted, reactive } from "vue";
import Modal from "../ui/Modal.vue";
import Icon from "../ui/Icon.vue";
import { buildMarkdown, buildPrompt, packFileName, packWords, randomMockSrc, type PackOpts, type PackSrc } from "@/lib/speakpack";
import { coach, cs } from "@/lib/coach";
import { toast } from "@/lib/overlay";

const props = defineProps<{ src: PackSrc; reroll?: boolean }>();
const emit = defineEmits<{ close: [] }>();
const PREF = "trainer.speakpack.v1";
const saved = (() => { try { return JSON.parse(localStorage.getItem(PREF) || "{}"); } catch { return {}; } })();
const o = reactive<PackOpts>({ mode: saved.mode || "exam", lang: saved.lang || "zh", target: 7 });
const s = reactive({ src: props.src, copied: false, preview: false, targetFromPlan: false });
onMounted(async () => {
  const p = cs.profile || await coach.getProfile().catch(() => null);
  const t = p?.targetBand?.speaking ?? p?.targetBand?.overall;
  if (t) { o.target = Number(t); s.targetFromPlan = true; } else if (saved.target) o.target = saved.target;
});
const persist = () => { try { localStorage.setItem(PREF, JSON.stringify({ mode: o.mode, lang: o.lang, target: o.target })); } catch { /* */ } };
const prompt = computed(() => buildPrompt(s.src, o));
const wc = computed(() => packWords(prompt.value));
const counts = computed(() => ({ p1: s.src.part1.reduce((a, t) => a + t.questions.length, 0), p2: s.src.part2 ? 1 : 0, p3: s.src.part3.length }));
async function copy() {
  persist();
  const text = prompt.value;
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch {
    const ta = document.createElement("textarea"); ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0"; document.body.appendChild(ta); ta.select();
    try { ok = document.execCommand("copy"); } catch { ok = false; } ta.remove();
  }
  if (ok) { s.copied = true; toast("已复制。打开 ChatGPT 等 App 粘贴发送，再点语音按钮", "ok", { ms: 4000 }); }
  else { s.preview = true; toast("没能写入剪贴板，请在下方预览里全选复制", "error"); }
}
function download() {
  persist();
  const blob = new Blob([buildMarkdown(s.src, o)], { type: "text/markdown;charset=utf-8" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = packFileName(s.src); document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast("资料已生成，选好保存位置即可；也可以把文件直接拖给 AI App", "ok", { ms: 4000 });
}
function doReroll() { const x = randomMockSrc(); if (x) { s.src = x; s.copied = false; } }
const BANDS = [5.5, 6, 6.5, 7, 7.5, 8];
</script>

<template>
  <Modal title="AI 陪练资料包" closable :subtitle="`${s.src.titleZh || s.src.title}：整理成一份提示词，交给 ChatGPT 等 App 用语音模式陪你练。`" :width="660" @close="emit('close')">
    <div class="sp">
      <div class="sp-steps">
        <div class="sp-step" :class="{ done: s.copied }"><span class="sp-n"><Icon v-if="s.copied" name="check" size="xs" /><template v-else>1</template></span><Icon name="list" /><b>复制资料</b><p>点下面的「复制给 AI 陪练」</p></div>
        <i class="sp-arrow"><Icon name="chev-r" size="sm" /></i>
        <div class="sp-step"><span class="sp-n">2</span><Icon name="chat" /><b>打开 AI App</b><p>ChatGPT 等支持语音的 App，粘贴并发送</p></div>
        <i class="sp-arrow"><Icon name="chev-r" size="sm" /></i>
        <div class="sp-step"><span class="sp-n">3</span><Icon name="mic" /><b>点语音按钮开练</b><p>结束时说：<em>“That's the end of the test. Please give me feedback.”</em></p></div>
      </div>

      <div class="sp-opts">
        <div class="sp-opt"><span>练习模式</span><div class="seg sm"><button :class="{ on: o.mode === 'exam' }" @click="o.mode = 'exam'">考试模拟</button><button :class="{ on: o.mode === 'coach' }" @click="o.mode = 'coach'">教练模式</button></div><em>{{ o.mode === "exam" ? "全程不打断，结束后统一反馈" : "每答完一题给一句建议再继续" }}</em></div>
        <div class="sp-opt"><span>反馈语言</span><div class="seg sm"><button :class="{ on: o.lang === 'zh' }" @click="o.lang = 'zh'">中文</button><button :class="{ on: o.lang === 'en' }" @click="o.lang = 'en'">英文</button></div><em>考官全程用英文提问，开启语音后直接问第一题；结束后用所选语言反馈</em></div>
        <div class="sp-opt"><span>目标分</span><div class="seg sm"><button v-for="b in BANDS" :key="b" :class="{ on: o.target === b }" @click="o.target = b; s.targetFromPlan = false">{{ b.toFixed(1) }}</button></div><em>{{ s.targetFromPlan ? "取自学习计划" : "改写示范按这个分数段" }}</em></div>
      </div>

      <div class="sp-sum">
        <span v-if="counts.p1"><b>Part 1</b> {{ s.src.part1.length > 1 ? `${s.src.part1.length} 个话题 · ` : "" }}{{ counts.p1 }} 题</span>
        <span v-if="counts.p2"><b>Part 2</b> 题卡 1 张</span>
        <span v-if="counts.p3"><b>Part 3</b> {{ counts.p3 }} 题</span>
        <span class="grow" />
        <span class="muted num">约 {{ wc }} 词{{ wc > 5500 ? " · 已精简示范" : "" }}</span>
        <button v-if="props.reroll" class="btn ghost sm" @click="doReroll"><Icon name="refresh" size="sm" />换一套</button>
        <button class="btn ghost sm" @click="s.preview = !s.preview"><Icon :name="s.preview ? 'chev-u' : 'eye'" size="sm" />{{ s.preview ? "收起预览" : "预览内容" }}</button>
      </div>
      <textarea v-if="s.preview" class="textarea sp-pre" readonly rows="12" :value="prompt" @focus="($event.target as HTMLTextAreaElement).select()" />
      <p class="sp-note">资料里的示范回答和好用表达只给 AI 做点评参考，已要求它不要读出来。软件不会把内容发给任何服务，复制和下载都在本机完成。</p>
    </div>
    <template #footer>
      <button class="btn" @click="download"><Icon name="download" size="sm" />下载资料（.md）</button>
      <button class="btn primary" @click="copy"><Icon :name="s.copied ? 'check' : 'chat'" size="sm" />{{ s.copied ? "已复制，再复制一次" : "复制给 AI 陪练" }}</button>
    </template>
  </Modal>
</template>

<style>
.sp { display: flex; flex-direction: column; gap: 16px; padding-bottom: 4px; }
.sp-steps { display: flex; align-items: stretch; gap: 6px; }
.sp-step { flex: 1; position: relative; background: var(--c-bg); border-radius: 14px; padding: 14px 12px 12px; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.sp-step > .ic { width: 22px; height: 22px; color: var(--c-primary); margin-bottom: 2px; }
.sp-step b { font-size: var(--fs-13); font-weight: 600; }
.sp-step p { font-size: var(--fs-12); color: var(--c-text-3); line-height: 1.5; }
.sp-step em { font-style: normal; color: var(--c-text-2); font-family: var(--font-read); }
.sp-n { position: absolute; top: 10px; right: 10px; width: 20px; height: 20px; border-radius: 50%; background: var(--c-surface-3); font-size: 11px; font-weight: 700; display: grid; place-items: center; color: var(--c-text-2); }
.sp-step.done .sp-n { background: var(--c-correct); color: #fff; }
.sp-arrow { display: grid; place-items: center; color: var(--c-text-4); font-style: normal; }
.sp-opts { display: flex; flex-direction: column; gap: 10px; }
.sp-opt { display: grid; grid-template-columns: 72px auto 1fr; gap: 12px; align-items: center; font-size: var(--fs-13); }
.sp-opt > span { color: var(--c-text-2); }
.sp-opt em { font-style: normal; font-size: var(--fs-12); color: var(--c-text-3); }
.sp-sum { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; font-size: var(--fs-12); color: var(--c-text-2); border-top: 1px solid var(--c-divider); padding-top: 12px; }
.sp-sum b { font-weight: 600; color: var(--c-text); }
.sp-pre { font-family: var(--font-mono); font-size: 12px; line-height: 1.55; resize: vertical; user-select: text; }
.sp-note { font-size: var(--fs-11); color: var(--c-text-3); line-height: 1.6; }
/* 资料包弹窗打开时，复制/下载的提示移到窗口顶部，不挡住弹窗底部的按钮 */
body:has(.modal .sp) .toasts { top: 24px; bottom: auto; }
@media (max-width: 1100px) { .sp-opt { grid-template-columns: 72px 1fr; } .sp-opt em { grid-column: 2; } .sp-arrow { display: none; } }
</style>
