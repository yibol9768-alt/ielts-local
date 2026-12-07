<script setup lang="ts">
// 口语题库：Part 1 话题 / Part 2&3 题卡 / 模考与记录。搜索、标签筛选、练过标记；进入话题详情或直接开练。
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import SpeakPackDialog from "@/components/speaking/SpeakPackDialog.vue";
import { fromSet, fromTopic, randomMockSrc, type PackSrc } from "@/lib/speakpack";
import { aiState, openAccessCode, refreshAi } from "@/lib/ai";
import { kvGet } from "@/lib/kv";
import { dateTime } from "@/lib/format";
import { loadSpeaking, spk, tagZh, topicProgress, type Topic } from "@/lib/speaking";
import { focusIn } from "@/lib/scroll";
import { isMac } from "@/lib/mic";

const route = useRoute(); const router = useRouter();
type Tab = "p1" | "p2" | "mock";
const s = reactive({ tab: (["p1", "p2", "mock"].includes(String(route.query.tab)) ? route.query.tab : "p1") as Tab, q: "", tag: "", only: "all" as "all" | "todo" | "done", hist: [] as { at: string; part: number; question: string; band?: number | null }[] });
const searchEl = ref<HTMLInputElement | null>(null);
onMounted(async () => { refreshAi(); await loadSpeaking(true); s.hist = await kvGet("speaking-history", []); if (!spk.topics.length && spk.sets.length) s.tab = "mock"; });
function setTab(t: Tab) { s.tab = t; s.tag = ""; router.replace({ query: { ...route.query, tab: t } }); }
const partTopics = computed(() => spk.topics.filter((t) => (s.tab === "p2" ? t.part === 2 : t.part === 1)));
const tags = computed(() => { const m = new Map<string, number>(); for (const t of partTopics.value) for (const g of t.tags || []) m.set(g, (m.get(g) || 0) + 1); return [...m.entries()].sort((a, b) => b[1] - a[1]); });
const list = computed(() => {
  const q = s.q.trim().toLowerCase();
  return partTopics.value.filter((t) => {
    if (s.tag && !(t.tags || []).includes(s.tag)) return false;
    const p = topicProgress(t);
    if (s.only === "todo" && p.done >= p.total) return false;
    if (s.only === "done" && p.done === 0) return false;
    if (!q) return true;
    const hay = [t.title, t.titleZh, t.cueCard?.prompt, t.cueCard?.promptZh, ...(t.part3 || []).map((x) => x.textZh || ""), ...(t.questions || []).map((x) => x.text + " " + (x.textZh || "")), ...(t.part3 || []).map((x) => x.text)].join(" ").toLowerCase();
    return hay.includes(q);
  });
});
const counts = computed(() => ({ p1: spk.topics.filter((t) => t.part === 1).length, p2: spk.topics.filter((t) => t.part === 2).length }));
const totals = computed(() => { let d = 0, n = 0; for (const t of spk.topics) { const p = topicProgress(t); d += p.done; n += p.total; } return { d, n }; });
const preview = (t: Topic) => (t.part === 2 ? t.cueCard?.prompt : (t.questions || []).slice(0, 2).map((x) => x.text).join("  ·  "));
const pack = reactive({ src: null as PackSrc | null, reroll: false });
function packOf(t: Topic, e?: Event) { e?.stopPropagation(); pack.src = fromTopic(t); pack.reroll = false; }
function packMock() { const x = randomMockSrc(); if (x) { pack.src = x; pack.reroll = true; } }
function open(t: Topic) { router.push(`/speaking/t/${encodeURIComponent(t.id)}`); }
function practice(t: Topic, e?: Event) { e?.stopPropagation(); router.push({ path: "/speaking/practice", query: { topic: t.id } }); }
function onKey(e: KeyboardEvent) { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); focusIn(searchEl.value, { reveal: false }); } }
onMounted(() => window.addEventListener("keydown", onKey));
onBeforeUnmount(() => window.removeEventListener("keydown", onKey));
</script>

