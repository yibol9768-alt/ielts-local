<script setup lang="ts">
// 全真模考中心（MockCenterView）：
// 扫描已安装/在线题库中的整套模考专辑，提供一键智能组卷（听力 30m+10m / 阅读 60m）及单科限时入口，
// 保留未完成模考续做入口（compDrafts），展示历史模考记录与官方风格成绩单（ScoreReportCard）及海报分享（SharePosterModal）。
import { computed, onActivated, onMounted, reactive, ref } from "vue";
import { useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import ScoreReportCard from "@/components/growth/ScoreReportCard.vue";
import SharePosterModal from "@/components/growth/SharePosterModal.vue";
import { api, ApiError } from "@/lib/api";
import { allUnits, lib, loadLibrary, packCat } from "@/lib/library";
import { coach, cs, examDay, loadCoach, type Analysis } from "@/lib/coach";
import { compDrafts, dropCompDraft, mockComp, remainText, rememberMockComp, type CompDraft } from "@/exam/compDrafts";
import { albumName, channelZh, dateTime, fmtBand, pct, shortDate } from "@/lib/format";
import { confirmDialog, toast } from "@/lib/overlay";
import { friendlyError } from "@/lib/errors";
import { loadSpeaking, spk } from "@/lib/speaking";
import { cardList, loadVocab } from "@/lib/vocab/store";
import { isMastered } from "@/lib/vocab/fsrs";
import { IS_WEB } from "@/web/session";
import type { Album, UnitRow } from "@/lib/types";
import type { ShareCardScoreData, ShareCardStreakData, ShareCardTemplate } from "@/lib/shareCard";

interface HistoryRec {
  recordId: string;
  channel: string;
  titleEn?: string;
  titleZh?: string;
  accuracy: number | null;
  completedAt: string;
  reviewTarget?: { attemptId: string };
}

interface MockAlbumCard {
  album: Album;
  channel: "listening" | "reading";
  units: UnitRow[];
  completeSet: boolean;
  doneCount: number;
  avgMyAccuracy: number | null;
  lastAt: string | null;
  resumeCompId: string | null;
  durationLabel: string;
  partLabel: string;
}

const router = useRouter();
const isWeb = computed(() => IS_WEB || Boolean((window.trainer as any)?.web));

const MOCK_SLOTS: Record<"listening" | "reading", string[]> = {
  listening: ["P1", "P2", "P3", "P4"],
  reading: ["P1", "P2", "P3"]
};

const st = reactive({
  initialLoading: true,
  retrying: false,
  busyKey: "" as string,
  error: "",
  analysis: null as Analysis | null,
  analysisLoading: false,
  records: [] as HistoryRec[],
  shareOpen: false,
  shareTemplate: "score" as ShareCardTemplate
});

const drafts = ref<CompDraft[]>(compDrafts());

function refreshDrafts() {
  drafts.value = compDrafts();
}

async function loadCenterData(forceLib = false) {
  st.error = "";
  const libTask = loadLibrary(forceLib).catch(() => null);
  const coachTask = loadCoach().catch(() => null);
  const vocabTask = loadVocab().catch(() => null);
  const analysisTask = (async () => {
    st.analysisLoading = true;
    try {
      st.analysis = await coach.profileAnalysis();
    } catch {
      st.analysis = null;
    } finally {
      st.analysisLoading = false;
    }
  })();
  const historyTask = (async () => {
    try {
      const r = await api.get<{ records?: HistoryRec[]; list?: HistoryRec[] }>("/practice/v1/me/practice-history/records", {
        pageNo: 1,
        pageSize: 60
      });
      st.records = (r.records || r.list || []).filter((x) => x.channel === "listening" || x.channel === "reading");
    } catch {
      st.records = [];
    }
  })();

  await Promise.all([libTask, coachTask, vocabTask, analysisTask, historyTask]);
  refreshDrafts();
  st.initialLoading = false;
}

async function retryLoad() {
  if (st.retrying || lib.loading) return;
  st.retrying = true;
  try {
    await loadCenterData(true);
  } finally {
    st.retrying = false;
  }
}

onMounted(() => {
  void loadCenterData(true);
});

onActivated(() => {
  refreshDrafts();
  if (!lib.loaded && !lib.loading && lib.error) void retryLoad();
});

const hasLibraryContent = computed(() => lib.albums.length > 0 && allUnits().length > 0);
const listeningUnitCount = computed(() => allUnits().filter((u) => u.channel === "listening").length);
const readingUnitCount = computed(() => allUnits().filter((u) => u.channel === "reading").length);

function canComposeChannel(channel: "listening" | "reading"): boolean {
  const slots = MOCK_SLOTS[channel];
  const list = allUnits().filter((u) => u.channel === channel);
  if (!list.length) return false;
  const haveSlots = new Set(list.map((u) => String((u as any).mixedSlot || u.partNo || "").toUpperCase()));
  return slots.every((sl) => haveSlots.has(sl)) || list.length >= slots.length;
}

const canSmartListening = computed(() => canComposeChannel("listening"));
const canSmartReading = computed(() => canComposeChannel("reading"));

/** 扫描所有可用于整套模考的专辑（优先识别模考题包/名称含“模考”的专辑，其次列包含完整 P1–P3 / P1–P4 的专辑） */
const mockAlbums = computed<MockAlbumCard[]>(() => {
  void lib.stamp;
  const mockPackAlbumIds = new Set(
    lib.packs
      .filter((p) => packCat(p) === "模考")
      .flatMap((p) => p.source?.albums || [])
  );

  const cards: MockAlbumCard[] = [];
  for (const album of lib.albums) {
    if (album.channel !== "listening" && album.channel !== "reading") continue;
    const list = lib.units[album.id]?.list || [];
    if (!list.length) continue;
    const ch = album.channel;
    const slots = MOCK_SLOTS[ch];
    const picked = slots.map((sl) => list.find((u) => String((u as any).mixedSlot || "").toUpperCase() === sl));
    const completeSet = picked.every(Boolean) && list.length === slots.length;
    const isMockTagged = /模考/.test(album.title) || mockPackAlbumIds.has(album.id);
    if (!isMockTagged && !completeSet) continue;

    const units = completeSet ? (picked as UnitRow[]) : list.slice(0, slots.length);
    const done = list.filter((u) => Boolean(u.resultId));
    const accList = done.filter((u) => u.myAccuracy != null);
    const lastAt = done
      .map((u) => u.lastAttemptAt)
      .filter((x): x is string => Boolean(x))
      .sort()
      .pop() || null;

    cards.push({
      album,
      channel: ch,
      units,
      completeSet,
      doneCount: done.length,
      avgMyAccuracy: accList.length ? accList.reduce((sum, u) => sum + Number(u.myAccuracy), 0) / accList.length : null,
      lastAt,
      resumeCompId: mockComp(album.id),
      durationLabel: ch === "listening" ? "30+10 分钟" : "60 分钟",
      partLabel: ch === "listening" ? "Part 1–4 · 40 题" : "Passage 1–3 · 40 题"
    });
  }

  return cards.sort((a, b) => Number(Boolean(b.resumeCompId)) - Number(Boolean(a.resumeCompId)) || Number(b.completeSet) - Number(a.completeSet));
});

const examDateStr = computed(() => examDay(cs.profile, cs.plan));

const countdownDays = computed<number | null>(() => {
  if (!examDateStr.value) return null;
  const ts = Date.parse(`${examDateStr.value.slice(0, 10)}T00:00:00`);
  if (!Number.isFinite(ts)) return null;
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const diff = Math.ceil((ts - now.getTime()) / 86400000);
  return diff >= 0 ? diff : null;
});

const examRules = [
  { key: "listening", icon: "head", title: "听力 Listening", time: "30m + 10m", detail: "4 个 Part 共 40 题，音频播放 30 分钟，另含 10 分钟检查誊写" },
  { key: "reading", icon: "book", title: "阅读 Reading", time: "60 分钟", detail: "3 篇学术长文共 40 题，建议每篇控制在 20 分钟内完成" },
  { key: "writing", icon: "pen", title: "写作 Writing", time: "60 分钟", detail: "Task 1 图表（20m）+ Task 2 议论文（40m），支持 AI 逐项评分" },
  { key: "speaking", icon: "mic", title: "口语 Speaking", time: "11–14 分钟", detail: "Part 1 日常问答 + Part 2 话题卡 + Part 3 深度追问" }
];

const mockHistory = computed(() => {
  const fullOnly = st.records.filter((r) => /模考|整套|组卷|mixed|composition/i.test(`${r.titleEn || ""} ${r.titleZh || ""}`));
  return (fullOnly.length ? fullOnly : st.records).slice(0, 8);
});

const trendPoints = computed(() => {
  const trends = st.analysis?.trends || [];
  const listening = trends.find((t) => t.channel === "listening");
  const reading = trends.find((t) => t.channel === "reading");
  return { listening, reading };
});

function skillBandOf(skill: "listening" | "reading" | "writing" | "speaking"): number | null {
  return st.analysis?.bands?.find((b) => b.skill === skill)?.band ?? null;
}

const scoreShareData = computed<ShareCardScoreData>(() => ({
  overall: st.analysis?.overall?.band ?? null,
  skills: {
    listening: skillBandOf("listening"),
    reading: skillBandOf("reading"),
    writing: skillBandOf("writing"),
    speaking: skillBandOf("speaking")
  },
  targetOverall: cs.profile?.targetBand?.overall ?? null,
  countdownDays: countdownDays.value,
  examDate: examDateStr.value,
  attempts: st.analysis?.attempts ?? st.records.length,
  questions: st.analysis?.questions ?? 0,
  strengthLabel: st.analysis?.strengths?.[0]?.labelZh || null,
  weaknessLabel: st.analysis?.weaknesses?.[0]?.labelZh || null
}));

const streakShareData = computed<ShareCardStreakData>(() => {
  const masteredWords = cardList().filter(isMastered).length;
  const streakDays = cs.today?.streak ?? (st.records.length ? 1 : 0);
  const weeklyPct = cs.today?.pace?.actualPct != null ? Math.round(cs.today.pace.actualPct) : null;
  return {
    streakDays,
    totalQuestions: st.analysis?.questions ?? 0,
    masteredWords,
    weeklyCompletionPct: weeklyPct,
    totalAttempts: st.analysis?.attempts ?? st.records.length,
    targetOverall: cs.profile?.targetBand?.overall ?? null,
    countdownDays: countdownDays.value
  };
});

function openShare(template: ShareCardTemplate) {
  st.shareTemplate = template;
  st.shareOpen = true;
}

function compTitle(c: CompDraft): string {
  return `${c.channel === "listening" ? "听力" : "阅读"}${c.parts.length ? ` ${c.parts.length} 篇` : "整套"}模考`;
}

function resumeDraft(c: CompDraft) {
  router.push({ name: "exam", params: { unitId: "c" }, query: { composition: c.compId } });
}

async function abandonDraft(c: CompDraft) {
  const ok = await confirmDialog({
    title: "放弃这套未完成的模考？",
    body: `已作答的 ${c.answered} 题、标记和笔记会被清空，无法恢复。`,
    ok: "放弃",
    danger: true
  });
  if (!ok) return;
  const cleared = dropCompDraft(c.compId);
  refreshDrafts();
  if (!cleared) {
    toast("未能清除本机草稿，请稍后重试", "error");
  }
}

async function startAlbumMock(card: MockAlbumCard) {
  if (st.busyKey) return;
  if (card.resumeCompId) {
    router.push({ name: "exam", params: { unitId: "c" }, query: { composition: card.resumeCompId } });
    return;
  }
  st.busyKey = `album:${card.album.id}`;
  try {
    const r = await api.post<{ compositionId: string }>("/practice/v1/mixed-practice/manual-compositions", {
      channel: card.channel,
      selections: card.units.map((u) => ({ albumId: u.albumId || card.album.id, unitId: u.id, partId: u.partId }))
    });
    rememberMockComp(card.album.id, r.compositionId);
    refreshDrafts();
    router.push({ name: "exam", params: { unitId: "c" }, query: { composition: r.compositionId } });
  } catch (e: unknown) {
    toast(`未能开启整套模考：${friendlyError(e, "请检查网络或题包后重试")}`, "error");
  } finally {
    st.busyKey = "";
  }
}

async function startSmartMock(channel: "listening" | "reading", tag: string = channel) {
  if (st.busyKey) return;
  st.busyKey = `smart:${tag}`;
  try {
    const res = await api.post<{ compositionId: string }>("/practice/v1/mixed-practice/compose", {
      channel,
      onlyUndone: true,
      difficulty: "random",
      seed: Date.now()
    });
    router.push({ name: "exam", params: { unitId: "c" }, query: { composition: res.compositionId } });
  } catch (e: unknown) {
    const msg =
      e instanceof ApiError && /NOT_ENOUGH/.test(String(e.message))
        ? `当前题库中${channelZh(channel)}篇目不足以凑齐一整套，请先安装对应题包。`
        : friendlyError(e, "智能组卷暂时没能成功，请稍后重试。");
    toast(msg, "error", { ms: 5000 });
  } finally {
    st.busyKey = "";
  }
}

async function startSpeakingMock() {
  if (st.busyKey) return;
  st.busyKey = "speaking";
  try {
    await loadSpeaking().catch(() => null);
    const set = spk.sets[0];
    if (set) {
      router.push({ path: "/speaking/practice", query: { set: set.setId, part: "0", from: "mock" } });
    } else {
      router.push("/speaking");
    }
  } finally {
    st.busyKey = "";
  }
}

function startWritingMock() {
  router.push("/writing");
}

function openHistoryRecord(rec: HistoryRec) {
  const id = rec.reviewTarget?.attemptId || rec.recordId;
  router.push({ path: `/review/${id}`, query: { from: "mock" } });
}
</script>

<template>
  <div class="mc-page">
    <div class="toolbar drag mc-toolbar">
      <h1 class="serif">全真模考中心</h1>
      <span v-if="countdownDays != null" class="tag primary num mc-cd-tag">
        {{ countdownDays === 0 ? "今日上考场" : `距考试 ${countdownDays} 天` }}
      </span>
      <span class="grow" />
      <div class="mc-toolbar-actions">
        <button type="button" class="btn sm" @click="openShare('streak')">
          <Icon name="spark" size="sm" />打卡海报
        </button>
        <button type="button" class="btn primary sm" @click="openShare('score')">
          <Icon name="image" size="sm" />生成成绩单海报
        </button>
      </div>
    </div>

    <div class="mc-scroll">
      <div class="mc-inner">
        <!-- Loading Skeleton -->
        <template v-if="st.initialLoading && !lib.loaded">
          <div class="mc-skel-grid">
            <div class="skel mc-skel-hero" />
            <div class="skel mc-skel-hero" />
          </div>
          <div class="skel mc-skel-report" />
        </template>

        <!-- Library Load Error -->
        <EmptyState
          v-else-if="!lib.loaded && !lib.loading && lib.error"
          icon="offline"
          title="模考题库暂时加载失败"
          :body="lib.error"
        >
          <button type="button" class="btn primary lg" :disabled="st.retrying || lib.loading" @click="retryLoad">
            <Icon name="refresh" size="sm" />{{ st.retrying || lib.loading ? "正在重试…" : "重新加载" }}
          </button>
        </EmptyState>

        <template v-else>
          <!-- Resume Unfinished Compositions -->
          <section v-if="drafts.length" class="card mc-resume-card" aria-label="未完成的模考">
            <div class="mc-sec-head">
              <div>
                <h2 class="serif">继续未完成的模考</h2>
                <p class="muted">离开页面后自动保留作答进度与剩余计时，可随时接着考完。</p>
              </div>
              <span class="tag primary num">{{ drafts.length }} 套进行中</span>
            </div>
            <div class="mc-draft-list">
              <div v-for="d in drafts" :key="d.compId" class="mc-draft-row">
                <div class="mc-draft-ic">
                  <Icon :name="d.channel === 'listening' ? 'head' : 'book'" size="sm" />
                </div>
                <div class="mc-draft-meta grow">
                  <b>{{ compTitle(d) }}</b>
                  <span class="muted num">
                    已答 {{ d.answered }} 题
                    <template v-if="remainText(d.timer, d.savedAt)"> · {{ remainText(d.timer, d.savedAt) }}</template>
                    <template v-if="d.savedAt"> · 保存于 {{ shortDate(new Date(d.savedAt).toISOString()) }}</template>
                  </span>
                </div>
                <div class="mc-draft-ops">
                  <button type="button" class="btn primary sm" @click="resumeDraft(d)">
                    <Icon name="play" size="xs" />继续模考
                  </button>
                  <button
                    type="button"
                    class="btn ghost sm"
                    :aria-label="`放弃 ${compTitle(d)}`"
                    @click="abandonDraft(d)"
                  >
                    放弃
                  </button>
                </div>
              </div>
            </div>
          </section>

          <!-- Hero: Smart Compose & Exam Rules -->
          <section class="mc-hero-grid">
            <div class="card mc-smart-card">
              <div class="mc-smart-head">
                <span class="tag primary">一键智能组卷</span>
                <h2 class="serif">按真实考试时长开启全真模考</h2>
                <p class="muted-2">
                  优先抽取未做篇目拼成完整套卷，交卷即出分项解析与估分；听读可连续完成，写作与口语随时配套限时冲刺。
                </p>
              </div>

              <div class="mc-launch-grid">
                <button
                  type="button"
                  class="mc-launch-tile mc-launch-primary"
                  :disabled="!canSmartListening || Boolean(st.busyKey)"
                  @click="startSmartMock('listening', 'combo')"
                >
                  <div class="mc-launch-top">
                    <span class="mc-launch-ic"><Icon name="clock" size="sm" /></span>
                    <span class="tag primary num">30+10m · 60m</span>
                  </div>
                  <b>一键开启听读模考</b>
                  <small>先考听力 P1–P4（30+10m），交卷后无缝衔接阅读 60m</small>
                  <span class="mc-launch-cta">
                    {{ st.busyKey === "smart:combo" ? "正在组卷…" : canSmartListening ? "立即组卷开考" : "需安装听力题包" }}
                    <Icon name="chev-r" size="xs" />
                  </span>
                </button>

                <button
                  type="button"
                  class="mc-launch-tile"
                  :disabled="!canSmartListening || Boolean(st.busyKey)"
                  @click="startSmartMock('listening', 'listening')"
                >
                  <div class="mc-launch-top">
                    <span class="mc-launch-ic"><Icon name="head" size="sm" /></span>
                    <span class="tag num">30+10 分钟</span>
                  </div>
                  <b>听力全真模考</b>
                  <small>Part 1–4 整套连续放音（当前题库 {{ listeningUnitCount }} 篇）</small>
                  <span class="mc-launch-cta">
                    {{ st.busyKey === "smart:listening" ? "正在组卷…" : canSmartListening ? "智能组卷听力" : "暂缺完整 Part" }}
                    <Icon name="chev-r" size="xs" />
                  </span>
                </button>

                <button
                  type="button"
                  class="mc-launch-tile"
                  :disabled="!canSmartReading || Boolean(st.busyKey)"
                  @click="startSmartMock('reading', 'reading')"
                >
                  <div class="mc-launch-top">
                    <span class="mc-launch-ic"><Icon name="book" size="sm" /></span>
                    <span class="tag num">60 分钟</span>
                  </div>
                  <b>阅读全真模考</b>
                  <small>Passage 1–3 三篇限时联考（当前题库 {{ readingUnitCount }} 篇）</small>
                  <span class="mc-launch-cta">
                    {{ st.busyKey === "smart:reading" ? "正在组卷…" : canSmartReading ? "智能组卷阅读" : "暂缺完整 Passage" }}
                    <Icon name="chev-r" size="xs" />
                  </span>
                </button>

                <div class="mc-sub-skills">
                  <button type="button" class="mc-mini-btn" @click="startWritingMock">
                    <Icon name="pen" size="sm" />
                    <span class="grow">
                      <b>写作限时模考</b>
                      <small>60 分钟 · Task 1 + Task 2</small>
                    </span>
                    <Icon name="chev-r" size="xs" />
                  </button>
                  <button type="button" class="mc-mini-btn" :disabled="st.busyKey === 'speaking'" @click="startSpeakingMock">
                    <Icon name="mic" size="sm" />
                    <span class="grow">
                      <b>口语全真模拟</b>
                      <small>11–14 分钟 · Part 1–3</small>
                    </span>
                    <Icon name="chev-r" size="xs" />
                  </button>
                </div>
              </div>
            </div>

            <!-- Official Exam Countdown & Rules Card -->
            <aside class="card mc-rules-card" aria-label="全真考试时长与规则">
              <div class="mc-sec-head">
                <div>
                  <h2 class="serif">官方考场计时规则</h2>
                  <p class="muted">全真计时、自动保存，交卷即出估分与错题复盘。</p>
                </div>
                <Icon name="target" size="lg" class="mc-rules-icon" />
              </div>
              <div class="mc-rules-list">
                <div v-for="r in examRules" :key="r.key" class="mc-rule-item">
                  <span class="mc-rule-ic"><Icon :name="r.icon" size="sm" /></span>
                  <div class="grow">
                    <div class="mc-rule-top">
                      <b>{{ r.title }}</b>
                      <span class="tag num">{{ r.time }}</span>
                    </div>
                    <p>{{ r.detail }}</p>
                  </div>
                </div>
              </div>
            </aside>
          </section>

          <!-- Available Full-Set Mock Albums -->
          <section class="card mc-albums-sec" aria-label="可用全真模考套卷">
            <div class="mc-sec-head">
              <div>
                <h2 class="serif">可用全真模考套卷</h2>
                <p class="muted">自动扫描已安装或在线可用的完整模考专辑，一键进入整套限时作答。</p>
              </div>
              <RouterLink v-if="!isWeb" to="/downloads?cat=模考,阅读,听力" class="btn ghost sm">
                <Icon name="download" size="xs" />获取更多模考题包
              </RouterLink>
            </div>

            <EmptyState
              v-if="!hasLibraryContent"
              icon="target"
              title="还没有可用的模考题库"
              :body="
                isWeb
                  ? '网页版模考题库由服务器统一提供，题目上线后点击刷新即可开始全真模考。'
                  : '安装阅读、听力或入门模考题包后，整套模考与智能组卷都会自动出现在这里。'
              "
            >
              <button v-if="isWeb" type="button" class="btn primary lg" :disabled="st.retrying" @click="retryLoad">
                <Icon name="refresh" size="sm" />{{ st.retrying ? "正在刷新…" : "刷新题库" }}
              </button>
              <RouterLink v-else to="/downloads?cat=模考,阅读,听力" class="btn primary lg">
                <Icon name="download" size="sm" />去安装模考题包
              </RouterLink>
            </EmptyState>

            <div v-else-if="mockAlbums.length" class="mc-album-grid">
              <article v-for="card in mockAlbums" :key="card.album.id" class="mc-album-card">
                <div class="mc-album-top">
                  <span class="mc-album-badge">{{ card.channel === "listening" ? "L" : "R" }}</span>
                  <div class="grow mc-album-titles">
                    <h3 class="serif ellipsis">{{ albumName(card.album.title) }}</h3>
                    <p class="muted num">{{ card.partLabel }} · {{ card.durationLabel }}</p>
                  </div>
                  <span v-if="card.resumeCompId" class="tag primary">进行中</span>
                  <span v-else-if="card.doneCount >= card.units.length" class="tag ok">已完成</span>
                </div>

                <div class="mc-album-stats">
                  <div class="mc-album-stat">
                    <span>完成进度</span>
                    <b class="num">{{ card.doneCount }} / {{ card.units.length }} 篇</b>
                  </div>
                  <div class="mc-album-stat">
                    <span>平均正确率</span>
                    <b class="num">{{ pct(card.avgMyAccuracy) }}</b>
                  </div>
                  <div class="mc-album-stat">
                    <span>最近练习</span>
                    <b class="num">{{ card.lastAt ? shortDate(card.lastAt).replace(/ \d\d:\d\d$/, "") : "未开始" }}</b>
                  </div>
                </div>

                <div class="mc-album-foot">
                  <button
                    type="button"
                    class="btn primary sm mc-album-go"
                    :disabled="Boolean(st.busyKey)"
                    @click="startAlbumMock(card)"
                  >
                    <Icon name="play" size="xs" />
                    {{
                      st.busyKey === `album:${card.album.id}`
                        ? "准备考场…"
                        : card.resumeCompId
                          ? "继续整套模考"
                          : "开始整套模考"
                    }}
                  </button>
                  <RouterLink
                    :to="{ path: '/library', query: { albumId: card.album.id } }"
                    class="btn ghost sm"
                  >
                    查看篇目
                  </RouterLink>
                </div>
              </article>
            </div>

            <div v-else class="mc-fallback-banner">
              <Icon name="info" size="sm" />
              <div class="grow">
                <b>已就绪 {{ listeningUnitCount }} 篇听力与 {{ readingUnitCount }} 篇阅读题目</b>
                <p class="muted">当前题库暂无独立“模考”标签专辑，可直接使用上方「一键智能组卷」拼出整套听读模考。</p>
              </div>
              <button
                v-if="canSmartReading"
                type="button"
                class="btn primary sm"
                :disabled="Boolean(st.busyKey)"
                @click="startSmartMock('reading', 'fallback-reading')"
              >
                立即组卷阅读
              </button>
            </div>
          </section>

          <!-- Official Style Score Report Card -->
          <section class="mc-report-sec" aria-label="官方风格模考成绩单">
            <div class="mc-sec-head mc-report-head">
              <div>
                <h2 class="serif">阶段能力成绩单</h2>
                <p class="muted">汇总近期模考与各科练习估分，支持 A4 单页打印 PDF 或一键生成小红书 / 朋友圈高颜值分享海报。</p>
              </div>
              <div class="mc-report-btns">
                <button type="button" class="btn sm" @click="openShare('streak')">
                  <Icon name="spark" size="sm" />生成打卡卡
                </button>
                <button type="button" class="btn primary sm" @click="openShare('score')">
                  <Icon name="image" size="sm" />生成成绩单海报
                </button>
              </div>
            </div>

            <ScoreReportCard
              :analysis="st.analysis"
              :target-band="cs.profile?.targetBand || null"
              :exam-date="examDateStr"
              @share="openShare('score')"
            />
          </section>

          <!-- Historical Mock Results & Trend -->
          <section class="card mc-history-sec" aria-label="历史模考与走势">
            <div class="mc-sec-head">
              <div>
                <h2 class="serif">近期模考记录与正确率走势</h2>
                <p class="muted">点击任意记录可进入整套解析复盘，对比近 7 天与前期正确率变化。</p>
              </div>
              <div class="mc-trend-pills">
                <span v-if="trendPoints.listening?.recentAcc != null" class="tag note num">
                  听力近期 {{ Math.round(trendPoints.listening.recentAcc * 100) }}%
                </span>
                <span v-if="trendPoints.reading?.recentAcc != null" class="tag primary num">
                  阅读近期 {{ Math.round(trendPoints.reading.recentAcc * 100) }}%
                </span>
                <span v-if="st.analysis?.overall?.band != null" class="tag ok num">
                  当前总分约 {{ fmtBand(st.analysis.overall.band) }}
                </span>
              </div>
            </div>

            <div v-if="mockHistory.length" class="mc-hist-list">
              <button
                v-for="rec in mockHistory"
                :key="rec.recordId"
                type="button"
                class="mc-hist-row"
                @click="openHistoryRecord(rec)"
              >
                <span class="tag">{{ channelZh(rec.channel) }}</span>
                <div class="grow mc-hist-titles">
                  <b class="serif ellipsis">{{ rec.titleEn || rec.titleZh || "整套模考练习" }}</b>
                  <span v-if="rec.titleZh && rec.titleEn" class="muted ellipsis">{{ rec.titleZh }}</span>
                </div>
                <span class="mc-hist-acc num">{{ rec.accuracy == null ? "未判分" : pct(rec.accuracy) }}</span>
                <span class="muted num mc-hist-date">{{ dateTime(rec.completedAt) }}</span>
                <Icon name="chev-r" size="sm" class="muted" />
              </button>
            </div>
            <p v-else class="mc-hist-empty muted">
              还没有历史模考记录，完成上方任意一套模考后将自动记录成绩与进步走势。
            </p>
          </section>
        </template>
      </div>
    </div>

    <SharePosterModal
      v-if="st.shareOpen"
      :initial-template="st.shareTemplate"
      :score-data="scoreShareData"
      :streak-data="streakShareData"
      @close="st.shareOpen = false"
    />
  </div>
</template>

<style scoped>
.mc-page {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--c-bg);
}

