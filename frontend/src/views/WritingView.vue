<script setup lang="ts">
// 写作目录：专辑、题型筛选、题卡（已写过/上次分数）、历史
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import { authState } from "@/lib/auth";
import { fmtBand } from "@/lib/band";
import { cloudSync } from "@/lib/cloudSync";
import { kvGet } from "@/lib/kv";
import { currentDraftOwner, draftSessionState, reconcileDraftOwner } from "@/lib/drafts";
import { albumUnits, albums, isWritingOwnershipError, loadWritingHistory, thumbOf, writeDrafts, writingErrorInfo, type WAlbum, type WRecord, type WUnitRow } from "@/lib/writing";
import { computeWritingSummary } from "@/lib/writingDiff";
import { albumName, bytes, dateTime, fmtMinutes } from "@/lib/format";
import { loadPacks } from "@/lib/library";
import { toast } from "@/lib/overlay";
import { IS_WEB } from "@/web/session";

const router = useRouter(); const route = useRoute();
// 上次看的题集：做完题、从复盘页返回时回到同一个题集（只是界面偏好，存不了就算了）
const ALBUM_KEY = "trainer.writing.album";
function lastAlbum() { try { return localStorage.getItem(ALBUM_KEY) || ""; } catch { return ""; } }
const s = reactive({
  loading: true,
  albums: [] as WAlbum[],
  album: String(route.query.set || lastAlbum()),
  drafts: writeDrafts(),
  units: {} as Record<string, WUnitRow[]>,
  tabs: {} as Record<string, { code: string; label: string; count: number }[]>,
  tab: "all",
  hist: [] as WRecord[],
  histLoading: true,
  histErr: "",
  histCanRetry: false,
  view: (route.query.view === "history" ? "history" : "cards") as "cards" | "history",
  q: ""
});
// 当前视图写进地址（复盘页返回时回到进入前的「我的作文」）
function setView(v: "cards" | "history") { s.view = v; router.replace({ query: { ...route.query, view: v === "history" ? "history" : undefined } }); }

let sessionEpoch = 0;
let histSeq = 0;
let catalogSeq = 0;
let unmounted = false;
let lastOwner = currentDraftOwner();
let lastSwitchSeq = cloudSync.accountSwitchSeq;

function readTargetBand(p?: { targetBand?: { writing?: number | null; overall?: number | null } } | null): number | null {
  const v = p?.targetBand?.writing ?? p?.targetBand?.overall;
  return v != null && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null;
}
const targetBand = ref<number | null>(null);

function isSessionCurrent(myEpoch: number, myOwner: string | null, mySwitchSeq: number): boolean {
  return !unmounted &&
    myEpoch === sessionEpoch &&
    !draftSessionState.stale &&
    cloudSync.accountSwitchSeq === mySwitchSeq &&
    currentDraftOwner() === myOwner;
}

async function loadTargetBand() {
  const myEpoch = sessionEpoch;
  const myOwner = currentDraftOwner();
  const mySwitchSeq = cloudSync.accountSwitchSeq;
  if (draftSessionState.stale) {
    targetBand.value = null;
    return;
  }
  try {
    let profile: { targetBand?: { writing?: number | null; overall?: number | null } } | null = null;
    let bridgeTried = false;
    const bridgeCoach = (typeof window !== "undefined" ? (window.trainer as any)?.coach : null);
    if (bridgeCoach && typeof bridgeCoach.getProfile === "function") {
      bridgeTried = true;
      const raw = await bridgeCoach.getProfile().catch(() => null);
      profile = raw?.profile !== undefined ? raw.profile : raw ?? null;
    }
    if (!profile && !bridgeTried) {
      profile = await kvGet<{ targetBand?: { writing?: number | null; overall?: number | null } } | null>("coach:profile", null);
    }
    if (!profile && typeof localStorage !== "undefined") {
      try {
        const mockRaw = JSON.parse(localStorage.getItem("trainer.coachMock.v1") || "null");
        if (mockRaw?.profile) profile = mockRaw.profile;
      } catch { /* ignore */ }
    }
    if (!isSessionCurrent(myEpoch, myOwner, mySwitchSeq)) return;
    targetBand.value = readTargetBand(profile);
  } catch { /* 忽略目标读取失败 */ }
}

