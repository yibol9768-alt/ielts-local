<script setup lang="ts">
// 口语话题详情：题目清单（考官朗读、中文、练过标记）、每题可展开示范回答；Part 2 题卡 + Part 3 讨论题；从任一题开练。
import { computed, onMounted, reactive } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import MiniAudio from "@/components/MiniAudio.vue";
import SampleAnswer from "@/components/speaking/SampleAnswer.vue";
import SpeakPackDialog from "@/components/speaking/SpeakPackDialog.vue";
import { fromTopic } from "@/lib/speakpack";
import { dateTime } from "@/lib/format";
import { cueLines, loadSpeaking, spk, tagZh, topicProgress, topicQs } from "@/lib/speaking";

const route = useRoute(); const router = useRouter();
const id = String(route.params.id);
const s = reactive({ open: "" as string, zh: false, pack: false });
onMounted(() => loadSpeaking());
const t = computed(() => spk.topics.find((x) => x.id === id));
const qs = computed(() => (t.value ? topicQs(t.value) : []));
const prog = computed(() => (t.value ? topicProgress(t.value) : { done: 0, total: 0 }));
function go(start = 0) { router.push({ path: "/speaking/practice", query: { topic: id, start: String(start) } }); }
// 「继续练习」从第一道还没练的题开始；全练过或全没练时从第 1 题开始
const resumeAt = computed(() => { const i = qs.value.findIndex((q) => !spk.practiced[q.key]); return prog.value.done && i > 0 ? i : 0; });
function toggle(k: string) { s.open = s.open === k ? "" : k; }
</script>

<template>
  <div class="spk st-page">
    <div class="toolbar drag">
      <button class="btn ghost sm icon" title="返回口语题库" @click="router.push({ path: '/speaking', query: { tab: t?.part === 2 ? 'p2' : 'p1' } })"><Icon name="chev-l" /></button>
      <h1 class="serif ellipsis">{{ t?.title || "口语话题" }}</h1>
      <span class="grow" />
      <button v-if="qs.some((q) => q.textZh) || t?.cueCard?.promptZh" class="btn ghost sm" :class="{ on: s.zh }" @click="s.zh = !s.zh"><Icon name="translate" size="sm" />{{ s.zh ? "隐藏中文" : "显示中文" }}</button>
    </div>
    <div class="spk-scroll">
      <div v-if="!spk.loaded" class="st-inner"><div class="skel" style="height: 120px; border-radius: 18px" /></div>
      <EmptyState v-else-if="!t" icon="info" title="找不到这个话题" body="对应的口语题包可能已停用或删除。"><RouterLink to="/speaking" class="btn primary">返回口语题库</RouterLink></EmptyState>
      <div v-else class="st-inner">
        <header class="st-hero">
          <div class="grow">
            <div class="row gap-2"><span class="tag" :class="t.part === 2 ? 'primary' : ''">{{ t.part === 2 ? "Part 2 & 3" : "Part 1" }}</span><span v-for="g in t.tags" :key="g" class="tc-tag">{{ tagZh(g) }}</span></div>
            <h2 class="serif">{{ t.title }}</h2>
            <p class="muted-2">{{ t.titleZh }} · {{ prog.total }} 题 · 已练 {{ prog.done }}</p>
          </div>
          <button class="btn lg" @click="s.pack = true"><Icon name="chat" size="sm" />复制给 AI 陪练</button>
          <button class="btn primary lg" @click="go(resumeAt)"><Icon name="mic" size="sm" />{{ prog.done && prog.done < prog.total ? "继续练习" : "开始练习" }}</button>
        </header>

        <!-- Part 2 题卡 -->
        <section v-if="t.cueCard" class="card cue-card">
          <div class="row gap-2"><div class="label grow">Part 2 题卡 · 准备 1 分钟，作答 1–2 分钟</div><MiniAudio :src="t.cueCard.audio" :text="t.cueCard.prompt" label="考官朗读" compact /></div>
          <h3 class="serif">{{ t.cueCard.prompt }}</h3>
          <p v-if="s.zh && t.cueCard.promptZh" class="sq-zh">{{ t.cueCard.promptZh }}</p>
          <p class="cue-say">{{ cueLines(t.cueCard).say }}</p>
          <ul><li v-for="(b, i) in cueLines(t.cueCard).items" :key="b">{{ b }}<span v-if="s.zh && cueLines(t.cueCard).zh[i]" class="cue-zh">{{ cueLines(t.cueCard).zh[i] }}</span></li></ul>
          <p v-if="t.cueCard.followUp" class="muted cue-fu">追问：{{ t.cueCard.followUp }}</p>
          <div class="row gap-2 cue-act">
            <button v-if="t.cueCard.sample" class="btn sm sample-btn" @click="toggle('cue')"><Icon name="book" size="sm" />{{ s.open === "cue" ? "收起示范" : "示范回答" }}</button>
            <span v-if="spk.practiced[`${t.id}:cue`]" class="done-t"><Icon name="check" size="xs" />练过 · {{ dateTime(spk.practiced[`${t.id}:cue`].at) }}</span>
            <span class="grow" /><button class="btn soft sm practice-btn" @click="go(0)"><Icon name="mic" size="sm" />练这张题卡</button>
          </div>
          <Transition name="fade"><div v-if="s.open === 'cue' && t.cueCard.sample" class="sq-sample"><SampleAnswer :sample="t.cueCard.sample" :source="`口语 · ${t.titleZh || t.title}`" /></div></Transition>
        </section>

        <div v-if="t.part === 2 && t.part3?.length" class="label sec-label">Part 3 · 深入讨论</div>
        <section class="sq-list">
          <div v-for="(q, i) in qs.filter((x) => !x.cue)" :key="q.key" class="sq-row card" :class="{ open: s.open === q.key }">
            <div class="sq-main">
              <span class="sq-n num" :class="{ done: spk.practiced[q.key] }"><Icon v-if="spk.practiced[q.key]" name="check" size="xs" /><template v-else>{{ i + 1 }}</template></span>
              <div class="grow">
                <p class="sq-t serif selectable">{{ q.text }}</p>
                <p v-if="s.zh && q.textZh" class="sq-zh">{{ q.textZh }}</p>
              </div>
              <MiniAudio :src="q.audio" :text="q.text" compact />
              <button v-if="q.sample" class="btn ghost sm sample-btn" @click="toggle(q.key)"><Icon :name="s.open === q.key ? 'chev-u' : 'book'" size="sm" />示范</button>
              <button class="btn soft sm practice-btn" @click="go(qs.indexOf(q))"><Icon name="mic" size="sm" />练</button>
            </div>
            <Transition name="fade"><div v-if="s.open === q.key && q.sample" class="sq-sample"><SampleAnswer :sample="q.sample" :source="`口语 · ${t.titleZh || t.title}`" /></div></Transition>
          </div>
        </section>
      </div>
    </div>
    <SpeakPackDialog v-if="s.pack && t" :src="fromTopic(t)" @close="s.pack = false" />
  </div>