.mc-toolbar {
  padding-left: 28px;
  gap: 10px;
}

.mc-toolbar h1 {
  margin-left: 0;
}

.mc-toolbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.mc-scroll {
  flex: 1;
  overflow: hidden auto;
}

.mc-inner {
  max-width: 1120px;
  margin: 0 auto;
  padding: 24px 32px 56px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.mc-skel-grid {
  display: grid;
  grid-template-columns: 1.45fr 1fr;
  gap: 18px;
}

.mc-skel-hero {
  height: 290px;
  border-radius: var(--r-xl);
}

.mc-skel-report {
  height: 360px;
  border-radius: var(--r-xl);
}

.mc-sec-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.mc-sec-head h2 {
  font-size: 19px;
  font-weight: 600;
  color: var(--c-text);
}

.mc-sec-head p {
  font-size: var(--fs-12);
  margin-top: 3px;
}

.mc-resume-card {
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  border-color: color-mix(in srgb, var(--c-primary) 35%, var(--c-border));
}

.mc-draft-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.mc-draft-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border-radius: var(--r-lg);
  background: var(--c-surface-2);
  border: 1px solid var(--c-border);
}

.mc-draft-ic {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: var(--c-primary-soft);
  color: var(--c-primary-text);
  display: grid;
  place-items: center;
  flex: none;
}

