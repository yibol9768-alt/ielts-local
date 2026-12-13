<script setup lang="ts">
// 错题本（报告 → 错题本，/stats?tab=mistakes）：阅读听力所有篇目里还没改对的错题，按篇目或题型分组。
// 每篇只看最近一次交卷：重做全对后自动移出。「标为已复盘」与解析页、计划排题共用主进程 exam-reviews 记录（复盘过的篇目不再进今天的复盘任务）。
// 全部错题专项重刷与离线导出（Markdown / Anki TSV / 打印 A4）100% 永久免费开放，不设任何付费墙。
// 查询参数：ch=reading|listening、type=<typeKey>（从能力画像弱项「查看全部 N 道错题」进来）、view=type、st=done。
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import { refreshToday } from "@/lib/coach";
import {
  buildDrillQueue,
  exportMistakesAnkiTsv,
  exportMistakesMarkdown,
  printMistakeSheet,
  saveDrillQueue,
  type DrillLimit
} from "@/lib/mistakeExport";
import {
  canUndo,
  fmtQNums,
  invalidateMistakes,
  loadMistakes,
  markReviewed,
  reviewed,
  unmarkReviewed,
  type MistakeQ,
  type MistakeSet
} from "@/lib/mistakes";
import { shortDate } from "@/lib/format";
import { toast } from "@/lib/overlay";

interface TypeRow {
  label: string;
  ws: MistakeQ[];
}

interface ByTypeSetEntry {
  set: MistakeSet;
  nums: string[];
  ws: MistakeQ[];
  first: MistakeQ;
}

interface ByTypeGroup {
  key: string;
  typeKey: string;
  label: string;
  channel: "reading" | "listening";
  n: number;
  sets: ByTypeSetEntry[];
}

const TYPE_BATCH_SIZE = 30;

const route = useRoute();
const router = useRouter();
const exportBoxRef = ref<HTMLElement | null>(null);

const q = (k: string) => (typeof route.query[k] === "string" ? String(route.query[k]) : "");
const s = reactive({
  loading: true,
  err: "",
  list: [] as MistakeSet[],
  busy: "" as string,
  shown: 12,
  typeLimit: TYPE_BATCH_SIZE,
  drillLimit: 10 as DrillLimit,
  exportOpen: false
});

const ch = computed<"all" | "reading" | "listening">(() =>
  q("ch") === "reading" || q("ch") === "listening" ? (q("ch") as "reading" | "listening") : "all"
);
const status = computed<"todo" | "done">(() => (q("st") === "done" ? "done" : "todo"));
const view = computed<"set" | "type">(() => (q("view") === "type" ? "type" : "set"));
const typeF = computed(() => q("type"));

const setQ = (p: Record<string, string | undefined>) => {
  s.shown = 12;
  s.typeLimit = TYPE_BATCH_SIZE;
  s.exportOpen = false;
  router.replace({ query: { ...route.query, ...p } });
};

async function load(force = false) {
  s.loading = true;
  s.err = "";
  try {
    s.list = await loadMistakes(force);
  } catch (e: any) {
    s.err = e?.message || "错题没有读出来";
  }
  s.loading = false;
}

const isDone = (x: MistakeSet) => {
  reviewed.stamp;
  return !!reviewed.marks[x.resultId];
};

const base = computed(() => {
  const chVal = ch.value;
  const tf = typeF.value;
  const out: MistakeSet[] = [];
  for (const x of s.list) {
    if (chVal !== "all" && x.channel !== chVal) continue;
    const wrong = tf ? x.wrong.filter((w) => w.typeKey === tf) : x.wrong;
    if (wrong.length) out.push({ ...x, wrong });
  }
  return out;
});

const counts = computed(() => {
  let todoSets = 0;
  let todoQ = 0;
  let doneSets = 0;
  let doneQ = 0;
  for (const x of base.value) {
    if (isDone(x)) {
      doneSets++;
      doneQ += x.wrong.length;
    } else {
      todoSets++;
      todoQ += x.wrong.length;
    }
  }
  return { todoSets, todoQ, doneSets, doneQ };
});

