<script setup lang="ts">
import { computed, nextTick, onActivated, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import Onboarding from "@/components/Onboarding.vue";
import ComposeDialog from "@/components/ComposeDialog.vue";
import { lib, loadLibrary, enabledPacks, examPacks } from "@/lib/library";
import { albumName, channelZh, pct, shortDate, typeLabel } from "@/lib/format";
import { clearDraft, draftSummary } from "@/lib/drafts";
import { prefs } from "@/lib/prefs";
import { confirmDialog } from "@/lib/overlay";
import type { UnitRow } from "@/lib/types";
import { focusIn } from "@/lib/scroll";
import { isMac } from "@/lib/mic";

const route = useRoute();
const composeOpen = ref(false);
// 首次引导开始下载后，保持在引导页看进度，直到用户点“开始练习”
const onb = ref(sessionStorage.getItem("trainer.onb") === "1");
function setOnb(v: boolean) { onb.value = v; try { v ? sessionStorage.setItem("trainer.onb", "1") : sessionStorage.removeItem("trainer.onb"); } catch { /* */ } if (!v) loadLibrary(true); }
const router = useRouter();

// 返回目录后恢复专辑、页签、滚动（C13）
const VS_KEY = "trainer.library.view";
const saved = (() => { try { return JSON.parse(sessionStorage.getItem(VS_KEY) || "{}"); } catch { return {}; } })();
const st = reactive({ albumId: (route.query.albumId as string) || saved.albumId || "", tab: saved.tab || "all", sort: saved.sort || "default", filter: saved.filter || "all", q: "", open: "" as string, scroll: saved.scroll || 0 });
watch(() => [st.albumId, st.tab, st.sort, st.filter], () => persist());
function persist() { try { sessionStorage.setItem(VS_KEY, JSON.stringify({ albumId: st.albumId, tab: st.tab, sort: st.sort, filter: st.filter, scroll: scroller.value?.scrollTop ?? st.scroll })); } catch { /* */ } }

const scroller = ref<HTMLElement | null>(null);
const searchEl = ref<HTMLInputElement | null>(null);
const drafts = ref<Record<string, ReturnType<typeof draftSummary>>>({});
function refreshDrafts() {
  const m: Record<string, ReturnType<typeof draftSummary>> = {};
  for (const a of lib.albums) for (const u of lib.units[a.id]?.list || []) { const d = draftSummary(u.id); if (d) m[u.id] = d; }
  drafts.value = m;
}

onMounted(async () => {
  await loadLibrary(true);
  if (!lib.albums.find((a) => a.id === st.albumId)) st.albumId = lib.albums[0]?.id || "";
  refreshDrafts();
  await nextTick();
  if (scroller.value && st.scroll) scroller.value.scrollTop = st.scroll;
  window.addEventListener("keydown", onKey);
});
onActivated(refreshDrafts);
watch(() => lib.stamp, () => { if (!lib.albums.find((a) => a.id === st.albumId)) st.albumId = lib.albums[0]?.id || ""; refreshDrafts(); });
onBeforeUnmount(() => { persist(); window.removeEventListener("keydown", onKey); });
function onKey(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); focusIn(searchEl.value, { select: true, reveal: false }); }
  else if (e.key === "Escape") { if (st.open) st.open = ""; else if (st.q) st.q = ""; }
}