.mc-draft-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.mc-draft-meta b {
  font-size: var(--fs-13);
  font-weight: 600;
}

.mc-draft-meta span {
  font-size: var(--fs-12);
}

.mc-draft-ops {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.mc-hero-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(280px, 1fr);
  gap: 18px;
  align-items: stretch;
}

.mc-smart-card,
.mc-rules-card,
.mc-albums-sec,
.mc-history-sec {
  padding: 20px 22px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.mc-smart-head {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
}

.mc-smart-head h2 {
  font-size: 24px;
  font-weight: 600;
  line-height: 1.25;
}

.mc-smart-head p {
  font-size: var(--fs-13);
  line-height: 1.55;
}

.mc-launch-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.mc-launch-tile {
  text-align: left;
  border: 1px solid var(--c-border);
  border-radius: var(--r-lg);
  background: var(--n-0);
  padding: 14px 15px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  cursor: pointer;
  transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease), box-shadow var(--dur-fast) var(--ease), transform var(--dur-fast) var(--ease);
}

.mc-launch-tile:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--c-primary) 55%, var(--c-border-strong));
  background: var(--n-0);
  box-shadow: var(--sh-2);
  transform: translateY(-1px);
}

.mc-launch-tile:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.mc-launch-primary {
  background: color-mix(in srgb, var(--c-primary-soft) 55%, var(--n-0));
  border-color: color-mix(in srgb, var(--c-primary) 42%, var(--c-border));
}