</template>

<style>
.st-page .toolbar { padding-left: 16px; gap: 8px; }
.st-page .toolbar h1 { font-size: var(--fs-15); margin-left: 2px; }
.st-page .toolbar .btn.on { color: var(--c-primary); }
.st-inner { max-width: 900px; margin: 0 auto; padding: 26px 32px 64px; display: flex; flex-direction: column; gap: 14px; }
.st-hero { display: flex; align-items: flex-end; gap: 20px; margin-bottom: 6px; }
.st-hero h2 { font-size: 34px; font-weight: 500; margin: 10px 0 4px; line-height: 1.2; }
.cue-card { padding: 20px 24px; display: flex; flex-direction: column; gap: 6px; }
.cue-card h3 { font-family: var(--font-read); font-size: 22px; font-weight: 500; line-height: 1.4; margin-top: 6px; }
.cue-card .cue-say { margin: 6px 0 0; color: var(--c-text-2); font-family: var(--font-read); }
.cue-card ul { margin: 2px 0 0; padding-left: 22px; font-family: var(--font-read); font-size: 16.5px; line-height: 1.75; }
.cue-fu { font-size: var(--fs-13); margin-top: 4px; }
.cue-card .cue-zh { display: block; font-family: var(--font-ui); font-size: var(--fs-13); color: var(--c-text-3); line-height: 1.5; margin-bottom: 4px; }
.cue-act { margin-top: 10px; }
.done-t { display: inline-flex; align-items: center; gap: 4px; font-size: var(--fs-12); color: var(--c-correct-text); }
.sq-list { display: flex; flex-direction: column; gap: 8px; }
.sq-row { padding: 0; border-radius: var(--r-lg); transition: border-color var(--dur-fast), box-shadow var(--dur); }
.sq-row:hover { border-color: var(--c-border-strong); }
.sq-row.open { box-shadow: var(--sh-3); }
.sq-main { display: flex; align-items: center; gap: 12px; padding: 14px 16px; }
.sq-n { width: 26px; height: 26px; border-radius: 8px; background: var(--c-surface-3); color: var(--c-text-2); display: grid; place-items: center; font-size: var(--fs-12); flex: none; }
.sq-n.done { background: var(--c-correct-soft); color: var(--c-correct-text); }
.sq-t { font-size: 17px; line-height: 1.5; }
.sq-zh { font-size: var(--fs-13); color: var(--c-text-3); margin-top: 2px; }
.sq-sample { padding: 4px 20px 20px 54px; border-top: 1px solid var(--c-divider); padding-top: 16px; }
.cue-card .sq-sample { padding: 16px 0 0; margin-top: 8px; }
</style>