const sets = computed(() => {
  const wantDone = status.value === "done";
  return base.value.filter((x) => isDone(x) === wantDone);
});

const filteredQuestionTotal = computed(() => {
  let total = 0;
  for (const x of sets.value) total += x.wrong.length;
  return total;
});

const drillCount = computed(() => {
  const total = filteredQuestionTotal.value;
  if (!total) return 0;
  return typeof s.drillLimit === "number" ? Math.min(s.drillLimit, total) : total;
});

const typeLabel = computed(() => {
  if (!typeF.value) return "";
  for (const x of s.list) {
    for (const w of x.wrong) {
      if (w.typeKey === typeF.value) return w.typeLabel;
    }
  }
  return "这类题";
});

/** 预索引每篇错题的题型分行（就地 push，消除 O(M²) 与模板重复计算） */
const typeRowsByResultId = computed(() => {
  const byResult = new Map<string, TypeRow[]>();
  for (const x of sets.value) {
    const grouped = new Map<string, MistakeQ[]>();
    for (const w of x.wrong) {
      let bucket = grouped.get(w.typeLabel);
      if (!bucket) {
        bucket = [];
        grouped.set(w.typeLabel, bucket);
      }
      bucket.push(w);
    }
    const rows: TypeRow[] = [];
    for (const [label, ws] of grouped) {
      ws.sort((a, b) => (parseFloat(a.qNumber) || 1e9) - (parseFloat(b.qNumber) || 1e9) || a.qNumber.localeCompare(b.qNumber));
      rows.push({ label, ws });
    }
    byResult.set(x.resultId, rows);
  }
  return byResult;
});

/** 按「学科 · 题型」聚合（就地 push，消除循环内数组展开 O(M²) 分配） */
const byType = computed<ByTypeGroup[]>(() => {
  const m = new Map<string, ByTypeGroup>();
  for (const set of sets.value) {
    const per = new Map<string, MistakeQ[]>();
    for (const w of set.wrong) {
      let bucket = per.get(w.typeKey);
      if (!bucket) {
        bucket = [];
        per.set(w.typeKey, bucket);
      }
      bucket.push(w);
    }
    for (const [k, ws] of per) {
      const key = `${set.channel}:${k}`;
      let g = m.get(key);
      if (!g) {
        g = {
          key,
          typeKey: k,
          label: `${set.channel === "listening" ? "听力" : "阅读"} · ${ws[0].typeLabel}`,
          channel: set.channel,
          n: 0,
          sets: []
        };
        m.set(key, g);
      }
      g.n += ws.length;
      g.sets.push({ set, nums: ws.map((w) => w.qNumber), ws, first: ws[0] });
    }
  }
  return [...m.values()].sort((a, b) => b.n - a.n);
});

/** 「按题型」视图分批渲染（每批 30 题 + 展开更多，避免全量 DOM 爆炸） */
const byTypeWindow = computed(() => {
  const budget = s.typeLimit;
  const groups: (ByTypeGroup & { visibleSets: ByTypeSetEntry[]; hiddenSets: number })[] = [];
  let shownQ = 0;
  let totalQ = 0;
  for (const g of byType.value) totalQ += g.n;

  for (const g of byType.value) {
    if (shownQ >= budget) break;
    const visibleSets: ByTypeSetEntry[] = [];
    for (const entry of g.sets) {
      // 至少保证预算内首条能渲染，避免单篇 >30 题时出现空白
      if (shownQ > 0 && shownQ >= budget) break;
      visibleSets.push(entry);
      shownQ += entry.ws.length;
    }
    if (visibleSets.length) {
      groups.push({ ...g, visibleSets, hiddenSets: g.sets.length - visibleSets.length });
    }
  }
  return {
    groups,
    shownQ,
    totalQ,
    remainingQ: Math.max(0, totalQ - shownQ)
  };
});

