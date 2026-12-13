<script setup lang="ts">
// 单词本：离线查词、词书全部词、生词本、错词本、已斩
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import WordCard from "@/vocab/WordCard.vue";
import { currentBook, loadVocab, searchWords, statusOf, unkill, vs, wrongIds, wrongLabel, type Entry, type Star } from "@/lib/vocab/store";
import { triggerVocabExportDownload, type VocabExportFormat, type VocabExportItem } from "@/lib/vocab/export";
import { isMastered } from "@/lib/vocab/fsrs";
import { meaningLine } from "@/lib/vocab/quiz";
import { useVirtualRows } from "@/lib/virtual";
import { toast } from "@/lib/overlay";

const route = useRoute();
const router = useRouter();
// 解析页「本篇不会的词 · 去单词本复习」带 ?words=a,b,c：生词本只看这些词
const wordsOf = (w: unknown) => String(w || "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
const only = ref<string[]>(wordsOf(route.query.words));
// 精读页「去复习」另带 ?unit=<文章 id>：来自这篇文章的生词也算
const unit = ref(String(route.query.unit || ""));
const filtering = computed(() => !!(only.value.length || unit.value));
const inFilter = (st: Star) => only.value.includes(st.word.toLowerCase()) || (!!unit.value && st.source?.unitId === unit.value);
function showAllStars() { only.value = []; unit.value = ""; const { words: _w, unit: _u, ...rest } = route.query; void _w; void _u; router.replace({ query: rest }); }
// 生词的出处原句与「回原文」（精读页加入的词带 unitId / sentenceIndex）
const srcLink = (s?: Star["source"]) => (s?.unitId ? `/intensive/${encodeURIComponent(s.unitId)}${s.sentenceIndex != null ? `?si=${s.sentenceIndex}` : ""}` : "");
// 查词不是一个标签：有关键词时显示搜索结果，清空后回到所选标签（默认词书）
const tabKeys = ["book", "star", "wrong", "mastered", "kill"];
const tabOf = (t: unknown) => (tabKeys.includes(String(t)) ? String(t) : "book");
const tab = ref(tabOf(route.query.tab));
const q = ref(String(route.query.q || ""));
const sel = ref<string>("");
// 手机竖屏（≤720px）列表和释义分两屏；桌面两栏同时显示，这个状态不起作用
const mDetail = ref(false);
const limit = ref(200);
onMounted(async () => { await loadVocab(); if (!sel.value) sel.value = rows.value[0]?.id || ""; });
watch(() => route.query, (v) => { if (v.tab) tab.value = tabOf(v.tab); if (v.q != null) q.value = String(v.q); only.value = wordsOf(v.words); unit.value = String(v.unit || ""); });
const rows = computed<{ id: string; e: Entry | null; word: string; extra?: string; src?: Star["source"] }[]>(() => {
  void vs.stamp; void vs.log.length; void Object.keys(vs.stars).length;
  if (q.value.trim()) return searchWords(q.value, 120).map((e) => ({ id: e.id, e, word: e.headword }));
  if (tab.value === "star") return Object.entries(vs.stars).filter(([, st]) => !filtering.value || inFilter(st)).sort((a, b) => b[1].at.localeCompare(a[1].at)).map(([k, s]) => ({ id: k, e: vs.byId[k] || null, word: s.word, extra: s.source?.title, src: s.source }));
  if (tab.value === "wrong") return wrongIds().map((id) => ({ id, e: vs.byId[id], word: vs.byId[id].headword, extra: wrongLabel(id) }));
  // 已掌握：与首页“已掌握”数字同口径（当前词书里稳定性 ≥ 21 天或已斩的词）
  if (tab.value === "mastered") { const b = currentBook(); return ((b && vs.entries[b.packId]) || []).filter((e) => isMastered(vs.cards[e.id])).map((e) => ({ id: e.id, e, word: e.headword })); }
  if (tab.value === "kill") return Object.values(vs.cards).filter((c) => c.mastered && vs.byId[c.id]).map((c) => ({ id: c.id, e: vs.byId[c.id], word: vs.byId[c.id].headword }));
  const b = currentBook();
  return ((b && vs.entries[b.packId]) || []).slice(0, limit.value).map((e) => ({ id: e.id, e, word: e.headword }));
});
const total = computed(() => (tab.value === "book" && !q.value.trim() ? (currentBook() && vs.entries[currentBook()!.packId]?.length) || 0 : rows.value.length));
const noBook = computed(() => vs.loaded && !currentBook() && !q.value.trim() && (tab.value === "book" || tab.value === "mastered"));
const cur = computed(() => rows.value.find((r) => r.id === sel.value) || rows.value[0]);
const tabs = [{ k: "book", l: "词书" }, { k: "star", l: "生词本" }, { k: "wrong", l: "错词本" }, { k: "mastered", l: "已掌握" }, { k: "kill", l: "已斩" }];

// 一键导出（覆盖当前筛选的全部单词，不受列表 200 行折叠上限截断）
const exportOpen = ref(false);
const exportWrap = ref<HTMLElement | null>(null);
const exportScopeLabel = computed(() => {
  if (q.value.trim()) return `查词「${q.value.trim()}」`;
  if (tab.value === "star" && filtering.value) return "生词本（当前筛选）";
  return tabs.find((t) => t.k === tab.value)?.l || "词书";
});
const exportItems = computed<VocabExportItem[]>(() => {
  void vs.stamp; void vs.log.length; void Object.keys(vs.stars).length; void vs.cardsRev;
  const toItem = (id: string, e: Entry | null, word: string, star?: Star | null): VocabExportItem => ({
    word,
    entry: e,
    card: vs.cards[id] || null,
    star: star ?? vs.stars[id] ?? null,
    statusLabel: e ? statusOf(id).label : "未收录",
    wrongLabel: wrongLabel(id)
  });
  if (q.value.trim()) return searchWords(q.value, 500).map((e) => toItem(e.id, e, e.headword));
  if (tab.value === "star") {
    return Object.entries(vs.stars)
      .filter(([, st]) => !filtering.value || inFilter(st))
      .sort((a, b) => b[1].at.localeCompare(a[1].at))
      .map(([k, s]) => toItem(k, vs.byId[k] || null, s.word, s));
  }
  if (tab.value === "wrong") return wrongIds().map((id) => toItem(id, vs.byId[id], vs.byId[id].headword));
  if (tab.value === "mastered") {
    const b = currentBook();
    return ((b && vs.entries[b.packId]) || []).filter((e) => isMastered(vs.cards[e.id])).map((e) => toItem(e.id, e, e.headword));
  }
  if (tab.value === "kill") {
    return Object.values(vs.cards).filter((c) => c.mastered && vs.byId[c.id]).map((c) => toItem(c.id, vs.byId[c.id], vs.byId[c.id].headword));
  }
  const b = currentBook();
  return ((b && vs.entries[b.packId]) || []).map((e) => toItem(e.id, e, e.headword));
});
function doExport(format: VocabExportFormat) {
  exportOpen.value = false;
  const items = exportItems.value;
  if (!items.length) {
    toast("当前列表为空，没有可导出的单词", "info");
    return;
  }
  const scopeKey = q.value.trim() ? "search" : tab.value;
  const { filename, count } = triggerVocabExportDownload(
    items,
    { title: exportScopeLabel.value, bookTitle: currentBook()?.book.title, scopeKey },
    format
  );
  const fmtLabel = format === "csv" ? "Anki CSV" : format === "anki-tsv" ? "Anki 制表符卡片" : "Markdown 讲义";
  toast(`已导出 ${count} 词为 ${fmtLabel}（${filename}）`, "ok");
}
function onDocClick(e: MouseEvent) {
  if (!exportOpen.value) return;
  if (exportWrap.value && !exportWrap.value.contains(e.target as Node)) exportOpen.value = false;
}
onMounted(() => document.addEventListener("click", onDocClick));
onBeforeUnmount(() => document.removeEventListener("click", onDocClick));

// 长列表窗口化：词书有几百上千个词，只渲染视口附近的行
const listEl = ref<HTMLElement | null>(null);
const vt = useVirtualRows({ count: () => rows.value.length, estimate: 60, scroller: listEl, overscan: 8, block: 120 });
const visRows = computed(() => vt.slice(rows.value));
watch(() => [tab.value, q.value, only.value.join(","), unit.value, limit.value], () => vt.reset());
function onRowsScroll() { vt.onScroll(); }
</script>

<template>
  <div class="vw">
    <div class="toolbar drag">
      <RouterLink to="/vocab" class="btn ghost sm icon" title="返回"><Icon name="chev-l" /></RouterLink>
      <h1 class="serif">单词本</h1>
      <label class="input search no-drag"><Icon name="search" size="sm" /><input v-model="q" aria-label="查词：英文、词形或中文释义" placeholder="查词：英文、词形或中文释义" spellcheck="false" /><button v-if="q" class="clear" title="清除，回到列表" @click="q = ''; sel = ''"><Icon name="x" size="xs" /></button></label>
      <div ref="exportWrap" class="vw-export no-drag">
        <button class="btn sm vw-export-btn" :disabled="!exportItems.length" :aria-expanded="exportOpen" aria-haspopup="menu" :title="`导出当前「${exportScopeLabel}」（${exportItems.length} 词）`" @click.stop="exportOpen = !exportOpen">
          <Icon name="download" size="sm" /><span>导出</span><span v-if="exportItems.length" class="num vw-export-cnt">{{ exportItems.length }}</span>
        </button>
        <div v-if="exportOpen" class="vw-export-menu" role="menu">
          <div class="vw-export-head">导出「{{ exportScopeLabel }}」· {{ exportItems.length }} 词</div>
          <button class="vw-export-opt" role="menuitem" @click="doExport('csv')">
            <Icon name="list" size="sm" />
            <div><b>Anki / Excel 表格（.csv）</b><span>UTF-8 BOM 防乱码 · 含音标/释义/例句/助记/标签</span></div>
          </button>
          <button class="vw-export-opt" role="menuitem" @click="doExport('anki-tsv')">
            <Icon name="words" size="sm" />
            <div><b>Anki 制表符卡片（.tsv）</b><span>自带 Anki 导卡头 · 一键导入牌组</span></div>
          </button>
          <button class="vw-export-opt" role="menuitem" @click="doExport('markdown')">
            <Icon name="note" size="sm" />
            <div><b>Markdown 学习讲义（.md）</b><span>含速查总表与逐词精讲 · 适配 Notion / Obsidian</span></div>
          </button>
        </div>
      </div>
    </div>
    <div class="vw-body" :class="{ 'm-detail': mDetail }">
      <section class="vw-list">
        <div class="vw-head">
          <div v-if="!q.trim()" class="seg sm"><button v-for="t in tabs" :key="t.k" :class="{ on: tab === t.k }" @click="tab = t.k; sel = ''">{{ t.l }}</button></div>
          <span v-else class="muted">“{{ q }}” 的结果</span>
          <span class="grow" /><span class="muted num">{{ total }} 词</span>
        </div>
        <p v-if="tab === 'star' && filtering && !q.trim()" class="vw-only">只看本篇不会的词 · <button class="vw-only-all" @click="showAllStars">显示全部</button></p>
        <div ref="listEl" class="vw-rows" @scroll.passive="onRowsScroll">
          <div v-if="visRows.rows.length" class="vw-vpad" :style="{ height: vt.topPad + 'px' }" aria-hidden="true" />
          <button v-for="(r, i) in visRows.rows" :key="r.id" class="vw-row" :data-vrow="visRows.start + i" :class="{ on: cur?.id === r.id }" @click="sel = r.id; mDetail = true">
            <div class="grow"><b class="serif">{{ r.word }}</b><span class="ellipsis">{{ r.e ? meaningLine(r.e, 2) : "词书里没有这个词" }}</span></div>
            <span v-if="r.extra" class="muted ex2">{{ r.extra }}</span>
            <span v-if="r.e && statusOf(r.id).label !== '未学'" class="tag" :class="statusOf(r.id).cls === 'ok' ? 'ok' : statusOf(r.id).cls === 'kill' ? 'primary' : ''">{{ statusOf(r.id).label }}</span>
          </button>
          <div v-if="vt.bottomPad > 0" class="vw-vpad" :style="{ height: vt.bottomPad + 'px' }" aria-hidden="true" />
          <button v-if="tab === 'book' && !q.trim() && total > limit" class="btn ghost sm more" @click="limit += 300">再显示 300 个</button>
          <EmptyState v-if="vs.loaded && !rows.length" :icon="tab === 'wrong' ? 'check' : 'words'" :title="noBook ? '还没有词书' : q ? '没有找到' : tab === 'star' ? '生词本是空的' : tab === 'wrong' ? '还没有错词' : tab === 'kill' ? '还没有斩过的词' : tab === 'mastered' ? '还没有掌握的词' : '没有词'"
            :body="noBook ? '先在单词首页下载一本词书，下载后离线可用。' : tab === 'star' ? '做题或看解析时选中一个单词，点“查词”，就能一键加入生词本。' : ''"><RouterLink v-if="noBook" to="/vocab" class="btn primary sm">去选词书</RouterLink></EmptyState>
        </div>
      </section>
      <section class="vw-detail">
        <button class="btn ghost sm vw-mback" @click="mDetail = false"><Icon name="chev-l" />返回列表</button>
        <div v-if="cur?.e" class="card vw-card">
          <WordCard :key="cur.e.id" :entry="cur.e" />
          <div v-if="vs.cards[cur.e.id]?.mastered" class="row gap-2 unkill"><span class="muted">这个词已斩，不会出现在复习里。</span><button class="btn sm" @click="unkill(cur.e.id)">恢复复习</button></div>
        </div>
        <EmptyState v-else-if="cur" icon="words" :title="cur.word" body="已安装的词书里没有这个词。装上更大的词书（如基础词 NGSL）后会自动出现释义。" />
        <div v-if="tab === 'star' && cur?.src?.text" class="vw-src">
          <p class="vw-src-label">出处<template v-if="cur.src.title"> · {{ cur.src.title }}</template></p>
          <p class="vw-src-text serif">{{ cur.src.text }}</p>
          <RouterLink v-if="srcLink(cur.src)" :to="srcLink(cur.src)" class="vw-src-go">回原文<Icon name="chev-r" size="xs" /></RouterLink>
        </div>
        <div v-else-if="!cur && vs.loaded" class="vw-blank"><Icon name="words" size="xl" /><p>左边选一个词，这里显示释义、例句和真题出处。</p></div>
      </section>
    </div>
  </div>
</template>

<style>
.vw { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.vw .toolbar { gap: 8px; } .vw .toolbar h1 { margin-left: 4px; }
.vw .toolbar .search { margin-left: auto; width: 300px; height: 34px; }
.vw .toolbar .search .clear { border: 0; background: var(--c-selected); color: var(--c-text-2); width: 18px; height: 18px; border-radius: 50%; display: grid; place-items: center; padding: 0; flex: none; }
.vw .toolbar .search .clear:hover { color: var(--c-text); }
.vw-export { position: relative; flex: none; }
.vw-export-btn { gap: 5px; }
.vw-export-cnt { font-size: var(--fs-11); color: var(--c-text-3); }
.vw-export-menu { position: absolute; right: 0; top: calc(100% + 6px); z-index: 50; min-width: 280px; padding: 6px; border-radius: var(--r-lg); border: 1px solid var(--c-border); background: var(--c-surface); box-shadow: var(--sh-pop); display: flex; flex-direction: column; gap: 2px; }
.vw-export-head { padding: 6px 10px 6px; font-size: var(--fs-11); color: var(--c-text-3); border-bottom: 1px solid var(--c-divider); margin-bottom: 4px; }
.vw-export-opt { display: flex; align-items: flex-start; gap: 10px; width: 100%; padding: 8px 10px; border: 0; border-radius: var(--r-md); background: transparent; text-align: left; color: var(--c-text); transition: background var(--dur-fast) var(--ease); }
.vw-export-opt:hover { background: var(--c-hover); }
.vw-export-opt .ic { margin-top: 2px; color: var(--c-primary-text); flex: none; }
.vw-export-opt b { display: block; font-size: var(--fs-13); font-weight: 500; line-height: 1.35; }
.vw-export-opt span { display: block; font-size: var(--fs-11); color: var(--c-text-3); line-height: 1.4; margin-top: 1px; }
.vw-body { flex: 1; min-height: 0; display: flex; }
.vw-list { width: 380px; flex: none; border-right: 1px solid var(--c-divider); display: flex; flex-direction: column; background: var(--c-bg); }
.vw-head { display: flex; align-items: center; gap: 8px; padding: 12px 14px 10px; font-size: var(--fs-12); }
.vw-src { max-width: 760px; margin: 16px auto 0; padding: 16px 20px; border-radius: var(--r-lg); background: var(--c-surface-3); }
.vw-src-label { font-size: var(--fs-12); color: var(--c-text-3); }
.vw-src-text { margin-top: 6px; font-size: 16px; line-height: 1.6; color: var(--c-text); user-select: text; }
.vw-src-go { display: inline-flex; align-items: center; gap: 2px; margin-top: 8px; font-size: var(--fs-12); color: var(--c-primary-text); }
.vw-src-go:hover { text-decoration: underline; }
.vw-only { margin: -4px 14px 8px; font-size: var(--fs-12); color: var(--c-text-2); }
.vw-only-all { border: 0; background: none; padding: 0; color: var(--c-primary-text); font-size: inherit; cursor: pointer; }
.vw-only-all:hover { text-decoration: underline; }
.vw-rows { flex: 1; overflow: auto; padding: 0 8px 20px; }
.vw-vpad { flex: none; pointer-events: none; }
.vw-row { display: flex; align-items: center; gap: 10px; width: 100%; padding: 9px 12px; border: 0; background: transparent; border-radius: 12px; text-align: left; transition: background var(--dur-fast) var(--ease); content-visibility: auto; contain-intrinsic-size: auto 60px; }
.vw-row:hover { background: var(--c-hover); }
.vw-row.on { background: var(--c-surface-3); }
.vw-row .grow { display: flex; flex-direction: column; min-width: 0; }
.vw-row b { font-size: 17px; font-weight: 500; line-height: 1.35; }
.vw-row .ellipsis { font-size: var(--fs-12); color: var(--c-text-3); }
.vw-row .ex2 { font-size: var(--fs-11); white-space: nowrap; max-width: 120px; overflow: hidden; text-overflow: ellipsis; }
.vw-rows .more { width: 100%; margin-top: 6px; }
.vw-detail { flex: 1; min-width: 0; overflow: auto; padding: 28px 36px 60px; background: var(--c-surface); }
.vw-card { max-width: 760px; margin: 0 auto; padding: 28px 32px; }
.unkill { margin-top: 16px; font-size: var(--fs-12); }
.vw-blank { height: 100%; min-height: 240px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; color: var(--c-text-4); text-align: center; }
.vw-blank p { font-size: var(--fs-13); color: var(--c-text-3); }
.vw-mback { display: none; }
/* 桌面窄窗口（最小 1024 宽）：列表收窄，给释义多留地方 */
@media (max-width: 1180px) and (min-width: 721px) {
  .vw-list { width: 320px; }
  .vw-detail { padding: 20px 20px 48px; }
  .vw-card { padding: 24px 24px; }
}
/* 手机竖屏（≤720px）：列表 ⇄ 释义两屏 */
@media (max-width: 720px) {
  .vw-list { width: 100%; border-right: 0; }
  .vw-body:not(.m-detail) .vw-detail, .vw-body.m-detail .vw-list { display: none; }
  .vw-detail { padding: 8px 12px 40px; }
  .vw-mback { display: inline-flex; margin: 0 0 8px -6px; }
  .vw-card { padding: 18px 16px; }
  .vw-row { min-height: 52px; }
  .vw .toolbar { height: auto; min-height: var(--titlebar-h); flex-wrap: wrap; padding-top: 6px; padding-bottom: 6px; }
  .vw .toolbar h1 { flex: 1; white-space: nowrap; }
  .vw .toolbar .search { width: 100%; margin-left: 0; height: 40px; order: 5; }
  .vw .toolbar .search .clear { width: 32px; height: 32px; }
  .vw-export-menu { right: 0; min-width: min(280px, calc(100vw - 24px)); }
  .vw-head { flex-wrap: wrap; padding: 10px 12px 8px; }
}
</style>