async function loadHistory() {
  const mySeq = ++histSeq;
  const myEpoch = sessionEpoch;
  const myOwner = currentDraftOwner();
  const mySwitchSeq = cloudSync.accountSwitchSeq;
  if (draftSessionState.stale) {
    s.hist = [];
    s.drafts = {};
    s.histLoading = false;
    s.histErr = "当前账号已在其他标签页退出或切换，请刷新页面后查看。";
    s.histCanRetry = false;
    return;
  }
  const rec = reconcileDraftOwner();
  if (!rec.allowed && rec.reason === "unconfirmed_identity") {
    s.histLoading = true;
    s.histErr = "";
    s.histCanRetry = false;
    return;
  }
  s.histLoading = true;
  s.histErr = "";
  s.histCanRetry = false;
  try {
    const list = await loadWritingHistory();
    if (mySeq !== histSeq || !isSessionCurrent(myEpoch, myOwner, mySwitchSeq)) return;
    s.hist = list;
    s.histErr = "";
    s.histCanRetry = false;
  } catch (e: any) {
    if (mySeq !== histSeq || unmounted || myEpoch !== sessionEpoch || cloudSync.accountSwitchSeq !== mySwitchSeq) return;
    if (draftSessionState.stale) {
      s.hist = [];
      s.drafts = {};
      s.histErr = "当前账号已在其他标签页退出或切换，请刷新页面后查看。";
      s.histCanRetry = false;
      return;
    }
    if (isWritingOwnershipError(e)) {
      if (currentDraftOwner() !== myOwner) return;
      s.histErr = "当前账号状态正在切换或已变更，请稍后重试。";
      s.histCanRetry = true;
      return;
    }
    const info = writingErrorInfo(e, "暂时无法读取作文记录，请稍后重试");
    s.histErr = info.text;
    s.histCanRetry = info.kind !== "auth";
  } finally {
    if (!unmounted && mySeq === histSeq && myEpoch === sessionEpoch) s.histLoading = false;
  }
}

async function loadCatalog() {
  const mySeq = ++catalogSeq;
  try {
    const list = await albums();
    if (unmounted || mySeq !== catalogSeq) return;
    s.albums = list;
    await Promise.all(list.map(async (a) => {
      const r = await albumUnits(a.id);
      if (unmounted || mySeq !== catalogSeq) return;
      s.units[a.id] = r.list;
      s.tabs[a.id] = r.tabs;
    }));
    if (unmounted || mySeq !== catalogSeq) return;
    // 回到进入前看的题集（地址里的 ?set=）；没有或已失效时，优先有草稿的题集，再取第一个
    if (!groups.value.some((g) => g.key === s.album)) {
      s.album = groups.value.find((g) => unitsOf(g.key).some((u) => s.drafts[u.id]))?.key || groups.value[0]?.key || "";
    }
  } catch { /* 没有写作题 */ }
  if (unmounted || mySeq !== catalogSeq) return;
  s.loading = false;
  if (!s.albums.length && !IS_WEB) findStarter();
}
function retryCatalog() {
  s.loading = true;
  void loadCatalog();
}

async function load() {
  s.drafts = writeDrafts();
  void loadTargetBand();
  await Promise.all([loadCatalog(), loadHistory()]);
}

watch(
  () => [authState.status, authState.user?.id ?? "", authState.user?.phone ?? "", cloudSync.accountSwitchSeq, draftSessionState.stale] as const,
  ([status, _uid, _phone, switchSeq, stale]) => {
    if (unmounted) return;
    const nextOwner = currentDraftOwner();
    const seqChanged = switchSeq !== lastSwitchSeq;
    const ownerChanged = nextOwner !== lastOwner;
    lastSwitchSeq = switchSeq;
    if (stale) {
      sessionEpoch += 1;
      histSeq += 1;
      lastOwner = nextOwner;
      s.hist = [];
      s.drafts = {};
      targetBand.value = null;
      s.histLoading = false;
      s.histErr = "当前账号已在其他标签页退出或切换，请刷新页面后查看。";
      s.histCanRetry = false;
      return;
    }
    if (seqChanged || ownerChanged) {
      sessionEpoch += 1;
      histSeq += 1;
      lastOwner = nextOwner;
      s.hist = [];
      s.histErr = "";
      s.histCanRetry = false;
      targetBand.value = null;
      s.drafts = writeDrafts();
      if (status === "signedIn" || status === "offline" || status === "guest") {
        void loadTargetBand();
        void loadHistory();
      } else if (status === "expired") {
        s.histLoading = false;
        s.histErr = "登录已失效，重新登录后可查看作文记录";
        s.histCanRetry = false;
      }
    }
  },
  { flush: "sync" }
);

watch(
  () => cloudSync.dataVersion,
  (v, prev) => {
    if (unmounted || v === prev || draftSessionState.stale) return;
    s.drafts = writeDrafts();
    void loadHistory();
  }
);