const chZh = (c: string) => (c === "listening" ? "听力" : "阅读");

const filterSummary = computed(() => {
  const parts = [
    ch.value === "all" ? "全部学科" : chZh(ch.value),
    status.value === "done" ? "已复盘" : "待复盘"
  ];
  if (typeF.value) parts.push(typeLabel.value);
  return parts.join(" · ");
});

const reviewTo = (x: MistakeSet, w?: MistakeQ) => ({
  name: "review",
  params: { resultId: x.resultId },
  query: {
    from: "mistakes",
    ...((w || x.wrong[0])?.questionId ? { questionId: (w || x.wrong[0]).questionId } : { q: (w || x.wrong[0])?.qNumber })
  }
});

function redo(x: MistakeSet) {
  router.push({
    name: "exam",
    params: { unitId: x.unitId },
    query: {
      ...(x.albumId ? { albumId: x.albumId } : {}),
      fresh: "1",
      ...(x.wrong[0]?.questionId ? { questionId: x.wrong[0].questionId } : {}),
      from: "mistakes"
    }
  });
}

function startDrill(targetSets = sets.value, customOpts?: { limit?: DrillLimit; label?: string; typeKey?: string; channel?: "all" | "reading" | "listening" }) {
  const limit = customOpts?.limit ?? s.drillLimit;
  const label = customOpts?.label || `专项重刷 · ${filterSummary.value}`;
  const payload = buildDrillQueue(targetSets, {
    limit,
    sourceLabel: label,
    filters: {
      ch: customOpts?.channel ?? ch.value,
      status: status.value,
      typeKey: customOpts?.typeKey ?? (typeF.value || undefined),
      typeLabel: typeF.value ? typeLabel.value : undefined,
      limit
    }
  });
  if (!payload.items.length) {
    toast("当前筛选条件下没有可重刷的错题", "info");
    return;
  }
  saveDrillQueue(payload);
  s.exportOpen = false;
  router.push({
    path: "/mistakes/drill",
    query: {
      ...(ch.value !== "all" ? { ch: ch.value } : {}),
      ...(status.value === "done" ? { st: "done" } : {}),
      ...(customOpts?.typeKey || typeF.value ? { type: customOpts?.typeKey || typeF.value } : {}),
      ...(typeof limit === "number" ? { limit: String(limit) } : {})
    }
  });
}

function drillTypeGroup(g: ByTypeGroup) {
  const targetSets: MistakeSet[] = g.sets.map((entry) => ({
    ...entry.set,
    wrong: entry.ws
  }));
  startDrill(targetSets, {
    limit: "all",
    label: `专项重刷 · ${g.label}`,
    typeKey: g.typeKey,
    channel: g.channel
  });
}

function runExport(kind: "md" | "anki" | "print") {
  s.exportOpen = false;
  if (!sets.value.length) {
    toast("当前没有可导出的错题", "info");
    return;
  }
  const opts = { groupBy: view.value, filterSummary: filterSummary.value };
  if (kind === "md") {
    exportMistakesMarkdown(sets.value, opts);
    toast(`已导出 ${filteredQuestionTotal.value} 道错题为 Markdown 讲义（.md）`, "ok");
    return;
  }
  if (kind === "anki") {
    exportMistakesAnkiTsv(sets.value, opts);
    toast(`已导出 ${filteredQuestionTotal.value} 张 Anki 记忆卡片（.tsv）`, "ok");
    return;
  }
  const ok = printMistakeSheet(sets.value, opts);
  if (ok) toast("已生成 A4 打印讲义，请在打印面板选择打印或存为 PDF", "ok");
  else toast("当前环境暂不支持直接唤起打印，可先导出 Markdown 讲义", "error");
}

