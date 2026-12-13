<script setup lang="ts">
// 口语话题详情：首屏聚焦应用内考官计时录音开练与本话题全部题目（考官朗读、中文、示范回答）；
// 外部 ChatGPT 语音练习资料包收纳为次级折叠区。
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import MiniAudio from "@/components/MiniAudio.vue";
import SampleAnswer from "@/components/speaking/SampleAnswer.vue";
import SpkSteps from "@/components/speaking/SpkSteps.vue";
import SpkPackOpts from "@/components/speaking/SpkPackOpts.vue";
import SpkCopied from "@/components/speaking/SpkCopied.vue";
import SpkPasteBack from "@/components/speaking/SpkPasteBack.vue";
import SpkGptHistory from "@/components/speaking/SpkGptHistory.vue";
import { appRecords, chatGptRecs } from "@/lib/speakback";
import { loadSpeakingRecords, type SpeakingRecord } from "@/lib/speakingRecords";
import { cloudSync } from "@/lib/cloudSync";
import { draftSessionState } from "@/lib/drafts";
import { isSpeakingOwnershipError, speakingSession } from "@/lib/speakingSession";
import SpkAnswerHistory from "@/components/speaking/SpkAnswerHistory.vue";
import { buildPrompt, copyPack, downloadPack, fromTopic, lastPack, packOpts, packWords } from "@/lib/speakpack";
import { fmtBand } from "@/lib/band";
import { dateTime } from "@/lib/format";
import { toast } from "@/lib/overlay";
import { cueLines, loadSpeaking, spk, tagZh, topicProgress, topicQs } from "@/lib/speaking";
import { reveal } from "@/lib/scroll";