onMounted(load);
// 题集：高频题各自一组；只有一两题的“原创模考”合并成一组「模考」，不再和 251 题的高频卡一样大
const groups = computed(() => {
  const out: { key: string; label: string; ids: string[] }[] = [];
  const mock = s.albums.filter((a) => /模考/.test(a.title));
  // 题包名里的「（123 题）」和后面的数字徽标重复，去掉
  for (const a of s.albums) if (!mock.includes(a)) out.push({ key: a.id, label: albumName(a.title).replace(/^写作\s*·\s*/, "").replace(/\s*[（(]\d+\s*题[)）]\s*$/, ""), ids: [a.id] });
  if (mock.length) out.push({ key: "mock", label: "模考", ids: mock.map((a) => a.id) });
  return out;
});
const group = computed(() => groups.value.find((g) => g.key === s.album));
function setAlbum(key: string) {
  s.album = key; s.tab = "all";
  try { localStorage.setItem(ALBUM_KEY, key); } catch { /* 存储不可用 */ }
  router.replace({ query: { ...route.query, set: key || undefined } });
}
/** 没交卷的作文（全部题集），新的在前 */
const draftRows = computed(() => groups.value.flatMap((g) => unitsOf(g.key)).filter((u) => s.drafts[u.id]).sort((a, b) => s.drafts[b.id].savedAt - s.drafts[a.id].savedAt));
const unitsOf = (key: string) => (groups.value.find((g) => g.key === key)?.ids || []).flatMap((id) => s.units[id] || []);
const tabsOf = (key: string) => {
  const m = new Map<string, { code: string; label: string; count: number }>();
  for (const id of groups.value.find((g) => g.key === key)?.ids || []) for (const t of s.tabs[id] || []) { const x = m.get(t.code); if (x) x.count += t.count; else m.set(t.code, { ...t }); }
  return [...m.values()];
};
const rows = computed(() => unitsOf(s.album).filter((u) => (s.tab === "all" || u.writingTaskType === s.tab) && (!s.q || `${u.title} ${u.titleZh}`.toLowerCase().includes(s.q.toLowerCase()))));
const summary = computed(() => computeWritingSummary(s.hist, targetBand.value));
const latestByUnitId = computed(() => {
  const map = new Map<string, WRecord>();
  for (const h of s.hist) {
    if (h.unitId && !map.has(h.unitId)) map.set(h.unitId, h);
  }
  return map;
});
const last = (id: string) => latestByUnitId.value.get(id);
const done = (key: string) => unitsOf(key).filter((u) => latestByUnitId.value.has(u.id)).length;
const unitTitleMap = computed(() => {
  const m = new Map<string, string>();
  for (const list of Object.values(s.units)) {
    for (const u of list) {
      const t = u.titleZh || u.title;
      if (u.id && t && !m.has(u.id)) m.set(u.id, t);
    }
  }
  return m;
});
const histTitle = (h: WRecord) => h.title || unitTitleMap.value.get(h.unitId) || (h.unitId ? `写作题 ${h.unitId}` : "未命名作文");
function openReview(h: WRecord) {
  if (!h.attemptId) return;
  router.push({ path: `/write/review/${h.attemptId}`, query: { from: "history" } });
}
// 题型的通用说法（悬停说明）：“好坏型”“混搭型”是机经里的叫法
const TYPE_HINT: Record<string, string> = {
  观点型: "同意或不同意 · Agree or disagree / To what extent", 讨论型: "讨论双方观点 · Discuss both views and give your opinion",
  报告型: "问题、原因与对策 · Problem / cause / solution", 混搭型: "双问题 · 一道题里问两个问题",
  比较型: "利大于弊吗 · Do the advantages outweigh the disadvantages?", 好坏型: "优缺点 · Advantages and disadvantages"
};
const taskTag = (u: WUnitRow) => (u.writingTaskType?.startsWith("task1") ? "Task 1 · 小作文" : "Task 2 · 大作文");

