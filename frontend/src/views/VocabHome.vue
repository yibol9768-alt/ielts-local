<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import { activeBooks, bookProgress, currentBook, dayKey, loadVocab, plan, saveSettings, starredNew, streak, vs, wrongIds } from "@/lib/vocab/store";
import { retrievability } from "@/lib/vocab/fsrs";
import { toast } from "@/lib/overlay";

const router = useRouter();
onMounted(() => loadVocab(true));
const p = computed(() => (vs.stamp, vs.log.length, plan()));
const book = computed(() => currentBook());
const prog = computed(() => (vs.log.length, book.value ? bookProgress(book.value.packId) : { total: 0, learned: 0, mastered: 0 }));
const starCount = computed(() => Object.keys(vs.stars).length);
const wrongCount = computed(() => (vs.log.length, wrongIds().length));
const q = ref("");
function search() { router.push({ path: "/vocab/words", query: { q: q.value } }); }

// 预计全部学完/掌握
const eta = computed(() => {
  const left = prog.value.total - prog.value.learned;
  if (!left) return "已全部学过";
  const days = Math.ceil(left / Math.max(1, vs.settings.newPerDay));
  const d = new Date(); d.setDate(d.getDate() + days);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日（约 ${days} 天）`;
});
// 打卡日历：最近 15 周
const heat = computed(() => {
  const count: Record<string, number> = {};
  for (const e of vs.log) { const k = dayKey(new Date(e.at)); count[k] = (count[k] || 0) + 1; }
  const days: { k: string; n: number; c: boolean; today: boolean; future: boolean }[] = [];
  const end = new Date(); const start = new Date(); start.setDate(end.getDate() - 7 * 15 + 1 - ((end.getDay() + 6) % 7) + 6);
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  for (let d = new Date(start); days.length < 7 * 15; d.setDate(d.getDate() + 1)) {
    const k = dayKey(d); days.push({ k, n: count[k] || 0, c: vs.checkins.includes(k), today: k === dayKey(), future: d > end });
  }
  return days;
});
const lvl = (n: number) => (n === 0 ? 0 : n < 15 ? 1 : n < 40 ? 2 : n < 80 ? 3 : 4);
// 最近 7 天新学/复习/正确率
const week = computed(() => {
  const out = [] as { label: string; n: number; r: number; acc: number | null }[];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i); const k = dayKey(d);
    const ev = vs.log.filter((e) => dayKey(new Date(e.at)) === k);
    const graded = ev.filter((e) => e.correct != null);
    out.push({ label: i === 0 ? "今天" : `${d.getMonth() + 1}/${d.getDate()}`, n: new Set(ev.filter((e) => e.kind === "new" || e.kind === "kill").map((e) => e.id)).size, r: new Set(ev.filter((e) => e.kind === "review").map((e) => e.id)).size, acc: graded.length ? Math.round((graded.filter((e) => e.correct).length / graded.length) * 100) : null });
  }
  return out;
});
const weekMax = computed(() => Math.max(10, ...week.value.map((d) => d.n + d.r)));
const acc7 = computed(() => { const g = vs.log.filter((e) => e.correct != null && Date.now() - Date.parse(e.at) < 7 * 86400000); return g.length ? Math.round((g.filter((e) => e.correct).length / g.length) * 100) : null; });
// 遗忘曲线：按已学词的平均记忆稳定性
const avgS = computed(() => { const c = Object.values(vs.cards).filter((x) => x.state !== 0 && !x.mastered && x.s > 0); return c.length ? c.reduce((a, x) => a + x.s, 0) / c.length : 0; });
function curve(S: number) { const pts = []; for (let t = 0; t <= 30; t += 0.5) pts.push(`${(t / 30) * 300},${100 - retrievability(t, S) * 100}`); return pts.join(" "); }
const half = computed(() => { if (!avgS.value) return null; let t = 0; while (retrievability(t, avgS.value) > 0.9 && t < 3650) t += 0.25; return t; });

function setBook(id: string) { vs.settings.book = id; saveSettings(); toast("已切换词书", "ok"); }
function step(k: "newPerDay" | "reviewCap", d: number) { vs.settings[k] = Math.min(k === "newPerDay" ? 200 : 999, Math.max(k === "newPerDay" ? 5 : 20, vs.settings[k] + d)); saveSettings(); }
const settingsOpen = ref(false);
// 打卡记录保留；标题按当前队列：打卡后又有词到期（或恢复了已斩词）时提示还要复习
const checkedIn = computed(() => vs.checkins.includes(dayKey()));
const left = computed(() => p.value.newLeft + p.value.reviewLeft);
const done = computed(() => left.value === 0 && (p.value.done || checkedIn.value));
</script>

<template>
  <div class="vh">
    <div class="toolbar drag"><h1 class="serif">单词</h1><span class="grow" />
      <form class="input search no-drag" @submit.prevent="search"><Icon name="search" size="sm" /><input v-model="q" placeholder="查词：英文或中文" spellcheck="false" /></form>
      <RouterLink to="/vocab/words" class="btn sm">单词本</RouterLink>
    </div>
    <div class="vh-scroll">
      <div v-if="vs.loaded && !activeBooks().length" class="vh-empty">
        <EmptyState icon="words" title="先装一本词书" body="词书在下载中心的“词表”分类里：雅思核心、学术词、基础词和按话题分的分册。下载后离线可用，带英美发音。">
          <RouterLink to="/downloads?cat=词表" class="btn primary lg"><Icon name="download" />去下载词书</RouterLink>
        </EmptyState>
      </div>
      <div v-else class="vh-inner">
        <!-- 今日 -->
        <section class="today card">
          <div class="today-main">
            <div class="label">今日计划 · {{ new Date().getMonth() + 1 }} 月 {{ new Date().getDate() }} 日</div>
            <h2 class="serif">{{ done ? "今天的任务完成了" : checkedIn && left > 0 ? `已打卡，又有 ${left} 个词要复习` : left > 0 ? "今天还要学一会儿" : "今天还没开始" }}</h2>
            <div class="today-nums">
              <div><b class="num">{{ p.learned }}<small> / {{ vs.settings.newPerDay }}</small></b><span>新学</span></div>
              <div><b class="num">{{ p.reviewLeft }}</b><span>待复习</span></div>
              <div><b class="num">{{ p.minutes }}<small> 分钟</small></b><span>预计用时</span></div>
              <div><b class="num">{{ streak() }}<small> 天</small></b><span>连续打卡</span></div>
            </div>
            <div class="row gap-2 today-act">
              <button v-if="p.newLeft" class="btn primary lg" @click="router.push({ path: '/vocab/study', query: { mode: 'new' } })"><Icon name="play" size="sm" />学新词 {{ p.newLeft }}</button>
              <button v-if="p.reviewLeft" class="btn lg" :class="{ primary: !p.newLeft }" @click="router.push({ path: '/vocab/study', query: { mode: 'review' } })"><Icon name="refresh" size="sm" />复习 {{ p.reviewLeft }}</button>
              <button v-if="!p.newLeft" class="btn lg" @click="router.push({ path: '/vocab/study', query: { mode: 'extra' } })">再学一组</button>
              <span v-if="checkedIn" class="tag ok done-tag"><Icon name="check" size="xs" />已打卡</span>
            </div>
          </div>
          <div class="today-side">
            <div class="ring-wrap">
              <svg viewBox="0 0 120 120" class="vh-ring"><circle cx="60" cy="60" r="52" class="rt" /><circle v-if="prog.learned" cx="60" cy="60" r="52" class="rv" :style="{ strokeDasharray: `${(prog.learned / Math.max(1, prog.total)) * 327} 327` }" /></svg>
              <div class="ring-c"><b class="num serif">{{ prog.learned }}</b><span>/ {{ prog.total }} 已学</span></div>
            </div>
            <p v-if="prog.total > prog.learned" class="muted eta">按每天 {{ vs.settings.newPerDay }} 个新词<br />预计 <span class="nw">{{ eta }}</span>学完本书</p>
            <p v-else class="muted eta">这本书的词都学过了</p>
          </div>
        </section>

        <div class="vh-grid">
          <!-- 词书 -->
          <section class="card vh-card">
            <header><h3 class="serif">词书</h3><span class="grow" /><RouterLink to="/downloads?cat=词表" class="btn ghost sm"><Icon name="cloud" size="sm" />更多词书</RouterLink></header>
            <button v-for="b in activeBooks()" :key="b.packId" class="book-row" :class="{ on: b.packId === book?.packId }" @click="setBook(b.packId)">
              <div class="book-ic serif">{{ b.book.title.replace(/^.*·\s*/, "").slice(0, 1) }}</div>
              <div class="grow"><div class="row gap-2"><b>{{ b.book.title }}</b><span v-if="b.vocabVersion < 2" class="tag">基础版</span></div>
                <div class="bar"><i :style="{ width: (bookProgress(b.packId).learned / Math.max(1, bookProgress(b.packId).total)) * 100 + '%' }" /></div></div>
              <span class="muted num">{{ bookProgress(b.packId).learned }}/{{ bookProgress(b.packId).total }}</span>
              <Icon v-if="b.packId === book?.packId" name="check" size="sm" class="cur-ic" />
            </button>
          </section>

          <!-- 单词本入口与设置 -->
          <section class="card vh-card">
            <header><h3 class="serif">单词本</h3></header>
            <div class="tiles">
              <RouterLink to="/vocab/words?tab=wrong" class="tile"><Icon name="target" /><b class="num">{{ wrongCount }}</b><span>错词本</span></RouterLink>
              <RouterLink to="/vocab/words?tab=star" class="tile"><Icon name="marker" /><b class="num">{{ starCount }}</b><span>生词本<template v-if="starredNew().length"> · {{ starredNew().length }} 待学</template></span></RouterLink>
              <RouterLink to="/vocab/words?tab=mastered" class="tile"><Icon name="check" /><b class="num">{{ prog.mastered }}</b><span>已掌握</span></RouterLink>
            </div>
            <button v-if="wrongCount" class="btn sm wrong-btn" @click="router.push({ path: '/vocab/study', query: { mode: 'wrong' } })">练一练错词</button>
            <div class="divider" />
            <button class="adv-toggle" @click="settingsOpen = !settingsOpen"><Icon :name="settingsOpen ? 'chev-d' : 'chev-r'" size="sm" />学习设置</button>
            <div v-if="settingsOpen" class="vset">
              <div class="vset-row"><span>每日新词</span><div class="stepper"><button class="btn sm icon" @click="step('newPerDay', -5)"><Icon name="minus" size="sm" /></button><b class="num">{{ vs.settings.newPerDay }}</b><button class="btn sm icon" @click="step('newPerDay', 5)"><Icon name="plus" size="sm" /></button></div></div>
              <div class="vset-row"><span>每日复习上限</span><div class="stepper"><button class="btn sm icon" @click="step('reviewCap', -20)"><Icon name="minus" size="sm" /></button><b class="num">{{ vs.settings.reviewCap }}</b><button class="btn sm icon" @click="step('reviewCap', 20)"><Icon name="plus" size="sm" /></button></div></div>
              <div class="vset-row"><span>发音</span><div class="seg sm"><button :class="{ on: vs.settings.accent === 'en-GB' }" @click="vs.settings.accent = 'en-GB'; saveSettings()">英音</button><button :class="{ on: vs.settings.accent === 'en-US' }" @click="vs.settings.accent = 'en-US'; saveSettings()">美音</button></div></div>
              <div class="vset-row"><span>自动发音</span><button class="switch" :class="{ on: vs.settings.autoPlay }" @click="vs.settings.autoPlay = !vs.settings.autoPlay; saveSettings()" /></div>
            </div>
          </section>

          <!-- 统计 -->
          <section class="card vh-card wide">
            <header><h3 class="serif">学习统计</h3><span class="grow" /><span class="muted">近 7 天正确率 {{ acc7 ?? "—" }}{{ acc7 != null ? "%" : "" }}</span></header>
            <div class="stats-row">
              <div class="week">
                <div class="label">最近 7 天</div>
                <div class="bars">
                  <div v-for="d in week" :key="d.label" class="bcol" :title="`新学 ${d.n} · 复习 ${d.r}${d.acc != null ? ' · 正确率 ' + d.acc + '%' : ''}`">
                    <div class="bstack"><i class="r" :style="{ height: (d.r / weekMax) * 100 + '%' }" /><i class="n" :style="{ height: (d.n / weekMax) * 100 + '%' }" /></div>
                    <span>{{ d.label }}</span>
                  </div>
                </div>
                <div class="legend"><span><i class="n" />新学</span><span><i class="r" />复习</span></div>
              </div>
              <div class="curve">
                <div class="label">遗忘曲线</div>
                <svg viewBox="-28 -8 340 130" class="curve-svg">
                  <line x1="0" y1="100" x2="300" y2="100" class="ax" /><line x1="0" y1="0" x2="0" y2="100" class="ax" />
                  <line x1="0" y1="10" x2="300" y2="10" class="grid" />
                  <text x="-6" y="4" class="tk" text-anchor="end">100%</text><text x="300" y="6" class="tk" text-anchor="end">90%</text><text x="-6" y="103" class="tk" text-anchor="end">0</text>
                  <text x="0" y="116" class="tk">今天</text><text x="150" y="116" class="tk" text-anchor="middle">15 天</text><text x="300" y="116" class="tk" text-anchor="end">30 天</text>
                  <polyline :points="curve(1.2)" class="c0" />
                  <polyline v-if="avgS" :points="curve(avgS)" class="c1" />
                </svg>
                <p class="muted curve-note"><template v-if="half != null">已学词平均约 <b>{{ half.toFixed(half < 3 ? 1 : 0) }} 天</b>后回忆率降到 90%，系统会在那之前安排复习。</template><template v-else>开始学习后，这里会按你的记忆数据画出曲线。</template>虚线是学一遍不复习的样子。</p>
              </div>
              <div class="heat-wrap">
                <div class="label">打卡日历 · 近 15 周</div>
                <div class="heat"><i v-for="d in heat" :key="d.k" :class="[`l${lvl(d.n)}`, { c: d.c, t: d.today, f: d.future }]" :title="`${d.k}：${d.n} 次作答${d.c ? ' · 已打卡' : ''}`" /></div>
                <div class="legend"><span>少</span><i class="l1" /><i class="l2" /><i class="l3" /><i class="l4" /><span>多</span><span class="cl"><i class="c" />已打卡</span></div>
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
.vh .toolbar .search { width: 240px; height: 32px; }
.vh .toolbar .btn.sm { height: 32px; padding: 0 12px; }
.vh-scroll { flex: 1; overflow: auto; }
.vh-empty .empty { margin-top: 10vh; }
.vh-inner { max-width: 1040px; margin: 0 auto; padding: 28px 36px 60px; display: flex; flex-direction: column; gap: 18px; }
.today { display: flex; gap: 28px; padding: 26px 30px; align-items: center; }
.today-main { flex: 1; min-width: 0; }
.today h2 { font-size: 30px; font-weight: 500; margin: 6px 0 18px; }
.today-nums { display: flex; gap: 36px; }
.today-nums b { display: block; font-family: var(--font-display); font-size: 30px; font-weight: 500; line-height: 1.1; }
.today-nums small { font-size: 15px; color: var(--c-text-3); font-weight: 400; }
.today-nums span { font-size: var(--fs-12); color: var(--c-text-3); }
.today-act { margin-top: 22px; }
.done-tag { height: 28px; margin-left: 6px; }
.today-side { width: 220px; display: flex; flex-direction: column; align-items: center; gap: 10px; }
.ring-wrap { position: relative; width: 150px; height: 150px; }
.vh-ring { width: 100%; height: 100%; transform: rotate(-90deg); }
.vh-ring circle { fill: none; stroke-width: 9; }
.vh-ring .rt { stroke: var(--c-surface-3); }
.vh-ring .rv { stroke: var(--c-primary); stroke-linecap: round; transition: stroke-dasharray var(--dur-slow); }
.ring-c { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; }
.ring-c b { font-size: 34px; font-weight: 500; line-height: 1; }
.ring-c span { font-size: var(--fs-12); color: var(--c-text-3); margin-top: 4px; }
.eta { font-size: var(--fs-12); text-align: center; line-height: 1.6; }
.eta .nw { white-space: nowrap; }
.vh-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }
.vh-card { padding: 4px 0 14px; overflow: hidden; }
.vh-card.wide { grid-column: 1 / -1; }
.vh-card > header { display: flex; align-items: center; gap: 8px; padding: 14px 18px 8px; }
.vh-card > header h3 { font-size: var(--fs-15); font-weight: 600; }
.book-row { display: flex; align-items: center; gap: 12px; width: calc(100% - 16px); margin: 0 8px; padding: 10px; border: 0; background: transparent; border-radius: 12px; text-align: left; transition: background var(--dur-fast) var(--ease); }
.book-row:hover { background: var(--c-hover); }
.book-row.on { background: var(--c-surface-3); }
.book-row b { font-size: var(--fs-13); font-weight: 500; }
.book-row .bar { margin-top: 7px; height: 4px; }
.book-row.on .bar { background: color-mix(in srgb, var(--c-text) 8%, transparent); }
.book-row .muted { font-size: var(--fs-12); min-width: 52px; text-align: right; }
.book-ic { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; background: var(--c-surface-3); color: var(--c-text-2); font-size: 15px; flex: none; }
.book-row.on .book-ic { background: var(--c-primary-fill); color: var(--c-on-primary); }
.cur-ic { color: var(--c-primary); }
.tiles { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; padding: 4px 18px 12px; }
.tile { display: flex; flex-direction: column; gap: 2px; padding: 14px 14px 12px; border-radius: 14px; background: var(--c-bg); color: var(--c-text); border: 1px solid var(--c-divider); transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease); }
.tile:hover { border-color: var(--c-border-strong); background: var(--n-0); }
.tile .ic { color: var(--c-text-3); margin-bottom: 4px; }
.tile b { font-family: var(--font-display); font-size: 26px; font-weight: 500; line-height: 1.2; }
.tile span { font-size: var(--fs-12); color: var(--c-text-3); }
.wrong-btn { margin: 0 18px 12px; }
.vh-card .divider { margin: 2px 18px 6px; }
.vh-card .adv-toggle { margin-left: 12px; display: inline-flex; align-items: center; gap: 4px; border: 0; background: transparent; color: var(--c-text-3); font-size: var(--fs-12); padding: 4px 6px; border-radius: 6px; transition: background var(--dur-fast), color var(--dur-fast); }
.vh-card .adv-toggle:hover { background: var(--c-hover); color: var(--c-text-2); }
.vset { padding: 4px 18px 0; }
.vset-row { display: flex; align-items: center; justify-content: space-between; padding: 7px 0; font-size: var(--fs-13); color: var(--c-text-2); }
.vset-row + .vset-row { border-top: 1px solid var(--c-divider); }
.vset .stepper b { font-size: 17px; min-width: 36px; }
.stats-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr) auto; gap: 28px; padding: 6px 18px 12px; align-items: start; }
.stats-row .label, .heat-wrap .label { margin-bottom: 10px; }
.bars { display: flex; gap: 8px; align-items: flex-end; height: 122px; }
.bcol { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 6px; height: 100%; }
.bstack { flex: 1; width: 100%; max-width: 28px; display: flex; flex-direction: column-reverse; border-radius: 6px; overflow: hidden; background: var(--c-hover); }
.bstack i { display: block; width: 100%; }
.bstack .n, .legend .n { background: var(--c-primary); } .bstack .r, .legend .r { background: var(--c-note); }
.bcol span { font-size: 11px; color: var(--c-text-3); white-space: nowrap; font-variant-numeric: tabular-nums; }
.legend { display: flex; gap: 12px; align-items: center; margin-top: 8px; font-size: 11px; color: var(--c-text-3); }
.legend i { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 4px; vertical-align: -1px; }
.legend span { display: inline-flex; align-items: center; }
.curve-svg { width: 100%; height: 140px; overflow: visible; }
.curve-svg .ax { stroke: var(--c-border-strong); stroke-width: 1; }
.curve-svg .grid { stroke: var(--c-divider); stroke-dasharray: 3 3; }
.curve-svg .tk { font-size: 10.5px; fill: var(--c-text-3); font-family: var(--font-ui); font-variant-numeric: tabular-nums; }
.curve-svg .c0 { fill: none; stroke: var(--n-400); stroke-width: 1.5; stroke-dasharray: 4 4; }
.curve-svg .c1 { fill: none; stroke: var(--c-primary); stroke-width: 2.5; }
.curve-note { font-size: var(--fs-12); line-height: 1.6; margin-top: 4px; }
.curve-note b { color: var(--c-text); }
.heat-wrap { min-width: 0; }
.heat { display: grid; grid-template-rows: repeat(7, 13px); grid-auto-flow: column; grid-auto-columns: 13px; gap: 4px; }
.heat i { border-radius: 3px; background: var(--c-hover); display: block; width: 13px; height: 13px; }
.heat-wrap .legend { gap: 4px; margin-top: 10px; }
.heat-wrap .legend i { margin: 0; width: 11px; height: 11px; background: var(--c-hover); }
.heat-wrap .legend > span { margin: 0 2px; }
.heat i.l1, .legend i.l1 { background: color-mix(in srgb, var(--c-primary) 25%, transparent); }
.heat i.l2, .legend i.l2 { background: color-mix(in srgb, var(--c-primary) 45%, transparent); }
.heat i.l3, .legend i.l3 { background: color-mix(in srgb, var(--c-primary) 70%, transparent); }
.heat i.l4, .legend i.l4 { background: var(--c-primary); }
.heat i.c, .legend i.c { box-shadow: inset 0 0 0 2px var(--c-correct); }
.heat i.t { outline: 1.5px solid var(--c-text-2); outline-offset: 1px; }
.heat i.f { opacity: .3; }
.legend .cl { margin-left: 10px; gap: 4px; }
@media (max-width: 1180px) { .stats-row { grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr); } .heat-wrap { grid-column: 1 / -1; } }
</style>