const groups = computed(() => {
  const g: { channel: string; albums: typeof lib.albums; total: number }[] = [];
  for (const ch of ["reading", "listening"]) {
    const albums = lib.albums.filter((a) => a.channel === ch);
    if (albums.length) g.push({ channel: ch, albums, total: albums.reduce((s, a) => s + (lib.units[a.id]?.list.length || 0), 0) });
  }
  return g;
});
const album = computed(() => lib.albums.find((a) => a.id === st.albumId));
const rows = computed<UnitRow[]>(() => (album.value ? lib.units[album.value.id]?.list || [] : []));
const tabs = computed(() => {
  const t = lib.units[st.albumId]?.sectionTabs || [];
  return t.map((x) => ({ key: x.key, label: x.label, count: rows.value.filter((r) => (r.sectionTabKeys || []).includes(x.key)).length })).filter((x) => x.count);
});
const done = (u: UnitRow) => !!u.resultId;
function albumStats(id: string) {
  const list = lib.units[id]?.list || [];
  const d = list.filter(done);
  const mine = d.filter((u) => u.myAccuracy != null);
  const avgs = list.filter((u) => u.averageAccuracy != null);
  const last = d.map((u) => u.lastAttemptAt).filter(Boolean).sort().pop();
  return {
    total: list.length, done: d.length,
    my: mine.length ? mine.reduce((s, u) => s + Number(u.myAccuracy), 0) / mine.length : null,
    avg: avgs.length ? avgs.reduce((s, u) => s + Number(u.averageAccuracy), 0) / avgs.length : null,
    last
  };
}
const stats = computed(() => (lib.stamp, albumStats(st.albumId)));
const packName = computed(() => {
  const hit = enabledPacks().filter((p) => !p.source?.albums || p.source.albums.map(String).includes(String(st.albumId)));
  return hit.length === 1 ? hit[0].name : hit.length ? `${hit.length} 个题包` : "本机题包";
});

const searching = computed(() => st.q.trim().length > 0);
const visible = computed<UnitRow[]>(() => {
  let list: UnitRow[];
  if (searching.value) {
    const q = st.q.trim().toLowerCase();
    list = lib.albums.flatMap((a) => lib.units[a.id]?.list || []).filter((u) => `${u.title} ${u.titleZh || ""}`.toLowerCase().includes(q));
    const seen = new Set<string>(); list = list.filter((u) => (seen.has(u.id) ? false : (seen.add(u.id), true)));
  } else {
    list = rows.value.filter((u) => st.tab === "all" || (u.sectionTabKeys || []).includes(st.tab));
  }
  if (st.filter === "done") list = list.filter(done); else if (st.filter === "todo") list = list.filter((u) => !done(u));
  const acc = (u: UnitRow) => (u.averageAccuracy == null ? 50 : Number(u.averageAccuracy));
  const sorted = [...list];
  if (st.sort === "alpha") sorted.sort((a, b) => a.title.localeCompare(b.title, "en"));
  else if (st.sort === "hardEasy") sorted.sort((a, b) => acc(a) - acc(b));
  else if (st.sort === "easyHard") sorted.sort((a, b) => acc(b) - acc(a));
  else if (st.sort === "recent") sorted.sort((a, b) => String(b.lastAttemptAt || "").localeCompare(String(a.lastAttemptAt || "")));
  return sorted;
});
const resume = computed(() => {
  const ids = Object.entries(drafts.value).filter(([id]) => rows.value.some((r) => r.id === id)).sort((a, b) => (b[1]?.savedAt || 0) - (a[1]?.savedAt || 0));
  const id = ids[0]?.[0];
  return id ? rows.value.find((r) => r.id === id) : undefined;
});
const nextTodo = computed(() => visible.value.find((u) => !done(u) && !drafts.value[u.id]) || rows.value.find((u) => !done(u)));