// 空状态：直接单个下载「写作 · 大作文高频」（约 1 MB），不用先去题包页
const bridge = window.trainer?.bank;
const starter = reactive({ pack: null as BankPack | null, job: null as BankJob | null, checked: false });
async function findStarter() {
  if (!bridge) { starter.checked = true; return; }
  try { const r = await bridge.catalog(); const ws = (r.packs || []).filter((p) => p.category === "写作" && !p.locked); starter.pack = ws.find((p) => p.id === "writing-task2") || ws.sort((a, b) => a.sizeBytes - b.sizeBytes)[0] || null; }
  catch { starter.pack = null; }
  starter.checked = true;
}
async function getStarter() {
  if (!bridge || !starter.pack) return;
  const r = await bridge.download(JSON.parse(JSON.stringify(starter.pack)));
  if (!r.ok) toast(r.error || "无法开始下载", "error"); else if (r.job) starter.job = r.job;
}
const off = bridge?.onProgress(async (j) => {
  if (!starter.pack || j.id !== starter.pack.id) return;
  starter.job = j.state === "cancelled" ? null : j;
  if (j.state === "done") { toast(`「${j.name}」已安装`, "ok"); starter.job = null; await loadPacks().catch(() => null); s.loading = true; await load(); }
  else if (j.state === "error") toast(`下载失败：${j.error}`, "error");
});
onBeforeUnmount(() => {
  unmounted = true;
  sessionEpoch += 1;
  histSeq += 1;
  catalogSeq += 1;
  off?.();
});
</script>

