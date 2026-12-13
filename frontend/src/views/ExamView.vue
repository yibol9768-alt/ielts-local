<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import Modal from "@/components/ui/Modal.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import DraftConflictBanner from "@/components/DraftConflictBanner.vue";
import { api, mediaUrl } from "@/lib/api";
import { parseArticle } from "@/lib/article";
import { clock } from "@/lib/format";
import {
  captureLocalDraftVersion, clearDraft, clearDraftIfVersionMatches, currentDraftOwner,
  discardConflictedLocalDraft, dismissStaleClearDraftConflict, draftReceiptState, draftSessionState,
  getCurrentDraftConflict, hasDraftSyncedReceipt, hydrateCurrentDraftConflicts,
  pullConflictedRemoteDraft, pullDraft, readDraft, reconcileDraftOwner, uploadConflictedLocalDraft, writeDraft,
  type Draft, type DraftMedia, type DraftWriteResult, type ReconcileReason, type TimerState
} from "@/lib/drafts";
import { authState, openAuth } from "@/lib/auth";
import * as deskSync from "@/lib/cloudSync";
import { cloudSync } from "@/lib/cloudSync";
import * as webRecords from "@/web/records";
import { syncState as webDraftSync } from "@/web/records";
import { IS_WEB } from "@/web/session";
import { findUnit, loadLibrary } from "@/lib/library";
import { prefs, TEXT_SCALES } from "@/lib/prefs";
import { toast } from "@/lib/overlay";
import { htmlText } from "@/lib/html";
import type { Annotation, Article, Exam, Group } from "@/lib/types";
import { CTX, navItems, qNums, reusable, type ExamCtx } from "@/exam/ctx";
import QuestionGroup from "@/exam/QuestionGroup.vue";
import Passage from "@/exam/Passage.vue";
import TimerSetup from "@/exam/TimerSetup.vue";
import LookupPop from "@/vocab/LookupPop.vue";
import { applyMarks, newAnnoId, vocabPhrase } from "@/exam/annotate";
import { addUnknown, removeUnknown } from "@/exam/unknown";
import { fromAnno, marksAtPoint, readSelection, selFlags, sentenceRange, toAnno, type HlColor, type SelCtx, type SentHit, type VMark } from "@/exam/annoKit";
import AnnoMenu from "@/exam/AnnoMenu.vue";
import MarkPop from "@/exam/MarkPop.vue";
import { addSentence, cardOf, loadArticle, removeSentence, st } from "@/intensive/study";
import { lookupWord } from "@/lib/vocab/store";
import { createPlayer, type Clip } from "@/exam/audio";
import { onScrubKey, startScrub } from "@/lib/scrub";
import { reveal } from "@/lib/scroll";
import { backTarget, rememberOrigin } from "@/exam/back";
import { onMobileBack } from "@/lib/mobileBack";

defineOptions({ beforeRouteEnter: rememberOrigin });

const route = useRoute();
const router = useRouter();
const compId = computed(() => (route.query.composition ? String(route.query.composition) : ""));
const unitId = computed(() => (compId.value ? `composition-${compId.value}` : String(route.params.unitId || "")));
// 退出回到哪里：今天 / 计划 / 报告 / 题库（按来源，见 exam/back.ts）
const back = computed(() => backTarget(route, "library"));

const STALE_TAB_MSG = "当前账号已在其他标签页退出或切换，已隐藏并停止提交旧答卷，且未改动新账号进度。请刷新页面或返回后再继续。";

const s = reactive({
  loading: true, error: "", exam: null as Exam | null, articles: [] as (Article | null)[],
  partIdx: 0, title: "", annotations: [] as Annotation[], timer: null as TimerState | null,
  setup: false, timeUp: false, submitAsk: false, exitAsk: false, backAsk: false, submitting: false, allPlayed: false,
  notesOpen: false, noteFocus: "" as string, split: 0.5, now: Date.now(), flash: false, scaleMenu: false, moreMenu: false,
  sel: null as SelCtx | null, at: null as null | { x: number; y: number; top?: number; bottom?: number; ids: string[]; noteOnly?: boolean },
  lookup: null as null | { word: string; x: number; y: number },
  saveState: "idle" as "idle" | "dirty" | "saved" | "error",
  saveErr: "",
  saveErrReason: "" as "" | "quota" | "unavailable" | "mismatch" | ReconcileReason,
  savedAt: 0,
  submitErr: "",
  submitErrKind: "" as "" | "auth" | "other",
  staleBlocked: false,
  staleMessage: "",
  conflictBusy: false,
  conflictErr: "",
  conflictDiscardAsk: false,
  clearErr: null as null | { kind: "fresh" | "discard"; unitId: string; owner: string | null; targetVersion: string | null; message: string },
  submittedCleanFail: null as null | { resultId: string; unitId: string; compId: string; albumId: string; from: string; owner: string | null; targetVersion: string | null; retryErr: string }
});
const ctx = reactive<ExamCtx>({
  mode: "exam", channel: "reading", answers: {}, bookmarks: {}, current: null, picked: null, locked: false, results: {}, showAnswers: false,
  setAnswer(q, v) { ctx.answers[q] = v; },
  toggleBookmark(key) { if (ctx.bookmarks[key]) delete ctx.bookmarks[key]; else ctx.bookmarks[key] = true; },
  setCurrent(q, o) { ctx.current = q; if (o?.scroll) scrollToQ(q); },
  dropOption(group, toQ, optionNum, fromQ) {
    const prev = ctx.answers[toQ] || "";
    if (fromQ && fromQ !== toQ) { ctx.answers[toQ] = optionNum; ctx.answers[fromQ] = prev; } // 空位之间拖动 = 交换
    else {
      if (!reusable(group)) for (const n of qNums(group)) if (n !== toQ && ctx.answers[n] === optionNum) ctx.answers[n] = ""; // 不可重复：从别处移过来
      ctx.answers[toQ] = optionNum;
    }
    ctx.current = toQ;
  },
  clearSlot(q) { ctx.answers[q] = ""; },
  isProjected(g: Group) {
    if (g.type !== "matching" || g.questionSubtype !== "reading_heading") return false;
    const pi = s.exam?.parts.findIndex((p) => p.groups.includes(g)) ?? -1;
    const art = s.articles[pi];
    return !!art && g.questions.every((q) => { const i = Number(q.headingParagraphIndex); return i >= 1 && i <= art.paragraphs.length; });
  },
  partOf(g: Group) { return s.exam?.parts.find((p) => p.groups.includes(g)); }
});
provide(CTX, ctx);

const listening = computed(() => ctx.channel === "listening");
const parts = computed(() => s.exam?.parts || []);
const part = computed(() => parts.value[s.partIdx]);
const article = computed(() => s.articles[s.partIdx] || null);
const items = computed(() => parts.value.map((p, pi) => p.groups.flatMap((g) => navItems(g).map((it) => ({ ...it, pi, group: g })))));
const flat = computed(() => items.value.flat());
const answered = (it: { nums: string[] }) => it.nums.every((n) => String(ctx.answers[n] ?? "").trim());
// 按题号计数（多选题“24–25”算 2 题），和题目总数一致
const qTotal = computed(() => flat.value.reduce((a, it) => a + it.nums.length, 0));
const answeredCount = computed(() => flat.value.reduce((a, it) => a + it.nums.filter((n) => String(ctx.answers[n] ?? "").trim()).length, 0));
// 收起的 Part 也按题号计数，和整卷「已答 N / 40」同一口径（EXAM-R04）
const partTotal = (list: { nums: string[] }[]) => list.reduce((a, it) => a + it.nums.length, 0);
const partAnswered = (list: { nums: string[] }[]) => list.reduce((a, it) => a + it.nums.filter((n) => String(ctx.answers[n] ?? "").trim()).length, 0);
const flagCount = computed(() => flat.value.filter((it) => ctx.bookmarks[it.key]).length);
const curItem = computed(() => flat.value.find((it) => it.nums.includes(ctx.current || "")) || null);
const noteCount = computed(() => s.annotations.filter((a) => a.type === "note").length);
const albumId = computed(() => String(route.query.albumId || findUnit(unitId.value)?.albumId || ""));

// ---------------------------------------------------------------- 会话隔离、防丢与自动保存
let saveT = 0;
let flashT = 0;
let measureT = 0;
let selT = 0;
let done = false; // 已交卷/已放弃：不再写回草稿
let leaving = false; // 已通过退出流程离开：避免卸载重复写入或覆盖仍要离开
let unmounted = false;
let suppressWatch = false;
let loadSeq = 0;
let loadInflight = false;
let loadedUnitId = "";
let loadedCompId = "";
let sessionEpoch = 0;
let sessionOwner: string | null = null;
let lastSwitchSeq = cloudSync.accountSwitchSeq;
let identityUnconfirmedOnLoad = false;
let lastSavedSig = "";
let lastSavedMediaIdx = -1;
let lastSavedMediaTime = -1;
let lastSavedMediaDone = false;
let startTimerSeq = 0;
let offBeforeHide: (() => void) | null = null;
let pendingConflictDiscard: null | { unitId: string; owner: string | null; version: string | null; remoteRevision: number } = null;

function activeUnitId(): string {
  return loadedUnitId || unitId.value;
}
function activeCompId(): string {
  return loadedUnitId ? loadedCompId : compId.value;
}
function currentMediaSnapshot(): DraftMedia | undefined {
  if (!player) return undefined;
  if (player.st.auto && player.st.allDone) {
    const idx = player.st.idx >= 0 ? player.st.idx : Math.max(0, player.st.plan.length - 1);
    const c = player.st.plan[idx] || player.st.plan[player.st.plan.length - 1];
    return {
      idx,
      time: Math.round(Math.max(0, player.st.time) * 10) / 10,
      ...(c?.kind ? { kind: c.kind } : {}),
      ...((c?.kind === "main" || c?.kind === "endcheck") && c.partId ? { partId: c.partId } : {}),
      ...((c?.kind === "main" || c?.kind === "endcheck") && c.partNum ? { partNum: c.partNum } : {}),
      done: true
    };
  }
  if (player.st.idx < 0) return undefined;
  const time = Math.round(Math.max(0, player.st.time) * 10) / 10;
  const base: DraftMedia = { idx: player.st.idx, time };
  // 单篇手动模式仅有一条主音轨且无引导音或禁重放语义，保留精简 { idx, time } 结构以兼容既有契约
  if (!player.st.auto && parts.value.length <= 1) return base;
  const c = player.st.plan[player.st.idx];
  if (!c) return base;
  return {
    ...base,
    kind: c.kind,
    ...((c.kind === "main" || c.kind === "endcheck") && c.partId ? { partId: c.partId } : {}),
    ...((c.kind === "main" || c.kind === "endcheck") && c.partNum ? { partNum: c.partNum } : {})
  };
}
function draftContentSig(): string {
  const media = currentMediaSnapshot();
  return JSON.stringify([
    activeUnitId(),
    ctx.channel,
    ctx.answers,
    ctx.bookmarks,
    s.annotations,
    s.partIdx,
    ctx.current,
    s.timer,
    s.split,
    media ? `${media.idx}:${media.time}:${media.kind || ""}:${media.partId || ""}:${media.partNum || ""}:${media.done ? 1 : 0}` : ""
  ]);
}
function optWebRecordFn<T extends (...args: any[]) => any>(name: string): T | null {
  try {
    if (!Object.prototype.hasOwnProperty.call(webRecords, name)) return null;
    const fn = (webRecords as Record<string, any>)[name];
    return typeof fn === "function" ? (fn as T) : null;
  } catch {
    return null;
  }
}
function optDeskSyncFn<T extends (...args: any[]) => any>(name: string): T | null {
  try {
    if (!Object.prototype.hasOwnProperty.call(deskSync, name)) return null;
    const fn = (deskSync as Record<string, any>)[name];
    return typeof fn === "function" ? (fn as T) : null;
  } catch {
    return null;
  }
}
function flushWebDrafts(keepalive = false) {
  if (!IS_WEB || authState.status === "expired") return;
  try {
    const fn = optWebRecordFn<(opts?: { keepalive?: boolean }) => Promise<void>>("flushRecords");
    if (fn) {
      void Promise.resolve(keepalive ? fn({ keepalive: true }) : fn()).catch(() => null);
    }
  } catch { /* 忽略 */ }
}
function flushDesktopDrafts(keepalive = false) {
  if (IS_WEB || !cloudSync.supported || authState.status === "expired" || s.staleBlocked || draftSessionState.stale || done) return;
  try {
    const flushFn = optDeskSyncFn<(opts?: { keepalive?: boolean }) => void>("flushPendingDesktopDrafts");
    if (flushFn) flushFn(keepalive ? { keepalive: true } : undefined);
    const stageFn = optDeskSyncFn<(kind: "exam-draft" | "writing-draft", id: string, savedAt: number, owner: string | null) => string>("getDesktopDraftStage");
    const curUnitId = activeUnitId();
    if (stageFn && curUnitId && s.saveState === "saved" && s.savedAt > 0) {
      const owner = currentDraftOwner();
      if (stageFn("exam-draft", curUnitId, s.savedAt, owner) === "desktop_failed") {
        const d = readDraft(curUnitId);
        if (d && d.savedAt === s.savedAt) {
          if (keepalive) (deskSync.pushDesktopDraft as any)("exam-draft", curUnitId, d, 0, { keepalive: true });
          else deskSync.pushDesktopDraft("exam-draft", curUnitId, d, 0);
        }
      }
    }
  } catch { /* 忽略 */ }
}