function types(u: UnitRow) {
  const seen = new Set<string>(); const out: string[] = [];
  for (const p of u.parts || []) for (const t of p.questionTypes || []) { const l = typeLabel(t, u.channel); if (!seen.has(l)) { seen.add(l); out.push(l); } }
  return out;
}
function pickAlbum(id: string) { st.albumId = id; st.tab = "all"; st.open = ""; st.q = ""; if (scroller.value) scroller.value.scrollTop = 0; }
function toggle(u: UnitRow) { st.open = st.open === u.id ? "" : u.id; }
function start(u: UnitRow, fresh = false) { persist(); router.push({ name: "exam", params: { unitId: u.id }, query: { albumId: u.albumId || st.albumId, ...(fresh ? { fresh: "1" } : {}) } }); }
async function restart(u: UnitRow) {
  if (!(await confirmDialog({ title: "重新开始这一篇？", body: "当前保存的作答、标记和笔记会被清空。", ok: "重新开始", danger: true }))) return;
  clearDraft(u.id); refreshDrafts(); start(u, true);
}
function viewResult(u: UnitRow) { if (u.resultId) { persist(); router.push({ name: "review", params: { resultId: u.resultId }, query: { from: "library" } }); } }
function rowKey(e: KeyboardEvent, u: UnitRow) {
  if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") { e.preventDefault(); st.open = u.id; }
  else if (e.key === "Escape") st.open = "";
}

// 排序/筛选弹层
const menuOpen = ref(false);
const sortLabels: Record<string, string> = { default: "默认排序", alpha: "标题 A–Z", hardEasy: "从难到易", easyHard: "从易到难", recent: "最近完成" };
const filterLabels: Record<string, string> = { all: "全部", done: "做过的", todo: "没做过的" };
function closeMenu(e: MouseEvent) { if (!(e.target as HTMLElement).closest(".sort-wrap")) menuOpen.value = false; }
onMounted(() => document.addEventListener("mousedown", closeMenu));
onBeforeUnmount(() => document.removeEventListener("mousedown", closeMenu));
</script>