<template>
  <div class="wv-page">
    <div class="toolbar drag"><h1 class="serif">写作</h1>
      <div class="seg no-drag wv-tabs"><button :class="{ on: s.view === 'cards' }" @click="setView('cards')">题目</button><button :class="{ on: s.view === 'history' }" @click="setView('history')">我的作文<em v-if="s.hist.length">{{ s.hist.length }}</em></button></div>
    </div>
    <div class="wv-scroll">
      <div v-if="s.view === 'cards' && s.loading && !s.albums.length" class="wv-inner wv-skel" aria-busy="true" aria-label="正在加载写作题目">
        <div class="wv-skel-bar">
          <div class="skel" style="width: 220px; height: 34px" />
          <div class="skel" style="width: 120px; height: 22px" />
        </div>
        <div class="wv-grid">
          <div v-for="n in 6" :key="n" class="wcard2 wv-skel-card">
            <div class="skel" style="width: 84px; height: 22px" />
            <div class="skel" style="width: 78%; height: 22px" />
            <div class="skel" style="width: 100%; height: 14px" />
            <div class="skel" style="width: 86%; height: 14px" />
          </div>
        </div>
      </div>
      <div v-else-if="s.view === 'cards' && !s.loading && !s.albums.length" class="wv-empty">
        <EmptyState
          v-if="IS_WEB"
          icon="pen"
          title="暂时没有加载到写作题目"
          body="请检查网络连接后刷新重试；题目加载后即可计时写作并使用 AI 改卷。"
        >
          <button type="button" class="btn primary lg" @click="retryCatalog"><Icon name="refresh" />刷新重试</button>
        </EmptyState>
        <EmptyState v-else icon="pen" title="还没有写作题包" body="装一个写作题包就能开始写，断网也能练；交卷后可以用 AI 改卷。">
          <template v-if="starter.pack">
            <button v-if="!starter.job" class="btn primary lg" @click="getStarter"><Icon name="download" />下载 {{ starter.pack.name }}（{{ bytes(starter.pack.sizeBytes) }}）</button>
            <span v-else class="wv-job num">{{ starter.job.state === "downloading" ? `正在下载 ${starter.job.total ? Math.round((starter.job.received / starter.job.total) * 100) : 0}%` : starter.job.state === "error" ? `出错了：${starter.job.error}` : "正在校验并安装…" }}</span>
            <RouterLink to="/downloads?cat=写作" class="btn lg">全部写作题包</RouterLink>
          </template>
          <RouterLink v-else-if="starter.checked" to="/downloads?cat=写作" class="btn primary lg"><Icon name="download" />去装写作题包</RouterLink>
        </EmptyState>
      </div>
      <div v-else-if="s.view === 'cards'" class="wv-inner">
        <section v-if="!s.histErr && s.hist.length" class="wvs-strip" aria-label="写作练习统计摘要" data-wv-summary>
          <div class="wvs-tile">
            <span class="wvs-k">已练篇数</span>
            <b class="wvs-v serif num">{{ summary.totalCount }} <small>篇</small></b>
            <span class="wvs-sub num">AI 已改卷 {{ summary.gradedCount }} 篇</span>
          </div>
          <div class="wvs-tile">
            <span class="wvs-k">Task 1 均分</span>
            <b class="wvs-v serif num">{{ summary.task1Avg != null ? `约 ${fmtBand(summary.task1Avg)}` : "—" }}</b>
            <span class="wvs-sub num">{{ summary.task1Count ? `已写 ${summary.task1Count} 篇` : "暂未练习" }}</span>
          </div>
          <div class="wvs-tile">
            <span class="wvs-k">Task 2 均分</span>
            <b class="wvs-v serif num">{{ summary.task2Avg != null ? `约 ${fmtBand(summary.task2Avg)}` : "—" }}</b>
            <span class="wvs-sub num">{{ summary.task2Count ? `已写 ${summary.task2Count} 篇` : "暂未练习" }}</span>
          </div>
          <div class="wvs-tile wvs-tile-accent">
            <span class="wvs-k">最高分 · 目标差距</span>
            <b class="wvs-v serif num">
              {{ summary.bestBand != null ? `约 ${fmtBand(summary.bestBand)}` : "待改卷" }}
              <small v-if="summary.latestBand != null && summary.latestBand !== summary.bestBand">最近 {{ fmtBand(summary.latestBand) }}</small>
            </b>
            <span class="wvs-sub num" :class="{ ok: summary.reachedTarget, gap: !summary.reachedTarget && summary.gapFromBest != null }">
              <template v-if="summary.targetBand != null && summary.bestBand != null">
                {{ summary.reachedTarget ? `已达目标 ${fmtBand(summary.targetBand)}` : `距目标 ${fmtBand(summary.targetBand)} 差 ${summary.gapFromBest!.toFixed(1)} 分` }}
              </template>
              <template v-else-if="summary.targetBand != null">目标 {{ fmtBand(summary.targetBand) }} 分</template>
              <template v-else>{{ summary.latestBand != null ? `最近一次约 ${fmtBand(summary.latestBand)}` : "交卷后可 AI 估分" }}</template>
            </span>
          </div>
        </section>
        <div class="row gap-3 wv-sets">
          <div class="seg wv-set-seg" role="tablist" aria-label="题集"><button v-for="g in groups" :key="g.key" role="tab" :aria-selected="g.key === s.album" :class="{ on: g.key === s.album }" @click="setAlbum(g.key)">{{ g.label }}<em class="num">{{ unitsOf(g.key).length }}</em></button></div>
          <span v-if="group" class="muted num wv-done">已写 {{ done(group.key) }} / {{ unitsOf(group.key).length }} 题</span>
        </div>
        <div class="row gap-3 wv-filter">
          <div class="seg sm"><button :class="{ on: s.tab === 'all' }" @click="s.tab = 'all'">全部<em>{{ unitsOf(s.album).length }}</em></button><button v-for="t in tabsOf(s.album)" :key="t.code" :class="{ on: s.tab === t.code }" :title="TYPE_HINT[t.label]" @click="s.tab = t.code">{{ t.label }}<em>{{ t.count }}</em></button></div>
          <span class="grow" />
          <label class="input sm-search"><Icon name="search" size="sm" /><input v-model="s.q" aria-label="搜索写作题目" placeholder="搜索题目" /></label>
        </div>
        <div v-if="draftRows.length" class="wv-drafts" role="region" aria-label="没写完的作文">
          <Icon name="pen" size="sm" /><b>没写完</b>
          <button v-for="u in draftRows.slice(0, 3)" :key="u.id" class="btn sm" :title="`接着写「${u.titleZh || u.title}」`" @click="router.push(`/write/${u.id}`)">{{ u.titleZh || u.title }}<span class="muted num">{{ s.drafts[u.id].words }} 词</span><Icon name="chev-r" size="xs" /></button>
          <span v-if="draftRows.length > 3" class="muted">等 {{ draftRows.length }} 篇</span>
        </div>
        <div class="wv-grid">
          <button v-for="u in rows" :key="u.id" class="wcard2" @click="router.push(`/write/${u.id}`)">
            <div v-if="thumbOf(u)" class="thumb"><img :src="thumbOf(u)!" alt="" loading="lazy" @error="($event.target as HTMLImageElement).parentElement!.style.display = 'none'" /></div>
            <div class="wc-body">
              <div class="row gap-2"><span class="tag" :title="TYPE_HINT[u.writingTaskTypeLabel || ''] || undefined">{{ u.writingTaskTypeLabel || (u.writingTaskType?.startsWith("task1") ? "小作文" : "大作文") }}</span><span v-if="s.drafts[u.id]" class="tag note"><Icon name="pen" size="xs" />草稿 · {{ s.drafts[u.id].words }} 词</span><span v-if="last(u.id)" class="tag ok"><Icon name="check" size="xs" />已写{{ last(u.id)?.band != null ? ` · 约 ${fmtBand(last(u.id)!.band!)} 分` : "" }}</span></div>
              <h3 class="serif">{{ u.titleZh || u.title }}</h3>
              <span class="wv-task">{{ taskTag(u) }}<template v-if="TYPE_HINT[u.writingTaskTypeLabel || '']"> · {{ TYPE_HINT[u.writingTaskTypeLabel || ""].split(" · ")[0] }}</template></span>
              <p class="ellipsis-3">{{ u.cardBodyText || u.title }}</p>
            </div>
          </button>
        </div>
        <EmptyState v-if="!rows.length && !s.loading" icon="search" title="没有符合的题目" body="换个关键词，或者切到“全部”。"><button class="btn" @click="s.q = ''; s.tab = 'all'">清除筛选</button></EmptyState>
      </div>
      <div v-else class="wv-inner">
        <section v-if="!s.histErr && s.hist.length" class="wvs-strip" aria-label="写作练习统计摘要" data-wv-summary>
          <div class="wvs-tile">
            <span class="wvs-k">已练篇数</span>
            <b class="wvs-v serif num">{{ summary.totalCount }} <small>篇</small></b>
            <span class="wvs-sub num">AI 已改卷 {{ summary.gradedCount }} 篇</span>
          </div>
          <div class="wvs-tile">
            <span class="wvs-k">Task 1 均分</span>
            <b class="wvs-v serif num">{{ summary.task1Avg != null ? `约 ${fmtBand(summary.task1Avg)}` : "—" }}</b>
            <span class="wvs-sub num">{{ summary.task1Count ? `已写 ${summary.task1Count} 篇` : "暂未练习" }}</span>
          </div>
          <div class="wvs-tile">
            <span class="wvs-k">Task 2 均分</span>
            <b class="wvs-v serif num">{{ summary.task2Avg != null ? `约 ${fmtBand(summary.task2Avg)}` : "—" }}</b>
            <span class="wvs-sub num">{{ summary.task2Count ? `已写 ${summary.task2Count} 篇` : "暂未练习" }}</span>
          </div>
          <div class="wvs-tile wvs-tile-accent">
            <span class="wvs-k">最高分 · 目标差距</span>
            <b class="wvs-v serif num">
              {{ summary.bestBand != null ? `约 ${fmtBand(summary.bestBand)}` : "待改卷" }}
              <small v-if="summary.latestBand != null && summary.latestBand !== summary.bestBand">最近 {{ fmtBand(summary.latestBand) }}</small>
            </b>
            <span class="wvs-sub num" :class="{ ok: summary.reachedTarget, gap: !summary.reachedTarget && summary.gapFromBest != null }">
              <template v-if="summary.targetBand != null && summary.bestBand != null">
                {{ summary.reachedTarget ? `已达目标 ${fmtBand(summary.targetBand)}` : `距目标 ${fmtBand(summary.targetBand)} 差 ${summary.gapFromBest!.toFixed(1)} 分` }}
              </template>
              <template v-else-if="summary.targetBand != null">目标 {{ fmtBand(summary.targetBand) }} 分</template>
              <template v-else>{{ summary.latestBand != null ? `最近一次约 ${fmtBand(summary.latestBand)}` : "交卷后可 AI 估分" }}</template>
            </span>
          </div>
        </section>
        <div class="card hist-list">
          <div v-if="s.histErr && s.hist.length" class="wv-hist-err" role="alert">
            <Icon name="info" size="sm" /><span class="grow">{{ s.histErr }}</span>
            <button v-if="s.histCanRetry" class="btn sm" :disabled="s.histLoading" @click="loadHistory">重试</button>
          </div>
          <button v-for="(h, idx) in s.hist" :key="h.attemptId || `${h.unitId}:${h.at}:${idx}`" class="hist-row2" :disabled="!h.attemptId" @click="openReview(h)">
            <span class="tag" :class="h.task === 'task1' ? 'note' : ''">{{ h.task === "task1" ? "小作文" : "大作文" }}</span>
            <b class="grow ellipsis serif">{{ histTitle(h) }}</b>
            <span class="hr-meta muted num">{{ h.words }} 词 · {{ h.elapsed < 60 ? "不到 1 分钟" : fmtMinutes(h.elapsed / 60) }}</span>
            <span class="hr-band num" :class="{ none: h.band == null }">{{ h.band != null ? `约 ${fmtBand(h.band)}` : "未改卷" }}</span>
            <span class="hr-date muted num">{{ dateTime(h.at) }}</span><Icon name="chev-r" size="sm" class="muted hr-chev" />
          </button>
          <EmptyState v-if="s.histErr && !s.hist.length" icon="info" title="暂时打不开作文记录" :body="s.histErr">
            <button v-if="s.histCanRetry" class="btn primary" :disabled="s.histLoading" @click="loadHistory">重试</button>
          </EmptyState>
          <div v-else-if="s.histLoading && !s.hist.length" class="wv-hist-loading" aria-busy="true">
            <div v-for="n in 4" :key="n" class="wv-hist-skel-row">
              <div class="skel" style="width: 52px; height: 22px" />
              <div class="skel grow" style="height: 18px" />
              <div class="skel" style="width: 64px; height: 18px" />
            </div>
            <span class="sr-only">正在载入作文记录…</span>
          </div>
          <EmptyState v-else-if="!s.hist.length" icon="pen" title="还没有写过作文" body="交卷后会出现在这里，可以随时用 AI 改卷。" />
        </div>
      </div>
    </div>
  </div>
