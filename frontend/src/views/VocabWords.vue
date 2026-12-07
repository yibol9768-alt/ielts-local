<script setup lang="ts">
// 单词本：离线查词、词书全部词、生词本、错词本、已斩
import { computed, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import WordCard from "@/vocab/WordCard.vue";
import { currentBook, loadVocab, searchWords, statusOf, unkill, vs, wrongIds, wrongLabel, type Entry } from "@/lib/vocab/store";
import { isMastered } from "@/lib/vocab/fsrs";
import { meaningLine } from "@/lib/vocab/quiz";

const route = useRoute();
// 查词不是一个标签：有关键词时显示搜索结果，清空后回到所选标签（默认词书）
const tabKeys = ["book", "star", "wrong", "mastered", "kill"];
const tabOf = (t: unknown) => (tabKeys.includes(String(t)) ? String(t) : "book");
const tab = ref(tabOf(route.query.tab));
const q = ref(String(route.query.q || ""));
const sel = ref<string>("");
const limit = ref(200);
onMounted(async () => { await loadVocab(); if (!sel.value) sel.value = rows.value[0]?.id || ""; });
watch(() => route.query, (v) => { if (v.tab) tab.value = tabOf(v.tab); if (v.q != null) q.value = String(v.q); });
const rows = computed<{ id: string; e: Entry | null; word: string; extra?: string }[]>(() => {
  void vs.stamp; void vs.log.length; void Object.keys(vs.stars).length;
  if (q.value.trim()) return searchWords(q.value, 120).map((e) => ({ id: e.id, e, word: e.headword }));
  if (tab.value === "star") return Object.entries(vs.stars).sort((a, b) => b[1].at.localeCompare(a[1].at)).map(([k, s]) => ({ id: k, e: vs.byId[k] || null, word: s.word, extra: s.source?.title }));
  if (tab.value === "wrong") return wrongIds().map((id) => ({ id, e: vs.byId[id], word: vs.byId[id].headword, extra: wrongLabel(id) }));
  // 已掌握：与首页“已掌握”数字同口径（当前词书里稳定性 ≥ 21 天或已斩的词）
  if (tab.value === "mastered") { const b = currentBook(); return ((b && vs.entries[b.packId]) || []).filter((e) => isMastered(vs.cards[e.id])).map((e) => ({ id: e.id, e, word: e.headword })); }
  if (tab.value === "kill") return Object.values(vs.cards).filter((c) => c.mastered && vs.byId[c.id]).map((c) => ({ id: c.id, e: vs.byId[c.id], word: vs.byId[c.id].headword }));
  const b = currentBook();
  return ((b && vs.entries[b.packId]) || []).slice(0, limit.value).map((e) => ({ id: e.id, e, word: e.headword }));
});
const total = computed(() => (tab.value === "book" && !q.value.trim() ? (currentBook() && vs.entries[currentBook()!.packId]?.length) || 0 : rows.value.length));
const cur = computed(() => rows.value.find((r) => r.id === sel.value) || rows.value[0]);
const tabs = [{ k: "book", l: "词书" }, { k: "star", l: "生词本" }, { k: "wrong", l: "错词本" }, { k: "mastered", l: "已掌握" }, { k: "kill", l: "已斩" }];
</script>

<template>
  <div class="vw">
    <div class="toolbar drag">
      <RouterLink to="/vocab" class="btn ghost sm icon" title="返回"><Icon name="chev-l" /></RouterLink>
      <h1 class="serif">单词本</h1>
      <label class="input search no-drag"><Icon name="search" size="sm" /><input v-model="q" placeholder="查词：英文、词形或中文释义" spellcheck="false" /><button v-if="q" class="clear" title="清除，回到列表" @click="q = ''; sel = ''"><Icon name="x" size="xs" /></button></label>
    </div>
    <div class="vw-body">
      <section class="vw-list">
        <div class="vw-head">
          <div v-if="!q.trim()" class="seg sm"><button v-for="t in tabs" :key="t.k" :class="{ on: tab === t.k }" @click="tab = t.k; sel = ''">{{ t.l }}</button></div>
          <span v-else class="muted">“{{ q }}” 的结果</span>
          <span class="grow" /><span class="muted num">{{ total }} 词</span>
        </div>
        <div class="vw-rows">
          <button v-for="r in rows" :key="r.id" class="vw-row" :class="{ on: cur?.id === r.id }" @click="sel = r.id">
            <div class="grow"><b class="serif">{{ r.word }}</b><span class="ellipsis">{{ r.e ? meaningLine(r.e, 2) : "词书里没有这个词" }}</span></div>
            <span v-if="r.extra" class="muted ex2">{{ r.extra }}</span>
            <span v-if="r.e && statusOf(r.id).label !== '未学'" class="tag" :class="statusOf(r.id).cls === 'ok' ? 'ok' : statusOf(r.id).cls === 'kill' ? 'primary' : ''">{{ statusOf(r.id).label }}</span>
          </button>
          <button v-if="tab === 'book' && !q.trim() && total > limit" class="btn ghost sm more" @click="limit += 300">再显示 300 个</button>
          <EmptyState v-if="vs.loaded && !rows.length" :icon="tab === 'wrong' ? 'check' : 'words'" :title="q ? '没有找到' : tab === 'star' ? '生词本是空的' : tab === 'wrong' ? '还没有错词' : tab === 'kill' ? '还没有斩过的词' : tab === 'mastered' ? '还没有掌握的词' : '没有词'"
            :body="tab === 'star' ? '做题或看解析时选中一个单词，点“查词”，就能一键加入生词本。' : ''" />
        </div>
      </section>
      <section class="vw-detail">
        <div v-if="cur?.e" class="card vw-card">
          <WordCard :key="cur.e.id" :entry="cur.e" />
          <div v-if="vs.cards[cur.e.id]?.mastered" class="row gap-2 unkill"><span class="muted">这个词已斩，不会出现在复习里。</span><button class="btn sm" @click="unkill(cur.e.id)">恢复复习</button></div>
        </div>
        <EmptyState v-else-if="cur" icon="words" :title="cur.word" body="已安装的词书里没有这个词。装上更大的词书（如基础词 NGSL）后会自动出现释义。" />
        <div v-else-if="vs.loaded" class="vw-blank"><Icon name="words" size="xl" /><p>左边选一个词，这里显示释义、例句和真题出处。</p></div>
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
.vw-body { flex: 1; min-height: 0; display: flex; }
.vw-list { width: 380px; flex: none; border-right: 1px solid var(--c-divider); display: flex; flex-direction: column; background: var(--c-bg); }
.vw-head { display: flex; align-items: center; gap: 8px; padding: 12px 14px 10px; font-size: var(--fs-12); }
.vw-rows { flex: 1; overflow: auto; padding: 0 8px 20px; }
.vw-row { display: flex; align-items: center; gap: 10px; width: 100%; padding: 9px 12px; border: 0; background: transparent; border-radius: 12px; text-align: left; transition: background var(--dur-fast) var(--ease); }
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
</style>
