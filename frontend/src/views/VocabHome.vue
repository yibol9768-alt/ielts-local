<script setup lang="ts">
// 单词首页。样式类一律 vh- 前缀（懒加载页面的私有类，避免串到今天页等常驻样式）
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import Slider from "@/components/ui/Slider.vue";
import { activeBooks, bookProgress, cardList, currentBook, dayKey, followsPlan, loadVocab, logByDay, plan, planQuota, quota, retryVocabSync, REVIEW_UNLIMITED, saveSettings, starredNew, streak, vocabSaveState, vs, wrongIds, type Book } from "@/lib/vocab/store";
import { syncPlanQuota } from "@/lib/vocab/planQuota";
import { retrievability } from "@/lib/vocab/fsrs";
import { bytes } from "@/lib/format";
import { loadPacks } from "@/lib/library";
import { toast } from "@/lib/overlay";

const router = useRouter();
onMounted(() => { loadVocab(true).then(() => { if (vs.loaded && !activeBooks().length) loadStarters(); }); syncPlanQuota(); });
const p = computed(() => (vs.stamp, vs.log.length, planQuota.newPerDay, vs.settings.followPlan, plan()));
const q = computed(() => (planQuota.active, vs.settings.followPlan, vs.settings.newPerDay, vs.settings.reviewCap, quota()));
const book = computed(() => currentBook());
const prog = computed(() => (vs.log.length, vs.cardsRev, book.value ? bookProgress(book.value.packId) : { total: 0, learned: 0, mastered: 0 }));
const masteredPct = computed(() => (prog.value.total ? Math.round((prog.value.mastered / prog.value.total) * 100) : 0));
const starCount = computed(() => Object.keys(vs.stars).length);
const wrongCount = computed(() => (vs.log.length, wrongIds().length));
const saveBanner = computed(() => {
  const st = vocabSaveState.status;
  const n = vocabSaveState.pendingCount;
  if (st === "offline" && n > 0) return { kind: "offline" as const, text: `离线暂存 ${n} 条，联网后自动同步`, retry: true };
  if (st === "error") return { kind: "error" as const, text: n > 0 ? `保存失败（待同步 ${n} 条）· 点击重试` : "保存失败 · 点击重试", retry: true };
  if (st === "saving" && n > 0) return { kind: "saving" as const, text: `正在同步 ${n} 条进度…`, retry: false };
  if (st === "saved") return { kind: "saved" as const, text: "已保存", retry: false };
  return null;
});
async function onRetrySync() {
  await retryVocabSync();
  if (vocabSaveState.status === "saved") toast("词汇进度已同步保存", "ok");
  else if (vocabSaveState.status === "offline") toast("当前离线，联网后将自动同步", "info");
}
const search = ref("");
function doSearch() { router.push({ path: "/vocab/words", query: { q: search.value } }); }
// 连续打卡：有学习计划时与今天页同一个数（按计划任务算），没有计划时按背词打卡
const streakN = computed(() => (planQuota.streak != null ? planQuota.streak : (vs.checkins.length, streak())));