.mc-launch-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.mc-launch-ic {
  width: 30px;
  height: 30px;
  border-radius: 9px;
  background: var(--c-primary-soft);
  color: var(--c-primary-text);
  display: grid;
  place-items: center;
}

.mc-launch-tile b {
  font-size: var(--fs-14);
  font-weight: 600;
  color: var(--c-text);
}

.mc-launch-tile small {
  font-size: var(--fs-12);
  color: var(--c-text-3);
  line-height: 1.45;
  flex: 1;
}

.mc-launch-cta {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: var(--fs-12);
  font-weight: 600;
  color: var(--c-primary-text);
  margin-top: 2px;
}

.mc-sub-skills {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.mc-mini-btn {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 11px 13px;
  border-radius: var(--r-lg);
  border: 1px solid var(--c-border);
  background: var(--n-0);
  text-align: left;
  cursor: pointer;
  transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease), box-shadow var(--dur-fast) var(--ease), transform var(--dur-fast) var(--ease);
}

.mc-mini-btn:hover {
  border-color: color-mix(in srgb, var(--c-primary) 55%, var(--c-border-strong));
  background: var(--n-0);
  box-shadow: var(--sh-2);
  transform: translateY(-1px);
}

.mc-mini-btn b {
  display: block;
  font-size: var(--fs-13);
  font-weight: 600;
  color: var(--c-text);
}