</template>

<style>
.wv-page { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.wv-page .toolbar { padding-left: 28px; gap: 16px; } .wv-page .toolbar h1 { margin-left: 0; }
.wv-tabs button em { font-style: normal; color: var(--c-text-3); margin-left: 6px; font-size: var(--fs-12); font-variant-numeric: tabular-nums; }
.wv-scroll { flex: 1; overflow: auto; }
.wv-empty .empty { margin-top: 10vh; }
.wv-inner { max-width: 1120px; margin: 0 auto; padding: 24px 32px 60px; }
.wv-sets { margin-bottom: 14px; flex-wrap: wrap; }
.wv-set-seg button em, .wv-filter .seg button em { font-style: normal; color: var(--c-text-3); margin-left: 6px; font-size: var(--fs-12); font-variant-numeric: tabular-nums; }
.wv-done { font-size: var(--fs-12); }
.wv-drafts { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin: -4px 0 16px; padding: 10px 14px; border-radius: var(--r-lg); background: var(--c-primary-soft); color: var(--c-primary-text); font-size: var(--fs-13); }
.wv-drafts .btn { gap: 6px; max-width: 280px; }
.wv-drafts .btn .muted { font-size: var(--fs-12); }
.wv-task { font-size: var(--fs-12); color: var(--c-text-3); margin-top: -4px; }
.wv-job { align-self: center; font-size: var(--fs-13); color: var(--c-text-2); }
.wv-filter { margin-bottom: 16px; flex-wrap: wrap; }
.sm-search { height: 32px; width: 220px; }
.wv-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 14px; }
.wcard2 { text-align: left; border-radius: var(--r-xl); border: 1px solid var(--c-border); background: var(--c-surface); overflow: hidden; display: flex; flex-direction: column; padding: 0; transition: border-color var(--dur-fast) var(--ease), box-shadow var(--dur) var(--ease), transform var(--dur) var(--ease); }
.wcard2:hover { border-color: var(--c-border-strong); box-shadow: var(--sh-3); transform: translateY(-1px); }
.wcard2:active { transform: none; }
.wcard2 .thumb { height: 140px; background: #fff; display: grid; place-items: center; border-bottom: 1px solid var(--c-divider); overflow: hidden; }
:root[data-theme="dark"] .wcard2 .thumb { background: #F2F0EA; border-bottom-color: transparent; }
:root[data-theme="dark"] .wcard2 .thumb img { opacity: .92; }
.wcard2 .thumb img { max-width: 100%; max-height: 140px; object-fit: contain; }
.wc-body { padding: 14px 18px 18px; display: flex; flex-direction: column; gap: 8px; }
.wc-body h3 { font-size: 18px; font-weight: 500; line-height: 1.35; }
.ellipsis-3 { font-family: var(--font-read); font-size: 14px; color: var(--c-text-2); line-height: 1.6; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.wv-inner > .empty { margin-top: 40px; }
.hist-list { overflow: hidden; padding: 4px 0; }
/* 我的作文：各列定宽对齐（字数时长、分数、日期），「未改卷」不再撑高整行 */
.wv-page .hist-row2 { gap: 16px; min-height: 60px; padding: 12px 20px; transition: background var(--dur-fast) var(--ease); }
.wv-page .hist-row2:last-child { border-bottom: 0; }
.wv-page .hist-row2 .tag { width: 52px; justify-content: center; }
.wv-page .hr-meta { min-width: 112px; text-align: right; }
.wv-page .hr-band { min-width: 64px; text-align: right; font-family: var(--font-display); font-size: 19px; color: var(--c-primary-text); white-space: nowrap; }
.wv-page .hr-band.none { font-family: var(--font-ui); font-size: var(--fs-12); color: var(--c-text-3); }
.wv-page .hr-date { min-width: 76px; text-align: right; }
.wv-page .hr-chev { margin-left: -6px; }
.wv-page .hist-list > .empty { padding: 48px 24px; }
.wv-page .wv-hist-err { display: flex; align-items: center; gap: 10px; padding: 12px 20px; border-bottom: 1px solid var(--c-divider); background: var(--c-wrong-soft); color: var(--c-text); font-size: var(--fs-13); }
.wv-page .wv-hist-loading { padding: 12px 20px; display: flex; flex-direction: column; gap: 12px; }
.wv-page .wv-hist-skel-row { display: flex; align-items: center; gap: 14px; min-height: 44px; }
.wv-page .wv-skel-bar { display: flex; align-items: center; gap: 12px; margin-bottom: 16px; }
.wv-page .wv-skel-card { padding: 16px 18px; gap: 10px; pointer-events: none; }
@media (max-width: 720px) {
  .wv-page .toolbar { padding: 0 12px; gap: 10px; }
  .wv-page .wv-inner { padding: 14px 12px 48px; }
  .wv-page .wv-sets { gap: 8px; margin-bottom: 12px; }
  .wv-page .wv-filter { gap: 8px; margin-bottom: 12px; }
  .wv-page .sm-search { width: 100%; height: 40px; }
  .wv-page .wv-grid { grid-template-columns: 1fr; gap: 10px; }
  .wv-page .wv-drafts { padding: 10px 12px; gap: 6px; }
  .wv-page .wv-drafts .btn { max-width: 100%; min-height: 44px; }
  .wv-page .wv-hist-err { flex-wrap: wrap; padding: 10px 14px; }
  /* 手机端两行卡片布局：第 1 行「题型 + 标题 + 分数」，第 2 行「字数时长 + 日期」，彻底消除 408px 溢出 */
  .wv-page .hist-row2 {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto auto;
    align-items: center;
    gap: 6px 8px;
    padding: 12px 14px;
    min-height: 68px;
  }
  .wv-page .hist-row2 .tag { grid-column: 1; grid-row: 1; width: auto; }
  .wv-page .hist-row2 b {
    grid-column: 2;
    grid-row: 1;
    min-width: 0;
    white-space: normal;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    font-size: 15px;
    line-height: 1.4;
  }
  .wv-page .hist-row2 .hr-band { grid-column: 3; grid-row: 1; min-width: 0; text-align: right; font-size: 16px; }
  .wv-page .hist-row2 .hr-chev { grid-column: 4; grid-row: 1 / span 2; margin-left: 0; }
  .wv-page .hist-row2 .hr-meta { grid-column: 1 / span 2; grid-row: 2; min-width: 0; text-align: left; font-size: var(--fs-11); overflow: hidden; text-overflow: ellipsis; }
  .wv-page .hist-row2 .hr-date { grid-column: 3; grid-row: 2; min-width: 0; text-align: right; font-size: var(--fs-11); }
}
</style>

<style scoped>
.wvs-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 18px;
}

.wvs-tile {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 13px 16px;
  border-radius: var(--r-lg);
  background: var(--c-surface);
  border: 1px solid var(--c-border);
  min-width: 0;
}

.wvs-tile-accent {
  background: linear-gradient(180deg, var(--c-surface), color-mix(in srgb, var(--c-primary-soft) 36%, var(--c-surface)));
  border-color: color-mix(in srgb, var(--c-primary-soft-2) 65%, var(--c-border));
}

.wvs-k {
  font-size: var(--fs-12);
  color: var(--c-text-3);
}

.wvs-v {
  font-size: 22px;
  font-weight: var(--fw-medium);
  line-height: 1.2;
  color: var(--c-text);
  display: flex;
  align-items: baseline;
  gap: 6px;
  flex-wrap: wrap;
}

.wvs-v small {
  font-family: var(--font-ui);
  font-size: var(--fs-12);
  font-weight: var(--fw-regular);
  color: var(--c-text-3);
}

.wvs-sub {
  font-size: var(--fs-12);
  color: var(--c-text-3);
  line-height: 1.4;
}

.wvs-sub.ok {
  color: var(--c-correct-text);
  font-weight: var(--fw-medium);
}

.wvs-sub.gap {
  color: var(--c-primary-text);
  font-weight: var(--fw-medium);
}

@media (max-width: 820px) {
  .wvs-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 720px) {
  .wvs-strip {
    gap: 8px;
    margin-bottom: 14px;
  }

  .wvs-tile {
    padding: 11px 12px;
  }

  .wvs-v {
    font-size: 19px;
  }
}
</style>