// 预计学完：按当前生效的每日新词（计划或自己的设置）
function etaFor(perDay: number) {
  const left = prog.value.total - prog.value.learned;
  if (!left) return "已全部学过";
  if (perDay <= 0) return "";
  const days = Math.ceil(left / perDay);
  const d = new Date(); d.setDate(d.getDate() + days);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日（约 ${days} 天）`;
}
const eta = computed(() => etaFor(q.value.newPerDay));
// 打卡日历：最近 15 周
const heat = computed(() => {
  const byDay = logByDay();
  const days: { k: string; n: number; c: boolean; today: boolean; future: boolean }[] = [];
  const end = new Date(); const start = new Date(); start.setDate(end.getDate() - 7 * 15 + 1 - ((end.getDay() + 6) % 7) + 6);
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  for (let d = new Date(start); days.length < 7 * 15; d.setDate(d.getDate() + 1)) {
    const k = dayKey(d); days.push({ k, n: byDay.get(k)?.length || 0, c: vs.checkins.includes(k), today: k === dayKey(), future: d > end });
  }
  return days;
});
const lvl = (n: number) => (n === 0 ? 0 : n < 15 ? 1 : n < 40 ? 2 : n < 80 ? 3 : 4);
// 最近 7 天新学/复习/正确率
const week = computed(() => {
  const out = [] as { label: string; n: number; r: number; acc: number | null }[];
  const byDay = logByDay();
  for (let i = 6; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i); const k = dayKey(d);
    const ev = byDay.get(k) || [];
    const graded = ev.filter((e) => e.correct != null);
    out.push({ label: i === 0 ? "今天" : `${d.getMonth() + 1}/${d.getDate()}`, n: new Set(ev.filter((e) => e.kind === "new" || e.kind === "kill").map((e) => e.id)).size, r: new Set(ev.filter((e) => e.kind === "review").map((e) => e.id)).size, acc: graded.length ? Math.round((graded.filter((e) => e.correct).length / graded.length) * 100) : null });
  }
  return out;
});
const weekMax = computed(() => Math.max(10, ...week.value.map((d) => d.n + d.r)));
const acc7 = computed(() => { const byDay = logByDay(); const g = [] as { correct?: boolean | null }[];
  for (let i = 0; i < 8; i++) { const d = new Date(); d.setDate(d.getDate() - i); for (const e of byDay.get(dayKey(d)) || []) if (e.correct != null && Date.now() - Date.parse(e.at) < 7 * 86400000) g.push(e); } return g.length ? Math.round((g.filter((e) => e.correct).length / g.length) * 100) : null; });
// 遗忘曲线：按已学词的平均记忆稳定性
const avgS = computed(() => { const c = cardList().filter((x) => x.state !== 0 && !x.mastered && x.s > 0); return c.length ? c.reduce((a, x) => a + x.s, 0) / c.length : 0; });
function curve(S: number) { const pts = []; for (let t = 0; t <= 30; t += 0.5) pts.push(`${(t / 30) * 300},${100 - retrievability(t, S) * 100}`); return pts.join(" "); }
const half = computed(() => { if (!avgS.value) return null; let t = 0; while (retrievability(t, avgS.value) > 0.9 && t < 3650) t += 0.25; return t; });
// 还没学过任何词时，统计区折叠成一行
const statsOpen = ref(false);
const hasHistory = computed(() => vs.log.length > 0);

function setBook(id: string) { vs.settings.book = id; saveSettings(); toast("已切换词书", "ok"); }
// 词书图标：按类型（核心 / 学术 / 基础 / 话题），其余取标题首字
function bookMark(b: Book) {
  const id = b.packId, t = b.book.title;
  if (/ielts|雅思核心/i.test(id + t)) { const lv = /第\s*(\d)/.exec(t)?.[1]; return { ch: "核", sub: lv || "" }; }
  if (/nawl|学术/i.test(id + t)) return { ch: "学", sub: "" };
  if (/ngsl|基础/i.test(id + t)) return { ch: "基", sub: "" };
  if (/topic|话题/i.test(id + t)) return { ch: "话", sub: "" };
  return { ch: t.replace(/^.*·\s*/, "").slice(0, 1).toUpperCase(), sub: "" };
}

// 学习设置：滑动条（新词 5–100，步长 5；复习上限 50–500，步长 50，右端“不限”）
const settingsOpen = ref(false);
const newPerDay = computed({ get: () => Math.min(100, Math.max(5, vs.settings.newPerDay)), set: (v: number) => { vs.settings.newPerDay = v; saveSettings(); } });
const REVIEW_MAX = 550; // 滑块最右一格 = 不限
const reviewPos = computed({
  get: () => (vs.settings.reviewCap >= REVIEW_UNLIMITED ? REVIEW_MAX : Math.min(500, Math.max(50, Math.round(vs.settings.reviewCap / 50) * 50))),
  set: (v: number) => { vs.settings.reviewCap = v >= REVIEW_MAX ? REVIEW_UNLIMITED : v; saveSettings(); }
});
const reviewText = (v: number) => (v >= REVIEW_MAX ? "不限" : `${v} 个`);
function setFollow(v: boolean) { vs.settings.followPlan = v; saveSettings(); toast(v ? "每日量改回由学习计划安排" : "已改为手动设置每日量", "ok"); }

// 打卡记录保留；标题按当前队列：打卡后又有词到期（或恢复了已斩词）时提示还要复习
const checkedIn = computed(() => vs.checkins.includes(dayKey()));
const left = computed(() => p.value.newLeft + p.value.reviewLeft);
const done = computed(() => left.value === 0 && (p.value.done || checkedIn.value));

// 没有词书：列 3 本推荐词书，每本单独下载
const bridge = window.trainer?.bank;
const STARTER_IDS = ["vocab-ielts-core", "vocab-nawl", "vocab-ngsl"];
const st = reactive({ packs: [] as BankPack[], jobs: {} as Record<string, BankJob>, checked: false, offline: false });
async function loadStarters() {
  if (!bridge) { st.checked = true; return; }
  try {
    const r = await bridge.catalog();
    st.offline = !r.ok;
    const all = r.packs || [];
    st.packs = STARTER_IDS.map((id) => all.find((x) => x.id === id)).filter((x): x is BankPack => !!x);
    for (const j of r.jobs || []) if (STARTER_IDS.includes(j.id)) st.jobs[j.id] = j;
  } catch { st.offline = true; }
  st.checked = true;
}
const STARTER_NOTE: Record<string, string> = { "vocab-ielts-core": "雅思最常考的核心词，先背这本", "vocab-nawl": "学术阅读常见词，适合阅读冲分", "vocab-ngsl": "日常高频基础词，基础薄弱先补" };
async function getBook(pk: BankPack) {
  const r = await bridge!.download(JSON.parse(JSON.stringify(pk)));
  if (!r.ok) toast(r.error || "无法开始下载", "error"); else if (r.job) st.jobs[pk.id] = r.job;
}
const offProgress = bridge?.onProgress(async (j) => {
  if (!STARTER_IDS.includes(j.id)) return;
  if (j.state === "cancelled") { delete st.jobs[j.id]; return; }
  st.jobs[j.id] = j;
  if (j.state === "done") { delete st.jobs[j.id]; toast(`「${j.name}」已安装`, "ok"); await loadPacks().catch(() => null); await loadVocab(true); }
  else if (j.state === "error") toast(`「${j.name}」下载失败：${j.error}`, "error");
});
onBeforeUnmount(() => offProgress?.());
const jobText = (j: BankJob) => (j.state === "downloading" ? `${j.total ? Math.round((j.received / j.total) * 100) : 0}%` : j.state === "error" ? "出错了" : j.state === "paused" ? "已暂停" : "安装中…");
</script>

<template>
  <div class="vh">
    <div class="toolbar drag"><h1 class="serif">单词</h1>
      <button v-if="saveBanner && saveBanner.retry" class="vh-sync-pill no-drag" :class="saveBanner.kind" type="button" :title="vocabSaveState.lastError || saveBanner.text" @click="onRetrySync">
        <Icon :name="saveBanner.kind === 'offline' ? 'offline' : 'refresh'" size="xs" /><span>{{ saveBanner.text }}</span>
      </button>
      <span v-else-if="saveBanner" class="vh-sync-pill" :class="saveBanner.kind">
        <Icon v-if="saveBanner.kind === 'saved'" name="check" size="xs" /><span>{{ saveBanner.text }}</span>
      </span>
      <span class="grow" />
      <form class="input vh-search no-drag" role="search" @submit.prevent="doSearch"><Icon name="search" size="sm" /><input v-model="search" aria-label="查词" placeholder="查词：英文或中文" spellcheck="false" /></form>
    </div>
    <div class="vh-scroll">
      <div v-if="vs.loaded && !activeBooks().length" class="vh-empty">
        <EmptyState icon="words" title="选一本词书开始" body="下载后离线可用，带英美发音。每本单独下载，先装一本就够。" />
        <div v-if="st.packs.length" class="card vh-starters">
          <div v-for="pk in st.packs" :key="pk.id" class="vh-starter">
            <div class="vh-book-ic serif">{{ bookMark({ packId: pk.id, book: { title: pk.name } } as any).ch }}</div>
            <div class="grow"><b>{{ pk.name }}</b><p>{{ STARTER_NOTE[pk.id] }}</p></div>
            <span v-if="st.jobs[pk.id]" class="muted num vh-job">{{ jobText(st.jobs[pk.id]) }}</span>
            <button v-else class="btn sm" :title="`只下载「${pk.name}」`" @click="getBook(pk)"><Icon name="download" size="sm" />下载 <span class="num">{{ bytes(pk.sizeBytes) }}</span></button>
          </div>
        </div>
        <p v-else-if="st.checked" class="vh-empty-note muted">{{ st.offline ? "读不到题包目录，联网后再下载词书。" : "" }}</p>
        <p class="vh-empty-note"><RouterLink to="/downloads?cat=单词书" class="vh-link">查看全部单词书<Icon name="chev-r" size="sm" /></RouterLink></p>
      </div>
      <div v-else class="vh-inner">
        <!-- 今日 -->
        <section class="vh-today card">
          <div class="vh-today-main">
            <div class="label">今日计划 · {{ new Date().getMonth() + 1 }} 月 {{ new Date().getDate() }} 日<span v-if="followsPlan()" class="vh-from-plan">来自学习计划</span></div>
            <h2 class="serif">{{ done ? "今天的任务完成了" : checkedIn && left > 0 ? `已打卡，又有 ${left} 个词要复习` : left > 0 ? "今天还要学一会儿" : followsPlan() && !q.newPerDay ? "今天计划里没有新词" : "今天还没开始" }}</h2>
            <div class="vh-nums">
              <div><b class="num">{{ p.learned }}<small> / {{ q.newPerDay }}</small></b><span>新学</span></div>
              <div><b class="num">{{ p.reviewLeft }}</b><span>待复习</span></div>
              <div><b class="num">{{ p.minutes }}<small> 分钟</small></b><span>预计用时</span></div>
              <div><b class="num">{{ streakN }}<small> 天</small></b><span :title="planQuota.streak != null ? '与今天页同一个数：完成至少一项计划任务' : '完成当天的新词和复习才算打卡'">{{ planQuota.streak != null ? "连续打卡" : "背词打卡" }}</span></div>
            </div>
            <div class="row gap-2 vh-act">
              <button v-if="p.newLeft" class="btn primary lg" @click="router.push({ path: '/vocab/study', query: { mode: 'new' } })"><Icon name="play" size="sm" />学新词 {{ p.newLeft }}</button>
              <button v-if="p.reviewLeft" class="btn lg" :class="{ primary: !p.newLeft }" @click="router.push({ path: '/vocab/study', query: { mode: 'review' } })"><Icon name="refresh" size="sm" />{{ p.reviewed > 0 ? "继续复习" : "复习" }} {{ p.reviewLeft }}</button>
              <button v-if="wrongCount" class="btn lg vh-blitz-btn" @click="router.push({ path: '/vocab/study', query: { mode: 'wrong' } })"><Icon name="target" size="sm" />错词突击 {{ wrongCount }}</button>
              <button v-if="!p.newLeft" class="btn lg" @click="router.push({ path: '/vocab/study', query: { mode: 'extra' } })">再学一组</button>
              <span v-if="checkedIn" class="tag ok vh-done-tag"><Icon name="check" size="xs" />已打卡</span>
            </div>
          </div>
          <div class="vh-today-side">
            <div class="vh-ring-wrap">
              <svg viewBox="0 0 120 120" class="vh-ring"><circle cx="60" cy="60" r="52" class="rt" /><circle v-if="prog.learned" cx="60" cy="60" r="52" class="rv" :style="{ strokeDasharray: `${(prog.learned / Math.max(1, prog.total)) * 327} 327` }" /></svg>
              <div class="vh-ring-c"><b class="num serif">{{ prog.learned }}</b><span>/ {{ prog.total }} 已学</span></div>
            </div>
            <div class="vh-master">
              <div class="vh-master-row"><span>已掌握</span><b class="num">{{ prog.mastered }}/{{ prog.total }} · {{ masteredPct }}%</b></div>
              <div class="bar ok vh-master-bar"><i :style="{ width: masteredPct + '%' }" /></div>
            </div>
            <p v-if="prog.total > prog.learned && eta" class="muted vh-eta">按每天 {{ q.newPerDay }} 个新词<br />预计 <span class="nw">{{ eta }}</span>学完本书</p>
            <p v-else-if="prog.total <= prog.learned" class="muted vh-eta">这本书的词都学过了</p>
          </div>
        </section>

        <div class="vh-grid">
          <!-- 词书 -->
          <section class="card vh-card">
            <header><h3 class="serif">词书</h3><span class="grow" /><RouterLink to="/downloads?cat=单词书" class="btn ghost sm"><Icon name="cloud" size="sm" />更多词书</RouterLink></header>
            <button v-for="b in activeBooks()" :key="b.packId" class="vh-book" :class="{ on: b.packId === book?.packId }" @click="setBook(b.packId)">
              <div class="vh-book-ic serif">{{ bookMark(b).ch }}<sub v-if="bookMark(b).sub">{{ bookMark(b).sub }}</sub></div>
              <div class="grow"><div class="row gap-2"><b>{{ b.book.title }}</b><span v-if="b.vocabVersion < 2" class="tag">基础版</span></div>
                <div class="bar"><i :style="{ width: (bookProgress(b.packId).learned / Math.max(1, bookProgress(b.packId).total)) * 100 + '%' }" /></div></div>
              <span class="muted num">{{ bookProgress(b.packId).learned }}/{{ bookProgress(b.packId).total }}</span>
              <Icon v-if="b.packId === book?.packId" name="check" size="sm" class="vh-cur" />
            </button>
          </section>

          <!-- 单词本入口与设置 -->
          <section class="card vh-card">
            <header><h3 class="serif">单词本</h3><span class="grow" /><RouterLink to="/vocab/words" class="btn ghost sm">全部单词<Icon name="chev-r" size="sm" /></RouterLink></header>
            <div class="vh-tiles">
              <RouterLink to="/vocab/words?tab=wrong" class="vh-tile"><Icon name="target" /><b class="num">{{ wrongCount }}</b><span>错词本</span></RouterLink>
              <RouterLink to="/vocab/words?tab=star" class="vh-tile"><Icon name="marker" /><b class="num">{{ starCount }}</b><span>生词本<template v-if="starredNew().length"> · {{ starredNew().length }} 待学</template></span></RouterLink>
              <RouterLink to="/vocab/words?tab=mastered" class="vh-tile"><Icon name="check" /><b class="num">{{ prog.mastered }}</b><span>已掌握</span></RouterLink>
            </div>
            <button v-if="wrongCount" class="btn sm vh-wrong-btn" @click="router.push({ path: '/vocab/study', query: { mode: 'wrong' } })">练一练错词</button>
            <div class="divider" />
            <button class="vh-adv" :aria-expanded="settingsOpen" @click="settingsOpen = !settingsOpen"><Icon :name="settingsOpen ? 'chev-d' : 'chev-r'" size="sm" />学习设置</button>
            <div v-if="settingsOpen" class="vh-set">
              <template v-if="followsPlan()">
                <div class="vh-set-row"><span>每日新词</span><span class="vh-plan-q">由学习计划安排（{{ planQuota.newPerDay }} 个）<button class="vh-linkbtn" @click="setFollow(false)">改为手动</button></span></div>
                <div class="vh-set-row"><span>每日复习上限</span><span class="vh-plan-q">由学习计划安排（{{ planQuota.reviewCap >= REVIEW_UNLIMITED ? "不限" : `${planQuota.reviewCap} 个` }}）</span></div>
              </template>
              <template v-else>
                <div class="vh-set-sl">
                  <div class="row"><span class="grow">每日新词</span><b class="num">{{ newPerDay }} 个</b></div>
                  <Slider :model-value="newPerDay" :min="5" :max="100" :step="5" :big-step="20" size="sm" label="每日新词" :value-text="(v: number) => `${v} 个`" :dots="false" @update:model-value="(v) => v != null && (newPerDay = v)" />
                  <p class="vh-hint">{{ etaFor(newPerDay) ? `预计 ${etaFor(newPerDay)}学完本书` : "" }}</p>
                </div>
                <div class="vh-set-sl">
                  <div class="row"><span class="grow">每日复习上限</span><b class="num">{{ reviewText(reviewPos) }}</b></div>
                  <Slider :model-value="reviewPos" :min="50" :max="REVIEW_MAX" :step="50" size="sm" label="每日复习上限" :value-text="reviewText" @update:model-value="(v) => v != null && (reviewPos = v)" />
                  <p class="vh-hint">到期的词超过上限时，多出的留到明天。最右一格是“不限”。</p>
                </div>
                <p v-if="planQuota.active" class="vh-hint">有学习计划时也按这里的数量。<button class="vh-linkbtn" @click="setFollow(true)">改回按计划</button></p>
              </template>
              <div class="vh-set-row"><span>发音</span><div class="seg sm"><button :class="{ on: vs.settings.accent === 'en-GB' }" @click="vs.settings.accent = 'en-GB'; saveSettings()">英音</button><button :class="{ on: vs.settings.accent === 'en-US' }" @click="vs.settings.accent = 'en-US'; saveSettings()">美音</button></div></div>
              <div class="vh-set-row"><span>自动发音</span><button class="switch" :class="{ on: vs.settings.autoPlay }" role="switch" :aria-checked="vs.settings.autoPlay" aria-label="自动发音" @click="vs.settings.autoPlay = !vs.settings.autoPlay; saveSettings()" /></div>
            </div>
          </section>

          <!-- 统计：还没学过时折叠成一行 -->
          <section v-if="!hasHistory && !statsOpen" class="card vh-card wide vh-stats-empty">
            <Icon name="chart" size="sm" /><span class="grow">开始学习后，这里会出现记忆曲线和打卡日历。</span>
            <button class="btn ghost sm" @click="statsOpen = true">先看看</button>
          </section>
          <section v-else class="card vh-card wide">
            <header><h3 class="serif">学习统计</h3><span class="grow" /><span class="muted">近 7 天正确率 {{ acc7 ?? "—" }}{{ acc7 != null ? "%" : "" }}</span></header>
            <div class="vh-stats">
              <div>
                <div class="label">最近 7 天</div>
                <div class="vh-bars">
                  <div v-for="d in week" :key="d.label" class="vh-bcol" :title="`新学 ${d.n} · 复习 ${d.r}${d.acc != null ? ' · 正确率 ' + d.acc + '%' : ''}`">
                    <div class="vh-bstack"><i class="r" :style="{ height: (d.r / weekMax) * 100 + '%' }" /><i class="n" :style="{ height: (d.n / weekMax) * 100 + '%' }" /></div>
                    <span>{{ d.label }}</span>
                  </div>
                </div>
                <div class="vh-legend"><span><i class="n" />新学</span><span><i class="r" />复习</span></div>
              </div>
              <div>
                <div class="label">遗忘曲线</div>
                <svg viewBox="-28 -8 340 130" class="vh-curve">
                  <line x1="0" y1="100" x2="300" y2="100" class="ax" /><line x1="0" y1="0" x2="0" y2="100" class="ax" />
                  <line x1="0" y1="10" x2="300" y2="10" class="gl" />
                  <text x="-6" y="4" class="tk" text-anchor="end">100%</text><text x="300" y="6" class="tk" text-anchor="end">90%</text><text x="-6" y="103" class="tk" text-anchor="end">0</text>
                  <text x="0" y="116" class="tk">今天</text><text x="150" y="116" class="tk" text-anchor="middle">15 天</text><text x="300" y="116" class="tk" text-anchor="end">30 天</text>
                  <polyline :points="curve(1.2)" class="c0" />
                  <polyline v-if="avgS" :points="curve(avgS)" class="c1" />
                </svg>
                <p class="muted vh-curve-note"><template v-if="half != null">已学词平均约 <b>{{ half.toFixed(half < 3 ? 1 : 0) }} 天</b>后回忆率降到 90%，系统会在那之前安排复习。</template><template v-else>开始学习后，这里会按你的记忆数据画出曲线。</template>虚线是学一遍不复习的样子。</p>
              </div>
              <div class="vh-heat-wrap">
                <div class="label">打卡日历 · 近 15 周</div>
                <div class="vh-heat"><i v-for="d in heat" :key="d.k" :class="[`l${lvl(d.n)}`, { c: d.c, t: d.today, f: d.future }]" :title="`${d.k}：${d.n} 次作答${d.c ? ' · 已打卡' : ''}`" /></div>
                <div class="vh-legend vh-heat-legend"><span>少</span><i class="l1" /><i class="l2" /><i class="l3" /><i class="l4" /><span>多</span><span class="cl"><i class="c" />已打卡</span></div>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  </div>
</template>

<style>
.vh { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.vh .toolbar { padding-left: 28px; gap: 10px; } .vh .toolbar h1 { margin-left: 0; }
.vh-sync-pill { display: inline-flex; align-items: center; gap: 5px; height: 24px; padding: 0 9px; border-radius: 999px; border: 1px solid transparent; font-size: var(--fs-11); line-height: 1; white-space: nowrap; background: var(--c-hover); color: var(--c-text-3); }
.vh-sync-pill.saved { background: var(--c-correct-soft); color: var(--c-correct-text); }
.vh-sync-pill.saving { background: var(--c-hover); color: var(--c-text-2); }
.vh-sync-pill.offline { background: var(--c-warn-soft); color: var(--c-warn-text); border-color: color-mix(in srgb, var(--c-warn) 35%, transparent); cursor: pointer; }
.vh-sync-pill.error { background: var(--c-wrong-soft); color: var(--c-wrong-text); border-color: color-mix(in srgb, var(--c-wrong) 35%, transparent); cursor: pointer; }
.vh-sync-pill.offline:hover, .vh-sync-pill.error:hover { filter: brightness(0.97); }
.vh-search { width: 260px; height: 32px; }
.vh-scroll { flex: 1; overflow: auto; }
.vh-empty { max-width: 640px; margin: 0 auto; padding: 6vh 24px 48px; }
.vh-empty .empty { padding-bottom: 20px; }
.vh-starters { overflow: hidden; }
.vh-starter { display: flex; align-items: center; gap: 12px; padding: 14px 18px; }
.vh-starter + .vh-starter { border-top: 1px solid var(--c-divider); }
.vh-starter b { font-size: var(--fs-14); font-weight: 600; }
.vh-starter p { font-size: var(--fs-12); color: var(--c-text-3); margin-top: 2px; }
.vh-job { font-size: var(--fs-12); min-width: 60px; text-align: right; }
.vh-empty-note { text-align: center; font-size: var(--fs-12); margin-top: 14px; }
.vh-link { display: inline-flex; align-items: center; gap: 2px; color: var(--c-primary-text); font-weight: 500; }
.vh-inner { max-width: 1040px; margin: 0 auto; padding: 28px 36px 60px; display: flex; flex-direction: column; gap: 18px; }
.vh-today { display: flex; gap: 28px; padding: 26px 30px; align-items: center; }
.vh-today-main { flex: 1; min-width: 0; }
.vh-from-plan { display: inline-block; margin-left: 8px; padding: 1px 8px; border-radius: 999px; background: var(--c-primary-soft); color: var(--c-primary-text); font-size: var(--fs-11); letter-spacing: 0; text-transform: none; }
.vh-today h2 { font-size: 30px; font-weight: 500; margin: 6px 0 18px; }
.vh-nums { display: flex; gap: 36px; }
.vh-nums b { display: block; font-family: var(--font-display); font-size: 30px; font-weight: 500; line-height: 1.1; }
.vh-nums small { font-size: 15px; color: var(--c-text-3); font-weight: 400; }
.vh-nums span { font-size: var(--fs-12); color: var(--c-text-3); }
.vh-act { margin-top: 22px; flex-wrap: wrap; }
.vh-blitz-btn { color: var(--c-primary-text); border-color: color-mix(in srgb, var(--c-primary) 30%, var(--c-border-strong)); }
.vh-done-tag { height: 28px; margin-left: 6px; }
.vh-today-side { width: 220px; display: flex; flex-direction: column; align-items: center; gap: 10px; }
.vh-master { width: 100%; max-width: 184px; display: flex; flex-direction: column; gap: 4px; }
.vh-master-row { display: flex; align-items: center; justify-content: space-between; font-size: var(--fs-11); color: var(--c-text-3); }
.vh-master-row b { color: var(--c-text-2); font-weight: 500; }
.vh-master-bar { height: 4px; }
.vh-ring-wrap { position: relative; width: 150px; height: 150px; }
.vh-ring { width: 100%; height: 100%; transform: rotate(-90deg); }
.vh-ring circle { fill: none; stroke-width: 9; }
.vh-ring .rt { stroke: var(--c-surface-3); }
.vh-ring .rv { stroke: var(--c-primary); stroke-linecap: round; transition: stroke-dasharray var(--dur-slow); }
.vh-ring-c { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; }
.vh-ring-c b { font-size: 34px; font-weight: 500; line-height: 1; }
.vh-ring-c span { font-size: var(--fs-12); color: var(--c-text-3); margin-top: 4px; }
.vh-eta { font-size: var(--fs-12); text-align: center; line-height: 1.6; }
.vh-eta .nw { white-space: nowrap; }
.vh-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }
.vh-card { padding: 4px 0 14px; overflow: hidden; }
.vh-card.wide { grid-column: 1 / -1; }
.vh-card > header { display: flex; align-items: center; gap: 8px; padding: 14px 18px 8px; }
.vh-card > header h3 { font-size: var(--fs-15); font-weight: 600; }
.vh-book { display: flex; align-items: center; gap: 12px; width: calc(100% - 16px); margin: 0 8px; padding: 10px; border: 0; background: transparent; border-radius: 12px; text-align: left; transition: background var(--dur-fast) var(--ease); }
.vh-book:hover { background: var(--c-hover); }
.vh-book.on { background: var(--c-surface-3); }
.vh-book b { font-size: var(--fs-13); font-weight: 500; }
.vh-book .bar { margin-top: 7px; height: 4px; }
.vh-book.on .bar { background: color-mix(in srgb, var(--c-text) 8%, transparent); }
.vh-book .muted { font-size: var(--fs-12); min-width: 52px; text-align: right; }
.vh-book-ic { position: relative; width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; background: var(--c-surface-3); color: var(--c-text-2); font-size: 15px; flex: none; }
.vh-book-ic sub { position: absolute; right: 4px; bottom: 3px; font-family: var(--font-ui); font-size: 9px; line-height: 1; font-weight: 600; }
.vh-book.on .vh-book-ic { background: var(--c-primary-fill); color: var(--c-on-primary); }
.vh-cur { color: var(--c-primary-text); }
.vh-tiles { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; padding: 4px 18px 12px; }
.vh-tile { display: flex; flex-direction: column; gap: 2px; padding: 14px 14px 12px; border-radius: 14px; background: var(--c-bg); color: var(--c-text); border: 1px solid var(--c-divider); transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease); }
.vh-tile:hover { border-color: var(--c-border-strong); background: var(--n-0); }
.vh-tile .ic { color: var(--c-text-3); margin-bottom: 4px; }
.vh-tile b { font-family: var(--font-display); font-size: 26px; font-weight: 500; line-height: 1.2; }
.vh-tile span { font-size: var(--fs-12); color: var(--c-text-3); }
.vh-wrong-btn { margin: 0 18px 12px; }
.vh-card .divider { margin: 2px 18px 6px; }
.vh-adv { margin-left: 12px; display: inline-flex; align-items: center; gap: 4px; border: 0; background: transparent; color: var(--c-text-3); font-size: var(--fs-12); padding: 4px 6px; border-radius: 6px; transition: background var(--dur-fast), color var(--dur-fast); }
.vh-adv:hover { background: var(--c-hover); color: var(--c-text-2); }
.vh-set { padding: 4px 18px 0; }
.vh-set-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 7px 0; font-size: var(--fs-13); color: var(--c-text-2); }
.vh-set > * + * { border-top: 1px solid var(--c-divider); }
.vh-set-sl { padding: 8px 0 6px; font-size: var(--fs-13); color: var(--c-text-2); }
.vh-set-sl b { color: var(--c-text); font-weight: 600; }
.vh-set-sl .sl { margin-top: 2px; }
.vh-hint { font-size: var(--fs-12); color: var(--c-text-3); line-height: 1.5; }
.vh-plan-q { font-size: var(--fs-12); color: var(--c-text-3); text-align: right; }
.vh-linkbtn { border: 0; background: none; padding: 0 0 0 6px; color: var(--c-primary-text); font-size: inherit; font-weight: 500; }
.vh-linkbtn:hover { text-decoration: underline; }
.vh-stats-empty { display: flex; align-items: center; gap: 10px; padding: 12px 18px; color: var(--c-text-3); font-size: var(--fs-13); }
.vh-stats { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr) auto; gap: 28px; padding: 6px 18px 12px; align-items: start; }
.vh-stats .label { margin-bottom: 10px; }
.vh-bars { display: flex; gap: 8px; align-items: flex-end; height: 122px; }
.vh-bcol { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 6px; height: 100%; }
.vh-bstack { flex: 1; width: 100%; max-width: 28px; display: flex; flex-direction: column-reverse; border-radius: 6px; overflow: hidden; background: var(--c-hover); }
.vh-bstack i { display: block; width: 100%; }
.vh-bstack .n, .vh-legend .n { background: var(--c-primary); } .vh-bstack .r, .vh-legend .r { background: var(--c-note); }
.vh-bcol span { font-size: 11px; color: var(--c-text-3); white-space: nowrap; font-variant-numeric: tabular-nums; }
.vh-legend { display: flex; gap: 12px; align-items: center; margin-top: 8px; font-size: 11px; color: var(--c-text-3); }
.vh-legend i { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 4px; vertical-align: -1px; }
.vh-legend span { display: inline-flex; align-items: center; }
.vh-curve { width: 100%; height: 140px; overflow: visible; }
.vh-curve .ax { stroke: var(--c-border-strong); stroke-width: 1; }
.vh-curve .gl { stroke: var(--c-divider); stroke-dasharray: 3 3; }
.vh-curve .tk { font-size: 10.5px; fill: var(--c-text-3); font-family: var(--font-ui); font-variant-numeric: tabular-nums; }
.vh-curve .c0 { fill: none; stroke: var(--n-400); stroke-width: 1.5; stroke-dasharray: 4 4; }
.vh-curve .c1 { fill: none; stroke: var(--c-primary); stroke-width: 2.5; }
.vh-curve-note { font-size: var(--fs-12); line-height: 1.6; margin-top: 4px; }
.vh-curve-note b { color: var(--c-text); }
.vh-heat-wrap { min-width: 0; }
.vh-heat { display: grid; grid-template-rows: repeat(7, 13px); grid-auto-flow: column; grid-auto-columns: 13px; gap: 4px; }
.vh-heat i { border-radius: 3px; background: var(--c-hover); display: block; width: 13px; height: 13px; }
.vh-heat-legend { gap: 4px; margin-top: 10px; }
.vh-heat-legend i { margin: 0; width: 11px; height: 11px; background: var(--c-hover); }
.vh-heat-legend > span { margin: 0 2px; }
.vh-heat i.l1, .vh-heat-legend i.l1 { background: color-mix(in srgb, var(--c-primary) 25%, transparent); }
.vh-heat i.l2, .vh-heat-legend i.l2 { background: color-mix(in srgb, var(--c-primary) 45%, transparent); }
.vh-heat i.l3, .vh-heat-legend i.l3 { background: color-mix(in srgb, var(--c-primary) 70%, transparent); }
.vh-heat i.l4, .vh-heat-legend i.l4 { background: var(--c-primary); }
.vh-heat i.c, .vh-heat-legend i.c { box-shadow: inset 0 0 0 2px var(--c-correct); }
.vh-heat i.t { outline: 1.5px solid var(--c-text-2); outline-offset: 1px; }
.vh-heat i.f { opacity: .3; }
.vh-heat-legend .cl { margin-left: 10px; gap: 4px; }
@media (max-width: 1180px) { .vh-stats { grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr); } .vh-heat-wrap { grid-column: 1 / -1; } }
/* 手机竖屏（≤720px）：今日计划上下排、卡片单列 */
@media (max-width: 720px) {
  .vh .toolbar { padding-left: 14px; padding-right: 12px; }
  .vh-search { flex: 1; width: auto; min-width: 0; height: 40px; }
  .vh-inner { padding: 14px 12px 40px; gap: 12px; }
  .vh-today { flex-direction: column-reverse; align-items: stretch; gap: 14px; padding: 18px 16px; }
  .vh-today h2 { font-size: 24px; margin-bottom: 12px; }
  .vh-today-side { width: auto; flex-direction: row; flex-wrap: wrap; justify-content: center; align-items: center; gap: 12px 16px; }
  .vh-master { max-width: 220px; }
  .vh-sync-pill { max-width: 160px; overflow: hidden; text-overflow: ellipsis; }
  .vh-ring-wrap { width: 110px; height: 110px; flex: none; }
  .vh-ring-c b { font-size: 26px; }
  .vh-eta { text-align: left; }
  .vh-nums { gap: 18px; flex-wrap: wrap; }
  .vh-nums b { font-size: 26px; }
  .vh-act { margin-top: 16px; flex-wrap: wrap; }
  .vh-grid { grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .vh-card.wide { grid-column: auto; }
  .vh-book { min-height: 52px; }
  .vh-tiles { padding: 4px 12px 12px; gap: 8px; }
  .vh-tile { padding: 10px; }
  .vh-adv { min-height: 40px; }
  .vh-stats { grid-template-columns: minmax(0, 1fr); gap: 18px; }
  .vh-heat-wrap { grid-column: auto; overflow-x: auto; }
  .vh-starter { flex-wrap: wrap; padding: 12px 14px; }
}
</style>