.mc-mini-btn small {
  display: block;
  font-size: var(--fs-11);
  color: var(--c-text-3);
}

.mc-rules-icon {
  color: var(--c-primary-text);
  flex: none;
}

.mc-rules-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.mc-rule-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: var(--c-surface-2);
  border: 1px solid var(--c-border);
}

.mc-rule-ic {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: var(--c-surface);
  color: var(--c-text-2);
  display: grid;
  place-items: center;
  flex: none;
}

.mc-rule-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 3px;
}

.mc-rule-top b {
  font-size: var(--fs-13);
  font-weight: 600;
}

.mc-rule-item p {
  font-size: var(--fs-12);
  color: var(--c-text-3);
  line-height: 1.45;
}

.mc-album-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

.mc-album-card {
  border: 1px solid var(--c-border);
  border-radius: var(--r-lg);
  background: var(--n-0);
  padding: 15px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.mc-album-top {
  display: flex;
  align-items: center;
  gap: 12px;
}

.mc-album-badge {
  width: 36px;
  height: 36px;
  border-radius: 10px;
  background: var(--c-primary-soft);
  color: var(--c-primary-text);
  font-family: var(--font-display);
  font-size: 17px;
  font-weight: 700;
  display: grid;
  place-items: center;
  flex: none;
}

.mc-album-titles {
  min-width: 0;
}

.mc-album-titles h3 {
  font-size: 16px;
  font-weight: 600;
}

.mc-album-titles p {
  font-size: var(--fs-12);
}

.mc-album-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: var(--c-surface-2);
}

