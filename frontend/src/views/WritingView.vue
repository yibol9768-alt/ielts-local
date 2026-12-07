<script setup lang="ts">
// 写作目录：专辑、题型筛选、题卡（已写过/上次分数）、历史
import { computed, onMounted, reactive } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import { albumUnits, albums, history, thumbOf, type WAlbum, type WRecord, type WUnitRow } from "@/lib/writing";
import { albumName, dateTime } from "@/lib/format";

const router = useRouter(); const route = useRoute();
const s = reactive({ loading: true, albums: [] as WAlbum[], album: "", units: {} as Record<string, WUnitRow[]>, tabs: {} as Record<string, { code: string; label: string; count: number }[]>, tab: "all", hist: [] as WRecord[], view: (route.query.view === "history" ? "history" : "cards") as "cards" | "history", q: "" });
// 当前视图写进地址（复盘页返回时回到进入前的「我的作文」）
function setView(v: "cards" | "history") { s.view = v; router.replace({ query: { ...route.query, view: v === "history" ? "history" : undefined } }); }
onMounted(async () => {
  try {
    s.albums = await albums();
    await Promise.all(s.albums.map(async (a) => { const r = await albumUnits(a.id); s.units[a.id] = r.list; s.tabs[a.id] = r.tabs; }));
    s.album = s.albums[0]?.id || "";
    s.hist = await history();
  } catch { /* 没有写作题 */ }
  s.loading = false;
});
const rows = computed(() => (s.units[s.album] || []).filter((u) => (s.tab === "all" || u.writingTaskType === s.tab) && (!s.q || `${u.title} ${u.titleZh}`.toLowerCase().includes(s.q.toLowerCase()))));
const last = (id: string) => s.hist.find((h) => h.unitId === id);
const done = (id: string) => (s.units[id] || []).filter((u) => last(u.id)).length;
</script>

<template>
  <div class="wv">
    <div class="toolbar drag"><h1 class="serif">写作</h1><span class="grow" />
      <div class="seg sm no-drag"><button :class="{ on: s.view === 'cards' }" @click="setView('cards')">题目</button><button :class="{ on: s.view === 'history' }" @click="setView('history')">我的作文<em>{{ s.hist.length }}</em></button></div>
    </div>
    <div class="wv-scroll">
      <div v-if="!s.loading && !s.albums.length" class="wv-empty">
        <EmptyState icon="pen" title="还没有写作题" body="写作题在下载中心的“写作”分类里；入门模考包也带两道写作题。">
          <RouterLink to="/downloads?cat=写作" class="btn primary lg"><Icon name="download" />去下载中心</RouterLink>
        </EmptyState>
      </div>
      <div v-else-if="s.view === 'cards'" class="wv-inner">
        <div class="wv-albums">
          <button v-for="a in s.albums" :key="a.id" class="wv-album" :class="{ on: a.id === s.album }" @click="s.album = a.id; s.tab = 'all'">
            <b class="serif">{{ albumName(a.title) }}</b><span class="num">{{ done(a.id) }} / {{ (s.units[a.id] || []).length }} 题已写</span>
          </button>
        </div>
        <div class="row gap-3 wv-filter">
          <div class="seg sm"><button :class="{ on: s.tab === 'all' }" @click="s.tab = 'all'">全部<em>{{ (s.units[s.album] || []).length }}</em></button><button v-for="t in s.tabs[s.album] || []" :key="t.code" :class="{ on: s.tab === t.code }" @click="s.tab = t.code">{{ t.label }}<em>{{ t.count }}</em></button></div>
          <span class="grow" />
          <label class="input sm-search"><Icon name="search" size="sm" /><input v-model="s.q" placeholder="搜索题目" /></label>
        </div>
        <div class="wv-grid">
          <button v-for="u in rows" :key="u.id" class="wcard2" @click="router.push(`/write/${u.id}`)">
            <div v-if="thumbOf(u)" class="thumb"><img :src="thumbOf(u)!" alt="" loading="lazy" @error="($event.target as HTMLImageElement).parentElement!.style.display = 'none'" /></div>
            <div class="wc-body">
              <div class="row gap-2"><span class="tag">{{ u.writingTaskTypeLabel || (u.writingTaskType?.startsWith("task1") ? "小作文" : "大作文") }}</span><span v-if="last(u.id)" class="tag ok"><Icon name="check" size="xs" />已写{{ last(u.id)?.band ? ` · 约 ${last(u.id)?.band} 分` : "" }}</span></div>
              <h3 class="serif">{{ u.titleZh || u.title }}</h3>
              <p class="ellipsis-3">{{ u.cardBodyText || u.title }}</p>
            </div>
          </button>
        </div>
        <p v-if="!rows.length && !s.loading" class="muted none">没有符合的题目。</p>
      </div>
      <div v-else class="wv-inner">
        <div class="card hist-list">
          <button v-for="h in s.hist" :key="h.attemptId" class="hist-row2" @click="router.push({ path: `/write/review/${h.attemptId}`, query: { from: 'history' } })">
            <span class="tag">{{ h.task === "task1" ? "小作文" : "大作文" }}</span>
            <b class="grow ellipsis serif">{{ h.title }}</b>
            <span class="muted num">{{ h.words }} 词 · {{ Math.round(h.elapsed / 60) }} 分钟</span>
            <span class="band num" :class="{ none: !h.band }">{{ h.band != null ? `约 ${Number(h.band).toFixed(1)}` : "未改" }}</span>
            <span class="muted num">{{ dateTime(h.at) }}</span><Icon name="chev-r" size="sm" class="muted" />
          </button>
          <EmptyState v-if="!s.hist.length" icon="pen" title="还没有写过作文" body="交卷后会出现在这里，可以随时用 AI 改卷。" />
        </div>
      </div>
    </div>
  </div>