const route = useRoute(); const router = useRouter();
const id = String(route.params.id);
const s = reactive({ open: "" as string, zh: false, titleOpen: false, copied: false, back: false, hist: [] as SpeakingRecord[], histLoading: false, histErr: "", histCanRetry: false });
let histSeq = 0;
let unmounted = false;
async function loadHist() {
  const mySeq = ++histSeq;
  const myEpoch = speakingSession.epoch;
  if (draftSessionState.stale) {
    s.hist = [];
    s.histLoading = false;
    s.histErr = "当前账号已在其他标签页退出或切换，请刷新页面后查看。";
    s.histCanRetry = false;
    return;
  }
  s.histLoading = true;
  s.histErr = "";
  s.histCanRetry = false;
  try {
    const res = await loadSpeakingRecords();
    if (unmounted || mySeq !== histSeq || myEpoch !== speakingSession.epoch || draftSessionState.stale) return;
    s.hist = Array.isArray(res?.history) ? res.history : [];
    s.histErr = "";
    s.histCanRetry = false;
  } catch (e: any) {
    if (unmounted || mySeq !== histSeq || myEpoch !== speakingSession.epoch) return;
    if (draftSessionState.stale) {
      s.hist = [];
      s.histErr = "当前账号已在其他标签页退出或切换，请刷新页面后查看。";
      s.histCanRetry = false;
      return;
    }
    s.histErr = isSpeakingOwnershipError(e)
      ? "当前账号状态正在切换或已变更，请稍后重试。"
      : (e?.message || "暂时无法读取口语练习记录，请重试。");
    s.histCanRetry = true;
  } finally {
    if (!unmounted && mySeq === histSeq && myEpoch === speakingSession.epoch) s.histLoading = false;
  }
}
watch(
  () => [speakingSession.epoch, draftSessionState.stale] as const,
  () => {
    histSeq++;
    s.hist = [];
    s.back = false;
    s.histErr = "";
    s.histCanRetry = false;
    lastPack.at = 0;
    if (unmounted) return;
    if (draftSessionState.stale) {
      s.histErr = "当前账号已在其他标签页退出或切换，请刷新页面后查看。";
      return;
    }
    void loadSpeaking(true);
    void loadHist();
  },
  { flush: "sync" }
);
watch(
  () => cloudSync.dataVersion,
  () => {
    if (unmounted || draftSessionState.stale) return;
    void loadSpeaking(true);
    void loadHist();
  }
);
onBeforeUnmount(() => { unmounted = true; histSeq++; });
const gptHist = computed(() => chatGptRecs(s.hist, { topicId: id }));
const gptHistSummary = computed(() => {
  if (!gptHist.value.length) return "在 ChatGPT 练完后，把整段对话复制回来，由应用的 AI 打分";
  const latestBand = gptHist.value[0].band;
  return latestBand != null
    ? `${gptHist.value.length} 次 · 最近总分 ${fmtBand(latestBand)}`
    : `${gptHist.value.length} 次 · 已保存反馈`;
});
const appHist = computed(() => appRecords(s.hist).filter((record) => record.topicId === id));
// ?focus=history：今天 / 计划里做完的口语任务没有本次记录时跳到这里，滚到练习记录
const histEl = ref<HTMLElement | null>(null);
onMounted(async () => {
  await Promise.all([loadSpeaking().catch(() => null), loadHist().catch(() => null)]);
  if (route.query.focus === "history") { await nextTick(); reveal(histEl.value, { block: "start", margin: 12 }); }
});
const t = computed(() => spk.topics.find((x) => x.id === id));
const qs = computed(() => (t.value ? topicQs(t.value) : []));
const prog = computed(() => (t.value ? topicProgress(t.value) : { done: 0, total: 0 }));
const src = computed(() => (t.value ? fromTopic(t.value) : null));
const wc = computed(() => (src.value ? packWords(buildPrompt(src.value, packOpts)) : 0));
function go(start = 0, sim = true) {
  router.push({
    path: "/speaking/practice",
    query: {
      topic: id,
      start: String(start),
      ...(sim ? { mode: "sim" } : {}),
      ...(route.query.from ? { from: String(route.query.from) } : {})
    }
  });
}
// 「继续练习」从第一道还没练的题开始；全练过或全没练时从第 1 题开始
const resumeAt = computed(() => { const i = qs.value.findIndex((q) => !spk.practiced[q.key]); return prog.value.done && i > 0 ? i : 0; });
function toggle(k: string) { s.open = s.open === k ? "" : k; }
async function copy() {
  if (!src.value) return;
  const ok = await copyPack(src.value, ctx.value); s.copied = ok;
  toast(ok ? "已复制，去 ChatGPT 粘贴吧" : "没能写入剪贴板，请在预览全文里手动复制", ok ? "ok" : "error", { ms: 3500 });
}
// 贴回反馈时：这个话题的全部题记为练过，记录归到这个话题
const ctx = computed(() => ({ keys: qs.value.map((q) => q.key), topicId: id }));
const backCtx = computed(() => ({ title: src.value?.titleZh || src.value?.title || t.value?.title || "口语话题", kind: src.value?.kind, ...ctx.value }));
function download() { if (src.value) { downloadPack(src.value, ctx.value); toast("资料已生成为 .md 文件", "ok"); } }
const backTo = computed(() => {
  const from = String(route.query.from ?? "");
  if (["today", "plan", "stats", "library"].includes(from)) return { path: `/${from}` };
  if (from === "diagnosis") return { path: "/stats" };
  return { path: "/speaking", query: { tab: t.value?.part === 2 ? "p2" : "p1" } };
});
const backLabel = computed(() => {
  const from = String(route.query.from ?? "");
  return from === "today" ? "返回今天" : from === "plan" ? "返回计划" : "返回口语";
});
const copiedNow = computed(() => s.copied && lastPack.ok && lastPack.action === "copy");
</script>