function clearSaveTimer() {
  if (saveT) {
    clearTimeout(saveT);
    saveT = 0;
  }
}
function clearAuxTimers() {
  if (flashT) { clearTimeout(flashT); flashT = 0; }
  if (measureT) { clearTimeout(measureT); measureT = 0; }
  if (selT) { clearTimeout(selT); selT = 0; }
}
function hasWork(): boolean {
  return Boolean(
    s.timer ||
    answeredCount.value > 0 ||
    flagCount.value > 0 ||
    s.annotations.length > 0 ||
    (player && (player.st.allDone || (player.st.idx >= 0 && player.st.time > 0)))
  );
}
function clearInMemoryWork() {
  for (const k of Object.keys(ctx.answers)) delete ctx.answers[k];
  for (const k of Object.keys(ctx.bookmarks)) delete ctx.bookmarks[k];
  ctx.current = null;
  ctx.picked = null;
  ctx.locked = false;
  ctx.results = {};
  s.annotations = [];
  s.timer = null;
  s.setup = false;
  s.timeUp = false;
  s.submitAsk = false;
  s.exitAsk = false;
  s.backAsk = false;
  s.submitting = false;
  s.allPlayed = false;
  s.notesOpen = false;
  s.noteFocus = "";
  s.flash = false;
  s.scaleMenu = false;
  s.moreMenu = false;
  s.sel = null;
  s.at = null;
  s.lookup = null;
  lastRemain = null;
  beat = 0;
}
function enterStaleBlocked(message = STALE_TAB_MSG) {
  if (s.staleBlocked) return;
  loadSeq += 1;
  loadInflight = false;
  loadedUnitId = "";
  loadedCompId = "";
  sessionEpoch += 1;
  suppressWatch = true;
  clearSaveTimer();
  clearAuxTimers();
  player?.pause();
  player?.destroy();
  player = null;
  playerReady.value += 1;
  clearInMemoryWork();
  ctx.locked = true;
  s.loading = false;
  s.staleBlocked = true;
  s.staleMessage = message;
  s.saveState = "error";
  s.saveErrReason = "stale_tab";
  s.saveErr = message;
  s.submitErr = "";
  s.submitErrKind = "";
  s.conflictBusy = false;
  s.conflictErr = "";
  s.conflictDiscardAsk = false;
  pendingConflictDiscard = null;
  s.clearErr = null;
  s.submittedCleanFail = null;
}
function isOwnerSwitched(nextOwner: string | null): boolean {
  if (!sessionOwner?.startsWith("acct:")) return false;
  if (!nextOwner || nextOwner === "acct:unknown" || nextOwner === "expired") return false;
  return nextOwner !== sessionOwner;
}
function formatSaveError(res: DraftWriteResult): string {
  if (res.reason === "quota") {
    return "本机存储空间已满，作答进度未能存到本机，请先保留当前页面、清理空间后重试保存，或先复制当前答案。";
  }
  if (res.reason === "unavailable") {
    return "本机存储暂不可用，作答进度仅保留在当前页面，请先复制当前答案或稍后重试保存。";
  }
  return res.error || "本机保存失败，请先复制当前答案或稍后重试。";
}
function checkSessionAccess(): boolean {
  if (unmounted) return false;
  if (s.staleBlocked || draftSessionState.stale) {
    enterStaleBlocked();
    return false;
  }
  const nextOwner = currentDraftOwner();
  if (cloudSync.accountSwitchSeq !== lastSwitchSeq || isOwnerSwitched(nextOwner)) {
    handleAccountChange();
    return false;
  }
  const rec = reconcileDraftOwner();
  if (rec.reason === "stale_tab" || draftSessionState.stale) {
    enterStaleBlocked();
    return false;
  }
  if (rec.switched) {
    handleAccountChange();
    return false;
  }
  return true;
}

// ---------------------------------------------------------------- 载入
async function loadExam(fresh: boolean) {
  const myLoad = ++loadSeq;
  const myEpoch = sessionEpoch;
  const curCompId = compId.value;
  const curUnitId = unitId.value;
  const isLoadStale = () => myLoad !== loadSeq || myEpoch !== sessionEpoch || unmounted || leaving;

  loadInflight = true;
  loadedUnitId = "";
  loadedCompId = "";
  suppressWatch = true;
  clearSaveTimer();
  clearAuxTimers();
  player?.destroy();
  player = null;
  playerReady.value += 1;
  done = false;
  leaving = false;
  clearInMemoryWork();
  s.loading = true;
  s.error = "";
  s.exam = null;
  s.articles = [];
  s.partIdx = 0;
  s.title = "";
  s.split = 0.5;
  s.saveState = "idle";
  s.saveErr = "";
  s.saveErrReason = "";
  s.savedAt = 0;
  s.submitErr = "";
  s.submitErrKind = "";
  s.staleBlocked = false;
  s.staleMessage = "";
  s.conflictBusy = false;
  s.conflictErr = "";
  s.conflictDiscardAsk = false;
  pendingConflictDiscard = null;
  s.clearErr = null;
  s.submittedCleanFail = null;
  studyPart.value = "";
  sentMarks.value = [];
  guidance.value = { endcheck: {} };
  guidanceLoadSeq = -1;
  guidanceEpoch = -1;
  guidancePromise = null;
  identityUnconfirmedOnLoad = false;
  lastSavedSig = "";
  lastSavedMediaIdx = -1;
  lastSavedMediaTime = -1;
  lastSavedMediaDone = false;
  startTimerSeq += 1;

  const initialOwner = currentDraftOwner();
  if (initialOwner && initialOwner !== "acct:unknown" && initialOwner !== "expired") {
    sessionOwner = initialOwner;
  }
  lastSwitchSeq = cloudSync.accountSwitchSeq;

  try {
    loadLibrary().catch(() => null);
    const ex = await api.get<Exam>(curCompId ? `/practice/v1/mixed-practice/compositions/${curCompId}/exam` : `/practice/v1/units/${curUnitId}/exam`);
    if (isLoadStale()) return;
    if (draftSessionState.stale) { enterStaleBlocked(); return; }
    if (!ex) throw new Error("没有找到这一篇，所在题包可能已停用或删除");
    if (!ex.parts?.length) throw new Error("题目数据还没有准备好");
    s.exam = ex;
    loadedUnitId = curUnitId;
    loadedCompId = curCompId;
    ctx.channel = ex.channel === "listening" || ex.channel === "1" ? "listening" : "reading";
    s.articles = ex.parts.map(parseArticle);
    s.title = String(ex.title || findUnit(curUnitId)?.title || ex.parts[0]?.title || "").trim();

    const rec = reconcileDraftOwner();
    if (rec.reason === "stale_tab" || draftSessionState.stale) { enterStaleBlocked(); return; }
    identityUnconfirmedOnLoad = rec.reason === "unconfirmed_identity";
    if (rec.reason === "purge_failed" || rec.reason === "storage_error") {
      s.saveState = "error";
      s.saveErrReason = rec.reason;
      s.saveErr = rec.reason === "purge_failed"
        ? "账号已切换，但本机旧草稿未能完整清理，已阻止读取和保存本机草稿。"
        : "本机存储暂不可用，无法读取或保存本机草稿。";
    } else if (rec.allowed) {
      hydrateCurrentDraftConflicts();
      const existingConflict = IS_WEB && !curCompId ? getCurrentDraftConflict("exam-draft", curUnitId) : null;
      if (fresh) {
        const prevBeforeFresh = readDraft(curUnitId);
        const prevVer = captureLocalDraftVersion("exam-draft", curUnitId);
        const cleared = clearDraft(curUnitId);
        if (!cleared) {
          s.clearErr = {
            kind: "fresh",
            unitId: curUnitId,
            owner: rec.owner,
            targetVersion: prevVer,
            message: prevBeforeFresh
              ? "未能清除本机旧草稿，已保留原有作答进度且未重新开始。可重试清除，或继续原草稿。"
              : "未能清除本机草稿存储，已取消重新开始，请稍后重试。"
          };
          toast(s.clearErr.message, "error", { ms: 6000 });
        }
      } else if (!curCompId) {
        // 若已知存在 stale-clear-remote-updated 冲突，不自动吞掉提示，留给用户明确点击拉取
        if (existingConflict?.reason !== "stale-clear-remote-updated") {
          await pullDraft(curUnitId);
          if (isLoadStale()) return;
          const postPull = reconcileDraftOwner();
          if (postPull.reason === "stale_tab" || draftSessionState.stale) { enterStaleBlocked(); return; }
          if (!postPull.allowed) {
            s.saveState = "error";
            s.saveErrReason = postPull.reason || "unavailable";
            s.saveErr = postPull.reason === "purge_failed"
              ? "账号已切换，但本机旧草稿未能完整清理，已阻止读取和保存本机草稿。"
              : "当前账号状态已变化或存储不可用，未读取本机草稿。";
          }
        }
      }
      if (s.saveState !== "error") {
        const d = readDraft(curUnitId);
        if (d) {
          const applied = await applyLoadedDraft(d, ex, myLoad, myEpoch, !s.clearErr);
          if (!applied || isLoadStale()) return;
        }
      }
    }

    const curOwner = currentDraftOwner();
    if (curOwner && curOwner !== "acct:unknown" && curOwner !== "expired") {
      sessionOwner = curOwner;
    } else if (curOwner === "expired" && rec.owner?.startsWith("acct:")) {
      sessionOwner = rec.owner;
    }
    lastSwitchSeq = cloudSync.accountSwitchSeq;

    if (!s.timer) { s.setup = true; openedAt = Date.now(); }
    if (!ctx.current) ctx.current = flat.value[0]?.nums[0] || null;
    // 专项练习/错题定位：?questionId= 或 ?q=题号 → 切到对应 Part 并定位
    const want = route.query.questionId ? String(route.query.questionId) : "", wantQ = route.query.q ? String(route.query.q) : "";
    if (want || wantQ) ex.parts.forEach((p, pi) => p.groups.forEach((g) => g.questions.forEach((q) => {
      if ((want && String(q.id) === want) || (!want && String(q.qNumber) === wantQ)) { s.partIdx = pi; ctx.current = String(q.qNumber); focusQ = String(q.qNumber); }
    })));
  } catch (e: any) {
    if (isLoadStale()) return;
    loadedUnitId = "";
    loadedCompId = "";
    const m = String(e?.message || "");
    s.error = !m ? "题目加载失败" : /not\s*found|404/i.test(m) ? "没有找到这一篇，所在题包可能已停用或删除" : /[\u4e00-\u9fa5]/.test(m) ? m : "题目加载失败";
  } finally {
    if (myLoad === loadSeq) loadInflight = false;
    if (!isLoadStale()) {
      s.loading = false;
      await nextTick();
      if (!isLoadStale() && !s.staleBlocked) {
        suppressWatch = false;
        paintMarks();
        if (focusQ && !s.setup) { scrollToQ(focusQ, true); toast(`已定位到第 ${focusQ} 题`, "ok"); focusQ = ""; }
      }
    }
  }
}

function retryLoadExam() {
  if (loadInflight || s.loading || !s.error || s.staleBlocked || unmounted || leaving) return;
  if (draftSessionState.stale) {
    enterStaleBlocked();
    return;
  }
  void loadExam(Boolean(route.query.fresh));
}

async function applyLoadedDraft(d: Draft, ex: Exam, myLoad: number, myEpoch: number, notifyToast: boolean): Promise<boolean> {
  const isStale = () => myLoad !== loadSeq || myEpoch !== sessionEpoch || unmounted || leaving || s.staleBlocked || draftSessionState.stale;
  suppressWatch = true;
  for (const k of Object.keys(ctx.answers)) delete ctx.answers[k];
  for (const k of Object.keys(ctx.bookmarks)) delete ctx.bookmarks[k];
  Object.assign(ctx.answers, d.answers || {});
  Object.assign(ctx.bookmarks, d.bookmarks || {});
  s.annotations = d.annotations || [];
  s.partIdx = Math.min(d.partIdx || 0, ex.parts.length - 1);
  ctx.current = d.currentQ || flat.value[0]?.nums[0] || null;
  s.split = d.split || 0.5;
  s.saveState = "saved";
  s.saveErr = "";
  s.saveErrReason = "";
  s.savedAt = d.savedAt || Date.now();
  if (d.timer) {
    const t = { ...d.timer };
    if (t.pausedAt == null) t.pausedMs += Math.max(0, Date.now() - (d.savedAt || Date.now()));
    else { t.pausedMs += Math.max(0, Date.now() - t.pausedAt); t.pausedAt = null; }
    s.timer = t;
    s.setup = false;
    const nAns = Object.values(ctx.answers).filter((v) => String(v).trim()).length;
    let resumeAt = "";
    let resumeNote = "";
    if (listening.value) {
      if (t.mode === "auto_audio") {
        await loadGuidance();
        if (isStale()) return false;
      }
      preparePlayer(t.mode === "auto_audio");
      const res = typeof (player as any).resolveResume === "function"
        ? player!.resolveResume(d.media, { draftPartIdx: s.partIdx, parts: ex.parts })
        : (d.media && d.media.idx >= 0 && d.media.idx < player!.st.plan.length
          ? { action: "clip" as const, idx: d.media.idx, time: d.media.time, degraded: false, reason: "legacy_idx" as const }
          : {
              action: (t.mode !== "auto_audio" ? "clip" : "none") as "clip" | "none",
              idx: player!.st.plan.findIndex((c) => c.partIdx === s.partIdx),
              time: 0,
              degraded: false,
              reason: "part_fallback" as const
            });
      if (res.action === "done") {
        if (typeof (player as any).markAllDone === "function") player!.markAllDone(res.idx);
        else { player!.st.allDone = true; player!.st.playing = false; }
        resumeNote = "，录音已全部播完，可直接检查或交卷";
      } else if (res.action === "clip" && res.idx >= 0 && res.idx < player!.st.plan.length) {
        if (d.media || res.time > 0) player!.resume(res.idx, res.time);
        else player!.load(res.idx);
        const c = player!.st.plan[res.idx];
        if (c && c.partIdx >= 0) s.partIdx = c.partIdx;
        if (res.time > 1) resumeAt = clock(res.time);
        else if (res.degraded && c?.label) resumeNote = `，已定位到 ${c.label}，点播放键接着听`;
      } else if (t.mode !== "auto_audio") {
        if (typeof (player as any).clear === "function") player!.clear();
      }
    }
    if (notifyToast) {
      toast(
        `已恢复上次的作答（${nAns} 题）${resumeAt ? `，录音停在 ${resumeAt}，点播放键接着听` : resumeNote}`,
        "ok",
        resumeAt || resumeNote ? { ms: 5000 } : {}
      );
    }
  } else {
    s.timer = null;
  }
  const media = currentMediaSnapshot();
  lastSavedSig = draftContentSig();
  lastSavedMediaIdx = media?.idx ?? -1;
  lastSavedMediaTime = media?.time ?? -1;
  lastSavedMediaDone = Boolean(media?.done);
  void nextTick(() => {
    if (!isStale()) {
      suppressWatch = false;
      paintMarks();
    }
  });
  return true;
}

onMounted(() => {
  window.addEventListener("keydown", onKey);
  document.addEventListener("mousedown", onDocDown);
  document.addEventListener("selectionchange", onSelectionChange);
  window.addEventListener("resize", measure);
  window.addEventListener("orientationchange", measure);
  window.visualViewport?.addEventListener("resize", measure);
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("beforeunload", onBeforeUnload);
  window.addEventListener("online", onOnline);
  const regHide = optWebRecordFn<(fn: () => void) => () => void>("registerBeforeHideFlusher");
  if (regHide) {
    offBeforeHide = regHide(() => {
      if (unmounted || !s.exam || s.loading || done || leaving || s.staleBlocked || draftSessionState.stale) return;
      saveNow({ flushWeb: false, skipIfUnchanged: true });
    });
  }
  measureT = window.setTimeout(() => { measureT = 0; if (!unmounted) measure(); }, 50);
  void loadExam(Boolean(route.query.fresh));
});
onBeforeUnmount(() => {
  offBeforeHide?.();
  offBeforeHide = null;
  bodyRO?.disconnect();
  bodyRO = null;
  window.removeEventListener("keydown", onKey);
  document.removeEventListener("mousedown", onDocDown);
  document.removeEventListener("selectionchange", onSelectionChange);
  window.removeEventListener("resize", measure);
  window.removeEventListener("orientationchange", measure);
  window.visualViewport?.removeEventListener("resize", measure);
  document.removeEventListener("visibilitychange", onVisibilityChange);
  window.removeEventListener("pagehide", onPageHide);
  window.removeEventListener("beforeunload", onBeforeUnload);
  window.removeEventListener("online", onOnline);
  clearInterval(tick);
  clearSaveTimer();
  clearAuxTimers();
  if (!done && !leaving && !s.staleBlocked && !draftSessionState.stale) {
    saveNow({ flushWeb: true, flushDesktop: true, skipIfUnchanged: true });
  }
  unmounted = true;
  player?.destroy();
  player = null;
});