</template>

<style>
.wv { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.wv .toolbar { padding-left: 28px; } .wv .toolbar h1 { margin-left: 0; }
.wv-scroll { flex: 1; overflow: auto; }
.wv-empty .empty { margin-top: 10vh; }
.wv-inner { max-width: 1080px; margin: 0 auto; padding: 28px 36px 60px; }
.wv-albums { display: flex; gap: 12px; margin-bottom: 20px; }
.wv-album { flex: 1; text-align: left; padding: 16px 18px; border-radius: 16px; border: 1px solid var(--c-border); background: var(--c-surface); display: flex; flex-direction: column; gap: 2px; }
.wv-album b { font-size: 20px; font-weight: 500; }
.wv-album span { font-size: var(--fs-12); color: var(--c-text-3); }
.wv-album.on { border-color: var(--c-primary); background: var(--c-primary-soft); }
.wv-filter { margin-bottom: 16px; flex-wrap: wrap; }
.sm-search { height: 32px; width: 200px; }
.wv-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 14px; }
.wcard2 { text-align: left; border-radius: 16px; border: 1px solid var(--c-border); background: var(--c-surface); overflow: hidden; display: flex; flex-direction: column; transition: border-color var(--dur-fast), transform var(--dur-fast); }
.wcard2:hover { border-color: var(--c-border-strong); transform: translateY(-1px); }
.wcard2 .thumb { height: 140px; background: #fff; display: grid; place-items: center; border-bottom: 1px solid var(--c-divider); overflow: hidden; }
.wcard2 .thumb img { max-width: 100%; max-height: 140px; object-fit: contain; }
.wc-body { padding: 14px 16px 16px; display: flex; flex-direction: column; gap: 8px; }
.wc-body h3 { font-size: 17px; font-weight: 500; line-height: 1.35; }
.ellipsis-3 { font-family: var(--font-read); font-size: 14px; color: var(--c-text-2); line-height: 1.55; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.none { padding: 40px; text-align: center; }
.hist-list { overflow: hidden; }
</style>