async function mark(x: MistakeSet) {
  s.busy = x.resultId;
  try {
    await markReviewed(x.resultId, { allowLocal: true });
    toast(`「${x.title}」已标为复盘，${reviewed.backend ? "不会再排进今天的复盘任务" : "已记在本机"}`, "ok");
    refreshToday().catch(() => null);
  } catch {
    toast("复盘状态没有保存，可重试", "error");
  }
  s.busy = "";
}

async function unmark(x: MistakeSet) {
  if (s.busy) return;
  s.busy = x.resultId;
  try {
    const where = await unmarkReviewed(x.resultId);
    if (where === "backend") {
      toast(`「${x.title}」已撤销复盘`, "ok");
      refreshToday().catch(() => null);
    }
  } catch (e: any) {
    toast(e?.message === "当前版本不支持撤销" ? "当前版本不支持撤销复盘" : "撤销没有成功，可重试", "error");
  }
  s.busy = "";
}

async function reload() {
  invalidateMistakes();
  await load(true);
}

function onDocPointerDown(e: MouseEvent) {
  if (!s.exportOpen) return;
  if (exportBoxRef.value && !exportBoxRef.value.contains(e.target as Node)) {
    s.exportOpen = false;
  }
}

function onDocKeydown(e: KeyboardEvent) {
  if (e.key === "Escape" && s.exportOpen) {
    s.exportOpen = false;
  }
}

onMounted(() => {
  void load();
  document.addEventListener("mousedown", onDocPointerDown);
  document.addEventListener("keydown", onDocKeydown);
});

onBeforeUnmount(() => {
  document.removeEventListener("mousedown", onDocPointerDown);
  document.removeEventListener("keydown", onDocKeydown);
});
</script>