// 安卓返回键（只有手机壳会调用，见 lib/mobileBack.ts）：做题中弹「退出练习？」，不直接后退；提交中阻止误退
const offBack = onMobileBack(() => {
  if (done || s.loading || s.error || !s.exam || s.setup) return false;
  if (s.staleBlocked || draftSessionState.stale) {
    enterStaleBlocked();
    leaveSafely();
    return true;
  }
  if (s.submitting) {
    toast("正在提交答案，请稍候…", "info");
    return true;
  }
  s.scaleMenu = false; s.moreMenu = false; s.backAsk = true;
  return true;
});
onBeforeUnmount(offBack);

function saveNow(opts: { flushWeb?: boolean; flushDesktop?: boolean; keepalive?: boolean; skipIfUnchanged?: boolean } = {}): DraftWriteResult {
  if (unmounted || !s.exam || s.loading || done || leaving) return { ok: true };
  const hadTimer = Boolean(saveT);
  clearSaveTimer();
  if (s.staleBlocked || draftSessionState.stale) {
    enterStaleBlocked();
    return { ok: false, reason: "mismatch", error: STALE_TAB_MSG };
  }
  const nextOwner = currentDraftOwner();
  if (cloudSync.accountSwitchSeq !== lastSwitchSeq || isOwnerSwitched(nextOwner)) {
    handleAccountChange();
    return { ok: false, reason: "mismatch", error: "账号已切换，已停止写入旧答卷。" };
  }
  if (!hasWork()) return { ok: true };

  const sig = draftContentSig();
  if (opts.skipIfUnchanged && !hadTimer && s.saveState === "saved" && lastSavedSig && sig === lastSavedSig) {
    if (opts.flushWeb) flushWebDrafts(opts.keepalive);
    if (opts.flushDesktop) flushDesktopDrafts(opts.keepalive);
    return { ok: true };
  }

  const now = Date.now();
  const curUnitId = activeUnitId();
  const curCompId = activeCompId();
  const media = currentMediaSnapshot();
  const res = writeDraft({
    v: 1,
    unitId: curUnitId,
    channel: ctx.channel,
    title: s.title,
    answers: { ...ctx.answers },
    bookmarks: { ...ctx.bookmarks },
    annotations: s.annotations,
    partIdx: s.partIdx,
    currentQ: ctx.current,
    timer: s.timer,
    savedAt: now,
    split: s.split,
    ...(curCompId ? { parts: parts.value.map((p) => String(p.title || "").trim()) } : {}),
    ...(media ? { media } : {})
  }, opts.flushDesktop ? { desktopImmediate: true, desktopKeepalive: Boolean(opts.keepalive) } : {});
  if (draftSessionState.stale) {
    enterStaleBlocked();
    return { ok: false, reason: "mismatch", error: STALE_TAB_MSG };
  }
  if (res.ok) {
    const actualSavedAt = res.savedAt || readDraft(curUnitId)?.savedAt || now;
    s.saveState = "saved";
    s.saveErr = "";
    s.saveErrReason = "";
    s.savedAt = actualSavedAt;
    lastSavedSig = sig;
    lastSavedMediaIdx = media?.idx ?? -1;
    lastSavedMediaTime = media?.time ?? -1;
    lastSavedMediaDone = Boolean(media?.done);
    if (opts.flushWeb) flushWebDrafts(opts.keepalive);
    if (opts.flushDesktop) flushDesktopDrafts(opts.keepalive);
  } else {
    s.saveState = "error";
    s.saveErrReason = res.reason || "unavailable";
    s.saveErr = formatSaveError(res);
  }
  return res;
}

function retryDesktopSync() {
  if (IS_WEB || unmounted || done || s.staleBlocked || draftSessionState.stale) return;
  if (authState.status !== "signedIn" || !cloudSync.supported) return;
  const rec = reconcileDraftOwner();
  if (rec.reason === "stale_tab" || draftSessionState.stale) { enterStaleBlocked(); return; }
  if (!rec.allowed || !rec.owner?.startsWith("acct:")) return;
  const curUnitId = unitId.value;
  const d = readDraft(curUnitId);
  if (!d) {
    if (hasWork()) saveNow({ flushDesktop: true });
    return;
  }
  deskSync.pushDesktopDraft("exam-draft", curUnitId, d, 0);
  const syncNowFn = optDeskSyncFn<() => Promise<boolean>>("syncNow");
  if (syncNowFn) void syncNowFn().catch(() => false);
}

function retrySync() {
  if (IS_WEB) retryWebSync();
  else retryDesktopSync();
}

function retryWebSync() {
  if (!IS_WEB || unmounted || done || s.staleBlocked || draftSessionState.stale) return;
  if (authState.status !== "signedIn" && authState.status !== "offline") return;
  const rec = reconcileDraftOwner();
  if (rec.reason === "stale_tab" || draftSessionState.stale) { enterStaleBlocked(); return; }
  if (!rec.allowed || !rec.owner?.startsWith("acct:")) return;
  const curUnitId = unitId.value;
  const d = readDraft(curUnitId);
  if (!d) {
    if (hasWork()) saveNow({ flushWeb: true });
    return;
  }
  const syncFn = optWebRecordFn<(kind: any, id: string, localKey: string, data: any, delay?: number, expectedOwner?: string | null) => void>("syncRecord");
  if (syncFn) {
    syncFn("exam-draft", curUnitId, `trainer.exam.v1:${curUnitId}`, d, 0, rec.owner);
  }
  flushWebDrafts(false);
}

function onOnline() {
  if (!IS_WEB || unmounted || done || s.loading || s.staleBlocked || draftSessionState.stale) return;
  if ((authState.status !== "signedIn" && authState.status !== "offline") || s.saveState !== "saved") return;
  // 存在未决同步冲突时绝不借网络恢复隐式代选上传
  if (activeConflict.value) return;
  const owner = currentDraftOwner();
  if (isCurrentWebRecordFailed() || !hasDraftSyncedReceipt("exam-draft", activeUnitId(), s.savedAt, owner)) {
    retryWebSync();
  }
}

async function uploadConflictDraft() {
  if (!IS_WEB || s.conflictBusy || unmounted || done || s.staleBlocked || draftSessionState.stale) return;
  if (!checkSessionAccess()) return;
  const curUnitId = activeUnitId();
  if (!curUnitId || !activeConflict.value) return;
  if (saveT) {
    const localSave = saveNow({ flushWeb: false, flushDesktop: false });
    if (!localSave.ok) {
      s.conflictErr = localSave.error || "最新编辑未能保存到本机，暂未上传。";
      toast(s.conflictErr, "error");
      return;
    }
  }
  const myEpoch = sessionEpoch;
  const myLoad = loadSeq;
  const owner = currentDraftOwner();
  s.conflictBusy = true;
  s.conflictErr = "";
  try {
    const res = await uploadConflictedLocalDraft("exam-draft", curUnitId, { expectedOwner: owner });
    if (unmounted || myEpoch !== sessionEpoch || myLoad !== loadSeq || s.staleBlocked || draftSessionState.stale || currentDraftOwner() !== owner) {
      return;
    }
    if (!res.ok) {
      s.conflictErr = res.error || "上传本机草稿失败，本机内容仍已保留，请稍后重试。";
      toast(s.conflictErr, "error", { ms: 6000 });
      return;
    }
    s.conflictErr = "";
    if (res.reason === "adopted_remote" && s.exam) {
      const latest = readDraft(curUnitId);
      if (latest) await applyLoadedDraft(latest, s.exam, myLoad, myEpoch, false);
      toast("云端已有更新版本，已同步最新版本", "ok");
    } else {
      toast("本机草稿已上传并同步", "ok");
    }
  } finally {
    if (!unmounted && myEpoch === sessionEpoch && myLoad === loadSeq) {
      s.conflictBusy = false;
    }
  }
}

function openConflictDiscard() {
  if (!IS_WEB || s.conflictBusy || unmounted || done || s.staleBlocked || draftSessionState.stale) return;
  if (!checkSessionAccess()) return;
  const conflict = activeConflict.value;
  const curUnitId = activeUnitId();
  if (!conflict || !curUnitId || conflict.reason !== "remote-clear-vs-unsynced-local") return;
  if (saveT) {
    const localSave = saveNow({ flushWeb: false, flushDesktop: false });
    if (!localSave.ok) {
      s.conflictErr = localSave.error || "当前有尚未落盘的编辑，暂无法放弃本机草稿。";
      return;
    }
  }
  pendingConflictDiscard = {
    unitId: curUnitId,
    owner: currentDraftOwner(),
    version: captureLocalDraftVersion("exam-draft", curUnitId),
    remoteRevision: conflict.remoteRevision
  };
  s.conflictErr = "";
  s.conflictDiscardAsk = true;
}

function cancelConflictDiscard() {
  s.conflictDiscardAsk = false;
  pendingConflictDiscard = null;
}

function confirmConflictDiscard() {
  const snap = pendingConflictDiscard;
  s.conflictDiscardAsk = false;
  pendingConflictDiscard = null;
  if (!snap || !IS_WEB || unmounted || done || s.staleBlocked || draftSessionState.stale) return;
  if (!checkSessionAccess()) return;
  if (activeUnitId() !== snap.unitId || currentDraftOwner() !== snap.owner) {
    s.conflictErr = "当前题目或账号状态已变化，已取消放弃操作。";
    return;
  }
  const res = discardConflictedLocalDraft("exam-draft", snap.unitId, {
    expectedOwner: snap.owner,
    expectedVersion: snap.version,
    expectedRemoteRevision: snap.remoteRevision
  });
  if (!res.ok) {
    s.conflictErr = res.error || "本机草稿未能放弃，当前内容仍保留在本机，请稍后重试。";
    toast(s.conflictErr, "error", { ms: 6000 });
    return;
  }
  s.conflictErr = "";
  suppressWatch = true;
  clearSaveTimer();
  clearAuxTimers();
  player?.pause();
  player?.destroy();
  player = null;
  playerReady.value += 1;
  clearInMemoryWork();
  s.saveState = "idle";
  s.saveErr = "";
  s.saveErrReason = "";
  s.savedAt = 0;
  lastSavedSig = "";
  lastSavedMediaIdx = -1;
  lastSavedMediaTime = -1;
  lastSavedMediaDone = false;
  s.setup = true;
  openedAt = Date.now();
  ctx.current = flat.value[0]?.nums[0] || null;
  void nextTick(() => {
    if (!unmounted && !s.staleBlocked && !draftSessionState.stale) {
      suppressWatch = false;
      paintMarks();
    }
  });
  toast("已放弃本机草稿", "ok");
}

async function pullConflictRemote() {
  if (!IS_WEB || s.conflictBusy || unmounted || done || s.staleBlocked || draftSessionState.stale) return;
  if (!checkSessionAccess()) return;
  const curUnitId = activeUnitId();
  if (!curUnitId || !activeConflict.value || !s.exam) return;
  const myEpoch = sessionEpoch;
  const myLoad = loadSeq;
  const owner = currentDraftOwner();
  s.conflictBusy = true;
  s.conflictErr = "";
  try {
    const res = await pullConflictedRemoteDraft("exam-draft", curUnitId, { expectedOwner: owner });
    if (unmounted || myEpoch !== sessionEpoch || myLoad !== loadSeq || s.staleBlocked || draftSessionState.stale || currentDraftOwner() !== owner) {
      return;
    }
    if (!res.ok) {
      s.conflictErr = res.error || "拉取云端草稿失败，请检查网络后重试。";
      toast(s.conflictErr, "error", { ms: 6000 });
      return;
    }
    s.conflictErr = "";
    if (res.reason === "remote_empty") {
      if (!s.timer) s.setup = true;
      toast("云端草稿已被其他设备清空或交卷", "info");
      return;
    }
    const pulled = readDraft(curUnitId);
    if (pulled && s.exam) {
      await applyLoadedDraft(pulled, s.exam, myLoad, myEpoch, false);
      toast("已拉取云端最新草稿", "ok");
    }
  } finally {
    if (!unmounted && myEpoch === sessionEpoch && myLoad === loadSeq) {
      s.conflictBusy = false;
    }
  }
}

function dismissConflict() {
  if (!IS_WEB || s.conflictBusy || unmounted || done || s.staleBlocked || draftSessionState.stale) return;
  const curUnitId = activeUnitId();
  if (!curUnitId) return;
  if (dismissStaleClearDraftConflict("exam-draft", curUnitId, { expectedOwner: currentDraftOwner() })) {
    s.conflictErr = "";
    if (!s.timer) s.setup = true;
  }
}

function retryClearFailure() {
  const err = s.clearErr;
  if (!err || unmounted || s.staleBlocked || draftSessionState.stale) return;
  if (!checkSessionAccess()) return;
  const res = clearDraftIfVersionMatches("exam-draft", err.unitId, {
    expectedOwner: err.owner,
    expectedVersion: err.targetVersion
  });
  if (!res.ok) {
    s.clearErr = { ...err, message: res.error || "未能清除本机草稿，原内容仍保留在本机，请稍后重试。" };
    toast(s.clearErr.message, "error", { ms: 6000 });
    return;
  }
  s.clearErr = null;
  if (err.kind === "fresh") {
    suppressWatch = true;
    clearSaveTimer();
    clearAuxTimers();
    player?.pause();
    player?.destroy();
    player = null;
    playerReady.value += 1;
    clearInMemoryWork();
    s.saveState = "idle";
    s.saveErr = "";
    s.saveErrReason = "";
    s.savedAt = 0;
    lastSavedSig = "";
    lastSavedMediaIdx = -1;
    lastSavedMediaTime = -1;
    lastSavedMediaDone = false;
    s.setup = true;
    openedAt = Date.now();
    ctx.current = flat.value[0]?.nums[0] || null;
    void nextTick(() => {
      if (!unmounted && !s.staleBlocked && !draftSessionState.stale) {
        suppressWatch = false;
        paintMarks();
      }
    });
    toast("旧草稿已清除，可以重新开始", "ok");
    return;
  }
  loadSeq += 1;
  loadInflight = false;
  done = true;
  leaving = true;
  clearAuxTimers();
  player?.destroy();
  player = null;
  router.push(leaveTarget());
}

function dismissClearFailure() {
  s.clearErr = null;
}

function openSubmittedReview() {
  const info = s.submittedCleanFail;
  if (!info) return;
  s.submittedCleanFail = null;
  player?.destroy();
  player = null;
  router.replace({
    name: "review",
    params: { resultId: info.resultId },
    query: { fresh: "1", albumId: info.albumId, ...(info.compId ? { composition: info.compId } : {}), from: info.from }
  });
}

function retryPostSubmitClear() {
  const info = s.submittedCleanFail;
  if (!info || unmounted || s.staleBlocked || draftSessionState.stale) return;
  const res = clearDraftIfVersionMatches("exam-draft", info.unitId, {
    expectedOwner: info.owner,
    expectedVersion: info.targetVersion
  });
  if (!res.ok) {
    info.retryErr = res.error || "清理仍未成功，交卷结果不受影响，可稍后重试或直接查看本次结果。";
    toast(info.retryErr, "error", { ms: 6000 });
    return;
  }
  toast("本机草稿副本已清理", "ok");
  openSubmittedReview();
}