<template>
  <div class="spk spk-topic">
    <div class="toolbar drag">
      <button type="button" class="btn ghost sm icon" :title="backLabel" :aria-label="backLabel" @click="router.push(backTo)"><Icon name="chev-l" /></button>
      <h1 class="serif ellipsis" lang="en" :title="t?.title || '口语话题'">
        <button v-if="t?.title" type="button" class="spk-title-btn ellipsis" :title="t.title" :aria-expanded="s.titleOpen" aria-controls="spk-topic-full-title" :aria-label="`查看完整题目：${t.title}`" @click="s.titleOpen = !s.titleOpen">{{ t.title }}</button>
        <template v-else>口语话题</template>
      </h1>
      <button v-if="qs.some((q) => q.textZh) || t?.cueCard?.promptZh" type="button" class="btn ghost sm" :class="{ 'spk-on': s.zh }" :aria-pressed="s.zh" @click="s.zh = !s.zh"><Icon name="translate" size="sm" />{{ s.zh ? "隐藏中文" : "显示中文" }}</button>
    </div>
    <div v-if="s.titleOpen && t?.title" id="spk-topic-full-title" class="spk-title-sheet" role="region" aria-label="完整题目" @keydown.esc="s.titleOpen = false">
      <div class="spk-title-sheet-body">
        <p class="serif selectable" lang="en">{{ t.title }}</p>
        <p v-if="t.titleZh" class="muted-2">{{ t.titleZh }}</p>
      </div>
      <button type="button" class="btn ghost sm" @click="s.titleOpen = false">收起</button>
    </div>
    <div class="spk-scroll">
      <div v-if="!spk.loaded" class="spk-topic-inner"><div class="skel" style="height: 120px; border-radius: 18px" /></div>
      <EmptyState v-else-if="!t" icon="info" title="找不到这个话题" body="对应的口语题包可能已停用或删除。"><RouterLink to="/speaking" class="btn primary">返回口语</RouterLink></EmptyState>
      <div v-else class="spk-topic-inner">
        <header class="spk-topic-hero">
          <div class="spk-topic-tags">
            <span class="spk-tag" :class="t.part === 2 ? 'spk-tag-primary' : ''">{{ t.part === 2 ? "Part 2 & 3" : "Part 1" }}</span>
            <span v-for="g in t.tags" :key="g" class="spk-row-tag">{{ tagZh(g) }}</span>
            <span v-if="prog.done" class="spk-done-t num"><Icon name="check" size="xs" />已练 {{ prog.done }}/{{ prog.total }}</span>
          </div>
          <h2 class="serif" lang="en">{{ t.title }}</h2>
          <p class="muted-2">{{ t.titleZh }} · {{ t.part === 2 ? `题卡 + ${(t.part3 || []).length} 道讨论题` : `${prog.total} 题` }}</p>
        </header>

        <!-- 主操作：应用内录音开练（支持考官计时模式） -->
        <section class="spk-panel spk-topic-primary" data-spk-primary-cta>
          <div class="spk-topic-primary-copy">
            <b>应用内录音开练</b>
            <p class="muted">考官朗读提问 · {{ t.part === 2 ? "Part 2 1 分钟准备 + 2 分钟计时" : "支持考官计时模式" }} · 转写与四维 AI 评分</p>
          </div>
          <div class="spk-topic-primary-acts">
            <button type="button" class="btn primary lg spk-topic-start" @click="go(resumeAt, true)">
              <Icon name="mic" size="sm" />{{ prog.done && prog.done < prog.total ? `继续应用内录音开练（第 ${resumeAt + 1} 题 · 考官计时）` : "立即应用内录音开练（支持考官计时模式）" }}
            </button>
            <button type="button" class="btn" @click="go(resumeAt, false)">自由练习</button>
            <button v-if="prog.done && resumeAt > 0" type="button" class="btn ghost" @click="go(0, true)">从第 1 题重练</button>
          </div>
        </section>

        <!-- Part 2 题卡 -->
        <section v-if="t.cueCard" class="spk-panel spk-cue-card">
          <div class="spk-cue-top"><div class="label grow">Part 2 题卡 · 准备 1 分钟，作答 1–2 分钟</div><MiniAudio :src="t.cueCard.audio" :text="t.cueCard.prompt" label="考官朗读" compact /></div>
          <h3 class="serif selectable" lang="en">{{ t.cueCard.prompt }}</h3>
          <p v-if="s.zh && t.cueCard.promptZh" class="spk-q-zh selectable" lang="zh-CN">{{ t.cueCard.promptZh }}</p>
          <p class="spk-topic-cue-say selectable" lang="en">{{ cueLines(t.cueCard).say }}</p>
          <ul class="selectable" lang="en"><li v-for="(b, i) in cueLines(t.cueCard).items" :key="`${i}-${b}`">{{ b }}<span v-if="s.zh && cueLines(t.cueCard).zh[i]" class="spk-topic-cue-zh" lang="zh-CN">{{ cueLines(t.cueCard).zh[i] }}</span></li></ul>
          <p v-if="t.cueCard.followUp" class="spk-cue-fu selectable">追问：<span lang="en">{{ t.cueCard.followUp }}</span></p>
          <div class="spk-cue-act">
            <button v-if="t.cueCard.sample" type="button" class="btn sm" :aria-expanded="s.open === 'cue'" aria-controls="spk-topic-cue-sample" @click="toggle('cue')"><Icon name="book" size="sm" />{{ s.open === "cue" ? "收起示范" : "示范回答" }}</button>
            <span v-if="spk.practiced[`${t.id}:cue`]" class="spk-done-t"><Icon name="check" size="xs" />已练 · {{ dateTime(spk.practiced[`${t.id}:cue`].at) }}</span>
          </div>
          <Transition name="fade"><div v-if="s.open === 'cue' && t.cueCard.sample" id="spk-topic-cue-sample" class="spk-q-sample"><SampleAnswer :sample="t.cueCard.sample" :source="`口语 · ${t.titleZh || t.title}`" /></div></Transition>
        </section>

        <div v-if="t.part === 2 && t.part3?.length" class="label spk-sec-label">Part 3 · 深入讨论</div>
        <section class="spk-q-list">
          <div v-for="(q, i) in qs.filter((x) => !x.cue)" :key="q.key" class="spk-panel spk-q-row" :class="{ 'spk-q-open': s.open === q.key }">
            <div class="spk-q-main">
              <span class="spk-q-n num" :class="{ 'spk-q-n-done': spk.practiced[q.key] }" :title="spk.practiced[q.key] ? '已练' : ''"><Icon v-if="spk.practiced[q.key]" name="check" size="xs" /><template v-else>{{ i + 1 }}</template></span>
              <div class="grow">
                <p class="spk-q-t serif selectable" lang="en">{{ q.text }}</p>
                <p v-if="s.zh && q.textZh" class="spk-q-zh selectable" lang="zh-CN">{{ q.textZh }}</p>
              </div>
              <div class="spk-q-acts">
                <MiniAudio :src="q.audio" :text="q.text" compact />
                <button v-if="q.sample" type="button" class="btn ghost sm" :aria-expanded="s.open === q.key" :aria-controls="`spk-topic-sample-${i}`" :aria-label="`第 ${i + 1} 题示范回答`" @click="toggle(q.key)"><Icon :name="s.open === q.key ? 'chev-u' : 'book'" size="sm" />示范</button>
              </div>
            </div>
            <Transition name="fade"><div v-if="s.open === q.key && q.sample" :id="`spk-topic-sample-${i}`" class="spk-q-sample"><SampleAnswer :sample="q.sample" :source="`口语 · ${t.titleZh || t.title}`" /></div></Transition>
          </div>
        </section>

        <!-- 应用内练习记录 -->
        <section v-if="appHist.length || s.histErr" class="spk-panel spk-gpt-hist">
          <h3 class="serif">应用内练习记录</h3>
          <p v-if="s.histErr" class="err-t" role="alert">{{ s.histErr }}<button v-if="s.histCanRetry" type="button" class="btn sm" style="margin-left: 8px" @click="loadSpeaking(true); loadHist()">重试</button></p>
          <SpkAnswerHistory v-if="appHist.length" :records="appHist" :limit="5" />
        </section>

        <!-- 次级折叠：复制给外部 ChatGPT 语音练 -->
        <details class="spk-panel spk-topic-ext" data-spk-external-chatgpt>
          <summary class="spk-topic-ext-sum">
            <Icon name="chat" size="sm" />
            <b>复制给外部 ChatGPT 语音练</b>
            <span class="muted">可选 · 导出考官规则、本{{ t.part === 2 ? "题卡与 Part 3" : "话题全部题目" }}（约 {{ wc.toLocaleString("en-US") }} 词）</span>
            <Icon name="chev-d" size="sm" class="spk-topic-ext-chev" />
          </summary>
          <div class="spk-topic-pack">
            <div class="spk-topic-pack-head">
              <div class="grow"><p class="muted">包含考官规则、本{{ t.part === 2 ? "题卡和 Part 3" : "话题全部题目" }}、示范要点和打分格式 · 约 {{ wc.toLocaleString("en-US") }} 词</p></div>
              <button type="button" class="btn" @click="download"><Icon name="download" size="sm" />下载 .md</button>
              <button type="button" class="btn" :class="copiedNow ? 'soft' : 'primary'" @click="copy"><Icon :name="copiedNow ? 'check' : 'chat'" size="sm" />{{ copiedNow ? "已复制" : "复制资料" }}</button>
            </div>
            <SpkSteps compact />
            <SpkPackOpts />
          </div>
        </details>
        <SpkCopied @saved="loadHist" />

        <!-- 这个话题的 ChatGPT 反馈记录（贴回的分数和全文） -->
        <section ref="histEl" class="spk-panel spk-gpt-hist">
          <div class="spk-gpt-hist-head">
            <div class="grow"><b>ChatGPT 练习记录</b><p class="muted">{{ gptHistSummary }}</p></div>
            <button type="button" class="btn sm" @click="s.back = true"><Icon name="history" size="sm" />贴回打分</button>
          </div>
          <SpkGptHistory v-if="gptHist.length" :recs="gptHist" :max="3" :show-title="false" />
        </section>
        <SpkPasteBack v-if="s.back" :ctx="backCtx" @close="s.back = false" @saved="loadHist" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.spk-topic .toolbar { padding-left: 16px; gap: 8px; flex-wrap: nowrap; }