<template>
  <div class="mbk">
    <div class="mbk-bar">
      <div class="seg sm" role="group" aria-label="学科筛选">
        <button type="button" :class="{ on: ch === 'all' }" :aria-pressed="ch === 'all'" @click="setQ({ ch: undefined })">全部</button>
        <button type="button" :class="{ on: ch === 'listening' }" :aria-pressed="ch === 'listening'" @click="setQ({ ch: 'listening' })">听力</button>
        <button type="button" :class="{ on: ch === 'reading' }" :aria-pressed="ch === 'reading'" @click="setQ({ ch: 'reading' })">阅读</button>
      </div>
      <div class="seg sm" role="group" aria-label="复盘状态筛选">
        <button type="button" :class="{ on: status === 'todo' }" :aria-pressed="status === 'todo'" @click="setQ({ st: undefined })">待复盘<span class="num mbk-n">{{ counts.todoSets }}</span></button>
        <button type="button" :class="{ on: status === 'done' }" :aria-pressed="status === 'done'" @click="setQ({ st: 'done' })">已复盘<span class="num mbk-n">{{ counts.doneSets }}</span></button>
      </div>
      <div class="seg sm" role="group" aria-label="分组视图切换">
        <button type="button" :class="{ on: view === 'set' }" :aria-pressed="view === 'set'" @click="setQ({ view: undefined })">按篇目</button>
        <button type="button" :class="{ on: view === 'type' }" :aria-pressed="view === 'type'" @click="setQ({ view: 'type' })">按题型</button>
      </div>
      <span class="grow" />
      <button type="button" class="btn ghost sm icon" :disabled="s.loading" title="重新读取" aria-label="重新读取错题本" @click="reload">
        <Icon name="refresh" size="sm" />
      </button>
    </div>

    <div v-if="typeF" class="mbk-filter">
      <span>只看 <b>{{ typeLabel }}</b></span>
      <button type="button" class="btn ghost sm" aria-label="清除题型筛选，查看全部题型" @click="setQ({ type: undefined })">
        <Icon name="x" size="xs" />看全部题型
      </button>
    </div>

    <!-- 专项重刷 & 一键离线导出操作台（永久免费开放） -->
    <section v-if="!s.loading && !s.err && sets.length" class="card mbk-hero" aria-label="错题专项重刷与离线导出">
      <div class="mbk-hero-info">
        <div class="mbk-hero-title">
          <strong class="serif">{{ status === "todo" ? "错题专项重刷" : "已复盘错题回炉" }}</strong>
          <span class="tag primary num">{{ sets.length }} 篇 · {{ filteredQuestionTotal }} 题</span>
        </div>
        <p class="mbk-sum">
          <template v-if="status === 'todo'">{{ counts.todoSets }} 篇、{{ counts.todoQ }} 道错题待复盘。</template>
          <template v-else>复盘过的篇目，重做全对后会自动移出。</template>
          每篇只看最近一次作答；可按当前筛选一键抽题重刷或离线导出。
        </p>
      </div>

      <div class="mbk-hero-ctrl">
        <div class="seg sm mbk-limit-seg" role="group" aria-label="每次重刷题量">
          <button type="button" :class="{ on: s.drillLimit === 10 }" :aria-pressed="s.drillLimit === 10" @click="s.drillLimit = 10">10 题</button>
          <button type="button" :class="{ on: s.drillLimit === 20 }" :aria-pressed="s.drillLimit === 20" @click="s.drillLimit = 20">20 题</button>
          <button type="button" :class="{ on: s.drillLimit === 'all' }" :aria-pressed="s.drillLimit === 'all'" @click="s.drillLimit = 'all'">全部</button>
        </div>

        <button type="button" class="btn primary mbk-drill-btn" @click="startDrill()">
          <Icon name="target" size="sm" />
          开始专项重刷（{{ drillCount }} 题）
        </button>

        <div ref="exportBoxRef" class="mbk-export-wrap">
          <button
            type="button"
            class="btn mbk-export-btn"
            aria-haspopup="menu"
            :aria-expanded="s.exportOpen"
            aria-label="导出当前错题集"
            @click="s.exportOpen = !s.exportOpen"
          >
            <Icon name="download" size="sm" />
            <span>导出错题</span>
            <Icon name="chev-d" size="xs" />
          </button>

          <div v-if="s.exportOpen" class="mbk-export-menu" role="menu" aria-label="选择错题导出格式">
            <button type="button" class="mbk-export-item" role="menuitem" @click="runExport('md')">
              <Icon name="note" size="sm" />
              <span class="mbk-export-txt">
                <b>Markdown 讲义（.md）</b>
                <small>按当前分组导出题号、误答与答案</small>
              </span>
            </button>
            <button type="button" class="mbk-export-item" role="menuitem" @click="runExport('anki')">
              <Icon name="words" size="sm" />
              <span class="mbk-export-txt">
                <b>Anki 制表符卡片（.tsv）</b>
                <small>UTF-8 BOM · 带题型标签，一键导入</small>
              </span>
            </button>
            <button type="button" class="mbk-export-item" role="menuitem" @click="runExport('print')">
              <Icon name="book" size="sm" />
              <span class="mbk-export-txt">
                <b>打印 / 存为 PDF（A4）</b>
                <small>纸面排版，适合打印手刷复盘</small>
              </span>
            </button>
          </div>
        </div>
      </div>
    </section>

    <div v-if="s.loading" class="mbk-list">
      <div v-for="i in 4" :key="i" class="skel" style="height: 108px; border-radius: 16px" />
    </div>
    <p v-else-if="s.err" class="err-t">
      {{ s.err }}
      <button type="button" class="link mbk-retry" @click="reload">重试</button>
    </p>
    <EmptyState v-else-if="!s.list.length" icon="check" title="还没有错题" body="做完阅读或听力后，没答对的题会自动收进这里；重做全对后自动移出。">
      <RouterLink to="/library" class="btn primary">去做题</RouterLink>
    </EmptyState>
    <EmptyState
      v-else-if="!sets.length"
      icon="check"
      :title="status === 'todo' ? '这里的错题都复盘过了' : '还没有标为已复盘的篇目'"
      :body="status === 'todo' ? '可以换个筛选，或去做新题。' : '在错题本或解析页点「标为已复盘」后会出现在这里。'"
    />

    <div v-else-if="view === 'set'" class="mbk-list">
      <article v-for="x in sets.slice(0, s.shown)" :key="x.resultId" class="card mbk-set" :class="{ done: isDone(x) }">
        <div class="mbk-head">
          <span class="tag">{{ chZh(x.channel) }}</span>
          <RouterLink class="mbk-title" :to="reviewTo(x)" :title="x.fullTitle">{{ x.title }}</RouterLink>
          <span class="mbk-meta num">
            错 {{ x.wrong.length }} 题 · {{ shortDate(x.at) }}<template v-if="x.attempts > 1"> · 做过 {{ x.attempts }} 次</template>
          </span>
        </div>
        <div class="mbk-qs">
          <div v-for="r in typeRowsByResultId.get(x.resultId) || []" :key="r.label" class="mbk-qrow">
            <span class="mbk-qt">{{ r.label }}</span>
            <span class="mbk-qn">
              <RouterLink
                v-for="w in r.ws"
                :key="w.questionId + w.qNumber"
                class="mbk-q num"
                :to="reviewTo(x, w)"
                :title="`第 ${w.qNumber} 题${w.userAnswer ? ` · 你的答案 ${w.userAnswer}` : ' · 没作答'} · 正确答案 ${w.rightAnswer} · 打开解析`"
                :aria-label="`第 ${w.qNumber} 题，${r.label}，打开解析`"
              >
                {{ w.qNumber }}
              </RouterLink>
            </span>
          </div>
        </div>
        <div class="mbk-act">
          <RouterLink class="btn sm" :to="reviewTo(x)"><Icon name="eye" size="sm" />看解析</RouterLink>
          <button type="button" class="btn sm" @click="redo(x)"><Icon name="repeat" size="sm" />重做这篇</button>
          <span class="grow" />
          <span v-if="isDone(x)" class="mbk-ok">
            <Icon name="check" size="sm" />已复盘 {{ shortDate(reviewed.marks[x.resultId] || "") }}
            <button
              v-if="canUndo(x.resultId)"
              type="button"
              class="link mbk-undo"
              :disabled="s.busy === x.resultId"
              @click="unmark(x)"
            >
              {{ s.busy === x.resultId ? "撤销中…" : "撤销" }}
            </button>
          </span>
          <button v-else type="button" class="btn sm soft" :disabled="s.busy === x.resultId" @click="mark(x)">
            <Icon name="check" size="sm" />{{ s.busy === x.resultId ? "保存中…" : "标为已复盘" }}
          </button>
        </div>
      </article>
      <button v-if="sets.length > s.shown" type="button" class="btn mbk-more" @click="s.shown += 20">
        再显示 {{ Math.min(20, sets.length - s.shown) }} 篇（共 {{ sets.length }} 篇）
      </button>
    </div>

    <div v-else class="mbk-list">
      <section v-for="g in byTypeWindow.groups" :key="g.key" class="card mbk-type">
        <header class="mbk-type-head">
          <div class="mbk-type-l">
            <b>{{ g.label }}</b>
            <span class="mbk-meta num">{{ g.n }} 道 · {{ g.sets.length }} 篇</span>
          </div>
          <button
            type="button"
            class="btn ghost sm mbk-type-drill"
            :aria-label="`专项重刷${g.label}（${g.n} 题）`"
            @click="drillTypeGroup(g)"
          >
            <Icon name="target" size="sm" />
            <span>刷这类（{{ g.n }}）</span>
          </button>
        </header>
        <div v-for="r in g.visibleSets" :key="r.set.resultId" class="mbk-trow">
          <RouterLink class="mbk-tl" :to="reviewTo(r.set, r.first)" :title="r.set.fullTitle">
            <span class="mbk-rt">{{ r.set.title }}</span>
            <span class="mbk-rq num">{{ fmtQNums(r.nums) }}</span>
          </RouterLink>
          <button
            type="button"
            class="btn ghost sm"
            title="重做这篇"
            :aria-label="`重做「${r.set.title}」`"
            @click="redo(r.set)"
          >
            <Icon name="repeat" size="sm" /><span class="mbk-hide-m">重做</span>
          </button>
        </div>
        <p v-if="g.hiddenSets > 0" class="mbk-type-trunc muted">
          该题型还有 {{ g.hiddenSets }} 篇未展开，点下方按钮加载下一批。
        </p>
      </section>
      <button
        v-if="byTypeWindow.remainingQ > 0"
        type="button"
        class="btn mbk-more"
        @click="s.typeLimit += TYPE_BATCH_SIZE"
      >
        展开更多（再加载 {{ Math.min(TYPE_BATCH_SIZE, byTypeWindow.remainingQ) }} 题，已显示 {{ byTypeWindow.shownQ }} / {{ byTypeWindow.totalQ }} 题）
      </button>
    </div>
  </div>