function retrySave() {
  if (s.staleBlocked || draftSessionState.stale) {
    enterStaleBlocked();
    return;
  }
  if (!hasWork()) {
    const rec = reconcileDraftOwner();
    if (rec.reason === "stale_tab" || draftSessionState.stale) {
      enterStaleBlocked();
      return;
    }
    if (rec.allowed) {
      s.saveState = "idle";
      s.saveErr = "";
      s.saveErrReason = "";
      toast("本机存储已恢复正常", "ok");
    } else {
      s.saveState = "error";
      s.saveErrReason = rec.reason || "unavailable";
      s.saveErr = rec.reason === "purge_failed"
        ? "账号已切换，但本机旧草稿未能完整清理，已阻止读取和保存本机草稿。"
        : "当前账号状态已变化或存储不可用，未保存本机草稿。";
      toast(s.saveErr, "error");
    }
    return;
  }
  const res = saveNow({ flushWeb: true, flushDesktop: true });
  if (res.ok) toast("作答进度已保存到本机", "ok");
  else toast(res.error || "仍无法保存到本机，请先复制当前答案", "error");
}

function formatCurrentAnswers(): string {
  const lines: string[] = [];
  lines.push(`=== ${s.title || subtitle.value || unitId.value} ===`);
  for (const it of flat.value) {
    for (const n of it.nums) {
      const v = String(ctx.answers[n] ?? "").trim();
      if (v) lines.push(`Q${n}: ${v}`);
    }
  }
  const notes = s.annotations.filter((a) => a.type === "note" && a.noteContent?.trim());
  if (notes.length) {
    lines.push("");
    lines.push("笔记：");
    for (const a of notes) lines.push(`- [${partLabel(a.partId)}] ${a.rangeInfo.text}：${(a.noteContent || "").trim()}`);
  }
  return lines.join("\n").trim();
}

async function copyAnswers() {
  const content = formatCurrentAnswers();
  if (!content) return;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(content);
      toast("已复制当前答案，可先粘贴备份", "ok");
      return;
    }
  } catch { /* 回退复制 */ }
  try {
    const el = document.createElement("textarea");
    el.value = content;
    el.setAttribute("readonly", "");
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    el.remove();
    if (ok) { toast("已复制当前答案，可先粘贴备份", "ok"); return; }
  } catch { /* 忽略 */ }
  toast("复制没有成功，请手动记录当前答案", "error");
}

function reloadPage() {
  try { window.location.reload(); } catch { /* 忽略 */ }
}

function handleAccountChange() {
  if (unmounted) return;
  const rec = reconcileDraftOwner();
  if (rec.reason === "stale_tab" || draftSessionState.stale) {
    enterStaleBlocked();
    return;
  }
  const nextOwner = currentDraftOwner();
  const desktopSwitched = cloudSync.accountSwitchSeq !== lastSwitchSeq;
  if (desktopSwitched) lastSwitchSeq = cloudSync.accountSwitchSeq;

  // 同号登录失效：保留当前作答、计时、批注与本机草稿，重登同号可恢复
  if (nextOwner === "expired") return;
  // 身份尚未确认：不清空作答、不覆盖 sessionOwner
  if (!nextOwner || nextOwner === "acct:unknown") return;

  const ownerChanged = isOwnerSwitched(nextOwner);
  if (desktopSwitched || rec.switched || ownerChanged) {
    sessionEpoch += 1;
    suppressWatch = true;
    clearSaveTimer();
    clearAuxTimers();
    done = true;
    player?.pause();
    player?.destroy();
    player = null;
    playerReady.value += 1;
    clearInMemoryWork();
    s.staleBlocked = false;
    s.staleMessage = "";
    s.conflictBusy = false;
    s.conflictErr = "";
    s.conflictDiscardAsk = false;
    pendingConflictDiscard = null;
    s.clearErr = null;
    s.submittedCleanFail = null;
    const loggedOut = nextOwner === "guest";
    toast(
      rec.reason === "purge_failed"
        ? "账号已切换，但本机旧草稿未能完整清理，已阻止读取本机草稿"
        : loggedOut ? "已退出登录，已清除当前页旧作答" : "已切换账号，已重新载入当前账号进度",
      rec.reason === "purge_failed" ? "error" : "info"
    );
    void loadExam(false);
    return;
  }

  if (identityUnconfirmedOnLoad && !s.loading && !hasWork() && rec.allowed) {
    identityUnconfirmedOnLoad = false;
    sessionOwner = nextOwner;
    void loadExam(false);
    return;
  }

  const wasGuest = sessionOwner === "guest" && nextOwner.startsWith("acct:");
  if (!sessionOwner || wasGuest) {
    sessionOwner = nextOwner;
  }
  if (authState.status === "signedIn") {
    if (s.submitErrKind === "auth") {
      s.submitErr = "";
      s.submitErrKind = "";
    }
    if (!s.loading && !done && !s.staleBlocked && hasWork()) {
      saveNow({ flushWeb: true, flushDesktop: true });
    }
  }
}

// 切后台 / 退出页面：立即落盘并走 keepalive 通道，避免重复写入推高 savedAt 或触发 409
function onVisibilityChange() {
  if (document.visibilityState === "hidden") saveNow({ flushWeb: true, flushDesktop: true, keepalive: true, skipIfUnchanged: true });
}
function onPageHide() {
  saveNow({ flushWeb: true, flushDesktop: true, keepalive: true, skipIfUnchanged: true });
}
function onBeforeUnload(e: BeforeUnloadEvent) {
  if (s.staleBlocked || draftSessionState.stale) return;
  const res = saveNow({ flushWeb: true, flushDesktop: true, keepalive: true, skipIfUnchanged: true });
  if (s.submitting || (!res.ok && hasWork())) {
    e.preventDefault();
    e.returnValue = "";
  }
}

watch(
  () => draftSessionState.stale,
  (stale) => {
    if (!stale || unmounted) return;
    enterStaleBlocked();
  },
  { flush: "sync" }
);

watch(
  () => [authState.status, authState.user?.id ?? "", authState.user?.phone ?? "", cloudSync.accountSwitchSeq] as const,
  () => { handleAccountChange(); },
  { flush: "sync" }
);

watch(() => [unitId.value, Boolean(route.query.fresh)] as const, ([id, fresh], prev) => {
  if (!prev || (id === prev[0] && fresh === prev[1])) return;
  if (!done && !s.staleBlocked && !draftSessionState.stale && s.exam && !s.loading && hasWork()) {
    saveNow({ flushWeb: true, flushDesktop: true, skipIfUnchanged: true });
  }
  void loadExam(fresh);
});

watch(() => [ctx.answers, ctx.bookmarks, s.annotations, s.partIdx, ctx.current, s.timer, s.split], () => {
  if (suppressWatch || unmounted || !s.exam || s.loading || done || s.staleBlocked) return;
  if (draftSessionState.stale) {
    enterStaleBlocked();
    return;
  }
  if (!hasWork()) return;
  if (s.saveState !== "error") s.saveState = "dirty";
  clearSaveTimer();
  saveT = window.setTimeout(() => {
    saveT = 0;
    saveNow();
  }, 400);
}, { deep: true });

function desktopDraftStage(curUnitId: string, savedAt: number, owner: string | null): "desktop_queued" | "desktop_failed" | "local_only" {
  const fn = optDeskSyncFn<(kind: "exam-draft" | "writing-draft", id: string, savedAt: number, owner: string | null) => "desktop_queued" | "desktop_failed" | "local_only">("getDesktopDraftStage");
  if (!fn) return "local_only";
  return fn("exam-draft", curUnitId, savedAt, owner);
}

const activeConflict = computed(() => {
  void unitId.value;
  void s.loading;
  void s.exam;
  void (webDraftSync as any).conflictTick;
  void (webDraftSync as any).receiptTick;
  void draftReceiptState.tick;
  if (!IS_WEB || s.staleBlocked || draftSessionState.stale || done) return null;
  const curUnitId = activeUnitId();
  if (!curUnitId) return null;
  return getCurrentDraftConflict("exam-draft", curUnitId);
});

const conflictDiscardDetail = computed(() => {
  const ans = answeredCount.value;
  const notes = noteCount.value;
  const partsDesc: string[] = [];
  if (ans > 0) partsDesc.push(`已答 ${ans} 题`);
  if (notes > 0) partsDesc.push(`${notes} 条笔记`);
  const summary = partsDesc.length ? `（${partsDesc.join("、")}）` : "";
  return `将仅删除本机未同步的作答草稿${summary}，不会影响其他设备后续保存的新草稿。此操作无法撤销。`;
});

function isCurrentWebRecordFailed(): boolean {
  if (!IS_WEB) return false;
  const curUnitId = activeUnitId();
  const trackedFn = optWebRecordFn<() => boolean>("hasTrackedFailures");
  const recFailedFn = optWebRecordFn<(kind: string, id: string) => boolean>("isRecordFailed");
  if (trackedFn && recFailedFn && curUnitId && trackedFn()) {
    return recFailedFn("exam-draft", curUnitId);
  }
  return Boolean(webDraftSync.failed);
}

const draftStatus = computed(() => {
  void cloudSync.tick;
  void (cloudSync as any).receiptTick;
  void draftReceiptState.tick;
  if (s.staleBlocked) return { kind: "err", icon: "info", text: "账号已切换 · 已停止保存" };
  if (s.submittedCleanFail) return { kind: "warn", icon: "check", text: "交卷已成功 · 本机副本未清" };
  if (s.saveState === "error") return { kind: "err", icon: "info", text: "本机保存失败" };
  if (s.saveState === "dirty") return { kind: "busy", icon: "clock", text: "正在保存…" };
  if (authState.status === "expired") {
    return { kind: "warn", icon: "info", text: s.saveState === "saved" ? "已存本机 · 登录已失效" : "登录已失效" };
  }
  if (IS_WEB && activeConflict.value?.reason === "stale-clear-remote-updated") {
    return { kind: "warn", icon: "info", text: "云端有他端新稿 · 待处理" };
  }
  if (s.saveState === "saved") {
    const owner = currentDraftOwner();
    const signed = authState.status === "signedIn" && Boolean(owner?.startsWith("acct:") && owner !== "acct:unknown");
    if (authState.status === "offline" || (!IS_WEB && signed && cloudSync.supported && cloudSync.state === "offline")) {
      return { kind: "warn", icon: "check", text: "已存本机 · 联网后同步" };
    }
    if (IS_WEB) {
      void (webDraftSync as any).receiptTick;
      void (webDraftSync as any).conflictTick;
      if (activeConflict.value?.reason === "remote-clear-vs-unsynced-local") {
        return { kind: "warn", icon: "info", text: "已存本机 · 冲突待处理（联网后同步）" };
      }
      if (isCurrentWebRecordFailed()) return { kind: "warn", icon: "check", text: "已存本机 · 联网后同步" };
      if (webDraftSync.pending > 0) return { kind: "ok", icon: "check", text: "已存本机 · 同步中…" };
      if (signed && hasDraftSyncedReceipt("exam-draft", unitId.value, s.savedAt, owner)) {
        return { kind: "ok", icon: "check", text: "已存本机 · 已同步" };
      }
      return { kind: "ok", icon: "check", text: signed ? "已存本机 · 待同步" : "已存本机" };
    }
    if (!signed || !cloudSync.supported) {
      return { kind: "ok", icon: "check", text: "已存本机" };
    }
    if (cloudSync.syncing || cloudSync.state === "syncing") {
      return { kind: "ok", icon: "check", text: "已存本机 · 同步中…" };
    }
    // 桌面端仅凭按账号、题型、题号与具体草稿版本匹配的真实远端确认回执显示“已同步”，绝不凭时间经过推断
    if (hasDraftSyncedReceipt("exam-draft", unitId.value, s.savedAt, owner)) {
      return { kind: "ok", icon: "check", text: "已存本机 · 已同步" };
    }
    const stage = desktopDraftStage(unitId.value, s.savedAt, owner);
    if (stage === "desktop_failed") {
      return { kind: "warn", icon: "check", text: "已存本机 · 待重试同步" };
    }
    if (stage === "desktop_queued") {
      return { kind: "ok", icon: "check", text: "已存本机 · 待上传云端" };
    }
    return { kind: "ok", icon: "check", text: "已存本机 · 待同步" };
  }
  return { kind: "idle", icon: "clock", text: "进度自动存本机" };
});

const showRetryWebSync = computed(() => {
  void (webDraftSync as any).receiptTick;
  void (webDraftSync as any).conflictTick;
  void (cloudSync as any).receiptTick;
  void draftReceiptState.tick;
  if (s.staleBlocked || s.submittedCleanFail || s.saveState !== "saved") return false;
  if (IS_WEB) {
    if (activeConflict.value) return false;
    if (authState.status !== "signedIn" && authState.status !== "offline") return false;
    return Boolean(isCurrentWebRecordFailed() && webDraftSync.pending === 0);
  }
  if (authState.status !== "signedIn") return false;
  if (!cloudSync.supported || cloudSync.syncing || cloudSync.state === "syncing" || cloudSync.state === "offline") return false;
  const owner = currentDraftOwner();
  if (hasDraftSyncedReceipt("exam-draft", unitId.value, s.savedAt, owner)) return false;
  return desktopDraftStage(unitId.value, s.savedAt, owner) === "desktop_failed";
});