<template>
  <div class="lib">
    <!-- 空状态：还没有题库 -->
    <template v-if="(lib.loaded && !lib.albums.length && !lib.loading) || onb">
      <div class="lib-empty">
        <div class="toolbar drag"><h1 class="serif">题库</h1></div>
        <div v-if="!examPacks().length || onb" class="lib-onb">
          <Onboarding @started="setOnb(true)" @finish="setOnb(false)" />
          <p class="empty-alt">已经有 .ieltspack 文件？在 <RouterLink to="/settings?section=packs">设置 → 题包 → 高级</RouterLink> 里导入。</p>
        </div>
        <EmptyState v-else icon="cloud" :title="lib.packs.some((p) => p.enabled) ? '还没有阅读和听力题' : '题包都已停用'"
          :body="lib.packs.some((p) => p.enabled) ? '已装的题包里没有阅读或听力题。到下载中心下载阅读、听力题包，或者先去练写作和口语。' : '在设置里重新启用题包后，题目会出现在这里。'">
          <RouterLink v-if="lib.packs.some((p) => p.enabled)" to="/downloads" class="btn primary lg"><Icon name="download" />去下载中心</RouterLink>
          <RouterLink v-else to="/settings?section=packs" class="btn primary lg">管理题包</RouterLink>
        </EmptyState>
      </div>
    </template>

    <template v-else>
      <section class="albums">
        <div class="col-head drag"><h2 class="serif">题库</h2></div>
        <div class="album-list">
          <template v-if="!lib.loaded">
            <div v-for="i in 6" :key="i" class="album"><div class="album-ic skel" /><div class="album-meta"><div class="skel" style="height: 12px; width: 70%" /><div class="skel" style="height: 5px; margin-top: 8px" /></div></div>
          </template>
          <template v-for="g in groups" :key="g.channel">
            <div class="album-group"><span class="label">{{ channelZh(g.channel) }}</span><span class="label num" style="margin-left: auto">{{ g.total }} 篇</span></div>
            <button v-for="a in g.albums" :key="a.id" class="album" :class="{ on: a.id === st.albumId && !searching }" @click="pickAlbum(a.id)">
              <div class="album-ic">{{ a.channel === "listening" ? "L" : "R" }}</div>
              <div class="album-meta">
                <b>{{ albumName(a.title) }}</b>
                <div class="bar"><i :style="{ width: (albumStats(a.id).done / Math.max(1, albumStats(a.id).total)) * 100 + '%' }" /></div>
              </div>
              <span class="album-cnt num">{{ albumStats(a.id).done }}/{{ albumStats(a.id).total }}</span>
            </button>
          </template>
        </div>
        <div class="album-foot">
          <button class="btn compose-btn" @click="composeOpen = true"><Icon name="list" />组卷做题</button>
          <RouterLink to="/downloads" class="btn ghost more-dl"><Icon name="cloud" size="sm" />下载更多题库</RouterLink>
        </div>
      </section>

      <section class="lib-main">
        <div class="toolbar drag">
          <button class="btn ghost icon sm" aria-label="后退" @click="router.back()"><Icon name="chev-l" /></button>
          <button class="btn ghost icon sm" aria-label="前进" @click="router.forward()"><Icon name="chev-r" /></button>
          <h1 class="serif ellipsis">{{ searching ? "搜索结果" : albumName(album?.title) }}</h1>
          <label class="input search no-drag">
            <Icon name="search" size="sm" />
            <input ref="searchEl" v-model="st.q" placeholder="搜索标题或中文名" spellcheck="false" />
            <button v-if="st.q" class="clear" aria-label="清除" @click="st.q = ''"><Icon name="x" size="xs" /></button>
            <span v-else class="kbd">{{ isMac ? "⌘K" : "Ctrl+K" }}</span>
          </label>
        </div>

        <div ref="scroller" class="lib-scroll" @scroll.passive="st.scroll = ($event.target as HTMLElement).scrollTop">
          <div v-if="!searching && album" class="hero">
            <div class="grow">
              <h2>{{ albumName(album.title) }}</h2>
              <p class="muted-2">{{ stats.total }} 篇 · 来自「{{ packName }}」<template v-if="stats.last"> · 上次练习 {{ shortDate(stats.last) }}</template></p>
            </div>
            <div class="stat"><b class="num">{{ stats.done }}<small> / {{ stats.total }}</small></b><span>已完成</span></div>
            <div class="stat"><b class="num">{{ pct(stats.my) }}</b><span>我的正确率</span></div>
            <div class="stat"><b class="num">{{ pct(stats.avg) }}</b><span>全站平均</span></div>
            <button v-if="resume" class="btn primary lg cta" @click="start(resume)"><Icon name="play" size="sm" /><span class="ellipsis">继续：{{ resume.title }}</span></button>
            <button v-else-if="nextTodo" class="btn primary lg cta" @click="start(nextTodo)"><Icon name="play" size="sm" /><span class="ellipsis">开始：{{ nextTodo.title }}</span></button>
          </div>

          <div class="list-head" :class="{ searching }">
            <p v-if="searching" class="search-sum muted-2">“<b>{{ st.q.trim() }}</b>” 共 <span class="num">{{ visible.length }}</span> 篇<span class="muted">（按标题、中文名匹配）</span></p>
            <div v-else-if="tabs.length" class="seg">
              <button :class="{ on: st.tab === 'all' }" @click="st.tab = 'all'">全部<em>{{ rows.length }}</em></button>
              <button v-for="t in tabs" :key="t.key" :class="{ on: st.tab === t.key }" @click="st.tab = t.key">{{ t.label }}<em>{{ t.count }}</em></button>
            </div>
            <div class="grow" />
            <label class="row gap-2 muted-2 types-toggle"><span>显示题型</span><button class="switch" :class="{ on: prefs.showTypes }" role="switch" :aria-checked="prefs.showTypes" @click="prefs.showTypes = !prefs.showTypes" /></label>
            <div class="sort-wrap">
              <button class="btn sm" @click="menuOpen = !menuOpen"><Icon name="filter" size="sm" />{{ filterLabels[st.filter] }} · {{ sortLabels[st.sort] }}</button>
              <Transition name="pop">
                <div v-if="menuOpen" class="pop menu sort-menu">
                  <div class="menu-label">排序</div>
                  <button v-for="(l, k) in sortLabels" :key="k" class="menu-item" :class="{ on: st.sort === k }" @click="st.sort = k">{{ l }}<Icon name="check" size="sm" class="check" /></button>
                  <div class="menu-sep" />
                  <div class="menu-label">筛选</div>
                  <button v-for="(l, k) in filterLabels" :key="k" class="menu-item" :class="{ on: st.filter === k }" @click="st.filter = k">{{ l }}<Icon name="check" size="sm" class="check" /></button>
                  <div class="menu-sep" />
                  <div class="row menu-foot"><span class="muted num">{{ visible.length }} / {{ searching ? visible.length : rows.length }} 篇</span><button class="btn ghost sm" @click="st.sort = 'default'; st.filter = 'all'">重置</button></div>
                </div>
              </Transition>
            </div>
          </div>

          <div class="unit-table">
            <div class="th"><span /><span>篇目</span><span>{{ prefs.showTypes ? "题型" : "" }}</span><span>正确率（我的 / 平均）</span><span>上次</span><span /></div>
            <template v-if="!lib.loaded">
              <div v-for="i in 7" :key="i" class="unit"><span class="st none" /><div><div class="skel" style="height: 16px; width: 55%" /><div class="skel" style="height: 11px; width: 25%; margin-top: 8px" /></div><span /><span /><span /><span /></div>
            </template>
            <div v-for="u in visible" :key="u.id" class="unit" :class="{ sel: st.open === u.id }" tabindex="0" @click="toggle(u)" @keydown="rowKey($event, u)">
              <span class="st" :class="done(u) ? 'done' : drafts[u.id] ? 'part' : 'none'"><Icon v-if="done(u)" name="check" size="xs" /></span>
              <div class="t">
                <b>{{ u.title }}</b>
                <span>{{ u.titleZh || "" }}<template v-if="drafts[u.id]"> · 做到第 {{ drafts[u.id]?.lastQ || drafts[u.id]?.answered }} 题，已保存</template><template v-if="searching"> · {{ albumName(lib.albums.find((a) => a.id === u.albumId)?.title) }}</template></span>
              </div>
              <div class="types"><template v-if="prefs.showTypes"><span v-for="t in types(u)" :key="t" class="tag">{{ t }}</span></template></div>
              <div>
                <div class="acc"><span>我的</span><div class="bar"><i :style="{ width: (u.myAccuracy ?? 0) + '%' }" /></div><b>{{ u.myAccuracy != null ? pct(u.myAccuracy) : "—" }}</b></div>
                <div class="acc"><span>平均</span><div class="bar avg"><i :style="{ width: (u.averageAccuracy ?? 0) + '%' }" /></div><b>{{ pct(u.averageAccuracy) }}</b></div>
              </div>
              <span class="last num">{{ u.lastAttemptAt ? shortDate(u.lastAttemptAt).replace(/ \d\d:\d\d$/, "") : "—" }}</span>
              <Icon :name="st.open === u.id ? 'chev-d' : 'chev-r'" size="sm" class="chev" />
              <div v-if="st.open === u.id" class="row-menu" @click.stop>
                <template v-if="drafts[u.id]">
                  <button class="btn primary sm" @click="start(u)"><Icon name="play" size="xs" />继续做题</button>
                  <button class="btn sm" @click="restart(u)">重新开始</button>
                </template>
                <button v-else class="btn primary sm" @click="start(u)"><Icon name="play" size="xs" />{{ done(u) ? "再做一次" : "开始做题" }}</button>
                <button v-if="u.resultId" class="btn sm" @click="viewResult(u)"><Icon name="history" size="sm" />查看上次结果</button>
                <span class="grow" />
                <span v-if="u.sevenDayReportTotal" class="muted row-note">近 7 天 {{ u.sevenDayReportTotal }} 人报告考到</span>
              </div>
            </div>
            <div v-if="lib.loaded && !visible.length" class="no-rows">
              <p v-if="searching">没有找到包含“{{ st.q }}”的篇目。</p>
              <p v-else>这个筛选下没有篇目。<button class="btn ghost sm" @click="st.filter = 'all'; st.tab = 'all'">显示全部</button></p>
            </div>
          </div>
        </div>
      </section>
    </template>
    <ComposeDialog v-if="composeOpen" @close="composeOpen = false" />
  </div>