</template>

<style scoped>
.mbk { display: flex; flex-direction: column; gap: 12px; }
.mbk-bar { display: flex; flex-wrap: wrap; gap: 8px 10px; align-items: center; }
.mbk-n { margin-left: 5px; color: var(--c-text-3); font-size: var(--fs-11); }
.mbk-filter { display: flex; align-items: center; gap: 10px; padding: 6px 6px 6px 12px; border-radius: 12px; background: var(--c-hover); font-size: var(--fs-13); }
.mbk-filter span { flex: 1; min-width: 0; }
.mbk-sum { font-size: var(--fs-12); color: var(--c-text-3); line-height: 1.6; }

/* 顶部编辑部质感操作台 */
.mbk-hero {
  padding: 16px 18px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 14px 18px;
  background: linear-gradient(180deg, var(--c-surface) 0%, var(--c-surface-2) 100%);
  box-shadow: var(--sh-2);
}
.mbk-hero-info { flex: 1 1 260px; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.mbk-hero-title { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.mbk-hero-title strong { font-size: var(--fs-17); font-weight: 700; color: var(--c-text); }
.mbk-hero-ctrl { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.mbk-export-wrap { position: relative; }
.mbk-export-menu {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 40;
  min-width: 248px;
  padding: 6px;
  border-radius: var(--r-lg);
  background: var(--c-surface);
  border: 1px solid var(--c-border-strong);
  box-shadow: var(--sh-pop);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.mbk-export-item {
  width: 100%;
  border: 0;
  background: transparent;
  padding: 9px 10px;
  border-radius: var(--r-md);
  display: flex;
  align-items: flex-start;
  gap: 10px;
  text-align: left;
  color: var(--c-text);
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease);
}
.mbk-export-item:hover { background: var(--c-hover); }
.mbk-export-item .ic { margin-top: 2px; color: var(--c-primary-text); }
.mbk-export-txt { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.mbk-export-txt b { font-size: var(--fs-13); font-weight: 600; color: var(--c-text); }
.mbk-export-txt small { font-size: var(--fs-11); color: var(--c-text-3); line-height: 1.4; }

.mbk-retry {
  border: 0;
  background: none;
  padding: 0 4px;
  font: inherit;
  color: var(--c-primary-text);
  cursor: pointer;
  text-decoration: underline;
}

.mbk-list { display: flex; flex-direction: column; gap: 12px; }
.mbk-set { padding: 14px 18px 12px; display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.mbk-set.done { opacity: .85; }
.mbk-head { display: flex; align-items: center; gap: 10px; min-width: 0; }
.mbk-head .tag { flex: none; }
.mbk-title { font-weight: 600; font-size: var(--fs-15); color: var(--c-text); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mbk-title:hover { color: var(--c-primary); }
.mbk-meta { margin-left: auto; flex: none; font-size: var(--fs-12); color: var(--c-text-3); white-space: nowrap; }
.mbk-qs { display: flex; flex-direction: column; gap: 6px; }
.mbk-qrow { display: grid; grid-template-columns: 7.5em minmax(0, 1fr); gap: 10px; align-items: start; }
.mbk-qt { font-size: var(--fs-12); color: var(--c-text-3); line-height: 28px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mbk-qn { display: flex; flex-wrap: wrap; gap: 6px; }
.mbk-q { min-width: 30px; height: 28px; padding: 0 8px; border-radius: 8px; display: inline-grid; place-items: center; background: var(--c-wrong-soft); color: var(--c-wrong-text); font-size: var(--fs-12); font-weight: 600; transition: filter var(--dur-fast) var(--ease); }
.mbk-q:hover { filter: brightness(.95); text-decoration: none; }
.mbk-act { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.mbk-ok { display: inline-flex; align-items: center; gap: 6px; font-size: var(--fs-12); color: var(--c-correct-text); }
.mbk-undo { border: 0; background: none; padding: 0 0 0 4px; font: inherit; color: var(--c-primary-text); cursor: pointer; }
.mbk-undo:disabled { cursor: default; opacity: .6; }
.mbk-more { align-self: center; }

.mbk-type { padding: 4px 18px 10px; }
.mbk-type-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 12px 0 6px; flex-wrap: wrap; }
.mbk-type-l { display: flex; align-items: baseline; gap: 10px; min-width: 0; }
.mbk-type-l .mbk-meta { margin-left: 0; }
.mbk-type-drill { color: var(--c-primary-text); }
.mbk-type-trunc { font-size: var(--fs-12); padding: 8px 0 2px; border-top: 1px dashed var(--c-divider); }
.mbk-trow { display: flex; align-items: center; gap: 10px; padding: 4px 0; border-top: 1px solid var(--c-divider); min-width: 0; }
.mbk-tl { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; color: var(--c-text-2); font-size: var(--fs-13); padding: 6px 0; }
.mbk-tl:hover .mbk-rt { color: var(--c-primary); }
.mbk-rt { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mbk-rq { flex: none; color: var(--c-text-3); font-size: var(--fs-12); }

/* 移动端（≤720px）：全部可交互触控目标 ≥44×44px，舒展不拥挤 */
@media (max-width: 720px) {
  .mbk-bar .seg { flex: 1 1 auto; }
  .mbk-bar .seg button,
  .mbk-hero .seg button {
    min-height: 44px;
    min-width: 44px;
    padding: 0 12px;
  }
  .mbk-bar .btn,
  .mbk-hero .btn,
  .mbk-filter .btn,
  .mbk-act .btn,
  .mbk-trow .btn,
  .mbk-type-drill,
  .mbk-more {
    min-height: 44px;
    min-width: 44px;
  }
  .mbk-hero { padding: 14px; }
  .mbk-hero-ctrl { width: 100%; }
  .mbk-drill-btn { flex: 1 1 auto; }
  .mbk-export-wrap { flex: 0 0 auto; }
  .mbk-export-menu { right: 0; left: auto; min-width: 240px; }
  .mbk-export-item { min-height: 44px; padding: 10px 12px; }
  .mbk-set { padding: 12px 14px; }
  .mbk-head { flex-wrap: wrap; row-gap: 4px; }
  .mbk-title { flex: 1 1 60%; min-height: 44px; display: inline-flex; align-items: center; }
  .mbk-meta { margin-left: 0; width: 100%; }
  .mbk-qrow { grid-template-columns: 6.5em minmax(0, 1fr); gap: 8px; }
  .mbk-qn { gap: 8px; }
  .mbk-q { min-width: 44px; min-height: 44px; height: auto; padding: 0 10px; }
  .mbk-qt { line-height: 44px; }
  .mbk-undo,
  .mbk-retry { min-height: 44px; min-width: 44px; padding: 0 8px; display: inline-flex; align-items: center; justify-content: center; }
  .mbk-type { padding: 4px 14px 10px; }
  .mbk-tl { min-height: 44px; padding: 8px 0; }
  .mbk-hide-m { display: none; }
}
</style>