// ---------------------------------------------------------------- 计时
const defaultMinutes = computed(() => (parts.value.length > 1 ? 60 : 20));
// 没点「开始考试」就直接作答（R1 4.7）：按「不计时」从打开题目算起，交卷后照样有用时
let openedAt = Date.now();
watch(answeredCount, (n) => {
  if (n > 0 && !s.timer && s.exam && !listening.value) { s.timer = { mode: "untimed", durationMin: defaultMinutes.value, startedAt: openedAt, pausedMs: 0, pausedAt: null, pauseCount: 0, overtime: false }; s.setup = false; }
});
let tick = 0;
async function startTimer(mode: TimerState["mode"], minutes: number) {
  if (s.staleBlocked || draftSessionState.stale) { enterStaleBlocked(); return; }
  const myStart = ++startTimerSeq;
  s.timer = { mode, durationMin: minutes, startedAt: Date.now(), pausedMs: 0, pausedAt: null, pauseCount: 0, overtime: false };
  s.setup = false;
  if (listening.value) {
    const myLoad = loadSeq;
    const myEpoch = sessionEpoch;
    if (mode === "auto_audio") {
      await loadGuidance();
      if (unmounted || leaving || done || myLoad !== loadSeq || myEpoch !== sessionEpoch || myStart !== startTimerSeq || s.staleBlocked || s.timer?.mode !== mode) return;
    }
    preparePlayer(mode === "auto_audio");
    if (mode === "auto_audio") player!.load(0, !s.timer?.pausedAt);
  }
}
const elapsed = computed(() => { const t = s.timer; if (!t) return 0; const pausedNow = t.pausedAt ? s.now - t.pausedAt : 0; return Math.max(0, (s.now - t.startedAt - t.pausedMs - pausedNow) / 1000); });
const remaining = computed(() => (s.timer?.mode === "timed" ? s.timer.durationMin * 60 - elapsed.value : null));
const paused = computed(() => !!s.timer?.pausedAt);
watch(paused, (p) => { ctx.locked = p || s.staleBlocked; });
let lastRemain: number | null = null;
let beat = 0;
tick = window.setInterval(() => {
  if (unmounted || done || s.staleBlocked) return;
  if (draftSessionState.stale) { enterStaleBlocked(); return; }
  s.now = Date.now();
  if (s.timer && !s.timer.pausedAt && !s.setup && !s.submitting && s.saveState !== "error") {
    beat += 1;
    const media = currentMediaSnapshot();
    const mediaMoved = Boolean(
      media && (
        media.idx !== lastSavedMediaIdx ||
        Boolean(media.done) !== lastSavedMediaDone ||
        Math.abs(media.time - lastSavedMediaTime) >= 0.5
      )
    );
    if ((beat % 2 === 0 && mediaMoved) || beat % 30 === 0) saveNow();
  }
  const r = remaining.value;
  if (r != null && !paused.value) {
    for (const m of [30, 15, 5, 1]) if (lastRemain != null && lastRemain > m * 60 && r <= m * 60) {
      s.flash = true;
      if (flashT) clearTimeout(flashT);
      flashT = window.setTimeout(() => { flashT = 0; if (!unmounted) s.flash = false; }, 10000);
      toast(`还剩 ${m} 分钟`);
    }
    if (lastRemain != null && lastRemain > 0 && r <= 0 && !s.timer!.overtime) s.timeUp = true;
    lastRemain = r;
  }
}, 1000);
const pauseBtn = ref<HTMLButtonElement | null>(null);
function pause() {
  if (!s.timer || s.timer.pausedAt) return;
  s.timer.pausedAt = Date.now(); s.timer.pauseCount++;
  player?.pause(); window.getSelection()?.removeAllRanges(); s.sel = null;
  // 锁屏期间只能操作锁屏控件：关掉已开的菜单/弹窗，焦点移到“点击继续”
  s.submitAsk = false; s.exitAsk = false; s.backAsk = false; s.scaleMenu = false; s.moreMenu = false; s.notesOpen = false; s.at = null; s.sel = null; s.lookup = null;
  (document.activeElement as HTMLElement | null)?.blur?.();
  nextTick(() => pauseBtn.value?.focus());
}
function resume() {
  if (!s.timer?.pausedAt) return;
  s.timer.pausedMs += Date.now() - s.timer.pausedAt; s.timer.pausedAt = null;
  if (player && player.st.auto && player.st.idx >= 0 && !player.st.allDone) player.play();
}
const canReopenSetup = computed(() => s.timer?.mode === "untimed" && answeredCount.value === 0);

// ---------------------------------------------------------------- 听力播放
let player: ReturnType<typeof createPlayer> | null = null;
const playerReady = ref(0);
const pst = computed(() => (playerReady.value, player?.st));
const guidance = ref<{ intro?: string; outro?: string; endcheck: Record<number, string> }>({ endcheck: {} });
const audioParts = computed(() => parts.value.map((p, i) => ({ i, url: mediaUrl(p.audioUrl) })).filter((x) => x.url));
const autoAvailable = computed(() => audioParts.value.length > 0 && audioParts.value.length === parts.value.length);
const autoReason = computed(() => (audioParts.value.length ? "有的 Part 没有音频，不能自动连续播放" : (IS_WEB ? "这一套题暂时没有可用录音" : "这一套题的录音不在题包里")));
let guidanceLoadSeq = -1;
let guidanceEpoch = -1;
let guidancePromise: Promise<void> | null = null;
function loadGuidance(): Promise<void> {
  const myLoad = loadSeq;
  const myEpoch = sessionEpoch;
  if (guidanceLoadSeq === myLoad && guidanceEpoch === myEpoch && guidancePromise) return guidancePromise;
  guidanceLoadSeq = myLoad;
  guidanceEpoch = myEpoch;
  guidancePromise = (async () => {
    try {
      const g = await api.get<{ clips?: { slotType: string; slotKey?: string; partNumber?: number; audioUrl: string; enabled?: boolean }[] } | null>("/practice/v1/listening/guidance-audios");
      if (unmounted || myLoad !== loadSeq || myEpoch !== sessionEpoch || s.staleBlocked) return;
      const next: { intro?: string; outro?: string; endcheck: Record<number, string> } = { endcheck: {} };
      for (const c of g?.clips || []) {
        if (c.enabled === false) continue;
        if (c.slotType === "unit_intro") next.intro = mediaUrl(c.audioUrl) || undefined;
        else if (c.slotType === "unit_outro") next.outro = mediaUrl(c.audioUrl) || undefined;
        else if (c.slotType === "part_end_check" && c.partNumber) next.endcheck[c.partNumber] = mediaUrl(c.audioUrl) || "";
      }
      guidance.value = next;
    } catch {
      // 没有引导音频或请求失败就安全降级，并允许后续重开重新获取
      if (guidanceLoadSeq === myLoad && guidanceEpoch === myEpoch) {
        guidancePromise = null;
        guidanceLoadSeq = -1;
        guidanceEpoch = -1;
      }
    }
  })();
  return guidancePromise;
}
function preparePlayer(auto: boolean) {
  if (player) player.destroy();
  player = createPlayer({
    onClip: (c) => { if (c.partIdx >= 0 && c.partIdx !== s.partIdx && player?.st.auto) switchPart(c.partIdx, true); },
    onAllDone: () => {
      s.allPlayed = true;
      if (!unmounted && !done && !leaving && !s.staleBlocked) saveNow({ flushWeb: true, flushDesktop: true, keepalive: true });
    },
    onError: (c) => {
      if (player?.st.auto) toast(`${c.label}播放失败，自动播放已停止。`, "error", { action: { label: "重新开始播放", run: () => player?.restart() } });
      // 手动播放：之前加载失败时页面毫无反应（播放键点了没用、时长 00:00），这里明确提示并给重试；网页版不指向不存在的「题包」页
      else toast(
        IS_WEB
          ? `${c.label}没能加载。点「重试」再试一次，或检查网络后重试`
          : `${c.label}没能加载。点「重试」再试一次，反复失败请到「题包」页检查这个题包`,
        "error",
        { ms: 8000, action: { label: "重试", run: () => player?.retry() } }
      );
    }
  });
  const plan: Clip[] = [];
  const mixed = parts.value.length === 4;
  if (auto && mixed && guidance.value.intro) plan.push({ url: guidance.value.intro, partIdx: 0, kind: "intro", label: "开场引导音频" });
  parts.value.forEach((p, i) => {
    const u = mediaUrl(p.audioUrl); if (!u) return;
    const n = Number(String(p.partNum || "").replace(/\D/g, "")) || i + 1;
    plan.push({ url: u, partIdx: i, partId: p.id, partNum: n, kind: "main", label: `${p.label || p.partNum || `Part ${i + 1}`} 录音` });
    if (auto && p.partEndCheckAudioEnabled && guidance.value.endcheck[n]) {
      plan.push({ url: guidance.value.endcheck[n], partIdx: i, partId: p.id, partNum: n, kind: "endcheck", label: `${p.label} 检查提示音` });
    }
  });
  if (auto && mixed && guidance.value.outro) plan.push({ url: guidance.value.outro, partIdx: parts.value.length - 1, kind: "outro", label: "结束引导音频" });
  player.setPlan(plan, auto);
  // 手动播放沿用上次选的倍速（做一半退出再进来、换一篇都不用重选）；自动播放按考场 1.0x 开始
  if (!auto) { const r = savedRate(); if (r !== 1) player.setRate(r); }
  if (!auto) {
    const i = plan.findIndex((c) => c.partIdx === s.partIdx);
    if (i >= 0) player.load(i);
    else if (typeof (player as any).clear === "function") player.clear();
  }
  playerReady.value++;
  try { if (localStorage.getItem("trainer.debug") === "1") (window as any).__trainerPlayer = player; } catch { /* 验收用调试钩子 */ }
}
watch(() => s.exam, (e) => { if (e && listening.value) void loadGuidance(); });
function playToggle() {
  if (!player || ctx.locked) return;
  if (player.st.auto) {
    if (player.st.allDone) return;
    if (!player.st.playing && player.st.idx < 0) player.load(0, true);
    else if (!player.st.playing) player.play();
    return;
  }
  if (player.st.idx < 0) return;
  player.toggle();
}
function scrub(e: PointerEvent) {
  if (!player || player.st.auto || !player.st.duration) return;
  startScrub(e, e.currentTarget as HTMLElement, (f) => player!.seek(f * player!.st.duration));
}
function scrubKey(e: KeyboardEvent) { if (player && !player.st.auto) onScrubKey(e, player.st.time, player.st.duration, (t) => player!.seek(t)); }
const rates = [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3];
const RATE_KEY = "trainer.listen.rate.v1";
function savedRate() { try { const r = Number(localStorage.getItem(RATE_KEY)); return rates.includes(r) ? r : 1; } catch { return 1; } }
function setRate(r: number) {
  if (!player) return;
  player.setRate(r);
  if (!player.st.auto) try { localStorage.setItem(RATE_KEY, String(r)); } catch { /* 记不住就下次从 1.0x 开始 */ }
}

// ---------------------------------------------------------------- Part 与题号
function switchPart(i: number, fromPlayer = false) {
  if (i === s.partIdx || i < 0 || i >= parts.value.length) return;
  if (s.at) closeAt();
  s.partIdx = i; s.sel = null;
  // 当前题不在新 Part 里：改为新 Part 的第一题，题号条和上一题/下一题从这里继续
  if (curItem.value?.pi !== i && items.value[i]?.length) ctx.current = items.value[i][0].nums[0];
  if (player && !player.st.auto && !fromPlayer) {
    const ci = player.st.plan.findIndex((c) => c.partIdx === i);
    if (ci >= 0) { player.pause(); player.load(ci); }
    else if (typeof (player as any).clear === "function") player.clear();
  }
  nextTick(() => { paintMarks(); document.querySelector(".questions")?.scrollTo({ top: 0 }); document.querySelector(".passage")?.scrollTo({ top: 0 }); document.querySelector(".listen-body")?.scrollTo({ top: 0 }); });
}
function goItem(it: { nums: string[]; pi: number }) {
  if (player?.st.auto && it.pi !== s.partIdx) { /* 自动播放时可以浏览其他 Part 的题 */ }
  switchPart(it.pi);
  ctx.current = it.nums[0];
  nextTick(() => scrollToQ(it.nums[0], true));
}
let focusQ = "";
watch(() => s.setup, (v) => { if (!v && focusQ) nextTick(() => { scrollToQ(focusQ, true); toast(`已定位到第 ${focusQ} 题`, "ok"); focusQ = ""; }); });
function scrollToQ(q: string, focus = false) {
  const el = document.getElementById(`q-${q}`);
  if (!el) return;
  reveal(el, { block: "center", behavior: "smooth" });
  el.classList.remove("pulse"); void el.offsetWidth; el.classList.add("pulse");
  if (focus) { const inp = el.querySelector("input"); (inp as HTMLInputElement | null)?.focus({ preventScroll: true }); }
}
function step(d: number) {
  const i = curItem.value ? flat.value.indexOf(curItem.value) : -1;
  const n = flat.value[Math.max(0, Math.min(flat.value.length - 1, i + d))];
  if (n) goItem(n);
}

// ---------------------------------------------------------------- 分栏
const bodyEl = ref<HTMLElement | null>(null);
const bodyWidth = ref(0);
const viewportWidth = ref(typeof window !== "undefined" ? window.innerWidth : 1200);
const splitDisabled = ref(false);
function splitBounds(w: number) {
  const splitterW = 9;
  const minLeft = w >= 720 ? Math.min(320, Math.floor((w - splitterW) * 0.42)) : 240;
  const minRight = w >= 960 ? 400 : Math.min(340, Math.floor((w - splitterW) * 0.42));
  const maxLeft = Math.max(minLeft, w - splitterW - minRight);
  return { minLeft, minRight, maxLeft, splitterW };
}
function splitDown(e: PointerEvent) {
  const box = bodyEl.value!.getBoundingClientRect();
  const { minLeft, minRight, maxLeft, splitterW } = splitBounds(box.width);
  if (box.width < minLeft + minRight + splitterW) return;
  e.preventDefault(); document.body.classList.add("col-resizing");
  const mv = (ev: PointerEvent) => { const x = Math.min(Math.max(ev.clientX - box.left, minLeft), maxLeft); s.split = x / box.width; };
  const up = () => { document.body.classList.remove("col-resizing"); window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); };
  window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
}
let bodyRO: ResizeObserver | null = null;
function measure() {
  viewportWidth.value = window.innerWidth;
  const w = bodyEl.value?.getBoundingClientRect().width || 0;
  bodyWidth.value = w;
  const effW = w || window.innerWidth;
  const { minLeft, minRight, splitterW } = splitBounds(effW);
  splitDisabled.value = effW < Math.max(689, minLeft + minRight + splitterW);
}
watch(bodyEl, (el) => {
  bodyRO?.disconnect();
  bodyRO = null;
  measure();
  if (el && typeof ResizeObserver !== "undefined") {
    bodyRO = new ResizeObserver(measure);
    bodyRO.observe(el);
  }
});
const leftStyle = computed((): Record<string, string> => {
  // 窄屏（≤720px）交由 CSS 控制（竖屏单栏堆叠 / 矮横屏比例分栏），清除陈旧像素宽
  if (viewportWidth.value <= 720) return {};
  const w = bodyWidth.value || bodyEl.value?.getBoundingClientRect().width || viewportWidth.value || 1200;
  if (w <= 720) return {};
  const { minLeft, maxLeft } = splitBounds(w);
  const left = Math.round(Math.min(Math.max(s.split * w, minLeft), maxLeft));
  return { flex: `0 0 ${left}px` };
});

