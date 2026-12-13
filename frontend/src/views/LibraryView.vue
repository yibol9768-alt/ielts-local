<script setup lang="ts">
import { computed, nextTick, onActivated, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import ComposeDialog from "@/components/ComposeDialog.vue";
import { importPackFile, lib, loadLibrary } from "@/lib/library";
import { albumName, channelZh, pct, shortDate, typeLabel } from "@/lib/format";
import { captureLocalDraftVersion, clearDraft, clearDraftIfVersionMatches, currentDraftOwner, draftSummary } from "@/lib/drafts";
import { prefs } from "@/lib/prefs";
import { confirmDialog, toast } from "@/lib/overlay";
import type { UnitRow } from "@/lib/types";
import { focusIn } from "@/lib/scroll";
import { useVirtualRows } from "@/lib/virtual";
import { api } from "@/lib/api";
import { compDrafts, dropCompDraft, mockComp, rememberMockComp, remainText, type CompDraft } from "@/exam/compDrafts";
import { loadSpeaking, spk } from "@/lib/speaking";
import { IS_WEB } from "@/web/session";

const route = useRoute();
const isWeb = computed(() => IS_WEB || Boolean((window.trainer as any)?.web));
const composeOpen = ref(false);
const retrying = ref(false);
async function retryLoad() {
  if (retrying.value || lib.loading) return;
  retrying.value = true;
  try {
    await loadLibrary(true);
    if (!lib.albums.find((a) => a.id === st.albumId)) st.albumId = lib.albums[0]?.id || "";
    refreshDrafts();
  } finally {
    retrying.value = false;
  }
}
// 首次使用的引导在 /welcome（包 A），这里只放空状态
const importing = ref(false);
async function importFile() {
  importing.value = true;
  try { const r = await importPackFile(); if (r) toast(`已导入「${r.name}」${r.units ? `（${r.units} 篇）` : ""}`, "ok"); }
  catch (e: any) { toast(e.message, "error", { ms: 8000 }); }
  finally { importing.value = false; }
}
const router = useRouter();

// 返回目录后恢复专辑、页签、滚动（C13）
const VS_KEY = "trainer.library.view";
const saved = (() => { try { return JSON.parse(sessionStorage.getItem(VS_KEY) || "{}"); } catch { return {}; } })();
const st = reactive({ albumId: (route.query.albumId as string) || saved.albumId || "", tab: saved.tab || "all", sort: saved.sort || "default", filter: saved.filter || "all", q: "", open: "" as string, scroll: saved.scroll || 0 });
// ?filter=done|todo|all（「今天」的「已做过的题目」等入口）：打开时和路由参数变化时都优先于上次存的筛选
const routeFilter = () => { const f = String(route.query.filter || ""); return f === "done" || f === "todo" || f === "all" ? f : ""; };
if (routeFilter()) st.filter = routeFilter();
watch(() => route.query.filter, () => { const f = routeFilter(); if (f) st.filter = f; });
watch(() => [st.albumId, st.tab, st.sort, st.filter], () => persist());
function persist() { try { sessionStorage.setItem(VS_KEY, JSON.stringify({ albumId: st.albumId, tab: st.tab, sort: st.sort, filter: st.filter, scroll: scroller.value?.scrollTop ?? st.scroll })); } catch { /* */ } }

const scroller = ref<HTMLElement | null>(null);
const tableEl = ref<HTMLElement | null>(null);
const searchEl = ref<HTMLInputElement | null>(null);
const drafts = ref<Record<string, ReturnType<typeof draftSummary>>>({});
function refreshDrafts() {
  const m: Record<string, ReturnType<typeof draftSummary>> = {};
  for (const a of lib.albums) for (const u of lib.units[a.id]?.list || []) { const d = draftSummary(u.id); if (d) m[u.id] = d; }
  drafts.value = m;
}

onMounted(async () => {
  await loadLibrary(false);
  if (!lib.albums.find((a) => a.id === st.albumId)) st.albumId = lib.albums[0]?.id || "";
  refreshDrafts();
  await nextTick();
  if (scroller.value && st.scroll) scroller.value.scrollTop = st.scroll;
  window.addEventListener("keydown", onKey);
});
onActivated(() => {
  refreshDrafts();
  comps.value = compDrafts();
  if (!lib.loaded && !lib.loading && lib.error) void retryLoad();
});
// 没做完的组卷 / 整套模考（之前退出后没有入口能回去）
const comps = ref<CompDraft[]>(compDrafts());
const clearErr = ref<null | {
  kind: "unit" | "comp";
  unitId: string;
  title: string;
  owner: string | null;
  targetVersion: string | null;
  message: string;
  unit?: UnitRow;
  comp?: CompDraft;
}>(null);
function resumeComp(c: CompDraft) { persist(); router.push({ name: "exam", params: { unitId: "c" }, query: { composition: c.compId } }); }
async function dropComp(c: CompDraft) {
  if (!(await confirmDialog({ title: "放弃这套没做完的练习？", body: `已答的 ${c.answered} 题、标记和笔记会被清空，不能恢复。`, ok: "放弃", danger: true }))) return;
  const compUnitId = `composition-${c.compId}`;
  const prevVer = captureLocalDraftVersion("exam-draft", compUnitId);
  const owner = currentDraftOwner();
  const ok = dropCompDraft(c.compId);
  comps.value = compDrafts();
  if (!ok) {
    clearErr.value = {
      kind: "comp",
      unitId: compUnitId,
      title: compTitle(c),
      owner,
      targetVersion: prevVer,
      message: `未能清除「${compTitle(c)}」的本机草稿，原有进度仍保留在本机，请稍后重试。`,
      comp: c
    };
    toast(clearErr.value.message, "error", { ms: 6000 });
    return;
  }
  if (clearErr.value?.unitId === compUnitId) clearErr.value = null;
}
const compTitle = (c: CompDraft) => `${c.channel === "listening" ? "听力" : "阅读"}${c.parts.length ? ` ${c.parts.length} 篇` : "整套"}`;

// 整套模考：模考专辑里正好每个 Part 一篇（阅读 P1–P3 / 听力 P1–P4）时，可以一次整套做，交卷后有整套解析和估分
const MOCK_SLOTS: Record<string, string[]> = { reading: ["P1", "P2", "P3"], listening: ["P1", "P2", "P3", "P4"] };
const mockSet = computed(() => {
  const a = album.value; if (!a || !/模考/.test(a.title) || searching.value) return null;
  const want = MOCK_SLOTS[a.channel] || []; const list = rows.value;
  const picks = want.map((sl) => list.find((u) => String((u as any).mixedSlot || "").toUpperCase() === sl));
  if (!want.length || picks.some((u) => !u) || list.length !== want.length) return null;
  return { units: picks as UnitRow[], minutes: a.channel === "listening" ? 30 : 60, resume: mockComp(a.id) };
});
const mockBusy = ref(false);
async function startMock() {
  const a = album.value, m = mockSet.value; if (!a || !m || mockBusy.value) return;
  persist();
  if (m.resume) { router.push({ name: "exam", params: { unitId: "c" }, query: { composition: m.resume } }); return; }
  mockBusy.value = true;
  try {
    const r = await api.post<{ compositionId: string }>("/practice/v1/mixed-practice/manual-compositions", { channel: a.channel, selections: m.units.map((u) => ({ albumId: u.albumId || a.id, unitId: u.id, partId: u.partId })) });
    rememberMockComp(a.id, r.compositionId);
    router.push({ name: "exam", params: { unitId: "c" }, query: { composition: r.compositionId } });
  } catch (e: any) { toast(`没能开始整套：${e?.message || e}`, "error"); }
  finally { mockBusy.value = false; }
}
// 同一套模考的其他部分：另一个模考专辑（听力 ⇄ 阅读）、写作、口语
const mockPack = computed(() => (album.value ? lib.packs.find((p) => (p.source?.albums || []).includes(album.value!.id)) : undefined));
const mockSibling = computed(() => {
  const a = album.value, pk = mockPack.value; if (!a || !mockSet.value) return null;
  return lib.albums.find((x) => x.id !== a.id && /模考/.test(x.title) && (!pk || (pk.source?.albums || []).includes(x.id))) || null;
});
async function openMockSpeaking() {
  await loadSpeaking().catch(() => null);
  const pid = mockPack.value?.packId || "";
  const st = spk.sets.find((x) => pid && x.setId.startsWith(`${pid}:`)) || spk.sets[0];
  router.push(st ? { path: "/speaking/practice", query: { set: st.setId, part: "0", from: "library" } } : "/speaking");
}
watch(() => lib.stamp, () => { if (!lib.albums.find((a) => a.id === st.albumId)) st.albumId = lib.albums[0]?.id || ""; refreshDrafts(); });
onBeforeUnmount(() => { persist(); window.removeEventListener("keydown", onKey); });
function onKey(e: KeyboardEvent) {
  const target = e.target as HTMLElement | null;
  const typing = !!target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);
  if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey && !typing) {
    e.preventDefault();
    focusIn(searchEl.value, { select: true, reveal: false });
  } else if (e.key === "Escape") {
    if (st.open) st.open = "";
    else if (st.q) st.q = "";
  }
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
interface AlbumStat { total: number; done: number; my: number | null; avg: number | null; last: string | undefined }
const EMPTY_ALBUM_STAT: AlbumStat = { total: 0, done: 0, my: null, avg: null, last: undefined };
const albumStatsMap = computed(() => {
  void lib.stamp;
  const m = new Map<string, AlbumStat>();
  for (const a of lib.albums) {
    const list = lib.units[a.id]?.list || [];
    let dCount = 0;
    let mySum = 0;
    let myCount = 0;
    let avgSum = 0;
    let avgCount = 0;
    let last: string | undefined;
    for (const u of list) {
      if (u.averageAccuracy != null) { avgSum += Number(u.averageAccuracy); avgCount++; }
      if (done(u)) {
        dCount++;
        if (u.myAccuracy != null) { mySum += Number(u.myAccuracy); myCount++; }
        if (u.lastAttemptAt && (!last || u.lastAttemptAt > last)) last = u.lastAttemptAt;
      }
    }
    m.set(a.id, {
      total: list.length,
      done: dCount,
      my: myCount ? mySum / myCount : null,
      avg: avgCount ? avgSum / avgCount : null,
      last
    });
  }
  return m;
});
const albumTitleMap = computed(() => {
  void lib.stamp;
  const m = new Map<string, string>();
  for (const a of lib.albums) m.set(a.id, albumName(a.title));
  return m;
});
const unitTypesMap = computed(() => {
  void lib.stamp;
  const m = new Map<string, string[]>();
  for (const a of lib.albums) {
    for (const u of lib.units[a.id]?.list || []) {
      if (m.has(u.id)) continue;
      const seen = new Set<string>();
      const out: string[] = [];
      for (const p of u.parts || []) {
        for (const t of p.questionTypes || []) {
          const l = typeLabel(t, u.channel);
          if (!seen.has(l)) { seen.add(l); out.push(l); }
        }
      }
      m.set(u.id, out);
    }
  }
  return m;
});
const stats = computed(() => albumStatsMap.value.get(st.albumId) || EMPTY_ALBUM_STAT);
// 「高频」标记：导出时的考到人数会过期，界面不再显示人数和全站平均，只把每个专辑里考到较多的前四分之一标成「高频」
const hot = computed(() => {
  void lib.stamp;
  const out = new Set<string>();
  for (const a of lib.albums) {
    const list = (lib.units[a.id]?.list || []).filter((u) => (u.sevenDayReportTotal || 0) > 0);
    if (!list.length) continue;
    const v = list.map((u) => Number(u.sevenDayReportTotal)).sort((x, y) => y - x);
    const cut = v[Math.max(0, Math.ceil(v.length / 4) - 1)];
    for (const u of list) if (Number(u.sevenDayReportTotal) >= cut) out.add(u.id);
  }
  return out;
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

// 长列表窗口化：只渲染视口附近的行（切专辑/页签/筛选/搜索、切换“显示题型”时重置实测行高）
const vt = useVirtualRows({ count: () => visible.value.length, estimate: 67, scroller, offsetEl: tableEl, overscan: 8, block: 24 });
const visRows = computed(() => vt.slice(visible.value));
watch(() => [st.albumId, st.tab, st.sort, st.filter, st.q, prefs.showTypes], () => vt.reset());
function onLibScroll(e: Event) { st.scroll = (e.target as HTMLElement).scrollTop; vt.onScroll(); }

const albumStatOf = (id: string) => albumStatsMap.value.get(id) || EMPTY_ALBUM_STAT;
const unitTypesOf = (id: string) => unitTypesMap.value.get(id) || [];
function pickAlbum(id: string) { mList.value = true; st.albumId = id; st.tab = "all"; st.open = ""; st.q = ""; if (scroller.value) scroller.value.scrollTop = 0; }
function toggle(u: UnitRow) { st.open = st.open === u.id ? "" : u.id; }
function start(u: UnitRow, fresh = false) { persist(); router.push({ name: "exam", params: { unitId: u.id }, query: { albumId: u.albumId || st.albumId, ...(fresh ? { fresh: "1" } : {}) } }); }
async function restart(u: UnitRow) {
  if (!(await confirmDialog({ title: "重新开始这一篇？", body: "当前保存的作答、标记和笔记会被清空。", ok: "重新开始", danger: true }))) return;
  const prevVer = captureLocalDraftVersion("exam-draft", u.id);
  const owner = currentDraftOwner();
  const ok = clearDraft(u.id);
  refreshDrafts();
  if (!ok) {
    clearErr.value = {
      kind: "unit",
      unitId: u.id,
      title: u.title,
      owner,
      targetVersion: prevVer,
      message: `未能清除「${u.title}」的本机旧草稿，已取消重新开始并保留原有进度。`,
      unit: u
    };
    toast(clearErr.value.message, "error", { ms: 6000 });
    return;
  }
  if (clearErr.value?.unitId === u.id) clearErr.value = null;
  start(u, true);
}
function retryLibraryClear() {
  const err = clearErr.value;
  if (!err) return;
  const res = clearDraftIfVersionMatches("exam-draft", err.unitId, {
    expectedOwner: err.owner,
    expectedVersion: err.targetVersion
  });
  refreshDrafts();
  comps.value = compDrafts();
  if (!res.ok) {
    clearErr.value = { ...err, message: res.error || err.message };
    toast(clearErr.value.message, "error", { ms: 6000 });
    return;
  }
  clearErr.value = null;
  if (err.kind === "unit" && err.unit) {
    start(err.unit, true);
  } else {
    toast("旧草稿已清除", "ok");
  }
}
// 精读入口（阅读）：/intensive/:unitId，带上最近一次作答供题目栏显示对错
function openIntensive(u: UnitRow) { persist(); router.push({ name: "intensive", params: { unitId: u.id }, query: { from: "library", ...(u.albumId || st.albumId ? { albumId: u.albumId || st.albumId } : {}), ...(u.resultId ? { resultId: u.resultId } : {}) } }); }
function viewResult(u: UnitRow) { if (u.resultId) { persist(); router.push({ name: "review", params: { resultId: u.resultId }, query: { from: "library" } }); } }
function rowKey(e: KeyboardEvent, u: UnitRow) {
  if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") { e.preventDefault(); st.open = u.id; }
  else if (e.key === "Escape") st.open = "";
}

// 排序/筛选弹层
const menuOpen = ref(false);
// 手机竖屏（≤720px）两屏切换：专辑列表 ⇄ 篇目列表；桌面两栏同时显示，这个状态不起作用
const mList = ref(true);
const sortLabels: Record<string, string> = { default: "默认排序", alpha: "标题 A–Z", hardEasy: "从难到易", easyHard: "从易到难", recent: "最近完成" };
const filterLabels: Record<string, string> = { all: "全部", done: "做过的", todo: "没做过的" };
function closeMenu(e: MouseEvent) { if (!(e.target as HTMLElement).closest(".sort-wrap")) menuOpen.value = false; }
onMounted(() => document.addEventListener("mousedown", closeMenu));
onBeforeUnmount(() => document.removeEventListener("mousedown", closeMenu));
</script>

<template>
  <div class="lib">
    <!-- 临时错误：首次加载失败时不卡死骨架屏，提供可操作重试 -->
    <template v-if="!lib.loaded && !lib.loading && lib.error">
      <div class="lib-empty" role="alert">
        <div class="toolbar drag"><h1 class="serif">阅读 · 听力</h1></div>
        <EmptyState icon="offline" title="题库暂时加载失败" :body="lib.error">
          <button class="btn primary lg" type="button" :disabled="retrying || lib.loading" @click="retryLoad">
            <Icon name="refresh" size="sm" />{{ retrying || lib.loading ? "正在重试…" : "重试" }}
          </button>
        </EmptyState>
      </div>
    </template>

    <!-- 空状态：加载成功且确实还没有题目 -->
    <template v-else-if="lib.loaded && !lib.albums.length && !lib.loading">
      <div class="lib-empty">
        <div class="toolbar drag"><h1 class="serif">阅读 · 听力</h1></div>
        <template v-if="isWeb">
          <EmptyState icon="book" title="暂时还没有阅读听力题目"
            body="网页版题目由服务器统一提供，无需手动下载题包。题目上线后点击刷新即可开始练习。">
            <button class="btn primary lg" type="button" :disabled="retrying || lib.loading" @click="retryLoad">
              <Icon name="refresh" size="sm" />{{ retrying || lib.loading ? "正在刷新…" : "刷新" }}
            </button>
          </EmptyState>
        </template>
        <template v-else>
          <EmptyState v-if="!lib.packs.length || lib.packs.some((p) => p.enabled)" icon="book" title="还没有阅读听力题包"
            body="阅读、听力题包装到本机后，题目会出现在这里，断网也能练。每个题包可以单独下载。">
            <RouterLink to="/downloads?cat=模考,阅读,听力" class="btn primary lg"><Icon name="download" />去装题包</RouterLink>
          </EmptyState>
          <EmptyState v-else icon="box" title="题包都已停用" body="在「题包」页重新启用后，题目会出现在这里。">
            <RouterLink to="/downloads" class="btn primary lg">去题包页启用</RouterLink>
          </EmptyState>
          <p class="lib-empty-alt">已有 .ieltspack 文件？<button class="lib-link" :disabled="importing" @click="importFile">{{ importing ? "正在导入…" : "导入" }}</button></p>
        </template>
      </div>
    </template>

    <template v-else>
      <section class="albums" :class="{ 'm-hide': mList }">
        <div class="col-head drag"><h2 class="serif">阅读 · 听力</h2></div>
        <div class="album-list">
          <template v-if="!lib.loaded">
            <div v-for="i in 6" :key="i" class="album"><div class="album-ic skel" /><div class="album-meta"><div class="skel" style="height: 12px; width: 70%" /><div class="skel" style="height: 5px; margin-top: 8px" /></div></div>
          </template>
          <template v-for="g in groups" :key="g.channel">
            <div class="album-group"><span class="label">{{ channelZh(g.channel) }}</span><span class="label num" style="margin-left: auto">{{ g.total }} 篇</span></div>
            <button v-for="a in g.albums" :key="a.id" class="album" :class="{ on: a.id === st.albumId && !searching }" @click="pickAlbum(a.id)">
              <div class="album-ic">{{ a.channel === "listening" ? "L" : "R" }}</div>
              <div class="album-meta">
                <b>{{ albumTitleMap.get(a.id) || albumName(a.title) }}</b>
                <div class="bar"><i :style="{ width: (albumStatOf(a.id).done / Math.max(1, albumStatOf(a.id).total)) * 100 + '%' }" /></div>
              </div>
              <span class="album-cnt num">{{ albumStatOf(a.id).done }}/{{ albumStatOf(a.id).total }}</span>
            </button>
          </template>
        </div>
        <div class="album-foot">
          <div v-if="comps.length" class="comp-drafts">
            <div class="label">没做完的整套</div>
            <div v-for="c in comps.slice(0, 3)" :key="c.compId" class="comp-row">
              <button class="comp-go" :title="c.parts.join(' / ')" @click="resumeComp(c)"><Icon name="play" size="xs" /><span class="grow ellipsis"><b>{{ compTitle(c) }}</b><span class="muted num"> · 已答 {{ c.answered }} 题<template v-if="remainText(c.timer, c.savedAt)"> · {{ remainText(c.timer, c.savedAt) }}</template></span></span></button>
              <button class="comp-x" :aria-label="`放弃：${compTitle(c)}`" title="放弃" @click="dropComp(c)"><Icon name="x" size="xs" /></button>
            </div>
          </div>
          <button class="btn compose-btn" @click="composeOpen = true"><Icon name="list" />组卷做题</button>
          <RouterLink v-if="!isWeb" to="/downloads?cat=模考,阅读,听力" class="more-dl">装更多阅读听力题包<Icon name="chev-r" size="sm" /></RouterLink>
        </div>
      </section>

      <section class="lib-main" :class="{ 'm-hide': !mList }">
        <div class="toolbar drag">
          <button class="btn ghost sm lib-albums-btn" aria-label="选择题库" @click="mList = false"><Icon name="chev-l" />题库</button>
          <button class="btn ghost icon sm" aria-label="后退" @click="router.back()"><Icon name="chev-l" /></button>
          <button class="btn ghost icon sm" aria-label="前进" @click="router.forward()"><Icon name="chev-r" /></button>
          <h1 class="serif ellipsis">{{ searching ? "搜索结果" : albumName(album?.title) }}</h1>
          <label class="input lib-search no-drag">
            <Icon name="search" size="sm" />
            <input ref="searchEl" v-model="st.q" aria-label="搜索标题或中文名" placeholder="搜索标题或中文名" spellcheck="false" />
            <button v-if="st.q" type="button" class="lib-clear" aria-label="清除搜索" @click="st.q = ''"><Icon name="x" size="xs" /></button>
            <span v-else class="kbd" aria-hidden="true">/</span>
          </label>
        </div>

        <div ref="scroller" class="lib-scroll" data-preserve-scroll @scroll.passive="onLibScroll">
          <div v-if="lib.loaded && lib.error && !lib.loading" class="lib-err-banner" role="alert">
            <Icon name="info" size="sm" />
            <span class="grow">{{ lib.error }}</span>
            <button class="btn sm" type="button" :disabled="retrying || lib.loading" @click="retryLoad">
              <Icon name="refresh" size="sm" />{{ retrying || lib.loading ? "正在重试…" : "重试" }}
            </button>
          </div>
          <div v-if="clearErr" class="lib-clear-err-banner" role="alert">
            <Icon name="info" size="sm" />
            <span class="grow">{{ clearErr.message }}</span>
            <div class="lib-clear-actions">
              <button class="btn sm primary" type="button" @click="retryLibraryClear">重试清除</button>
              <button v-if="clearErr.kind === 'unit' && clearErr.unit" class="btn sm" type="button" @click="start(clearErr.unit)">继续原草稿</button>
              <button v-else-if="clearErr.kind === 'comp' && clearErr.comp" class="btn sm" type="button" @click="resumeComp(clearErr.comp)">继续原草稿</button>
              <button class="btn ghost sm" type="button" aria-label="关闭提示" @click="clearErr = null"><Icon name="x" size="xs" /></button>
            </div>
          </div>
          <div v-if="!searching && album" class="hero">
            <div class="grow">
              <h2>{{ albumName(album.title) }}</h2>
              <p class="muted-2">{{ stats.total }} 篇<template v-if="stats.last"> · 上次练习 {{ shortDate(stats.last) }}</template></p>
              <p v-if="mockSet" class="mock-more muted-2">整套计时，交卷后有整套解析和估分。同一套还有：
                <button v-if="mockSibling" class="lib-link" @click="pickAlbum(mockSibling.id)">{{ mockSibling.channel === "listening" ? "听力" : "阅读" }}</button><template v-if="mockSibling"> · </template><RouterLink class="lib-link" to="/writing">写作</RouterLink> · <button class="lib-link" @click="openMockSpeaking">口语</button></p>
            </div>
            <div class="stat"><b class="num">{{ stats.done }}<small> / {{ stats.total }}</small></b><span>已完成</span></div>
            <div class="stat"><b class="num">{{ pct(stats.my) }}</b><span>我的正确率</span></div>
            <button v-if="mockSet" class="btn primary lg cta mock-cta" :disabled="mockBusy" @click="startMock"><Icon name="play" size="sm" /><span class="ellipsis">{{ mockSet.resume ? "继续整套" : `整套做 · ${mockSet.units.length} 篇 ${mockSet.minutes} 分钟` }}</span></button>
            <button v-else-if="resume" class="btn primary lg cta" @click="start(resume)"><Icon name="play" size="sm" /><span class="ellipsis">继续：{{ resume.title }}</span></button>
            <button v-else-if="nextTodo" class="btn primary lg cta" @click="start(nextTodo)"><Icon name="play" size="sm" /><span class="ellipsis">开始：{{ nextTodo.title }}</span></button>
          </div>

          <div class="list-head" :class="{ searching }">
            <p v-if="searching" class="search-sum muted-2">“<b>{{ st.q.trim() }}</b>” 共 <span class="num">{{ visible.length }}</span> 篇<span class="muted">（按标题、中文名匹配）</span></p>
            <div v-else-if="tabs.length" class="seg">
              <button :class="{ on: st.tab === 'all' }" @click="st.tab = 'all'">全部<em>{{ rows.length }}</em></button>
              <button v-for="t in tabs" :key="t.key" :class="{ on: st.tab === t.key }" @click="st.tab = t.key">{{ t.label }}<em>{{ t.count }}</em></button>
            </div>
            <div class="grow" />
            <label class="row gap-2 muted-2 types-toggle"><span>显示题型</span><button type="button" class="switch" :class="{ on: prefs.showTypes }" role="switch" aria-label="显示题型" :aria-checked="prefs.showTypes" @click="prefs.showTypes = !prefs.showTypes" /></label>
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

          <div ref="tableEl" class="unit-table">
            <div class="th"><span /><span>篇目</span><span>{{ prefs.showTypes ? "题型" : "" }}</span><span>我的正确率</span><span>上次</span><span /></div>
            <template v-if="!lib.loaded">
              <div v-for="i in 7" :key="i" class="unit"><span class="st none" /><div><div class="skel" style="height: 16px; width: 55%" /><div class="skel" style="height: 11px; width: 25%; margin-top: 8px" /></div><span /><span /><span /><span /></div>
            </template>
            <div v-if="visRows.rows.length" class="lib-vpad" :style="{ height: vt.topPad + 'px' }" aria-hidden="true" />
            <div v-for="(u, i) in visRows.rows" :key="u.id" class="unit" :data-vrow="visRows.start + i" :class="{ sel: st.open === u.id }" tabindex="0" @click="toggle(u)" @keydown="rowKey($event, u)">
              <span class="st" :class="done(u) ? 'done' : drafts[u.id] ? 'part' : 'none'"><Icon v-if="done(u)" name="check" size="xs" /></span>
              <div class="t">
                <b>{{ u.title }}<em v-if="hot.has(u.id)" class="tag primary hot-tag">高频</em></b>
                <span>{{ u.titleZh || "" }}<template v-if="drafts[u.id]"> · 做到第 {{ drafts[u.id]?.lastQ || drafts[u.id]?.answered }} 题，已保存</template><template v-if="searching"> · {{ albumTitleMap.get(u.albumId || "") || "" }}</template></span>
                <div v-if="prefs.showTypes && unitTypesOf(u.id).length" class="types-inline"><span v-for="t in unitTypesOf(u.id)" :key="t" class="tag">{{ t }}</span></div>
              </div>
              <div class="types"><template v-if="prefs.showTypes"><span v-for="t in unitTypesOf(u.id)" :key="t" class="tag">{{ t }}</span></template></div>
              <div v-if="u.myAccuracy == null" class="acc-none">{{ done(u) ? "未判分" : "未练" }}</div>
              <div v-else>
                <div class="acc"><span>我的</span><div v-if="u.myAccuracy != null" class="bar"><i :style="{ width: u.myAccuracy + '%' }" /></div><em v-else class="acc-na">{{ done(u) ? "未判分" : "未练" }}</em><b>{{ u.myAccuracy != null ? pct(u.myAccuracy) : "" }}</b></div>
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
                <button v-if="u.channel === 'reading'" class="btn sm" @click="openIntensive(u)"><Icon name="book" size="sm" />精读</button>
                <span class="grow" />
              </div>
            </div>
            <div v-if="vt.bottomPad > 0" class="lib-vpad" :style="{ height: vt.bottomPad + 'px' }" aria-hidden="true" />
            <div v-if="lib.loaded && !visible.length" class="lib-no-rows">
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
.lib-empty-alt { text-align: center; color: var(--c-text-3); font-size: var(--fs-12); margin-top: -28px; }
.lib-empty-alt .lib-link { border: 0; background: none; color: var(--c-primary-text); padding: 0 2px; font-size: inherit; font-weight: 500; }
.lib-empty-alt .lib-link:hover { text-decoration: underline; }
.lib-err-banner { max-width: 968px; margin: 16px auto 0; padding: 10px 14px; border-radius: 12px; background: var(--c-warn-soft); color: var(--c-text); font-size: var(--fs-13); display: flex; align-items: center; gap: 10px; }
.lib-err-banner .ic { color: var(--c-warn); flex: none; }
.lib-clear-err-banner { max-width: 968px; margin: 14px auto 0; padding: 10px 14px; border-radius: 12px; background: var(--c-wrong-soft); color: var(--c-wrong-text); font-size: var(--fs-13); display: flex; align-items: center; flex-wrap: wrap; gap: 8px 10px; line-height: 1.45; }
.lib-clear-err-banner .ic { flex: none; }
.lib-clear-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; flex: none; }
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
.comp-drafts { margin-bottom: 10px; }
.comp-drafts .label { font-size: var(--fs-11); color: var(--c-text-3); padding: 0 4px 4px; }
.comp-row { display: flex; align-items: center; gap: 2px; border-radius: 10px; background: var(--c-primary-soft); }
.comp-row + .comp-row { margin-top: 4px; }
.comp-go { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; border: 0; background: none; padding: 7px 4px 7px 10px; text-align: left; font-size: var(--fs-12); color: var(--c-text); }
.comp-go b { font-weight: 600; }
.comp-go .icon, .comp-go svg { color: var(--c-primary-text); flex: none; }
.comp-x { flex: none; width: 28px; height: 28px; border: 0; background: none; border-radius: 8px; display: grid; place-items: center; color: var(--c-text-3); margin-right: 3px; }
.comp-x:hover, .comp-go:hover { background: var(--c-hover); }
.hero .grow p.mock-more { margin-top: 6px; font-size: var(--fs-12); white-space: normal; overflow: visible; text-overflow: clip; }
.mock-more .lib-link { border: 0; background: none; padding: 0 2px; font-size: inherit; color: var(--c-primary-text); font-weight: 500; }
.mock-more .lib-link:hover { text-decoration: underline; }
.album-foot .more-dl { display: flex; align-items: center; justify-content: center; gap: 2px; height: 28px; margin-top: 6px; font-size: var(--fs-12); color: var(--c-text-3); border-radius: 8px; transition: color var(--dur-fast), background var(--dur-fast); }
.album-foot .more-dl:hover { color: var(--c-primary-text); background: var(--c-hover); }

.lib-main { flex: 1; min-width: 0; display: flex; flex-direction: column; background: var(--c-surface); container: libmain / inline-size; }
.lib-search { margin-left: auto; width: 272px; height: 34px; }
.lib-search .lib-clear { border: 0; background: var(--c-hover); width: 18px; height: 18px; border-radius: 50%; display: grid; place-items: center; color: var(--c-text-3); padding: 0; }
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
.lib-vpad { flex: none; pointer-events: none; }
.th, .unit { display: grid; grid-template-columns: 26px minmax(0, 1fr) 170px 150px 64px 18px; gap: 14px; align-items: center; }
.th { padding: 6px 12px; font-size: var(--fs-11); color: var(--c-text-3); border-bottom: 1px solid var(--c-divider); }
.unit { padding: 12px; border-radius: 12px; cursor: default; transition: background var(--dur-fast); content-visibility: auto; contain-intrinsic-size: auto 67px; }
.unit + .unit { box-shadow: inset 0 1px 0 var(--c-divider); }
.unit:hover { background: var(--c-bg); }
.unit.sel { background: var(--c-bg); box-shadow: 0 0 0 1px var(--c-border); }
.unit.sel + .unit { box-shadow: none; }
.unit .t b { display: block; font-family: var(--font-display); font-size: 17px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 1.4; }
.unit .t span { display: block; font-size: var(--fs-12); color: var(--c-text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.unit .t b .hot-tag { margin-left: 8px; height: 20px; vertical-align: 2px; font-family: var(--font-ui, inherit); font-style: normal; }
.unit:focus-visible { outline-offset: -2px; }
.unit .types { display: flex; gap: 4px; flex-wrap: wrap; }
.unit .last { font-size: var(--fs-13); color: var(--c-text-2); white-space: nowrap; }
.unit .chev { color: var(--c-text-4); }
.st { width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; }
.st.done { background: var(--c-correct-fill, var(--c-correct)); color: #fff; }
.st.done .ic { stroke-width: 2.4; }
.st.part { border: 1.5px solid var(--c-primary); }
.st.part::after { content: ""; width: 8px; height: 8px; border-radius: 50%; background: var(--c-primary); }
.st.none { border: 1.5px solid var(--n-300); }
.acc { display: grid; grid-template-columns: 28px 1fr 36px; gap: 6px; align-items: center; font-size: var(--fs-11); color: var(--c-text-3); }
.acc b { font-weight: 600; color: var(--c-text); text-align: right; font-variant-numeric: tabular-nums; }
.acc + .acc { margin-top: 3px; }
.acc .bar { height: 4px; }
.acc .acc-na { font-style: normal; font-size: var(--fs-11); color: var(--c-text-3); }
.acc-none { font-size: var(--fs-12); color: var(--c-text-3); }
.unit .t .types-inline { display: none; gap: 4px; flex-wrap: wrap; margin: 5px 0 1px; }
.row-menu { grid-column: 2 / -1; display: flex; gap: 8px; align-items: center; padding-top: 4px; }
.row-note { font-size: var(--fs-12); }
.lib-no-rows { padding: 40px 12px; text-align: center; color: var(--c-text-3); }
.hero .grow { min-width: 0; }
.hero .grow p { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* 窗口变窄时按题库主区的实际宽度收（侧栏、专辑栏宽度不变，按视口算会在 1280 左右溢出） */
@media (max-width: 1320px) {
  .albums { width: 224px; }
  .lib-search { width: 232px; }
}
.lib-albums-btn { display: none; }
@container libmain (max-width: 900px) {
  .hero { flex-wrap: wrap; gap: 14px 28px; padding-left: 28px; padding-right: 28px; padding-top: 28px; }
  .hero .grow { flex: 1 0 100%; }
  .hero .cta { margin-left: auto; max-width: 340px; }
  .list-head { flex-wrap: wrap; padding-left: 28px; padding-right: 28px; }
  .unit-table { padding-left: 16px; padding-right: 16px; }
  .th, .unit { grid-template-columns: 26px minmax(0, 1fr) 140px 52px 16px; }
  /* 窄宽放不下题型列：题型标签挪到标题下一行（“显示题型”开关仍然有效），不整列隐藏 */
  .th > :nth-child(3), .unit .types { display: none; }
  .unit .t .types-inline { display: flex; }
}
/* 手机竖屏：专辑和篇目分两屏，篇目行改成「标题 / 正确率」两行 */
@media (max-width: 720px) {
  .lib .m-hide { display: none; }
  .albums { width: 100%; border-right: 0; }
  .album { padding: 10px; min-height: 52px; }
  .album-foot { padding: 10px 16px; }
  .album-foot .btn { height: 44px; }
  .album-foot .more-dl { min-height: 44px; }
  .comp-x { width: 44px; height: 44px; }
  .lib-main .toolbar { height: auto; min-height: var(--titlebar-h); flex-wrap: wrap; padding: 6px 12px; row-gap: 4px; }
  .lib-albums-btn { display: inline-flex; min-height: 44px; padding: 0 10px 0 6px; }
  .lib-main .toolbar > .btn.icon { display: none; }
  .lib-main .toolbar h1 { flex: 1; font-size: var(--fs-15); }
  .lib-search { width: 100%; margin-left: 0; height: 44px; order: 5; }
  .lib-search .kbd { display: none; }
  .lib-search .lib-clear { width: 44px; height: 44px; margin-right: -8px; background: transparent; }
  .hero, .list-head { padding-left: 16px; padding-right: 16px; }
  .hero { padding-top: 18px; gap: 12px 20px; }
  .hero h2 { font-size: 24px; }
  .hero .cta { flex: 1 0 100%; min-width: 0; max-width: 100%; margin-left: 0; }
  .list-head { flex-wrap: wrap; gap: 10px; }
  .list-head .seg { flex: 1 0 100%; }
  .list-head .seg button { min-height: 44px; }
  .types-toggle { min-height: 44px; }
  .sort-wrap .btn { min-height: 44px; }
  .row-menu .btn { min-height: 44px; }
  .sort-menu { position: fixed; left: 16px; right: 16px; top: auto; width: auto; }
  .unit-table { padding-left: 8px; padding-right: 8px; }
  .th { display: none; }
  .unit { grid-template-columns: 22px minmax(0, 1fr) 16px; gap: 4px 10px; padding: 12px 8px; contain-intrinsic-size: auto 96px; }
  .unit > .t { grid-column: 2; }
  .unit > :nth-child(4) { grid-column: 2; grid-row: 2; }
  .unit .last { display: none; }
  .unit .chev { grid-column: 3; grid-row: 1; }
  .unit .t b { white-space: normal; font-size: 16px; }
  .unit .t span { white-space: normal; }
  .acc { grid-template-columns: 28px 1fr 40px; }
  .row-menu { grid-column: 1 / -1; grid-row: auto; flex-wrap: wrap; }
  .row-menu .grow { display: none; }
}
</style>