</template>

<style>
.lib { flex: 1; min-height: 0; display: flex; }
.lib-empty { flex: 1; display: flex; flex-direction: column; background: var(--c-surface); }
.lib-empty .empty { margin-top: 8vh; }
.lib-onb { flex: 1; overflow: auto; }
.lib-onb .empty-alt { margin: -40px 0 40px; }
.empty-alt { text-align: center; color: var(--c-text-3); font-size: var(--fs-12); margin-top: -28px; }
.albums { width: 264px; flex: none; border-right: 1px solid var(--c-divider); background: var(--c-bg); display: flex; flex-direction: column; }
.col-head { height: var(--titlebar-h); display: flex; align-items: center; gap: 8px; padding: 0 16px; border-bottom: 1px solid var(--c-divider); flex: none; }
.col-head h2 { font-size: var(--fs-14); font-weight: 600; }
.album-list { padding: 4px 8px 8px; overflow: auto; flex: 1; }
.album-group { padding: 14px 8px 6px; display: flex; align-items: center; }
.album { width: 100%; display: flex; align-items: center; gap: 10px; padding: 9px 10px; border-radius: 12px; border: 0; background: transparent; text-align: left; transition: background var(--dur-fast); cursor: default; }
.album:hover { background: var(--c-hover); }
.album.on { background: var(--c-surface-3); }
.album-ic { width: 32px; height: 32px; border-radius: 10px; display: grid; place-items: center; background: var(--c-hover); color: var(--c-text-2); flex: none; font-family: var(--font-display); font-size: 15px; font-weight: 500; }
.album.on .album-ic { background: var(--c-primary-fill, var(--c-primary)); color: var(--c-on-primary); }
.album-meta { flex: 1; min-width: 0; }
.album-meta b { display: block; font-size: var(--fs-13); font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.album-meta .bar { margin-top: 6px; height: 4px; }
.album-cnt { font-size: var(--fs-11); color: var(--c-text-3); white-space: nowrap; }
.album-foot { padding: 12px; border-top: 1px solid var(--c-divider); }
.album-foot .btn { width: 100%; height: 38px; border-radius: 12px; }
.album-foot .more-dl { height: 30px; margin-top: 4px; font-size: var(--fs-12); }

.lib-main { flex: 1; min-width: 0; display: flex; flex-direction: column; background: var(--c-surface); container: libmain / inline-size; }
.toolbar .search { margin-left: auto; width: 272px; height: 34px; }
.toolbar .search .clear { border: 0; background: var(--c-hover); width: 18px; height: 18px; border-radius: 50%; display: grid; place-items: center; color: var(--c-text-3); padding: 0; }
.lib-empty .toolbar { padding-left: 28px; }
.lib-scroll { flex: 1; overflow: hidden auto; }
.hero, .list-head, .unit-table { width: 100%; max-width: 1040px; margin: 0 auto; padding-left: 36px; padding-right: 36px; }
.hero { padding-top: 34px; padding-bottom: 24px; display: flex; align-items: flex-end; gap: 28px; }
.hero h2 { font-family: var(--font-display); font-size: 30px; font-weight: 500; line-height: 1.25; margin-bottom: 6px; }
.hero p { font-size: var(--fs-13); }
.stat { white-space: nowrap; }
.stat b { display: block; font-family: var(--font-display); font-size: 25px; font-weight: 500; line-height: 1.15; }
.stat b small { font-size: 15px; color: var(--c-text-3); font-weight: 400; }
.stat span { font-size: var(--fs-12); color: var(--c-text-3); }
.hero .cta { max-width: 300px; }
.list-head { display: flex; align-items: center; gap: 14px; padding-bottom: 12px; }
.list-head.searching { padding-top: 26px; }
.search-sum { font-size: var(--fs-13); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.search-sum b { color: var(--c-text); font-weight: var(--fw-semibold); }
.search-sum .muted { margin-left: 4px; font-size: var(--fs-12); }
.types-toggle { font-size: var(--fs-12); }
.sort-wrap { position: relative; }
.sort-menu { position: absolute; right: 0; top: 36px; width: 220px; }
.menu-foot { justify-content: space-between; padding: 2px 4px 2px 10px; font-size: var(--fs-12); }
.unit-table { padding-left: 24px; padding-right: 24px; padding-bottom: 48px; }
.th, .unit { display: grid; grid-template-columns: 26px minmax(0, 1fr) 170px 150px 64px 18px; gap: 14px; align-items: center; }
.th { padding: 6px 12px; font-size: var(--fs-11); color: var(--c-text-3); border-bottom: 1px solid var(--c-divider); }
.unit { padding: 12px; border-radius: 12px; cursor: default; transition: background var(--dur-fast); }
.unit + .unit { box-shadow: inset 0 1px 0 var(--c-divider); }
.unit:hover { background: var(--c-bg); }
.unit.sel { background: var(--c-bg); box-shadow: 0 0 0 1px var(--c-border); }
.unit.sel + .unit { box-shadow: none; }
.unit .t b { display: block; font-family: var(--font-display); font-size: 17px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 1.4; }
.unit .t span { display: block; font-size: var(--fs-12); color: var(--c-text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.unit:focus-visible { outline-offset: -2px; }
.unit .types { display: flex; gap: 4px; flex-wrap: wrap; }
.unit .last { font-size: var(--fs-13); color: var(--c-text-2); white-space: nowrap; }
.unit .chev { color: var(--c-text-4); }
.st { width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; }
.st.done { background: var(--c-correct); color: #fff; }
.st.done .ic { stroke-width: 2.4; }
.st.part { border: 1.5px solid var(--c-primary); }
.st.part::after { content: ""; width: 8px; height: 8px; border-radius: 50%; background: var(--c-primary); }
.st.none { border: 1.5px solid var(--n-300); }
.acc { display: grid; grid-template-columns: 28px 1fr 36px; gap: 6px; align-items: center; font-size: var(--fs-11); color: var(--c-text-3); }
.acc b { font-weight: 600; color: var(--c-text); text-align: right; font-variant-numeric: tabular-nums; }
.acc + .acc { margin-top: 3px; }
.acc .bar { height: 4px; }
.row-menu { grid-column: 2 / -1; display: flex; gap: 8px; align-items: center; padding-top: 4px; }
.row-note { font-size: var(--fs-12); }
.no-rows { padding: 40px 12px; text-align: center; color: var(--c-text-3); }
.hero .grow { min-width: 0; }
.hero .grow p { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* 窗口变窄时按题库主区的实际宽度收（侧栏、专辑栏宽度不变，按视口算会在 1280 左右溢出） */
@media (max-width: 1320px) {
  .albums { width: 224px; }
  .toolbar .search { width: 232px; }
}
@container libmain (max-width: 900px) {
  .hero { flex-wrap: wrap; gap: 14px 28px; padding-left: 28px; padding-right: 28px; padding-top: 28px; }
  .hero .grow { flex: 1 0 100%; }
  .hero .cta { margin-left: auto; max-width: 340px; }
  .list-head { flex-wrap: wrap; padding-left: 28px; padding-right: 28px; }
  .unit-table { padding-left: 16px; padding-right: 16px; }
  .th, .unit { grid-template-columns: 26px minmax(0, 1fr) 140px 52px 16px; }
  .th > :nth-child(3), .unit .types { display: none; }
}
</style>