<template>
  <div class="spk">
    <div class="toolbar drag">
      <h1 class="serif">口语</h1>
      <div class="seg spk-tabs">
        <button :class="{ on: s.tab === 'p1' }" @click="setTab('p1')">Part 1 话题<em v-if="counts.p1">{{ counts.p1 }}</em></button>
        <button :class="{ on: s.tab === 'p2' }" @click="setTab('p2')">Part 2 &amp; 3 题卡<em v-if="counts.p2">{{ counts.p2 }}</em></button>
        <button :class="{ on: s.tab === 'mock' }" @click="setTab('mock')">模考与记录</button>
      </div>
      <label v-if="s.tab !== 'mock' && spk.topics.length" class="input search"><Icon name="search" size="sm" /><input ref="searchEl" v-model="s.q" placeholder="搜索话题或题目" /><button v-if="s.q" class="clear" @click="s.q = ''"><Icon name="x" size="xs" /></button><span v-else class="kbd">{{ isMac ? "⌘K" : "Ctrl+K" }}</span></label>
    </div>

    <div class="spk-scroll">
      <div v-if="spk.loading && !spk.loaded" class="spk-inner"><div class="topic-grid"><div v-for="i in 6" :key="i" class="skel" style="height: 156px; border-radius: 18px" /></div></div>

      <EmptyState v-else-if="spk.loaded && !spk.topics.length && !spk.sets.length" icon="mic" title="还没有口语题" body="口语题库是免费的公开题包：Part 1 话题和 Part 2&3 题卡，每道题都有考官朗读、示范回答和好用表达。">
        <RouterLink to="/downloads?cat=口语" class="btn primary lg"><Icon name="download" />去下载中心</RouterLink>
      </EmptyState>

      <!-- 话题列表 -->
      <div v-else-if="s.tab !== 'mock'" class="spk-inner">
        <EmptyState v-if="!partTopics.length" icon="mic" :title="s.tab === 'p2' ? '还没有 Part 2 题卡' : '还没有 Part 1 话题'" body="在下载中心安装口语题包后，这里会出现话题。">
          <RouterLink to="/downloads?cat=口语" class="btn primary"><Icon name="download" />去下载中心</RouterLink>
        </EmptyState>
        <template v-else>
          <div class="spk-filter">
            <div class="chips">
              <button class="chip-f" :class="{ on: !s.tag }" @click="s.tag = ''">全部</button>
              <button v-for="[t, n] in tags" :key="t" class="chip-f" :class="{ on: s.tag === t }" @click="s.tag = s.tag === t ? '' : t">{{ tagZh(t) }}<em>{{ n }}</em></button>
            </div>
            <div class="seg sm"><button :class="{ on: s.only === 'all' }" @click="s.only = 'all'">全部</button><button :class="{ on: s.only === 'todo' }" @click="s.only = 'todo'">没练完</button><button :class="{ on: s.only === 'done' }" @click="s.only = 'done'">练过</button></div>
          </div>
          <p class="spk-sum muted">{{ list.length }} 个{{ s.tab === "p2" ? "题卡" : "话题" }}<template v-if="totals.n"> · 全部已练 {{ totals.d }} / {{ totals.n }} 题</template></p>
          <div v-if="list.length" class="topic-grid">
            <div v-for="t in list" :key="t.id" class="topic-card" :class="{ p2: t.part === 2 }" role="button" tabindex="0" @click="open(t)" @keydown.enter="open(t)">
              <div class="tc-top">
                <span class="tag" :class="t.part === 2 ? 'primary' : ''">{{ t.part === 2 ? "Part 2 · 3" : "Part 1" }}</span>
                <span class="grow" />
                <span v-if="topicProgress(t).done >= topicProgress(t).total && topicProgress(t).total" class="tc-done"><Icon name="check" size="xs" />练完</span>
                <span v-else-if="topicProgress(t).done" class="tc-prog num">已练 {{ topicProgress(t).done }}/{{ topicProgress(t).total }}</span>
              </div>
              <h3 class="serif">{{ t.title }}</h3>
              <p class="tc-zh">{{ t.titleZh }}</p>
              <p class="tc-prev">{{ preview(t) }}</p>
              <div class="tc-foot">
                <span v-for="g in (t.tags || []).slice(0, 3)" :key="g" class="tc-tag">{{ tagZh(g) }}</span>
                <span class="grow" />
                <span class="muted num">{{ topicProgress(t).total }} 题</span>
                <button class="btn ghost sm icon tc-pack" title="AI 陪练资料包：复制给 ChatGPT 等 App 语音练" aria-label="AI 陪练资料包" @click="packOf(t, $event)"><Icon name="chat" size="sm" /></button>
                <button class="btn soft sm tc-go" @click="practice(t, $event)"><Icon name="mic" size="sm" />开练</button>
              </div>
              <div class="tc-bar"><i :style="{ width: topicProgress(t).total ? (topicProgress(t).done / topicProgress(t).total) * 100 + '%' : 0 }" /></div>
            </div>
          </div>
          <EmptyState v-else icon="search" title="没有符合条件的话题" body="换个关键词，或者清除筛选。"><button class="btn" @click="s.q = ''; s.tag = ''; s.only = 'all'">清除筛选</button></EmptyState>
        </template>
      </div>

      <!-- 模考与记录 -->
      <div v-else class="spk-inner">
        <section class="card spk-hero">
          <div class="grow"><div class="label">AI 口语陪练</div><h2 class="serif">像考场一样练一整套</h2>
            <p class="muted-2">考官播报题目，你录音作答；每题都能看示范回答、让 AI 按流利、词汇、语法三项评分或陪你练。<b>AI 评分仅供参考</b>，只凭回答文字评不了发音，发音不打分。</p>
            <p v-if="aiState.checked && !aiState.configured" class="warn-t"><Icon name="info" size="sm" />填访问码即可使用录音转写、AI 评分和陪练；示范回答照常可看。<a class="link" @click="openAccessCode">填访问码</a></p></div>
          <button v-if="spk.topics.some((t) => t.part === 2)" class="btn primary lg" @click="router.push({ path: '/speaking/practice', query: { mock: 'random' } })"><Icon name="play" size="sm" />随机一套模考</button>
        </section>
        <section v-if="spk.topics.length" class="card sp-hero">
          <span class="sp-hero-ic"><Icon name="chat" size="lg" /></span>
          <div class="grow"><b class="serif">用 ChatGPT 语音模拟一整套</b><p>随机 Part 1 两三个话题 + 一张 Part 2 题卡 + 对应 Part 3，整理成一份提示词。复制到 ChatGPT 等 App，开语音模式就能和“考官”对话，结束后它按四项标准打分点评。</p></div>
          <button class="btn primary" @click="packMock"><Icon name="chat" size="sm" />整套模拟资料包</button>
        </section>
        <template v-for="st in spk.sets" :key="st.setId">
          <div class="label sec-label">{{ st.packName }} · 整套口语</div>
          <div class="spk-parts">
            <button class="card spk-part" @click="router.push({ path: '/speaking/practice', query: { set: st.setId, part: '0' } })"><span class="tag primary">整套</span><b class="serif">Part 1–3 模考</b><p>按真实考试顺序：日常话题 → 题卡陈述 → 深入讨论</p><span class="muted">约 12–14 分钟</span></button>
            <button class="card spk-part" @click="router.push({ path: '/speaking/practice', query: { set: st.setId, part: '1' } })"><span class="tag">Part 1</span><b class="serif">日常话题</b><p>{{ st.part1.map((t) => t.topicZh).join(" · ") }}</p><span class="muted">{{ st.part1.reduce((a, t) => a + t.questions.length, 0) }} 题</span></button>
            <button class="card spk-part" @click="router.push({ path: '/speaking/practice', query: { set: st.setId, part: '2' } })"><span class="tag">Part 2</span><b class="serif">个人陈述</b><p>{{ st.part2.topicZh }}</p><span class="muted">准备 1 分钟 · 作答 2 分钟</span></button>
            <button class="card spk-part" @click="pack.src = fromSet(st); pack.reroll = false"><span class="tag primary">资料包</span><b class="serif">复制给 AI 陪练</b><p>整套题目整理成提示词，粘贴到 ChatGPT 等 App 用语音练</p><span class="muted">也可下载 .md</span></button>
            <button class="card spk-part" @click="router.push({ path: '/speaking/practice', query: { set: st.setId, part: '3' } })"><span class="tag">Part 3</span><b class="serif">深入讨论</b><p>{{ st.part3.map((t) => t.themeZh).join(" · ") }}</p><span class="muted">{{ st.part3.reduce((a, t) => a + t.questions.length, 0) }} 题</span></button>
          </div>
        </template>
        <section class="card spk-hist"><div class="label">评分记录</div>
          <div v-for="(h, i) in s.hist.slice(0, 20)" :key="i" class="hist-row3"><span class="tag">Part {{ h.part }}</span><span class="grow ellipsis">{{ h.question }}</span><span class="muted num">{{ dateTime(h.at) }}</span><b class="num">{{ h.band ?? "—" }}</b></div>
          <p v-if="!s.hist.length" class="muted hist-empty">还没有 AI 评分记录。练习时点“AI 评分”，结果会记在这里。</p>
        </section>
      </div>
    </div>
    <SpeakPackDialog v-if="pack.src" :src="pack.src" :reroll="pack.reroll" @close="pack.src = null" />
  </div>
</template>