// ---------------------------------------------------------------- 标注（高亮 4 色 / 下划线 / 波浪线 / 批注 / 不会）
// 标注存草稿和交卷快照（原有接口）；「不会」的单词进单词本，整句进句库（学习接口，见 intensive/study.ts）
const sentMarks = ref<VMark[]>([]); // 本篇句库里的句子，按原文位置画「难句」底色
const allMarks = computed<VMark[]>(() => [...s.annotations.map(fromAnno), ...sentMarks.value]);
const flags = computed(() => selFlags(allMarks.value, s.sel));
const studyPart = ref("");
function paintMarks() {
  const sm: VMark[] = [];
  document.querySelectorAll<HTMLElement>(".exam [data-anno-root]").forEach((root) => {
    if (st.available && root.dataset.annoPart === studyPart.value && root.dataset.annoArea === "text") {
      for (const c of st.sentences) {
        const r = sentenceRange(root, c.source.sentenceIndex);
        if (r) sm.push({ id: `sc:${c.id}`, type: "unknown", ukKind: "sentence", si: c.source.sentenceIndex, partId: studyPart.value, scope: root.dataset.annoRoot!, start: r.start, end: r.end, text: r.text });
      }
    }
  });
  sentMarks.value = sm;
  document.querySelectorAll<HTMLElement>(".exam [data-anno-root]").forEach((root) => {
    applyMarks(root, allMarks.value.filter((m) => m.scope === root.dataset.annoRoot).map(toAnno));
  });
}
watch(() => [s.annotations.map((a) => a.id + a.type + (a.color || "") + (a.noteContent ? 1 : 0)).join(), st.sentences.length, studyPart.value, s.partIdx], () => nextTick(paintMarks));
// 本篇的学习数据（句库、本篇生词）：按当前 Part 载入
watch(() => part.value?.id, (id) => {
  if (!id || s.staleBlocked) return;
  const myLoad = loadSeq;
  const myEpoch = sessionEpoch;
  studyPart.value = "";
  loadArticle(articleId(id), id).finally(() => {
    if (!unmounted && myLoad === loadSeq && myEpoch === sessionEpoch && !s.staleBlocked && part.value?.id === id) {
      studyPart.value = id;
    }
  });
});
function scheduleSelectionRead(delay = 0) {
  if (ctx.locked || s.staleBlocked) return;
  if (selT) clearTimeout(selT);
  selT = window.setTimeout(() => {
    selT = 0;
    if (unmounted || ctx.locked || s.staleBlocked) return;
    const c = readSelection(".exam-body, .listen-body");
    if (c) { s.sel = c; s.at = null; }
    else if (!window.getSelection()?.toString()) s.sel = null;
  }, delay);
}
function onMouseUp(e: MouseEvent) {
  if (ctx.locked || e.button !== 0 || s.staleBlocked) return;
  scheduleSelectionRead(0);
}
function onTouchEnd() {
  if (ctx.locked || s.staleBlocked) return;
  scheduleSelectionRead(40);
}
function onSelectionChange() {
  if (unmounted || ctx.locked || s.staleBlocked) return;
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount || !sel.toString().trim()) return;
  const node = sel.getRangeAt(0).commonAncestorContainer;
  const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
  if (!el?.closest(".exam-body, .listen-body") || el.closest(".anno-menu, .mark-pop, input, textarea, select, [contenteditable]")) return;
  scheduleSelectionRead(120);
}
function onContext(e: MouseEvent) {
  const c = readSelection(".exam-body, .listen-body");
  if (!c || ctx.locked) return;
  e.preventDefault(); s.sel = c; s.at = null;
}
function closeSel() { window.getSelection()?.removeAllRanges(); s.sel = null; }
function newMark(type: Annotation["type"], extra: Partial<Annotation> = {}): Annotation | null {
  const i = s.sel?.info; if (!i || !part.value) return null;
  return { type, id: newAnnoId(), partId: part.value.id, noteContent: "", createdAt: new Date().toISOString(),
    rangeInfo: { start: i.start, end: i.end, text: i.text, area: i.area, rootScope: i.scope }, ...extra };
}
const dropIds = (ids: string[]) => { const set = new Set(ids); s.annotations = s.annotations.filter((a) => !set.has(a.id)); };
const overlapIds = (type: Annotation["type"]) => flags.value.styled.filter((m) => m.type === type).map((m) => m.id);
function doHl(c: HlColor) {
  const same = flags.value.hl === c; dropIds(overlapIds("highlight"));
  if (!same) { const an = newMark("highlight", { color: c }); if (an) s.annotations.push(an); }
  closeSel();
}
function doLine(t: "underline" | "wavy") {
  const ids = overlapIds(t);
  if (ids.length) dropIds(ids); else { const an = newMark(t); if (an) s.annotations.push(an); }
  closeSel();
}
function doNote() {
  const c = s.sel;
  const ex = flags.value.note; let id = ex?.id;
  if (!ex) { const an = newMark("note"); if (!an) return; s.annotations.push(an); id = an.id; }
  closeSel();
  nextTick(() => {
    paintMarks();
    openNote(id!, c ? { x: c.x, y: c.y, top: c.top, bottom: c.bottom } : undefined);
  });
}
function openNote(id: string, fallback?: { x: number; y: number; top?: number; bottom?: number }) {
  const el = document.querySelector<HTMLElement>(`.exam .anno-note-ic[data-anno="${id}"]`) || document.querySelector<HTMLElement>(`.exam mark[data-anno="${id}"]`);
  const r = el?.getBoundingClientRect();
  if (r && (r.width > 0 || r.height > 0)) {
    s.at = { x: r.left, y: r.bottom, top: r.top, bottom: r.bottom, ids: [id], noteOnly: true };
  } else if (fallback) {
    s.at = { x: fallback.x, y: fallback.y, top: fallback.top, bottom: fallback.bottom, ids: [id], noteOnly: true };
  } else {
    s.at = { x: 16, y: 200, top: 200, bottom: 200, ids: [id], noteOnly: true };
  }
}
function doClear() { dropIds(flags.value.styled.map((m) => m.id)); closeSel(); }
function doLookup() { const c = s.sel; if (!c?.word) return; s.lookup = { word: c.word, x: c.x, y: c.y + 24 }; closeSel(); }
function onBodyClick(e: MouseEvent) {
  const t = e.target as HTMLElement;
  const hit = t.closest<HTMLElement>("mark.anno, .anno-note-ic");
  if (!hit || window.getSelection()?.toString()) return;
  const ms = marksAtPoint(t, allMarks.value); if (!ms.length) return;
  const r = hit.getBoundingClientRect();
  s.sel = null;
  s.at = { x: e.clientX || r.left, y: e.clientY || r.bottom, top: r.top, bottom: r.bottom, ids: ms.map((m) => m.id), noteOnly: hit.classList.contains("anno-note-ic") };
}
const atMarks = computed(() => (s.at ? s.at.ids.map((id) => allMarks.value.find((m) => m.id === id)).filter((m): m is VMark => !!m) : []));
function closeAt() {
  // 空批注不留
  const empty = (s.at?.ids || []).filter((id) => { const a = s.annotations.find((x) => x.id === id); return a?.type === "note" && !a.noteContent?.trim(); });
  if (empty.length) dropIds(empty);
  s.at = null;
}
function setNote(m: VMark, text: string) { const a = s.annotations.find((x) => x.id === m.id); if (a) a.noteContent = text; }
async function removeMark(m: VMark) {
  if (m.type === "unknown" && m.ukKind === "sentence") { s.at = null; return removeCard(m.id.slice(3)); }
  if (m.type === "unknown") return cancelUnknown(m.id);
  dropIds([m.id]);
  if (s.at) { s.at.ids = s.at.ids.filter((x) => x !== m.id); if (!s.at.ids.length) s.at = null; }
}
function removeAnno(id: string) { dropIds([id]); s.at = null; }
// 「不会」·单词：选中 1–6 个英文词 → 原文加点状下边线 + 加入单词本；再点一次取消
const articleId = (partId: string) => String((parts.value.find((p) => p.id === partId) as any)?.originalUnitId || unitId.value);
const srcTitle = (partId: string) => (parts.value.length > 1 ? String(parts.value.find((p) => p.id === partId)?.title || s.title) : s.title);
async function toggleUnknown() {
  const c = s.sel, i = c?.info; if (!c || !i || !part.value || s.staleBlocked) return;
  const myEpoch = sessionEpoch;
  const ex = flags.value.wordUk, w = c.phrase;
  closeSel();
  if (ex) return cancelUnknown(ex.id);
  if (!w) return;
  s.annotations.push({ type: "unknown", ukKind: "word", id: newAnnoId(), partId: part.value.id, noteContent: "", createdAt: new Date().toISOString(),
    rangeInfo: { start: i.start, end: i.end, text: i.text, area: i.area, rootScope: i.scope } });
  try {
    const r = await addUnknown(w, { title: srcTitle(part.value.id), unitId: articleId(part.value.id), text: c.context });
    if (unmounted || myEpoch !== sessionEpoch || s.staleBlocked) return;
    toast(r === "added" ? `已加入单词本：${w}` : `已在单词本里：${w}`, "ok");
  } catch (e: any) {
    if (unmounted || myEpoch !== sessionEpoch || s.staleBlocked) return;
    toast(`没能加入单词本：${e?.message || e}`, "error");
  }
}
async function cancelUnknown(id: string) {
  const an = s.annotations.find((a) => a.id === id); if (!an || s.staleBlocked) return;
  const myEpoch = sessionEpoch;
  dropIds([id]); s.at = null;
  const w = vocabPhrase(an.rangeInfo.text) || an.rangeInfo.text.trim();
  // 本篇别处还标着同一个词：单词本里保留
  const still = s.annotations.some((a) => a.type === "unknown" && a.ukKind !== "sentence" && (vocabPhrase(a.rangeInfo.text) || "").toLowerCase() === w.toLowerCase());
  const removed = !still && (await removeUnknown(w, articleId(an.partId)).catch(() => false));
  if (unmounted || myEpoch !== sessionEpoch || s.staleBlocked) return;
  toast(removed ? `已取消“不会”，并移出单词本：${w}` : `已取消“不会”：${w}`, "ok");
}
// 「不会」·整句：选中整句（可以 1–3 句）→ 加入句库；已在句库再点一次就移出。接口不可用时明确提示，不在本地临时记
async function toggleSentence() {
  const c = s.sel; const on = flags.value.sentUk;
  const myEpoch = sessionEpoch;
  closeSel();
  if (!c?.sents.length || !part.value || s.staleBlocked) return;
  if (!st.available) { toast(`句库暂不可用：${st.error || "学习接口没有响应"}。这句没有保存。`, "error"); return; }
  try {
    if (on) {
      for (const x of c.sents) { const card = cardOf(x.si); if (card) await removeSentence(card.id); }
      if (unmounted || myEpoch !== sessionEpoch || s.staleBlocked) return;
      toast(c.sents.length > 1 ? `已移出句库：${c.sents.length} 句` : "已移出句库", "ok");
    } else {
      let n = 0;
      for (const x of c.sents) {
        if (cardOf(x.si)) continue;
        await addSentence(x.si, x.text, null, cardWords(c.info!.scope, x));
        n++;
      }
      if (unmounted || myEpoch !== sessionEpoch || s.staleBlocked) return;
      toast(n ? `已加入句库：${n > 1 ? `${n} 句` : ellipsis(c.sents[0].text)}` : "这句已经在句库里了", "ok");
    }
  } catch (e: any) {
    if (unmounted || myEpoch !== sessionEpoch || s.staleBlocked) return;
    toast(`句库没保存上：${e?.message || e}`, "error");
  }
}
async function removeCard(id: string) {
  const myEpoch = sessionEpoch;
  if (!st.available) { toast(`句库暂不可用：${st.error || "学习接口没有响应"}`, "error"); return; }
  try {
    await removeSentence(id);
    if (unmounted || myEpoch !== sessionEpoch || s.staleBlocked) return;
    toast("已移出句库", "ok");
  } catch (e: any) {
    if (unmounted || myEpoch !== sessionEpoch || s.staleBlocked) return;
    toast(`没能移出句库：${e?.message || e}`, "error");
  }
}
const ellipsis = (t: string) => (t.length > 36 ? `${t.slice(0, 34)}…` : t);
// 句子卡里的生词：这句里标了「不会」的词（偏移相对句首）
function cardWords(scope: string, x: SentHit) {
  return s.annotations.filter((a) => a.type === "unknown" && a.ukKind !== "sentence" && a.rangeInfo.rootScope === scope && a.rangeInfo.start >= x.start && a.rangeInfo.end <= x.end)
    .map((a) => { const t = (vocabPhrase(a.rangeInfo.text) || a.rangeInfo.text).trim(); const e = t.includes(" ") ? null : lookupWord(t); const off = a.rangeInfo.start - x.start + a.rangeInfo.text.indexOf(t);
      return { text: t, start: off, end: off + t.length, wordId: e?.id || null, translation: e?.senses?.[0]?.zh || null }; });
}
function onDocDown(e: MouseEvent) {
  const t = e.target as HTMLElement;
  if (!t.closest(".anno-menu")) s.sel = null;
  if (s.at && !t.closest(".mark-pop")) closeAt();
  if (!t.closest(".scale-wrap")) s.scaleMenu = false;
  if (!t.closest(".more-wrap")) s.moreMenu = false;
}
const partLabel = (pid: string) => { const i = parts.value.findIndex((p) => p.id === pid); return parts.value[i]?.label || parts.value[i]?.partNum || `Part ${i + 1}`; };

// ---------------------------------------------------------------- 键盘
function onKey(e: KeyboardEvent) {
  const inField = (e.target as HTMLElement)?.closest?.("input, textarea, [contenteditable]");
  if (e.key === "Escape") { s.sel = null; if (s.at) closeAt(); ctx.picked = null; s.scaleMenu = false; }
  if (e.key === "Tab" && !e.shiftKey && s.sel && !(e.target as HTMLElement)?.closest?.(".anno-menu")) { e.preventDefault(); document.querySelector<HTMLElement>(".anno-menu button")?.focus({ preventScroll: true }); return; }
  if (inField || e.metaKey || e.ctrlKey || e.altKey || ctx.locked || s.setup) return;
  if (e.key.toLowerCase() === "r" && curItem.value) { e.preventDefault(); ctx.toggleBookmark(curItem.value.key); }
}