.spk-topic .toolbar h1 { flex: 1 1 0; font-size: var(--fs-15); margin-left: 2px; min-width: 0; }
.spk-topic .toolbar .btn { flex: none; }
.spk-topic .toolbar .btn.spk-on { color: var(--c-primary-text); }
.spk-title-btn { display: block; width: 100%; max-width: 100%; border: 0; background: transparent; padding: 4px 2px; font: inherit; color: inherit; text-align: left; cursor: pointer; border-radius: var(--r-sm); }
.spk-title-btn:hover { color: var(--c-primary-text); }
.spk-title-btn:focus-visible { outline: 2px solid var(--c-primary); outline-offset: -2px; }
.spk-title-sheet { display: flex; align-items: flex-start; gap: 10px; padding: 10px 16px; border-bottom: 1px solid var(--c-divider); background: var(--c-surface-2); flex: none; }
.spk-title-sheet-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.spk-title-sheet-body p { font-size: var(--fs-14); line-height: 1.5; overflow-wrap: anywhere; }
.spk-title-sheet-body .muted-2 { font-size: var(--fs-12); }
.spk-title-sheet .btn { flex: none; }
.spk-topic-inner { max-width: 900px; margin: 0 auto; padding: 24px 32px 64px; display: flex; flex-direction: column; gap: 14px; }
.spk-topic-tags { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.spk-topic-hero h2 { font-size: 34px; font-weight: 500; margin: 10px 0 4px; line-height: 1.2; overflow-wrap: anywhere; }
.spk-topic-primary { padding: 16px 18px; display: flex; flex-direction: column; gap: 12px; border-color: var(--c-primary-soft-2); background: linear-gradient(180deg, color-mix(in srgb, var(--c-primary-soft) 40%, var(--c-surface)), var(--c-surface) 72%); box-shadow: 0 0 0 2px var(--c-primary-soft); }
.spk-topic-primary-copy b { font-size: var(--fs-15); font-weight: 600; color: var(--c-text); }
.spk-topic-primary-copy p { font-size: var(--fs-12); margin-top: 2px; line-height: 1.5; }
.spk-topic-primary-acts { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.spk-topic-start { white-space: normal; text-align: center; }
.spk-topic-ext { padding: 0; }
.spk-topic-ext-sum { list-style: none; display: flex; align-items: center; gap: 10px; padding: 14px 18px; cursor: pointer; font-size: var(--fs-13); }
.spk-topic-ext-sum::-webkit-details-marker { display: none; }
.spk-topic-ext-sum:focus-visible { border-radius: var(--r-xl); }
.spk-topic-ext-sum b { font-weight: 600; flex: none; }
.spk-topic-ext-sum .muted { font-size: var(--fs-12); flex: 1; min-width: 0; }
.spk-topic-ext-chev { transition: transform var(--dur-fast) var(--ease); color: var(--c-text-3); flex: none; }
.spk-topic-ext[open] .spk-topic-ext-chev { transform: rotate(180deg); }
.spk-topic-pack { padding: 4px 18px 16px; display: flex; flex-direction: column; gap: 12px; border-top: 1px solid var(--c-divider); }
.spk-topic-pack-head { display: flex; align-items: center; gap: 10px; padding-top: 10px; }
.spk-topic-pack-head p { font-size: var(--fs-12); margin-top: 0; }
.spk-topic-pack-head .btn { flex: none; }
.spk-topic-pack :deep(.spk-opts) { padding-top: 10px; border-top: 1px solid var(--c-divider); }
.spk-cue-card { padding: 20px 24px 18px; display: flex; flex-direction: column; gap: 6px; }
.spk-cue-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.spk-cue-top .label { color: var(--c-text-2); min-width: 0; }
.spk-cue-card h3 { font-family: var(--font-read); font-size: 22px; font-weight: 500; line-height: 1.4; margin-top: 6px; overflow-wrap: anywhere; }
.spk-topic-cue-say { margin: 6px 0 0; color: var(--c-text-2); font-family: var(--font-read); }
.spk-cue-card ul { margin: 2px 0 0; padding-left: 22px; font-family: var(--font-read); font-size: 16.5px; line-height: 1.75; }
.spk-cue-card li { overflow-wrap: anywhere; }
.spk-cue-card li + li { margin-top: 4px; }
.spk-cue-fu { font-size: var(--fs-13); color: var(--c-text-2); line-height: 1.6; margin-top: 4px; overflow-wrap: anywhere; }
.spk-topic-cue-zh { display: block; font-family: var(--font-ui); font-size: var(--fs-13); color: var(--c-text-2); line-height: 1.55; margin-top: 2px; margin-bottom: 4px; overflow-wrap: anywhere; }
.spk-cue-act { display: flex; align-items: center; gap: 10px; margin-top: 10px; }
.spk-done-t { display: inline-flex; align-items: center; gap: 4px; font-size: var(--fs-12); color: var(--c-correct-text); }
.spk-sec-label { margin: 10px 0 -4px; }
.spk-q-list { display: flex; flex-direction: column; gap: 8px; }
.spk-q-row { padding: 0; border-radius: var(--r-lg); transition: border-color var(--dur-fast), box-shadow var(--dur); }
.spk-q-row:hover { border-color: var(--c-border-strong); }
.spk-q-open { box-shadow: var(--sh-3); }
.spk-q-main { display: flex; align-items: center; gap: 10px; padding: 14px 16px; }
.spk-q-main > .grow { margin-right: 6px; }
.spk-q-acts { display: flex; align-items: center; gap: 8px; flex: none; }
/* 行内的考官朗读只留一个圆形播放键 */
.spk-q-main :deep(.mini-audio.compact) { background: transparent; padding: 0; height: 30px; }
.spk-q-main :deep(.mini-audio.compact .ma-btn) { width: 30px; height: 30px; background: var(--c-primary-soft); color: var(--c-primary-text); }
.spk-q-main :deep(.mini-audio.compact.on .ma-btn), .spk-q-main :deep(.mini-audio.compact .ma-btn:hover) { background: var(--c-primary-fill); color: var(--c-on-primary); }
.spk-q-n { width: 26px; height: 26px; border-radius: 8px; background: var(--c-surface-3); color: var(--c-text-2); display: grid; place-items: center; font-size: var(--fs-12); flex: none; }
.spk-q-n-done { background: var(--c-correct-soft); color: var(--c-correct-text); }
.spk-q-t { font-size: 17px; line-height: 1.5; overflow-wrap: anywhere; }
.spk-q-zh { font-size: var(--fs-13); color: var(--c-text-2); line-height: 1.55; margin-top: 2px; overflow-wrap: anywhere; }
.spk-q-sample { padding: 18px 20px 20px 52px; border-top: 1px solid var(--c-divider); }
.spk-cue-card .spk-q-sample { padding: 16px 0 0; margin-top: 8px; }
.spk-topic .spk-inapp { margin-top: 10px; }
.spk-topic .spk-inapp > summary:focus-visible { border-radius: var(--r-xl); }
/* 手机竖屏（≤720px） */
@media (max-width: 720px) {
  .spk-topic .toolbar { height: var(--titlebar-h); min-height: var(--titlebar-h); padding: 0 10px 0 8px; flex-wrap: nowrap; }
  .spk-topic .toolbar .btn { min-height: 44px; }
  .spk-topic .toolbar .btn.icon { min-width: 44px; min-height: 44px; }
  .spk-title-btn { min-height: 44px; }
  .spk-title-sheet { padding: 10px 12px; }
  .spk-title-sheet .btn { min-height: 44px; }
  .spk-topic-inner { padding: 12px 12px 48px; gap: 12px; }
  .spk-topic-tags { flex-wrap: wrap; }
  .spk-topic-hero h2 { font-size: 24px; margin: 6px 0 2px; overflow-wrap: anywhere; }
  .spk-topic-primary { padding: 14px; gap: 10px; }
  .spk-topic-primary-acts .btn { min-height: 44px; }
  .spk-topic-start { width: 100%; height: auto; min-height: 44px; padding: 10px 14px; }
  .spk-topic-ext-sum { min-height: 48px; padding: 12px 14px; flex-wrap: wrap; gap: 6px 10px; }
  .spk-topic-pack { padding: 4px 14px 14px; }
  .spk-topic-pack-head { flex-wrap: wrap; }
  .spk-topic-pack-head > :not(.btn) { flex: 1 0 100%; }
  .spk-topic-pack-head .btn { flex: 1; min-height: 44px; }
  .spk-gpt-hist-head { flex-wrap: wrap; }
  .spk-gpt-hist-head > .grow { flex: 1 0 100%; }
  .spk-gpt-hist-head .btn { min-height: 44px; }
  .spk-cue-card { padding: 14px; }
  .spk-cue-card h3 { font-size: 19px; }
  .spk-cue-card ul { font-size: 15.5px; padding-left: 18px; }
  .spk-cue-act { flex-wrap: wrap; }
  .spk-cue-act .btn { min-height: 44px; }
  .spk-q-main { align-items: flex-start; flex-wrap: wrap; padding: 12px; gap: 8px; }
  .spk-q-main > .grow { flex: 1 1 calc(100% - 40px); margin-right: 0; }
  .spk-q-acts { width: 100%; justify-content: flex-end; padding-left: 34px; }
  .spk-q-acts .btn { min-height: 44px; }
  .spk-q-main :deep(.mini-audio.compact), .spk-q-main :deep(.mini-audio.compact .ma-btn) { width: 44px; height: 44px; }
  .spk-q-t { font-size: 16px; }
  .spk-q-sample { padding: 14px 12px 16px; }
}
</style>