.mc-album-stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.mc-album-stat span {
  font-size: var(--fs-11);
  color: var(--c-text-3);
}

.mc-album-stat b {
  font-size: var(--fs-13);
  font-weight: 600;
  color: var(--c-text);
}

.mc-album-foot {
  display: flex;
  align-items: center;
  gap: 8px;
}

.mc-album-go {
  flex: 1;
}

.mc-fallback-banner {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 16px;
  border-radius: var(--r-lg);
  background: var(--c-surface-2);
  border: 1px solid var(--c-border);
  flex-wrap: wrap;
}

.mc-fallback-banner b {
  display: block;
  font-size: var(--fs-13);
  font-weight: 600;
}

.mc-fallback-banner p {
  font-size: var(--fs-12);
  margin-top: 2px;
}

.mc-report-sec {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.mc-report-head {
  padding: 0 2px;
}

.mc-report-btns {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.mc-trend-pills {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.mc-hist-list {
  display: flex;
  flex-direction: column;
}

.mc-hist-row {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 11px 10px;
  border: 0;
  border-radius: var(--r-md);
  background: transparent;
  text-align: left;
  cursor: pointer;
  transition: background var(--dur-fast);
}

.mc-hist-row + .mc-hist-row {
  border-top: 1px solid var(--c-divider);
}

.mc-hist-row:hover {
  background: var(--c-hover);
}

.mc-hist-titles {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.mc-hist-titles b {
  font-size: var(--fs-14);
  font-weight: 500;
}

.mc-hist-titles span {
  font-size: var(--fs-12);
}

.mc-hist-acc {
  font-weight: 600;
  color: var(--c-primary-text);
  white-space: nowrap;
}

.mc-hist-date {
  font-size: var(--fs-12);
  white-space: nowrap;
}

.mc-hist-empty {
  font-size: var(--fs-13);
  padding: 8px 0 4px;
}

@media (max-width: 1040px) {
  .mc-hero-grid,
  .mc-skel-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 720px) {
  .mc-toolbar {
    padding: 6px 12px;
    height: auto;
    min-height: var(--titlebar-h);
    flex-wrap: wrap;
  }
  .mc-cd-tag {
    display: none;
  }
  .mc-inner {
    padding: 16px 14px 44px;
    gap: 14px;
  }
  .mc-smart-card,
  .mc-rules-card,
  .mc-albums-sec,
  .mc-history-sec,
  .mc-resume-card {
    padding: 15px 14px;
  }
  .mc-launch-grid,
  .mc-album-grid {
    grid-template-columns: 1fr;
  }
  .mc-draft-row {
    flex-wrap: wrap;
  }
  .mc-draft-ops {
    width: 100%;
  }
  .mc-draft-ops .btn {
    flex: 1;
  }
  .mc-hist-date {
    display: none;
  }
}
</style>