// ---------------------------------------------------------------- 交卷
function buildPayload() {
  const t: TimerState | null = s.timer || (listening.value ? null : { mode: "untimed", durationMin: 0, startedAt: openedAt, pausedMs: 0, pausedAt: null, pauseCount: 0, overtime: false });
  return {
    unitId: unitId.value, channel: ctx.channel,
    timer: t ? { mode: t.mode, startedAt: new Date(t.startedAt).toISOString(), startedAtAdjusted: false, ...(t.mode === "timed" ? { durationMinutes: t.durationMin } : {}) } : null,
    pauseCount: t?.pauseCount ?? 0, pausedSeconds: t ? Math.round(t.pausedMs / 1000) : 0,
    parts: parts.value.map((p) => ({
      id: p.id,
      groups: p.groups.map((g) => {
        const nums = qNums(g);
        const mkey = g.type === "multiple-choice" && nums.length > 1 ? `${nums[0]}-${nums[nums.length - 1]}` : null;
        const qs = g.questions?.length ? g.questions.map((q) => ({ id: q.id, qNumber: String(q.qNumber) })) : nums.map((n, i) => ({ id: g.questionIds?.[i] || "", qNumber: n }));
        return { id: g.id, type: g.type, questions: qs.map((q) => ({ ...q, userAnswer: String(ctx.answers[q.qNumber] ?? "").trim(), bookmarked: !!(ctx.bookmarks[q.qNumber] || (mkey && ctx.bookmarks[mkey])) })) };
      })
    })),
    annotationSnapshot: { annotations: s.annotations.map((a) => ({ type: a.type, id: a.id, partId: a.partId, noteContent: a.noteContent || "", rangeInfo: a.rangeInfo, ...(a.color ? { color: a.color } : {}), ...(a.ukKind ? { ukKind: a.ukKind } : {}) })) }
  };
}
function isAuthSubmitError(e: any): boolean {
  const code = String(e?.code || "");
  const msg = String(e?.message || "");
  return /^(401|TOKEN_EXPIRED|TOKEN_INVALID|LOGIN_REQUIRED|UNAUTHORIZED)$/i.test(code) || /登录已失效|请先登录|unauthorized|401/i.test(msg);
}
function askSubmit() {
  if (done || paused.value || s.submitting || s.staleBlocked || s.submittedCleanFail) return;
  if (!checkSessionAccess()) return;
  s.submitAsk = true;
}
async function submit() {
  if (done || s.submitting || paused.value || s.staleBlocked || s.submittedCleanFail) return;
  if (!checkSessionAccess()) return;
  const myEpoch = sessionEpoch;
  const myLoad = loadSeq;
  const myUnitId = unitId.value;
  const myCompId = compId.value;
  const myOwner = sessionOwner;

  s.submitting = true; s.submitAsk = false; s.timeUp = false; s.allPlayed = false;
  s.submitErr = ""; s.submitErrKind = "";
  saveNow({ flushWeb: true, flushDesktop: true });
  if (unmounted || myEpoch !== sessionEpoch || myLoad !== loadSeq || s.staleBlocked || draftSessionState.stale) {
    if (draftSessionState.stale) enterStaleBlocked();
    return;
  }
  const payload = buildPayload();
  try {
    const r = myCompId
      ? await api.post<{ resultId: string; status: string }>(`/practice/v1/mixed-practice/compositions/${myCompId}/attempts`, { ...payload, compositionId: myCompId }, 30000)
      : await api.post<{ resultId: string }>("/practice/v1/attempts", payload, 30000);
    if (unmounted || myEpoch !== sessionEpoch || myLoad !== loadSeq || s.staleBlocked || draftSessionState.stale) {
      if (draftSessionState.stale) enterStaleBlocked();
      return;
    }
    const postGuard = reconcileDraftOwner();
    if (postGuard.reason === "stale_tab" || draftSessionState.stale) {
      enterStaleBlocked();
      return;
    }
    if (myOwner?.startsWith("acct:") && postGuard.owner && postGuard.owner !== myOwner) {
      return;
    }
    if (!r?.resultId) throw new Error("没有拿到结果编号");
    done = true;
    clearSaveTimer();
    clearAuxTimers();
    const submittedVer = captureLocalDraftVersion("exam-draft", myUnitId);
    const draftCleared = postGuard.allowed ? clearDraft(myUnitId) : !readDraft(myUnitId);
    if (!draftCleared) {
      s.submitting = false;
      ctx.locked = true;
      player?.pause();
      s.submittedCleanFail = {
        resultId: r.resultId,
        unitId: myUnitId,
        compId: myCompId,
        albumId: albumId.value,
        from: back.value.from,
        owner: postGuard.owner,
        targetVersion: submittedVer,
        retryErr: ""
      };
      toast("交卷已成功，但本机草稿副本未能清除，可重试清理或直接查看本次结果", "error", { ms: 8000 });
      return;
    }
    player?.destroy();
    player = null;
    router.replace({ name: "review", params: { resultId: r.resultId }, query: { fresh: "1", albumId: albumId.value, ...(myCompId ? { composition: myCompId } : {}), from: back.value.from } });
  } catch (e: any) {
    if (String(e?.code || "") === "ACCOUNT_MISMATCH") {
      enterStaleBlocked();
      return;
    }
    if (unmounted || myEpoch !== sessionEpoch || myLoad !== loadSeq || s.staleBlocked || draftSessionState.stale) {
      if (draftSessionState.stale) enterStaleBlocked();
      return;
    }
    s.submitting = false;
    const authErr = isAuthSubmitError(e);
    s.submitErrKind = authErr ? "auth" : "other";
    s.submitErr = authErr
      ? "登录已失效，重新登录后可继续提交；答案仍保存在当前页面。"
      : `提交没有成功：${e?.message || e}。答案都还在，可以再试一次。`;
    toast(s.submitErr, "error", {
      ms: 8000,
      action: authErr
        ? { label: "重新登录", run: () => openAuth("login") }
        : { label: "重新提交", run: submit }
    });
  }
}
function leaveTarget() {
  return back.value.key === "library" && back.value.to === "/library" && albumId.value
    ? { name: "library", query: { albumId: albumId.value } }
    : back.value.to;
}
function leaveSafely() {
  loadSeq += 1;
  loadInflight = false;
  leaving = true;
  clearSaveTimer();
  clearAuxTimers();
  s.exitAsk = false;
  s.backAsk = false;
  player?.destroy();
  player = null;
  router.push(leaveTarget());
}
function askExit() {
  s.scaleMenu = false;
  s.moreMenu = false;
  if (s.submitting) {
    toast("正在提交答案，请稍候…", "info");
    return;
  }
  if (s.staleBlocked || draftSessionState.stale) {
    enterStaleBlocked();
    leaveSafely();
    return;
  }
  if (!s.exam || s.error || s.submittedCleanFail) {
    leaveSafely();
    return;
  }
  s.exitAsk = true;
}
function exit(discard: boolean, forceLeave = false) {
  if (s.submitting) return;
  if (s.staleBlocked || draftSessionState.stale) {
    enterStaleBlocked();
    leaveSafely();
    return;
  }
  clearSaveTimer();
  if (discard) {
    const curUnitId = activeUnitId();
    if (!checkSessionAccess()) return;
    const prevVer = captureLocalDraftVersion("exam-draft", curUnitId);
    const owner = currentDraftOwner();
    const cleared = clearDraft(curUnitId);
    if (!cleared) {
      s.exitAsk = false;
      s.backAsk = false;
      s.clearErr = {
        kind: "discard",
        unitId: curUnitId,
        owner,
        targetVersion: prevVer,
        message: "未能清除本机草稿，已留在当前页面并保留原有作答，请稍后重试。"
      };
      toast(s.clearErr.message, "error", { ms: 6000 });
      return;
    }
    s.clearErr = null;
    loadSeq += 1;
    loadInflight = false;
    done = true;
    leaving = true;
    s.exitAsk = false;
    s.backAsk = false;
    clearAuxTimers();
    player?.destroy();
    player = null;
    router.push(leaveTarget());
    return;
  }
  if (!forceLeave && hasWork() && s.exam && !s.error) {
    const res = saveNow({ flushWeb: true, flushDesktop: true });
    if (s.staleBlocked || draftSessionState.stale) {
      s.exitAsk = false;
      s.backAsk = false;
      return;
    }
    if (!res.ok) {
      s.exitAsk = false;
      s.backAsk = false;
      toast("本机保存失败，已留在当前页面，请重试保存或复制答案后再离开", "error", { ms: 6000 });
      return;
    }
  }
  loadSeq += 1;
  loadInflight = false;
  leaving = true;
  s.exitAsk = false;
  s.backAsk = false;
  clearAuxTimers();
  player?.destroy();
  player = null;
  router.push(leaveTarget());
}
const unanswered = computed(() => qTotal.value - answeredCount.value);
const subtitle = computed(() => (compId.value ? `组卷练习 · ${parts.value.length} 篇` : s.title ? `${s.title} · 单篇练习` : "单篇练习"));
const timerText = computed(() => {
  const t = s.timer; if (!t) return "";
  if (t.mode === "timed") { const r = remaining.value!; return r >= 0 ? clock(r) : `+${clock(-r)}`; }
  return clock(elapsed.value);
});
const overtime = computed(() => (remaining.value ?? 1) < 0);
const partDesc = computed(() => htmlText(part.value?.partDescription || part.value?.description || ""));
</script>

<template>
  <div class="exam" :class="[ctx.channel, { locked: ctx.locked }]">
    <!-- 顶栏 -->
    <header class="exam-bar drag" :class="{ 'has-untimed': !listening && s.timer?.mode === 'untimed' }" :inert="paused">
      <button class="exit-btn" :disabled="s.submitting" :title="`退出练习，${back.text}（可以保存后退出）`" @click="askExit"><Icon name="arrow-l" size="sm" />退出</button>
      <div class="who">
        <b>{{ listening ? "Listening" : "Reading" }}</b>
        <span class="ellipsis">{{ subtitle }}</span>
      </div>
      <div class="center">
        <template v-if="!listening && s.timer">
          <div class="timer" :class="{ flash: s.flash, over: overtime, untimed: s.timer.mode === 'untimed' }">
            <Icon name="clock" size="sm" />
            <b class="num">{{ timerText }}</b>
            <span class="tl-label">{{ s.timer.mode === "untimed" ? "不计时 · 已用" : overtime ? "超时" : "剩余" }}</span>
            <button class="pause" title="暂停" @click="pause"><Icon name="pause" size="xs" /></button>
          </div>
          <button v-if="canReopenSetup" class="btn ghost sm" @click="s.setup = true">计时器</button>
        </template>
        <template v-if="listening && pst">
          <div :key="playerReady" class="player" :class="{ auto: pst.auto }">
            <button class="pp" :aria-label="pst.playing ? '暂停' : '播放'" :disabled="pst.auto ? (pst.playing || pst.allDone) : pst.idx < 0" @click="playToggle"><Icon :name="pst.playing ? 'pause' : 'play'" size="sm" /></button>
            <span class="num pt">{{ clock(pst.time) }}</span>
            <div class="scrub no-drag" :class="{ off: pst.auto }" role="slider" aria-label="播放进度" :aria-valuemin="0" :aria-valuemax="Math.round(pst.duration)" :aria-valuenow="Math.round(pst.time)" :aria-valuetext="`${clock(pst.time)} / ${clock(pst.duration)}`" :aria-disabled="pst.auto || undefined" :tabindex="pst.auto ? -1 : 0" @pointerdown="scrub" @keydown="scrubKey"><i :style="{ width: (pst.duration ? (pst.time / pst.duration) * 100 : 0) + '%' }" /></div>
            <button v-if="pst.error" class="p-err" :title="`${pst.error}，点一下重试`" @click="player!.retry()"><Icon name="info" size="xs" />加载失败 · 重试</button>
            <span v-else class="num pt muted">{{ clock(pst.duration) }}</span>
            <select class="rate" :value="pst.rate" aria-label="倍速" @change="setRate(Number(($event.target as HTMLSelectElement).value))">
              <option v-for="r in rates" :key="r" :value="r">{{ r.toFixed(1) }}x</option>
            </select>
          </div>
        </template>
      </div>
      <div class="right">
        <template v-if="listening && s.timer">
          <span class="mode-label"><i class="dot" />{{ s.timer.mode === "auto_audio" ? "自动播放" : "手动播放" }}</span>
          <button v-if="s.timer.mode === 'auto_audio'" class="bar-btn" title="暂停（页面会锁定）" @click="pause"><Icon name="pause" size="sm" />暂停</button>
        </template>
        <div class="scale-wrap">
          <button class="bar-btn" :class="{ on: s.scaleMenu }" title="字号" @click="s.scaleMenu = !s.scaleMenu"><Icon name="aa" />字号</button>
          <Transition name="pop">
            <div v-if="s.scaleMenu" class="pop menu right-menu">
              <button v-for="t in TEXT_SCALES" :key="t.key" class="menu-item" :class="{ on: prefs.textScale === t.key }" @click="prefs.textScale = t.key; s.scaleMenu = false">{{ t.label }}<Icon name="check" size="sm" class="check" /></button>
            </div>
          </Transition>
        </div>
        <button class="bar-btn" :class="{ on: s.notesOpen }" @click="s.notesOpen = !s.notesOpen"><Icon name="note" />笔记<span v-if="noteCount" class="count num">{{ noteCount }}</span></button>
      </div>
    </header>

    <!-- Part 说明 -->
    <div v-if="part && !s.staleBlocked" class="part-band" :inert="paused">
      <b>{{ part.label || part.partNum || "Part 1" }}</b>
      <span class="grow ellipsis">{{ partDesc }}</span>
      <span class="ex-save-status" :class="`is-${draftStatus.kind}`" role="status" aria-live="polite">
        <Icon :name="draftStatus.icon" size="xs" />{{ draftStatus.text }}
      </span>
      <button v-if="showRetryWebSync" class="btn ghost sm ex-retry-sync" type="button" @click="retrySync">重试同步</button>
      <div v-if="parts.length > 1" class="seg sm">
        <button v-for="(p, i) in parts" :key="p.id" :class="{ on: i === s.partIdx }" @click="switchPart(i)">{{ p.label || p.partNum || `Part ${i + 1}` }}</button>
      </div>
    </div>

    <!-- 交卷成功但本机副本未清 / 草稿同步冲突 / 本地清除失败 / 保存失败 / 提交失败 / 登录失效常驻提示 -->
    <div v-if="!s.loading && !s.error && !s.staleBlocked && s.submittedCleanFail" class="ex-notice ex-notice-warn" role="alert">
      <Icon name="info" size="sm" />
      <div class="grow ex-notice-copy">
        <p><b>交卷已成功，但本机草稿副本未能清除。</b>你的作答已提交生成结果，请勿重复交卷；可重试清理旧副本或直接查看结果。</p>
        <p v-if="s.submittedCleanFail.retryErr" class="ex-notice-suberr">{{ s.submittedCleanFail.retryErr }}</p>
      </div>
      <div class="ex-notice-actions">
        <button class="btn sm primary" type="button" @click="retryPostSubmitClear">重试清理本机副本</button>
        <button class="btn sm" type="button" @click="openSubmittedReview">直接查看本次结果</button>
      </div>
    </div>
    <DraftConflictBanner
      v-if="!s.loading && !s.error && !s.staleBlocked && !s.submittedCleanFail && activeConflict"
      :conflict="activeConflict"
      :busy="s.conflictBusy"
      :action-error="s.conflictErr"
      variant="bar"
      upload-button-class="ex-retry-sync"
      :discard-open="s.conflictDiscardAsk"
      :discard-detail="conflictDiscardDetail"
      @upload="uploadConflictDraft"
      @open-discard="openConflictDiscard"
      @confirm-discard="confirmConflictDiscard"
      @cancel-discard="cancelConflictDiscard"
      @pull="pullConflictRemote"
      @dismiss="dismissConflict"
    />
    <div v-if="!s.loading && !s.error && !s.staleBlocked && !s.submittedCleanFail && s.clearErr" class="ex-notice ex-notice-err" role="alert">
      <Icon name="info" size="sm" />
      <span class="grow">{{ s.clearErr.message }}</span>
      <div class="ex-notice-actions">
        <button class="btn sm primary" type="button" @click="retryClearFailure">{{ s.clearErr.kind === "fresh" ? "重试清除并重新开始" : "重试清除" }}</button>
        <button class="btn sm" type="button" @click="dismissClearFailure">继续原草稿</button>
      </div>
    </div>
    <div v-if="!s.loading && !s.error && !s.staleBlocked && !s.submittedCleanFail && s.saveState === 'error'" class="ex-notice ex-notice-err" role="alert">
      <Icon name="info" size="sm" />
      <span class="grow">{{ s.saveErr }}</span>
      <button class="btn sm" type="button" @click="retrySave">重试保存</button>
      <button v-if="answeredCount > 0 || noteCount > 0" class="btn sm" type="button" @click="copyAnswers">复制答案</button>
    </div>
    <div v-else-if="!s.loading && !s.error && !s.staleBlocked && !s.submittedCleanFail && s.submitErr" class="ex-notice ex-notice-err" role="alert">
      <Icon name="info" size="sm" />
      <span class="grow">{{ s.submitErr }}</span>
      <button v-if="s.submitErrKind === 'auth'" class="btn sm primary" type="button" @click="openAuth('login')">重新登录</button>
      <button class="btn sm" type="button" :disabled="s.submitting || paused" @click="submit">重新提交</button>
      <button class="btn ghost sm" type="button" aria-label="关闭提示" @click="s.submitErr = ''"><Icon name="x" size="xs" /></button>
    </div>
    <div v-else-if="!s.loading && !s.error && !s.staleBlocked && !s.submittedCleanFail && authState.status === 'expired'" class="ex-notice ex-notice-warn" role="status">
      <Icon name="info" size="sm" />
      <span class="grow">登录已失效，当前作答仅保存在本机（未同步云端），重新登录后可恢复同步与提交。</span>
      <button class="btn sm primary" type="button" @click="openAuth('login')">重新登录</button>
    </div>

    <div v-if="s.staleBlocked" class="ex-stale" role="alert">
      <EmptyState icon="info" title="当前标签页账号状态已过期" :body="s.staleMessage">
        <div class="ex-stale-actions">
          <button class="btn" type="button" @click="leaveSafely">{{ back.text }}</button>
          <button class="btn primary" type="button" @click="reloadPage">刷新页面</button>
        </div>
      </EmptyState>
    </div>
    <div v-else-if="s.loading" class="exam-loading"><div class="skel" style="width: 40%; height: 28px" /><div class="skel" style="width: 80%; height: 14px" /><div class="skel" style="width: 76%; height: 14px" /><div class="skel" style="width: 70%; height: 14px" /></div>
    <EmptyState v-else-if="s.error" icon="info" title="这一篇暂时打不开" :body="IS_WEB ? `${s.error}。可以点击「重试」再试一次，或返回换一篇。` : `${s.error}。可以点击「重试」再试一次，或返回换一篇、检查题包是否完整。`">
      <button class="btn" type="button" @click="exit(false, true)">{{ back.text }}</button>
      <button class="btn primary" type="button" :disabled="s.loading" @click="retryLoadExam">重试</button>
    </EmptyState>

    <!-- 阅读：左原文 / 右题目 -->
    <div v-else-if="!listening && part" ref="bodyEl" :inert="paused" class="exam-body" @mouseup="onMouseUp" @touchend="onTouchEnd" @contextmenu="onContext" @click="onBodyClick">
      <div class="passage selectable" :style="leftStyle">
        <Passage :key="part.id" :part="part" :article="article" />
      </div>
      <div class="splitter" :class="{ off: splitDisabled }" title="拖动调整宽度，双击复位" @pointerdown="splitDown" @dblclick="s.split = 0.5" />
      <div class="questions selectable">
        <QuestionGroup v-for="g in part.groups" :key="g.id" :group="g" :part="part" />
      </div>
      <aside v-if="s.notesOpen" class="notes-drawer">
        <header><b class="serif">笔记</b><span class="muted num">{{ noteCount }}</span><span class="grow" /><button class="btn ghost sm icon" aria-label="关闭" @click="s.notesOpen = false"><Icon name="x" /></button></header>
        <div class="notes-list">
          <p v-if="!noteCount" class="notes-empty">选中原文或题目里的文字，点“笔记”就能记下想法。</p>
          <div v-for="a in s.annotations.filter((x) => x.type === 'note')" :id="`note-${a.id}`" :key="a.id" class="note-item" :class="{ focus: s.noteFocus === a.id }">
            <div class="row gap-2"><span class="tag note">{{ partLabel(a.partId) }}</span><span class="grow" /><button class="btn ghost sm" @click="removeAnno(a.id)"><Icon name="trash" size="sm" />删除</button></div>
            <p class="quote">{{ a.rangeInfo.text }}</p>
            <textarea v-model="a.noteContent" class="textarea" rows="3" placeholder="记录想法…" @focus="s.noteFocus = a.id" />
          </div>
        </div>
      </aside>
    </div>

    <!-- 听力：单栏 -->
    <div v-else-if="part" ref="bodyEl" :inert="paused" class="listen-body" @mouseup="onMouseUp" @touchend="onTouchEnd" @contextmenu="onContext" @click="onBodyClick">
      <div class="listen-col selectable">
        <QuestionGroup v-for="g in part.groups" :key="g.id" :group="g" :part="part" />
      </div>
      <aside v-if="s.notesOpen" class="notes-drawer">
        <header><b class="serif">笔记</b><span class="muted num">{{ noteCount }}</span><span class="grow" /><button class="btn ghost sm icon" aria-label="关闭" @click="s.notesOpen = false"><Icon name="x" /></button></header>
        <div class="notes-list">
          <p v-if="!noteCount" class="notes-empty">选中题目里的文字，点“笔记”就能记下想法。</p>
          <div v-for="a in s.annotations.filter((x) => x.type === 'note')" :id="`note-${a.id}`" :key="a.id" class="note-item" :class="{ focus: s.noteFocus === a.id }">
            <div class="row gap-2"><span class="tag note">{{ partLabel(a.partId) }}</span><span class="grow" /><button class="btn ghost sm" @click="removeAnno(a.id)"><Icon name="trash" size="sm" />删除</button></div>
            <p class="quote">{{ a.rangeInfo.text }}</p>
            <textarea v-model="a.noteContent" class="textarea" rows="3" placeholder="记录想法…" @focus="s.noteFocus = a.id" />
          </div>
        </div>
      </aside>
    </div>

    <!-- 底栏：题号条 -->
    <footer v-if="s.exam && !s.staleBlocked" class="exam-nav" :inert="paused">
      <div class="qnav">
        <template v-for="(list, pi) in items" :key="pi">
          <template v-if="pi === s.partIdx">
            <span class="pt">{{ parts[pi].label || parts[pi].partNum || `Part ${pi + 1}` }}</span>
            <button v-for="it in list" :key="it.key" class="qb num" :class="{ ans: answered(it), cur: curItem?.key === it.key, flg: ctx.bookmarks[it.key], wide: it.nums.length > 1 }" @click="goItem(it)">{{ it.label }}</button>
          </template>
          <button v-else class="part-pill" @click="goItem(list[0])"><b>{{ parts[pi].label || `Part ${pi + 1}` }}</b><span class="num">{{ partAnswered(list) }} / {{ partTotal(list) }}</span></button>
        </template>
        <span class="nav-sum muted">已答 {{ answeredCount }} / {{ qTotal }}<template v-if="flagCount"> · 标记复查 {{ flagCount }}</template></span>
      </div>
      <div class="right">
        <button class="btn ghost flag-cur" :class="{ on: curItem && ctx.bookmarks[curItem.key] }" :disabled="!curItem" @click="curItem && ctx.toggleBookmark(curItem.key)"><Icon name="flag" size="sm" />{{ curItem && ctx.bookmarks[curItem.key] ? "取消标记" : "标记复查" }}<span class="kbd">R</span></button>
        <button class="arrow" aria-label="上一题" @click="step(-1)"><Icon name="chev-l" /></button>
        <button class="arrow" aria-label="下一题" @click="step(1)"><Icon name="chev-r" /></button>
        <button class="btn primary lg finish" :disabled="s.submitting || Boolean(s.submittedCleanFail)" @click="askSubmit">{{ s.submittedCleanFail ? "已交卷" : s.submitting ? "提交中…" : "交卷" }}</button>
      </div>
    </footer>

    <!-- 选区菜单 / 点在标注上 -->
    <AnnoMenu v-if="s.sel" :sel="s.sel" :on="flags" :tools="true" :sent-avail="st.available" :sent-hint="st.checked && !st.available ? `句库暂不可用：${st.error || '学习接口没有响应'}` : ''"
      @hl="doHl" @ul="doLine('underline')" @wavy="doLine('wavy')" @note="doNote" @clear="doClear" @lookup="doLookup" @word="toggleUnknown" @sentence="toggleSentence" @close="s.sel = null" />
    <LookupPop v-if="s.lookup" :word="s.lookup.word" :x="s.lookup.x" :y="s.lookup.y" :source="{ title: s.title, unitId }" @close="s.lookup = null" />
    <MarkPop v-if="s.at && atMarks.length" :key="s.at.ids.join()" :x="s.at.x" :y="s.at.y" :top="s.at.top" :bottom="s.at.bottom" :marks="atMarks" :note-only="s.at.noteOnly" @remove="removeMark" @note="setNote" @close="closeAt" />

    <!-- 暂停锁屏 -->
    <Transition name="fade">
      <div v-if="paused" class="pause-lock" role="dialog" aria-modal="true" aria-label="已暂停" @click="resume">
        <div class="pause-card">
          <div class="pause-ic"><Icon name="pause" size="lg" /></div>
          <h3 class="serif">已暂停</h3>
          <p>{{ s.timer?.mode === "auto_audio" ? "录音已暂停，页面暂时锁定" : "计时已暂停，页面暂时锁定" }}</p>
          <button ref="pauseBtn" class="btn primary lg" @click.stop="resume"><Icon name="play" size="sm" />点击继续</button>
        </div>
      </div>
    </Transition>

    <TimerSetup v-if="s.setup && s.exam && !s.staleBlocked && !activeConflict && !s.clearErr && !s.submittedCleanFail" :channel="ctx.channel" :session="parts.length > 1 ? 'mixed' : 'single'" :default-minutes="defaultMinutes"
      :auto-available="autoAvailable" :auto-reason="autoReason" :back-label="back.text" :initial="s.timer ? { mode: s.timer.mode, minutes: s.timer.durationMin } : undefined"
      @start="startTimer" @back="exit(false, true)" @close="s.timer ? (s.setup = false) : exit(false, true)" />

    <Modal v-if="s.timeUp && !s.staleBlocked" title="时间到" :width="420" :closable="false">
      <p class="confirm-body">本次计时已经结束。你可以现在提交当前答案，或继续超时答题（超出的时间会单独显示）。</p>
      <template #footer>
        <button class="btn" @click="s.timeUp = false; s.timer && (s.timer.overtime = true)">继续超时答题</button>
        <button class="btn primary" @click="submit">提交</button>
      </template>
    </Modal>
    <Modal v-if="s.allPlayed && !s.staleBlocked" title="录音已全部播完" :width="420" @close="s.allPlayed = false">
      <p class="confirm-body">录音已按顺序播放完毕。你可以现在提交本次作答，或继续检查后再提交。</p>
      <template #footer>
        <button class="btn" @click="s.allPlayed = false">继续答题</button>
        <button class="btn primary" @click="submit">立即提交</button>
      </template>
    </Modal>
    <Modal v-if="s.submitAsk && !s.staleBlocked" :title="parts.length > 1 ? '提交整套？' : '提交本篇？'" :width="440" @close="s.submitAsk = false">
      <p class="confirm-body"><template v-if="parts.length > 1">将一次提交全部 {{ parts.length }} 个 Part（共 {{ qTotal }} 题），提交后进入整套解析。</template><template v-else>提交后将进入结果页。</template><template v-if="unanswered">还有 <b>{{ unanswered }}</b> 题没有作答。</template><template v-if="flagCount">另有 {{ flagCount }} 题标记了复查。</template></p>
      <template #footer>
        <button class="btn" @click="s.submitAsk = false">取消</button>
        <button class="btn primary" @click="submit">提交</button>
      </template>
    </Modal>
    <Modal v-if="s.backAsk && !s.staleBlocked" title="退出练习？" :width="420" @close="s.backAsk = false">
      <p v-if="s.saveState === 'error'" class="confirm-body">作答进度未能存到本机，现在离开可能会丢失尚未保存的答案和批注。建议先重试保存或复制当前答案。</p>
      <p v-else class="confirm-body">作答进度会保存在本机，{{ compId ? "之后在「阅读 · 听力」的「没做完的整套」里接着做" : "下次打开这一篇可以接着做" }}。</p>
      <template #footer>
        <template v-if="s.saveState === 'error'">
          <button class="btn danger" @click="exit(false, true)">仍要离开</button>
          <span class="grow" />
          <button class="btn" @click="s.backAsk = false">留在页面</button>
          <button class="btn primary" @click="retrySave">重试保存</button>
        </template>
        <template v-else>
          <span class="grow" />
          <button class="btn" @click="s.backAsk = false">继续练习</button>
          <button class="btn primary" @click="exit(false)">退出</button>
        </template>
      </template>
    </Modal>
    <Modal v-if="s.exitAsk && !s.staleBlocked" title="退出练习？" :width="440" @close="s.exitAsk = false">
      <p v-if="s.saveState === 'error'" class="confirm-body">作答进度未能存到本机，现在离开可能会丢失尚未保存的答案和批注。建议先重试保存或复制当前答案。</p>
      <p v-else class="confirm-body"><template v-if="compId">作答进度会保存在本机，之后在「阅读 · 听力」左下角的「没做完的整套」里接着做</template><template v-else>作答进度会保存在本机，下次打开这一篇可以接着做</template>；也可以放弃这次作答。退出后{{ back.text }}。</p>
      <template #footer>
        <template v-if="s.saveState === 'error'">
          <button class="btn danger" @click="exit(false, true)">仍要离开</button>
          <span class="grow" />
          <button class="btn" @click="s.exitAsk = false">留在页面</button>
          <button v-if="answeredCount > 0 || noteCount > 0" class="btn" @click="copyAnswers">复制答案</button>
          <button class="btn primary" @click="retrySave">重试保存</button>
        </template>
        <template v-else>
          <button class="btn danger" @click="exit(true)">放弃本次作答</button>
          <span class="grow" />
          <button class="btn" @click="s.exitAsk = false">取消</button>
          <button class="btn primary" @click="exit(false)">保存并{{ back.text }}</button>
        </template>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.ex-save-status { display: inline-flex; align-items: center; gap: 4px; flex: none; font-size: var(--fs-12); color: var(--c-text-3); white-space: nowrap; }
.ex-save-status.is-ok { color: var(--c-correct-text); }
.ex-save-status.is-warn { color: var(--c-warn-text); }
.ex-save-status.is-err { color: var(--c-wrong-text); font-weight: 500; }
.ex-notice { flex: none; display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 8px 20px; border-bottom: 1px solid var(--c-exam-split); font-size: var(--fs-12); line-height: 1.45; }
.ex-notice .ic { flex: none; }
.ex-notice-copy { min-width: 0; }
.ex-notice-copy p { margin: 0; overflow-wrap: anywhere; }
.ex-notice-suberr { margin-top: 4px; color: var(--c-wrong-text); font-weight: 500; }
.ex-notice-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; flex: none; }
.ex-notice-err { background: var(--c-wrong-soft); color: var(--c-wrong-text); }
.ex-notice-warn { background: var(--c-warn-soft); color: var(--c-warn-text); }
.ex-stale { flex: 1; display: grid; place-items: center; padding: 24px; }
.ex-stale-actions { display: flex; flex-wrap: wrap; gap: 10px; justify-content: center; }
@media (max-width: 720px) {
  .ex-notice { padding: 8px 12px; gap: 6px; }
  .ex-notice-actions { width: 100%; }
}
</style>
