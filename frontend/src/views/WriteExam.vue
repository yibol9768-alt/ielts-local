<script setup lang="ts">
// 写作做题：左题目与题图，右作文；计时（T1 20 / T2 40，可调，到时进入超时计数）、字数、草稿防丢与状态反馈、上传手写稿识别
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import Modal from "@/components/ui/Modal.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import DraftConflictBanner from "@/components/DraftConflictBanner.vue";
import ZoomImage from "@/exam/ZoomImage.vue";
import { api } from "@/lib/api";
import { clock } from "@/lib/format";
import { ai, aiErrorText, aiState, isCapMissing, needsLogin, openAccessCode, refreshAi } from "@/lib/ai";
import { authState, openAuth } from "@/lib/auth";
import * as deskSync from "@/lib/cloudSync";
import { cloudSync } from "@/lib/cloudSync";
import { toast } from "@/lib/overlay";
import { addHistory, countWords, getUnit, hasRef, images, isWritingOwnershipError, promptText, taskOf, writingErrorInfo, type WUnit } from "@/lib/writing";
import { prefs } from "@/lib/prefs";
import {
  captureLocalDraftVersion, clearDraftIfVersionMatches, clearWriteDraft, currentDraftOwner,
  discardConflictedLocalDraft, dismissStaleClearDraftConflict, draftReceiptState, draftSessionState,
  getCurrentDraftConflict, hasDraftSyncedReceipt, hydrateCurrentDraftConflicts,
  pullConflictedRemoteDraft, pullWriteDraft, readWriteDraft, reconcileDraftOwner,
  uploadConflictedLocalDraft, writeKey, writeWriteDraft,
  type DraftWriteResult, type WriteDraft
} from "@/lib/drafts";
import { onMobileBack } from "@/lib/mobileBack";
import * as webRecords from "@/web/records";
import { syncState as webDraftSync } from "@/web/records";
import { IS_WEB } from "@/web/session";
import WritingReference from "@/components/WritingReference.vue";
import { focusIn } from "@/lib/scroll";
import { backTarget, rememberOrigin } from "@/exam/back";

defineOptions({ beforeRouteEnter: rememberOrigin });

const route = useRoute();
const router = useRouter();
const unitId = computed(() => String(route.params.unitId || ""));
// 退出回到哪里：今天 / 计划 / 写作（按来源，见 exam/back.ts）
const back = computed(() => backTarget(route, "writing"));

const s = reactive({
  loading: true,
  error: "",
  u: null as WUnit | null,
  text: "",
  started: 0,
  pausedMs: 0,
  pausedAt: null as number | null,
  pauseCount: 0,
  minutes: 40,
  setup: true,
  now: Date.now(),
  submitAsk: false,
  exitAsk: false,
  submitting: false,
  ocr: { open: false, busy: false, text: "", err: "" },
  split: 0.46,
  left: "prompt" as "prompt" | "ref",
  saveState: "idle" as "idle" | "dirty" | "saved" | "error",
  saveErr: "",
  savedAt: 0,
  restoredWords: 0,
  dirtySinceLoad: false,
  submitErr: "",
  submitErrKind: "" as "" | "auth" | "network" | "other",
  draftNotice: "",
  freshConflict: null as null | { words: number; draft: WriteDraft },
  freshClearErr: "",
  conflictBusy: false,
  conflictErr: "",
  conflictDiscardAsk: false,
  clearErr: null as null | { kind: "fresh" | "discard"; unitId: string; owner: string | null; targetVersion: string | null; message: string },
  submittedCleanFail: null as null | { attemptId: string; unitId: string; from: string; owner: string | null; targetVersion: string | null; retryErr: string }
});

const part = computed(() => s.u?.parts?.[0]);
const showRef = computed(() => hasRef(part.value) && !prefs.hideWritingRef);
const task = computed(() => taskOf(part.value));
const words = computed(() => countWords(s.text));
const minWords = computed(() => (task.value === "task1" ? 150 : 250));
const hasWork = () => Boolean(s.started || s.text.trim());
const effectivePausedMs = (now = Date.now()) => s.pausedMs + (s.pausedAt !== null ? Math.max(0, now - s.pausedAt) : 0);

const STALE_TAB_MSG = "当前账号已在其他标签页退出或切换，已停止自动保存以防串号。请先复制全文备份，再刷新页面。";

let activeUnitId = "";
let loadSeq = 0;
let sessionEpoch = 0;
let submitSeq = 0;
let saveT = 0;
let focusT = 0;
let done = false;
let unmounted = false;
let suppressWatch = false;
let staleBlocked = false;
let identityUnconfirmedOnLoad = false;
let sessionOwner: string | null = null;
let lastSwitchSeq = cloudSync.accountSwitchSeq;
let lastSavedSig = "";
let offBeforeHide: (() => void) | null = null;
let pendingConflictDiscard: null | { unitId: string; owner: string | null; version: string | null; remoteRevision: number } = null;

function draftContentSig(): string {
  return JSON.stringify([activeUnitId, s.text, s.started, s.minutes, s.pausedMs, s.pausedAt, s.pauseCount]);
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
    if (fn) void Promise.resolve(keepalive ? fn({ keepalive: true }) : fn()).catch(() => null);
  } catch { /* 忽略 */ }
}

function flushDesktopDrafts(keepalive = false) {
  if (IS_WEB || !cloudSync.supported || authState.status === "expired" || staleBlocked || draftSessionState.stale || done) return;
  try {
    const flushFn = optDeskSyncFn<(opts?: { keepalive?: boolean }) => void>("flushPendingDesktopDrafts");
    if (flushFn) flushFn(keepalive ? { keepalive: true } : undefined);
    const stageFn = optDeskSyncFn<(kind: "exam-draft" | "writing-draft", id: string, savedAt: number, owner: string | null) => string>("getDesktopDraftStage");
    if (stageFn && activeUnitId && s.saveState === "saved" && s.savedAt > 0) {
      const owner = currentDraftOwner();
      if (stageFn("writing-draft", activeUnitId, s.savedAt, owner) === "desktop_failed") {
        const read = readWriteDraft(activeUnitId);
        if (read.draft && read.draft.savedAt === s.savedAt) {
          if (keepalive) (deskSync.pushDesktopDraft as any)("writing-draft", activeUnitId, read.draft, 0, { keepalive: true });
          else deskSync.pushDesktopDraft("writing-draft", activeUnitId, read.draft, 0);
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
  if (focusT) {
    clearTimeout(focusT);
    focusT = 0;
  }
}

function isOwnerSwitched(nextOwner: string | null): boolean {
  if (!sessionOwner?.startsWith("acct:")) return false;
  if (!nextOwner || nextOwner === "acct:unknown" || nextOwner === "expired") return false;
  return nextOwner !== sessionOwner;
}

function enterStaleTab() {
  clearSaveTimer();
  clearAuxTimers();
  if (s.u) s.loading = false;
  s.submitAsk = false;
  s.submitting = false;
  s.submitErr = "";
  s.submitErrKind = "";
  s.ocr.open = false;
  s.saveState = "error";
  s.saveErr = STALE_TAB_MSG;
  s.conflictBusy = false;
  s.conflictErr = "";
  s.conflictDiscardAsk = false;
  pendingConflictDiscard = null;
  s.freshClearErr = "";
  s.clearErr = null;
  s.submittedCleanFail = null;
  if (!staleBlocked) {
    staleBlocked = true;
    sessionEpoch += 1;
  }
}

function checkSessionAccess(): boolean {
  if (unmounted) return false;
  if (staleBlocked || draftSessionState.stale) {
    enterStaleTab();
    return false;
  }
  const nextOwner = currentDraftOwner();
  if (cloudSync.accountSwitchSeq !== lastSwitchSeq || isOwnerSwitched(nextOwner)) {
    handleAccountChange();
    return false;
  }
  const rec = reconcileDraftOwner();
  if (rec.reason === "stale_tab" || draftSessionState.stale) {
    enterStaleTab();
    return false;
  }
  if (rec.switched) {
    handleAccountChange();
    return false;
  }
  return true;
}

function defaultMinutes() {
  return task.value === "task1" ? 20 : 40;
}

function applyDraft(d: WriteDraft, opts: { notify?: boolean } = {}) {
  suppressWatch = true;
  const fallbackMin = defaultMinutes();
  s.text = d.text || "";
  s.minutes = d.minutes ? Math.min(60, Math.max(1, d.minutes)) : fallbackMin;
  s.pausedMs = Math.max(0, d.pausedMs || 0);
  s.pausedAt = null;
  s.pauseCount = Math.max(0, d.pauseCount || 0);
  const started = Boolean(d.started || d.text.trim());
  if (started) {
    s.started = d.started || d.savedAt || Date.now();
    if (d.savedAt > 0) s.pausedMs += Math.max(0, Date.now() - d.savedAt);
    s.setup = false;
    s.saveState = "saved";
    s.saveErr = "";
    s.savedAt = d.savedAt || Date.now();
    const w = countWords(s.text);
    s.restoredWords = w;
    s.dirtySinceLoad = false;
    lastSavedSig = draftContentSig();
    if (opts.notify) {
      toast(w > 0 ? `已恢复上次草稿（${w} 词）` : "已恢复上次写作计时", "ok");
    }
  } else {
    s.started = 0;
    s.setup = true;
    s.saveState = "idle";
    s.restoredWords = 0;
    s.dirtySinceLoad = false;
  }
  const myLoad = loadSeq;
  const myEpoch = sessionEpoch;
  void nextTick(() => {
    if (myLoad === loadSeq && myEpoch === sessionEpoch && !unmounted && !staleBlocked && !draftSessionState.stale) {
      suppressWatch = false;
    }
  });
}

function save(opts: { immediateSync?: boolean; flushWeb?: boolean; flushDesktop?: boolean; keepalive?: boolean; skipIfUnchanged?: boolean } = {}): DraftWriteResult {
  if (unmounted || !s.u || !activeUnitId || s.loading || done || s.freshConflict || !hasWork()) {
    return { ok: true };
  }
  const hadTimer = Boolean(saveT);
  clearSaveTimer();
  if (staleBlocked || draftSessionState.stale) {
    enterStaleTab();
    return { ok: false, reason: "mismatch", error: s.saveErr };
  }
  const nextOwner = currentDraftOwner();
  if (cloudSync.accountSwitchSeq !== lastSwitchSeq || isOwnerSwitched(nextOwner)) {
    handleAccountChange();
    return { ok: false, reason: "mismatch", error: "账号已切换，已停止写入旧草稿。" };
  }
  const sig = draftContentSig();
  if (opts.skipIfUnchanged && !hadTimer && s.saveState === "saved" && lastSavedSig && sig === lastSavedSig) {
    if (opts.flushWeb) flushWebDrafts(Boolean(opts.keepalive));
    if (opts.flushDesktop) flushDesktopDrafts(Boolean(opts.keepalive));
    return { ok: true };
  }
  const now = Date.now();
  const res = writeWriteDraft(
    activeUnitId,
    {
      text: s.text,
      started: s.started || now,
      pausedMs: effectivePausedMs(now),
      minutes: s.minutes,
      pauseCount: s.pauseCount,
      savedAt: now
    },
    opts.flushDesktop
      ? { immediateSync: opts.immediateSync, desktopImmediate: true, desktopKeepalive: Boolean(opts.keepalive) }
      : { immediateSync: opts.immediateSync }
  );
  if (draftSessionState.stale) {
    enterStaleTab();
    return { ok: false, reason: "mismatch", error: s.saveErr };
  }
  if (res.ok) {
    const persistedSavedAt = res.savedAt || readWriteDraft(activeUnitId).draft?.savedAt || now;
    s.saveState = "saved";
    s.saveErr = "";
    s.savedAt = persistedSavedAt;
    lastSavedSig = sig;
    if (opts.flushWeb) flushWebDrafts(Boolean(opts.keepalive));
    if (opts.flushDesktop) flushDesktopDrafts(Boolean(opts.keepalive));
  } else {
    s.saveState = "error";
    s.saveErr = res.error || "本机保存失败，请先复制全文备份。";
  }
  return res;
}

function retryWebSync() {
  if (!IS_WEB || unmounted || done || staleBlocked || draftSessionState.stale) return;
  if (authState.status !== "signedIn" && authState.status !== "offline") return;
  const rec = reconcileDraftOwner();
  if (rec.reason === "stale_tab" || draftSessionState.stale) { enterStaleTab(); return; }
  if (!rec.allowed || !rec.owner?.startsWith("acct:")) return;
  if (!activeUnitId) return;
  const read = readWriteDraft(activeUnitId);
  if (!read.draft) {
    if (hasWork()) save({ flushWeb: true });
    return;
  }
  const syncFn = optWebRecordFn<(kind: any, id: string, localKey: string, data: any, delay?: number, expectedOwner?: string | null) => void>("syncRecord");
  if (syncFn) syncFn("writing-draft", activeUnitId, writeKey(activeUnitId), read.draft, 0, rec.owner);
  flushWebDrafts(false);
}

function retryDesktopSync() {
  if (IS_WEB || unmounted || done || staleBlocked || draftSessionState.stale) return;
  if (authState.status !== "signedIn" || !cloudSync.supported || !activeUnitId) return;
  const rec = reconcileDraftOwner();
  if (rec.reason === "stale_tab" || draftSessionState.stale) { enterStaleTab(); return; }
  if (!rec.allowed || !rec.owner?.startsWith("acct:")) return;
  const read = readWriteDraft(activeUnitId);
  if (!read.draft) {
    if (hasWork()) save({ flushDesktop: true });
    return;
  }
  deskSync.pushDesktopDraft("writing-draft", activeUnitId, read.draft, 0);
  const syncNowFn = optDeskSyncFn<() => Promise<boolean>>("syncNow");
  if (syncNowFn) void syncNowFn().catch(() => false);
}

function retrySync() {
  if (IS_WEB) retryWebSync();
  else retryDesktopSync();
}

function onOnline() {
  if (!IS_WEB || unmounted || done || s.loading || staleBlocked || draftSessionState.stale) return;
  if ((authState.status !== "signedIn" && authState.status !== "offline") || s.saveState !== "saved" || !activeUnitId) return;
  // 存在未决同步冲突时绝不借网络恢复隐式代选上传
  if (activeConflict.value) return;
  const owner = currentDraftOwner();
  if (isCurrentWebRecordFailed() || !hasDraftSyncedReceipt("writing-draft", activeUnitId, s.savedAt, owner)) {
    retryWebSync();
  }
}

async function uploadConflictDraft() {
  if (!IS_WEB || s.conflictBusy || unmounted || done || staleBlocked || draftSessionState.stale) return;
  if (!checkSessionAccess()) return;
  if (!activeUnitId || !activeConflict.value) return;
  if (saveT) {
    const localSave = save({ immediateSync: false, flushWeb: false, flushDesktop: false });
    if (!localSave.ok) {
      s.conflictErr = localSave.error || "最新编辑未能保存到本机，暂未上传。";
      toast(s.conflictErr, "error");
      return;
    }
  }
  const myEpoch = sessionEpoch;
  const myLoad = loadSeq;
  const curUnitId = activeUnitId;
  const owner = currentDraftOwner();
  s.conflictBusy = true;
  s.conflictErr = "";
  try {
    const res = await uploadConflictedLocalDraft("writing-draft", curUnitId, { expectedOwner: owner });
    if (unmounted || myEpoch !== sessionEpoch || myLoad !== loadSeq || activeUnitId !== curUnitId || staleBlocked || draftSessionState.stale || currentDraftOwner() !== owner) {
      return;
    }
    if (!res.ok) {
      s.conflictErr = res.error || "上传本机草稿失败，作文仍保留在本机，请稍后重试。";
      toast(s.conflictErr, "error", { ms: 6000 });
      return;
    }
    s.conflictErr = "";
    if (res.reason === "adopted_remote") {
      const latest = readWriteDraft(curUnitId);
      if (latest.draft) applyDraft(latest.draft, { notify: false });
      toast("云端已有更新版本，已同步最新版本", "ok");
    } else {
      const persisted = readWriteDraft(curUnitId).draft;
      if (persisted?.savedAt) s.savedAt = persisted.savedAt;
      toast("本机草稿已上传并同步", "ok");
    }
  } finally {
    if (!unmounted && myEpoch === sessionEpoch && myLoad === loadSeq) {
      s.conflictBusy = false;
    }
  }
}

function openConflictDiscard() {
  if (!IS_WEB || s.conflictBusy || unmounted || done || staleBlocked || draftSessionState.stale) return;
  if (!checkSessionAccess()) return;
  const conflict = activeConflict.value;
  if (!conflict || !activeUnitId || conflict.reason !== "remote-clear-vs-unsynced-local") return;
  if (saveT) {
    const localSave = save({ immediateSync: false, flushWeb: false, flushDesktop: false });
    if (!localSave.ok) {
      s.conflictErr = localSave.error || "当前有尚未落盘的编辑，暂无法放弃本机草稿。";
      return;
    }
  }
  pendingConflictDiscard = {
    unitId: activeUnitId,
    owner: currentDraftOwner(),
    version: captureLocalDraftVersion("writing-draft", activeUnitId),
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
  if (!snap || !IS_WEB || unmounted || done || staleBlocked || draftSessionState.stale) return;
  if (!checkSessionAccess()) return;
  if (activeUnitId !== snap.unitId || currentDraftOwner() !== snap.owner) {
    s.conflictErr = "当前题目或账号状态已变化，已取消放弃操作。";
    return;
  }
  const res = discardConflictedLocalDraft("writing-draft", snap.unitId, {
    expectedOwner: snap.owner,
    expectedVersion: snap.version,
    expectedRemoteRevision: snap.remoteRevision
  });
  if (!res.ok) {
    s.conflictErr = res.error || "本机草稿未能放弃，作文仍保留在本机，请稍后重试。";
    toast(s.conflictErr, "error", { ms: 6000 });
    return;
  }
  s.conflictErr = "";
  suppressWatch = true;
  clearSaveTimer();
  clearAuxTimers();
  s.text = "";
  s.started = 0;
  s.pausedMs = 0;
  s.pausedAt = null;
  s.pauseCount = 0;
  s.minutes = defaultMinutes();
  s.setup = true;
  s.saveState = "idle";
  s.saveErr = "";
  s.savedAt = 0;
  s.restoredWords = 0;
  s.dirtySinceLoad = false;
  lastSavedSig = "";
  const myLoad = loadSeq;
  const myEpoch = sessionEpoch;
  void nextTick(() => {
    if (myLoad === loadSeq && myEpoch === sessionEpoch && !unmounted && !staleBlocked && !draftSessionState.stale) {
      suppressWatch = false;
    }
  });
  toast("已放弃本机草稿", "ok");
}

async function pullConflictRemote() {
  if (!IS_WEB || s.conflictBusy || unmounted || done || staleBlocked || draftSessionState.stale) return;
  if (!checkSessionAccess()) return;
  if (!activeUnitId || !activeConflict.value) return;
  const myEpoch = sessionEpoch;
  const myLoad = loadSeq;
  const curUnitId = activeUnitId;
  const owner = currentDraftOwner();
  s.conflictBusy = true;
  s.conflictErr = "";
  try {
    const res = await pullConflictedRemoteDraft("writing-draft", curUnitId, { expectedOwner: owner });
    if (unmounted || myEpoch !== sessionEpoch || myLoad !== loadSeq || activeUnitId !== curUnitId || staleBlocked || draftSessionState.stale || currentDraftOwner() !== owner) {
      return;
    }
    if (!res.ok) {
      s.conflictErr = res.error || "拉取云端草稿失败，请检查网络后重试。";
      toast(s.conflictErr, "error", { ms: 6000 });
      return;
    }
    s.conflictErr = "";
    if (res.reason === "remote_empty") {
      if (!s.started) s.setup = true;
      toast("云端草稿已被其他设备清空或交卷", "info");
      return;
    }
    const read = readWriteDraft(curUnitId);
    if (read.draft) {
      applyDraft(read.draft, { notify: false });
      toast("已拉取云端最新草稿", "ok");
    }
  } finally {
    if (!unmounted && myEpoch === sessionEpoch && myLoad === loadSeq) {
      s.conflictBusy = false;
    }
  }
}

function dismissConflict() {
  if (!IS_WEB || s.conflictBusy || unmounted || done || staleBlocked || draftSessionState.stale || !activeUnitId) return;
  if (dismissStaleClearDraftConflict("writing-draft", activeUnitId, { expectedOwner: currentDraftOwner() })) {
    s.conflictErr = "";
    if (!s.started) s.setup = true;
  }
}

function retryClearFailure() {
  const err = s.clearErr;
  if (!err || unmounted || staleBlocked || draftSessionState.stale) return;
  if (!checkSessionAccess()) return;
  const res = clearDraftIfVersionMatches("writing-draft", err.unitId, {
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
    s.text = "";
    s.started = 0;
    s.pausedMs = 0;
    s.pausedAt = null;
    s.pauseCount = 0;
    s.minutes = defaultMinutes();
    s.setup = true;
    s.saveState = "idle";
    s.saveErr = "";
    s.savedAt = 0;
    s.restoredWords = 0;
    s.dirtySinceLoad = false;
    lastSavedSig = "";
    s.draftNotice = "已清空旧草稿，可以重新开始。";
    const myLoad = loadSeq;
    const myEpoch = sessionEpoch;
    void nextTick(() => {
      if (myLoad === loadSeq && myEpoch === sessionEpoch && !unmounted && !staleBlocked && !draftSessionState.stale) {
        suppressWatch = false;
      }
    });
    return;
  }
  done = true;
  router.push(back.value.to);
}

function dismissClearFailure() {
  s.clearErr = null;
}

function openSubmittedReview() {
  const info = s.submittedCleanFail;
  if (!info) return;
  s.submittedCleanFail = null;
  router.replace({ path: `/write/review/${info.attemptId}`, query: { from: info.from } });
}

function retryPostSubmitClear() {
  const info = s.submittedCleanFail;
  if (!info || unmounted || staleBlocked || draftSessionState.stale) return;
  const res = clearDraftIfVersionMatches("writing-draft", info.unitId, {
    expectedOwner: info.owner,
    expectedVersion: info.targetVersion
  });
  if (!res.ok) {
    info.retryErr = res.error || "清理仍未成功，交卷结果不受影响，可稍后重试或直接前往复盘。";
    toast(info.retryErr, "error", { ms: 6000 });
    return;
  }
  toast("本机草稿副本已清理", "ok");
  openSubmittedReview();
}

function retrySave() {
  if (staleBlocked || draftSessionState.stale) {
    enterStaleTab();
    toast(s.saveErr, "error");
    return;
  }
  const res = save({ immediateSync: true });
  if (res.ok) toast("草稿已保存到本机", "ok");
  else toast(res.error || "仍无法保存到本机，请先复制全文", "error");
}

async function copyEssay() {
  const content = s.text;
  if (!content) return;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(content);
      toast("已复制全文，可先粘贴备份", "ok");
      return;
    }
  } catch { /* 走回退复制 */ }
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
    if (ok) { toast("已复制全文，可先粘贴备份", "ok"); return; }
  } catch { /* 忽略 */ }
  toast("复制没有成功，请手动全选作文复制", "error");
}

function resetViewState() {
  suppressWatch = true;
  clearSaveTimer();
  clearAuxTimers();
  done = false;
  staleBlocked = false;
  identityUnconfirmedOnLoad = false;
  s.loading = true;
  s.error = "";
  s.u = null;
  s.text = "";
  s.started = 0;
  s.pausedMs = 0;
  s.pausedAt = null;
  s.pauseCount = 0;
  s.minutes = 40;
  s.setup = true;
  s.now = Date.now();
  s.submitAsk = false;
  s.exitAsk = false;
  s.submitting = false;
  s.ocr = { open: false, busy: false, text: "", err: "" };
  s.left = "prompt";
  s.saveState = "idle";
  s.saveErr = "";
  s.savedAt = 0;
  s.restoredWords = 0;
  s.dirtySinceLoad = false;
  s.submitErr = "";
  s.submitErrKind = "";
  s.draftNotice = "";
  s.freshConflict = null;
  s.freshClearErr = "";
  s.conflictBusy = false;
  s.conflictErr = "";
  s.conflictDiscardAsk = false;
  pendingConflictDiscard = null;
  s.clearErr = null;
  s.submittedCleanFail = null;
  lastSavedSig = "";
}

async function loadUnit(id: string, fresh: boolean, opts: { skipFlushPrev?: boolean } = {}) {
  if (!opts.skipFlushPrev && activeUnitId && activeUnitId !== id && !done && !staleBlocked && !draftSessionState.stale && s.u && !s.loading && hasWork()) {
    save({ immediateSync: true, skipIfUnchanged: true });
  }
  const my = ++loadSeq;
  const myEpoch = sessionEpoch;
  activeUnitId = id;
  resetViewState();

  const initialOwner = currentDraftOwner();
  if (initialOwner && initialOwner !== "acct:unknown" && initialOwner !== "expired") {
    sessionOwner = initialOwner;
  }
  lastSwitchSeq = cloudSync.accountSwitchSeq;
  refreshAi();

  try {
    const unit = await getUnit(id);
    if (my !== loadSeq || myEpoch !== sessionEpoch || unmounted) return;
    if (draftSessionState.stale) { enterStaleTab(); return; }
    if (!unit?.parts?.length) throw new Error("题目数据还没有准备好");
    s.u = unit;
    s.minutes = defaultMinutes();

    let rec = reconcileDraftOwner();
    if (rec.reason === "stale_tab" || draftSessionState.stale) { enterStaleTab(); return; }
    if (rec.switched) { handleAccountChange(); return; }
    identityUnconfirmedOnLoad = rec.reason === "unconfirmed_identity";

    let pull = { ok: true, blocked: !rec.allowed };
    if (rec.reason === "purge_failed" || rec.reason === "storage_error") {
      s.saveState = "error";
      s.saveErr = rec.reason === "purge_failed"
        ? "账号已切换，但本机旧草稿未能完整清理，已阻止读取和保存本机草稿。"
        : "本机存储暂不可用，无法读取或保存本机草稿。";
    } else if (rec.allowed) {
      hydrateCurrentDraftConflicts();
      const existingConflict = IS_WEB ? getCurrentDraftConflict("writing-draft", id) : null;
      if (existingConflict?.reason !== "stale-clear-remote-updated") {
        pull = await pullWriteDraft(id);
        if (my !== loadSeq || myEpoch !== sessionEpoch || unmounted) return;
        rec = reconcileDraftOwner();
        if (rec.reason === "stale_tab" || draftSessionState.stale) { enterStaleTab(); return; }
        if (rec.switched) { handleAccountChange(); return; }
      }
    } else if (identityUnconfirmedOnLoad) {
      pull = await pullWriteDraft(id);
      if (my !== loadSeq || myEpoch !== sessionEpoch || unmounted) return;
      rec = reconcileDraftOwner();
      if (rec.reason === "stale_tab" || draftSessionState.stale) { enterStaleTab(); return; }
      if (rec.switched) { handleAccountChange(); return; }
      if (rec.allowed) {
        identityUnconfirmedOnLoad = false;
        pull = await pullWriteDraft(id);
        if (my !== loadSeq || myEpoch !== sessionEpoch || unmounted) return;
        rec = reconcileDraftOwner();
        if (rec.reason === "stale_tab" || draftSessionState.stale) { enterStaleTab(); return; }
        if (rec.switched) { handleAccountChange(); return; }
      }
    }

    if (s.saveState !== "error") {
      const read = readWriteDraft(id);
      if (read.blocked) {
        // 身份未确认或旧标签页失效：不读取也不清空本机草稿
      } else if (read.corrupted) {
        s.draftNotice = "本机旧草稿已损坏，已为你开启空白编辑。";
      } else if (fresh) {
        const existingWords = read.draft ? countWords(read.draft.text) : 0;
        if (read.draft && existingWords > 0) {
          s.freshConflict = { words: existingWords, draft: read.draft };
          s.setup = true;
        } else {
          const prevVer = captureLocalDraftVersion("writing-draft", id);
          const cleared = clearWriteDraft(id);
          if (!cleared) {
            if (read.draft) applyDraft(read.draft, { notify: false });
            s.clearErr = {
              kind: "fresh",
              unitId: id,
              owner: rec.owner,
              targetVersion: prevVer,
              message: "未能清除本机旧草稿，已保留原有内容且未重新开始。可重试清除，或继续原草稿。"
            };
            toast(s.clearErr.message, "error", { ms: 6000 });
          }
        }
      } else if (read.draft) {
        applyDraft(read.draft, { notify: true });
      } else if (!pull.ok && !pull.blocked && IS_WEB) {
        s.draftNotice = "当前网络不稳定，暂未拉取云端草稿。";
      }
    }

    const curOwner = currentDraftOwner();
    if (curOwner && curOwner !== "acct:unknown" && curOwner !== "expired") {
      sessionOwner = curOwner;
    } else if (curOwner === "expired" && rec.owner?.startsWith("acct:")) {
      sessionOwner = rec.owner;
    }
    lastSwitchSeq = cloudSync.accountSwitchSeq;
  } catch (e: any) {
    if (my !== loadSeq || myEpoch !== sessionEpoch || unmounted) return;
    s.error = writingErrorInfo(e, "题目加载失败").text;
  } finally {
    if (my === loadSeq && myEpoch === sessionEpoch && !unmounted) {
      s.loading = false;
      void nextTick(() => {
        if (my === loadSeq && myEpoch === sessionEpoch && !unmounted && !staleBlocked && !draftSessionState.stale) {
          suppressWatch = false;
        }
      });
    }
  }
}

function keepFreshDraft() {
  const c = s.freshConflict;
  if (!c) return;
  s.freshClearErr = "";
  s.freshConflict = null;
  applyDraft(c.draft, { notify: true });
}

function discardFreshDraft() {
  if (!activeUnitId || staleBlocked || draftSessionState.stale) return;
  if (!checkSessionAccess()) return;
  const ok = clearWriteDraft(activeUnitId);
  if (!ok) {
    s.freshClearErr = "未能清除本机旧草稿，原内容仍保留在本机，已取消重新开始。可重试清空或继续这份草稿。";
    toast(s.freshClearErr, "error", { ms: 6000 });
    return;
  }
  s.freshClearErr = "";
  s.freshConflict = null;
  s.draftNotice = "已清空旧草稿，可以重新开始。";
}

function handleAccountChange() {
  if (unmounted) return;
  const rec = reconcileDraftOwner();
  if (rec.reason === "stale_tab" || draftSessionState.stale) {
    enterStaleTab();
    return;
  }
  const nextOwner = currentDraftOwner();
  const desktopSwitched = cloudSync.accountSwitchSeq !== lastSwitchSeq;
  if (desktopSwitched) lastSwitchSeq = cloudSync.accountSwitchSeq;

  if (nextOwner === "expired") {
    // 登录过期不删草稿，也不清空正在写的正文
    if (!sessionOwner && rec.owner?.startsWith("acct:")) {
      sessionOwner = rec.owner;
    }
    return;
  }
  if (!nextOwner || nextOwner === "acct:unknown") {
    // 身份尚未确认：不清空作答、不覆盖 sessionOwner
    return;
  }

  const ownerChanged = isOwnerSwitched(nextOwner);
  if (desktopSwitched || rec.switched || ownerChanged) {
    sessionEpoch += 1;
    suppressWatch = true;
    clearSaveTimer();
    clearAuxTimers();
    done = true;
    s.submitting = false;
    s.submitAsk = false;
    s.submitErr = "";
    s.submitErrKind = "";
    staleBlocked = false;
    const loggedOut = nextOwner === "guest";
    toast(
      rec.reason === "purge_failed"
        ? "账号已切换，但本机旧草稿未能完整清理，已阻止读取本机草稿"
        : loggedOut ? "已退出登录，已清除本机草稿" : "已切换账号，已重新载入当前账号草稿",
      rec.reason === "purge_failed" ? "error" : "info"
    );
    if (activeUnitId) {
      void loadUnit(unitId.value || activeUnitId, false, { skipFlushPrev: true });
    }
    return;
  }

  if (identityUnconfirmedOnLoad && !s.loading && !hasWork() && rec.allowed) {
    identityUnconfirmedOnLoad = false;
    sessionOwner = nextOwner;
    if (activeUnitId) {
      void loadUnit(unitId.value || activeUnitId, Boolean(route.query.fresh), { skipFlushPrev: true });
    }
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
    if (!s.loading && !done && !staleBlocked && !draftSessionState.stale && hasWork()) {
      save();
    }
  }
}

function onVisibilityChange() {
  if (document.visibilityState === "hidden") save({ flushWeb: true, flushDesktop: true, keepalive: true, skipIfUnchanged: true });
}
function onPageHide() {
  save({ flushWeb: true, flushDesktop: true, keepalive: true, skipIfUnchanged: true });
}
function onBeforeUnload(e: BeforeUnloadEvent) {
  if (staleBlocked || draftSessionState.stale) return;
  const res = save({ flushWeb: true, flushDesktop: true, keepalive: true, skipIfUnchanged: true });
  if (s.submitting || (!res.ok && s.text.trim())) {
    e.preventDefault();
    e.returnValue = "";
  }
}

const offBack = onMobileBack(() => {
  if (done || s.loading || s.error || !s.u) return false;
  if (s.submitting) {
    toast("正在提交作文，请稍候…", "info");
    return true;
  }
  if (s.setup && !s.freshConflict) return false;
  if (hasWork()) {
    s.ocr.open = false;
    s.exitAsk = true;
    return true;
  }
  return false;
});

const tick = window.setInterval(() => { s.now = Date.now(); }, 1000);

onMounted(() => {
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("beforeunload", onBeforeUnload);
  window.addEventListener("online", onOnline);
  const regHide = optWebRecordFn<(fn: () => void) => () => void>("registerBeforeHideFlusher");
  if (regHide) {
    offBeforeHide = regHide(() => {
      if (unmounted || !s.u || s.loading || done || staleBlocked || draftSessionState.stale) return;
      save({ flushWeb: false, skipIfUnchanged: true });
    });
  }
  void loadUnit(unitId.value, Boolean(route.query.fresh), { skipFlushPrev: true });
});

watch(() => [unitId.value, Boolean(route.query.fresh)] as const, ([id, fresh], prev) => {
  if (!prev || (id === prev[0] && fresh === prev[1])) return;
  void loadUnit(id, fresh);
});

watch(
  () => [authState.status, authState.user?.id ?? "", authState.user?.phone ?? "", cloudSync.accountSwitchSeq] as const,
  () => { handleAccountChange(); },
  { flush: "sync" }
);

watch(
  () => draftSessionState.stale,
  (stale) => {
    if (!stale) {
      staleBlocked = false;
      return;
    }
    if (unmounted) return;
    enterStaleTab();
  },
  { flush: "sync" }
);

watch(() => [s.text, s.started, s.minutes, s.pausedMs, s.pausedAt] as const, () => {
  if (suppressWatch || unmounted || !s.u || s.loading || done || s.freshConflict || !hasWork()) return;
  if (staleBlocked || draftSessionState.stale) {
    enterStaleTab();
    return;
  }
  s.dirtySinceLoad = true;
  if (s.saveState !== "error") s.saveState = "dirty";
  clearSaveTimer();
  const myEpoch = sessionEpoch;
  const myLoad = loadSeq;
  const myUnitId = activeUnitId;
  const mySwitchSeq = cloudSync.accountSwitchSeq;
  saveT = window.setTimeout(() => {
    saveT = 0;
    if (
      unmounted ||
      myEpoch !== sessionEpoch ||
      myLoad !== loadSeq ||
      activeUnitId !== myUnitId ||
      unitId.value !== myUnitId ||
      done ||
      staleBlocked ||
      draftSessionState.stale ||
      cloudSync.accountSwitchSeq !== mySwitchSeq
    ) {
      return;
    }
    save();
  }, 500);
});

onBeforeUnmount(() => {
  offBeforeHide?.();
  offBeforeHide = null;
  document.removeEventListener("visibilitychange", onVisibilityChange);
  window.removeEventListener("pagehide", onPageHide);
  window.removeEventListener("beforeunload", onBeforeUnload);
  window.removeEventListener("online", onOnline);
  offBack();
  clearInterval(tick);
  clearSaveTimer();
  clearAuxTimers();
  if (!done && !staleBlocked && !draftSessionState.stale) {
    save({ flushWeb: true, flushDesktop: true, skipIfUnchanged: true });
  }
  unmounted = true;
  sessionEpoch += 1;
});

const elapsed = computed(() => (s.started ? Math.max(0, (s.now - s.started - s.pausedMs - (s.pausedAt ? s.now - s.pausedAt : 0)) / 1000) : 0));
const remain = computed(() => s.minutes * 60 - elapsed.value);
const paused = computed(() => s.pausedAt !== null);
const pauseBtn = ref<HTMLButtonElement | null>(null);
const resumeBtn = ref<HTMLButtonElement | null>(null);
const canSubmit = computed(() => !!part.value && !!s.started && !!s.text.trim() && !paused.value && !s.submitting && !draftSessionState.stale && !s.submittedCleanFail);

const activeConflict = computed(() => {
  void unitId.value;
  void s.loading;
  void s.u;
  void (webDraftSync as any).conflictTick;
  void (webDraftSync as any).receiptTick;
  void draftReceiptState.tick;
  if (!IS_WEB || staleBlocked || draftSessionState.stale || done) return null;
  const curId = activeUnitId || unitId.value;
  if (!curId) return null;
  return getCurrentDraftConflict("writing-draft", curId);
});

const conflictDiscardDetail = computed(() => {
  const w = words.value;
  return w > 0
    ? `将仅删除本机未同步的作文草稿（${w} 词），不会影响其他设备后续保存的新草稿。此操作无法撤销。`
    : "将仅删除本机未同步的作文草稿，不会影响其他设备后续保存的新草稿。此操作无法撤销。";
});

function isCurrentWebRecordFailed(): boolean {
  if (!IS_WEB) return false;
  const trackedFn = optWebRecordFn<() => boolean>("hasTrackedFailures");
  const recFailedFn = optWebRecordFn<(kind: string, id: string) => boolean>("isRecordFailed");
  if (trackedFn && recFailedFn && activeUnitId && trackedFn()) {
    return recFailedFn("writing-draft", activeUnitId);
  }
  return Boolean(webDraftSync.failed);
}

const showRetryWriteSync = computed(() => {
  void (webDraftSync as any).receiptTick;
  void (webDraftSync as any).conflictTick;
  void (cloudSync as any).receiptTick;
  void draftReceiptState.tick;
  if (staleBlocked || draftSessionState.stale || s.submittedCleanFail || s.saveState !== "saved" || !activeUnitId) return false;
  if (IS_WEB) {
    if (activeConflict.value) return false;
    if (authState.status !== "signedIn" && authState.status !== "offline") return false;
    return Boolean(isCurrentWebRecordFailed() && webDraftSync.pending === 0);
  }
  if (authState.status !== "signedIn" || !cloudSync.supported || cloudSync.syncing || cloudSync.state === "syncing" || cloudSync.state === "offline") return false;
  const owner = currentDraftOwner();
  if (hasDraftSyncedReceipt("writing-draft", activeUnitId, s.savedAt, owner)) return false;
  const stageFn = optDeskSyncFn<(kind: "exam-draft" | "writing-draft", id: string, savedAt: number, owner: string | null) => string>("getDesktopDraftStage");
  return stageFn ? stageFn("writing-draft", activeUnitId, s.savedAt, owner) === "desktop_failed" : false;
});

const draftStatus = computed(() => {
  void (webDraftSync as any).receiptTick;
  void (webDraftSync as any).conflictTick;
  void (cloudSync as any).receiptTick;
  void draftReceiptState.tick;
  if (s.submittedCleanFail) return { kind: "warn", icon: "check", text: "作文已提交 · 本机副本未清" };
  if (s.saveState === "error") return { kind: "err", icon: "info", text: "本机保存失败" };
  if (s.saveState === "dirty") return { kind: "busy", icon: "clock", text: "正在保存…" };
  if (authState.status === "expired") {
    return { kind: "warn", icon: "info", text: s.saveState === "saved" ? "已存本机 · 请重新登录" : "登录已失效" };
  }
  if (IS_WEB && activeConflict.value?.reason === "stale-clear-remote-updated") {
    return { kind: "warn", icon: "info", text: "云端有他端新稿 · 待处理" };
  }
  if (s.saveState === "saved") {
    if (IS_WEB && activeConflict.value?.reason === "remote-clear-vs-unsynced-local") {
      return { kind: "warn", icon: "info", text: "已存本机 · 同步冲突待处理" };
    }
    if ((IS_WEB && isCurrentWebRecordFailed()) || authState.status === "offline") {
      return { kind: "warn", icon: "check", text: "已存本机 · 联网后同步" };
    }
    if (IS_WEB && webDraftSync.pending > 0) {
      return { kind: "ok", icon: "check", text: "已存本机 · 同步中…" };
    }
    if (IS_WEB && activeUnitId) {
      const owner = currentDraftOwner();
      const signed = authState.status === "signedIn" && Boolean(owner?.startsWith("acct:") && owner !== "acct:unknown");
      if (signed && hasDraftSyncedReceipt("writing-draft", activeUnitId, s.savedAt, owner)) {
        return { kind: "ok", icon: "check", text: "已存本机 · 已同步" };
      }
    }
    if (s.restoredWords > 0 && !s.dirtySinceLoad) {
      return { kind: "ok", icon: "check", text: `已恢复草稿（${s.restoredWords} 词）` };
    }
    return { kind: "ok", icon: "check", text: "已保存在本机" };
  }
  return { kind: "idle", icon: "pen", text: "草稿会自动保存" };
});

function start() {
  if (s.freshConflict) return;
  s.started = Date.now();
  s.setup = false;
  clearAuxTimers();
  const myEpoch = sessionEpoch;
  const myLoad = loadSeq;
  focusT = window.setTimeout(() => {
    focusT = 0;
    if (unmounted || myEpoch !== sessionEpoch || myLoad !== loadSeq) return;
    focusIn(document.querySelector(".essay"), { reveal: false });
  }, 50);
}

function pause() {
  if (paused.value || s.submitting) return;
  s.now = s.pausedAt = Date.now();
  s.pauseCount += 1;
  s.submitAsk = false;
  save();
  nextTick(() => { if (!unmounted) resumeBtn.value?.focus(); });
}

function resume() {
  if (s.pausedAt === null) return;
  s.now = Date.now();
  s.pausedMs += Math.max(0, s.now - s.pausedAt);
  s.pausedAt = null;
  save();
  nextTick(() => { if (!unmounted) pauseBtn.value?.focus(); });
}

function askSubmit() {
  if (!canSubmit.value) return;
  if (!checkSessionAccess()) return;
  s.submitAsk = true;
}

async function submit() {
  if (!canSubmit.value || !activeUnitId || done || s.submittedCleanFail) return;
  if (!checkSessionAccess()) return;

  const myEpoch = sessionEpoch;
  const myLoad = loadSeq;
  const mySubmitId = ++submitSeq;
  const mySwitchSeq = cloudSync.accountSwitchSeq;
  const submitUnitId = activeUnitId;
  const curOwner = currentDraftOwner();
  const myOwner =
    curOwner && curOwner !== "acct:unknown" && curOwner !== "expired"
      ? curOwner
      : sessionOwner;

  s.submitting = true;
  s.submitAsk = false;
  s.submitErr = "";
  s.submitErrKind = "";
  save({ immediateSync: true });

  const isStaleAttempt = () =>
    unmounted ||
    myEpoch !== sessionEpoch ||
    myLoad !== loadSeq ||
    mySubmitId !== submitSeq ||
    activeUnitId !== submitUnitId ||
    unitId.value !== submitUnitId ||
    staleBlocked ||
    draftSessionState.stale ||
    cloudSync.accountSwitchSeq !== mySwitchSeq;

  const verifyOwner = (allowExpired: boolean) => {
    if (isStaleAttempt()) {
      if (draftSessionState.stale && !unmounted) enterStaleTab();
      return { ok: false as const, guard: null };
    }
    const guard = reconcileDraftOwner();
    if (guard.reason === "stale_tab" || draftSessionState.stale) {
      enterStaleTab();
      return { ok: false as const, guard };
    }
    if (guard.switched) {
      handleAccountChange();
      return { ok: false as const, guard };
    }
    if (isStaleAttempt()) return { ok: false as const, guard };

    const postOwner = currentDraftOwner();
    if (myOwner?.startsWith("acct:")) {
      if (postOwner === "expired") {
        if (allowExpired && (!guard.owner || guard.owner === myOwner)) {
          return { ok: true as const, guard };
        }
        if (!allowExpired && guard.allowed && guard.owner === myOwner) {
          return { ok: true as const, guard };
        }
        return { ok: false as const, guard };
      }
      if (!postOwner || postOwner === "acct:unknown" || postOwner !== myOwner) {
        return { ok: false as const, guard };
      }
      if (guard.owner && guard.owner !== myOwner) {
        return { ok: false as const, guard };
      }
      return { ok: true as const, guard };
    }
    if (myOwner === "guest") {
      if (postOwner && postOwner !== "guest") {
        return { ok: false as const, guard };
      }
      return { ok: true as const, guard };
    }
    if (postOwner === "acct:unknown") return { ok: false as const, guard };
    return { ok: true as const, guard };
  };

  if (isStaleAttempt()) {
    if (draftSessionState.stale && !unmounted) enterStaleTab();
    if (!unmounted && mySubmitId === submitSeq && myLoad === loadSeq && myEpoch === sessionEpoch) {
      s.submitting = false;
    }
    return;
  }

  const submitText = s.text;
  const submitWords = words.value;
  const submitElapsed = Math.round(elapsed.value);
  const submitStarted = s.started || Date.now();
  const submitPausedSec = Math.round(effectivePausedMs() / 1000);
  const submitPauseCount = s.pauseCount;
  const submitTitle = s.u!.unit.titleZh || s.u!.unit.title;
  const submitTask = task.value;
  const submitMinutes = s.minutes;
  const submitFrom = back.value.from;
  const p = part.value!;

  try {
    const r = await api.post<{ attemptId: string }>("/practice/v1/units/writing/attempts/submit", {
      unitId: submitUnitId,
      part: { id: p.id, partId: p.id },
      partId: p.id,
      answerText: submitText,
      timer: { mode: "timed", startedAt: new Date(submitStarted).toISOString(), startedAtAdjusted: false, durationMinutes: submitMinutes },
      pauseCount: submitPauseCount,
      pausedSeconds: submitPausedSec
    });
    const postCheck = verifyOwner(false);
    if (!postCheck.ok) return;
    if (!r?.attemptId) throw new Error("服务器未返回提交编号");
    done = true;
    clearSaveTimer();
    clearAuxTimers();
    const submittedVer = captureLocalDraftVersion("writing-draft", submitUnitId);
    const submittedOwner = postCheck.guard?.owner ?? myOwner ?? null;
    const draftCleared = postCheck.guard?.allowed ? clearWriteDraft(submitUnitId) : !readWriteDraft(submitUnitId).draft;
    try {
      await addHistory({
        attemptId: r.attemptId,
        unitId: submitUnitId,
        title: submitTitle,
        task: submitTask,
        words: submitWords,
        at: new Date().toISOString(),
        elapsed: submitElapsed
      });
    } catch (histErr: any) {
      if (verifyOwner(true).ok) {
        if (isWritingOwnershipError(histErr)) {
          const reason = String(histErr?.data?.reason || "");
          if (reason === "stale_tab" || draftSessionState.stale) {
            enterStaleTab();
            return;
          }
          toast("作文已提交成功，但当前账号状态已变化，未写入记录列表；确认账号后可在复盘页补存", "info", { ms: 8000 });
          if (reason === "account_mismatch" || reason === "session_account_mismatch" || reason === "owner_mismatch") {
            return;
          }
        } else {
          toast("作文已提交成功，记录列表稍后同步", "info");
        }
      }
    }
    if (!verifyOwner(false).ok) return;
    if (!draftCleared) {
      s.submittedCleanFail = {
        attemptId: r.attemptId,
        unitId: submitUnitId,
        from: submitFrom,
        owner: submittedOwner,
        targetVersion: submittedVer,
        retryErr: ""
      };
      toast("作文已提交成功，但本机草稿副本未能清除，可重试清理或直接前往复盘", "error", { ms: 8000 });
      return;
    }
    router.replace({ path: `/write/review/${r.attemptId}`, query: { from: submitFrom } });
  } catch (e: any) {
    if (String(e?.code || "") === "ACCOUNT_MISMATCH") {
      if (!unmounted) enterStaleTab();
      return;
    }
    if (!verifyOwner(true).ok) return;
    const info = writingErrorInfo(e, "提交没有成功，请稍后重试");
    s.submitErrKind = info.kind === "auth" ? "auth" : info.kind === "network" ? "network" : "other";
    s.submitErr = info.kind === "auth"
      ? "登录已失效，重新登录后可继续提交；作文已保留。"
      : `提交没有成功：${info.text}。作文还在，可以再试。`;
    toast(s.submitErr, "error", {
      ms: 8000,
      action: info.kind === "auth"
        ? { label: "重新登录", run: () => { if (!unmounted) openAuth("login"); } }
        : {
            label: "重试提交",
            run: () => {
              if (
                unmounted ||
                myEpoch !== sessionEpoch ||
                myLoad !== loadSeq ||
                activeUnitId !== submitUnitId ||
                unitId.value !== submitUnitId ||
                staleBlocked ||
                draftSessionState.stale
              ) {
                return;
              }
              void submit();
            }
          }
    });
  } finally {
    if (!unmounted && mySubmitId === submitSeq && myLoad === loadSeq && myEpoch === sessionEpoch) {
      s.submitting = false;
    }
  }
}

// 退出：已开始写就先确认（保存草稿 / 放弃），和阅读听力做题页一致；提交中禁止误退
function askExit() {
  if (s.submitting) {
    toast("正在提交作文，请稍候…", "info");
    return;
  }
  if (s.submittedCleanFail) {
    router.push(back.value.to);
    return;
  }
  if (hasWork() && !done) {
    s.ocr.open = false;
    s.exitAsk = true;
  } else {
    exit(false);
  }
}

function exit(discard: boolean, forceLeave = false) {
  if (s.submitting) return;
  s.exitAsk = false;
  clearSaveTimer();
  clearAuxTimers();
  if (discard) {
    if (staleBlocked || draftSessionState.stale) {
      enterStaleTab();
      router.push(back.value.to);
      return;
    }
    if (!checkSessionAccess()) return;
    if (activeUnitId) {
      const prevVer = captureLocalDraftVersion("writing-draft", activeUnitId);
      const owner = currentDraftOwner();
      const cleared = clearWriteDraft(activeUnitId);
      if (!cleared) {
        s.clearErr = {
          kind: "discard",
          unitId: activeUnitId,
          owner,
          targetVersion: prevVer,
          message: "未能清除本机草稿，已留在当前页面并保留作文内容，请稍后重试。"
        };
        toast(s.clearErr.message, "error", { ms: 6000 });
        return;
      }
      s.clearErr = null;
    }
    done = true;
  } else if (hasWork()) {
    if ((staleBlocked || draftSessionState.stale) && forceLeave) {
      done = true;
      router.push(back.value.to);
      return;
    }
    const res = save({ immediateSync: true });
    if (!res.ok && s.text.trim() && !forceLeave) {
      toast("本机保存失败，请先复制全文再离开", "error", { ms: 6000 });
      return;
    }
  }
  router.push(back.value.to);
}

// 手写稿：图片 → 识别 → 确认后放进作文框
const fileEl = ref<HTMLInputElement | null>(null);
async function onFile(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = "";
  if (!f || staleBlocked || draftSessionState.stale) return;
  const myEpoch = sessionEpoch;
  const myLoad = loadSeq;
  s.ocr = { open: true, busy: true, text: "", err: "" };
  const box = s.ocr; // 这次识别只写回自己的弹窗状态
  if (aiState.checked && aiState.configured && !aiState.caps.vision) {
    box.busy = false;
    box.err = "拍照识别暂时不可用（服务端还不支持识别图片）。可以先把作文打进作文框，AI 改卷照常可用。";
    return;
  }
  try {
    const t = (await ai.ocr(f)).text;
    if (!unmounted && myEpoch === sessionEpoch && myLoad === loadSeq && !staleBlocked && !draftSessionState.stale && s.ocr === box) {
      box.text = t;
    }
  } catch (err: any) {
    if (!unmounted && myEpoch === sessionEpoch && myLoad === loadSeq && !staleBlocked && !draftSessionState.stale && s.ocr === box) {
      box.err = isCapMissing(err)
        ? "拍照识别暂时不可用（服务端还不支持识别图片）。可以先把作文打进作文框，AI 改卷照常可用。"
        : aiErrorText(err, "拍照识别");
    }
  } finally {
    box.busy = false;
  }
}

function useOcr() {
  s.text = s.text.trim() ? `${s.text.trim()}\n\n${s.ocr.text}` : s.ocr.text;
  s.ocr.open = false;
  if (!s.started) start();
  save();
}

function splitDown(e: PointerEvent) {
  const box = (e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect();
  e.preventDefault();
  const mv = (ev: PointerEvent) => { s.split = Math.min(0.7, Math.max(0.3, (ev.clientX - box.left) / box.width)); };
  const up = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); };
  window.addEventListener("pointermove", mv);
  window.addEventListener("pointerup", up);
}
</script>

<template>
  <div class="exam write">
    <header class="exam-bar drag" :inert="paused">
      <button class="exit-btn" :disabled="s.submitting" :title="`退出写作，${back.text}（草稿会保存）`" @click="askExit"><Icon name="arrow-l" size="sm" />退出</button>
      <div class="who"><b>Writing</b><span class="ellipsis">{{ s.u?.unit.titleZh || s.u?.unit.title }} · {{ task === "task1" ? "Task 1" : "Task 2" }}</span></div>
      <div class="center">
        <div v-if="s.started" class="timer" :class="{ over: remain < 0 }"><Icon name="clock" size="sm" /><b class="num">{{ remain >= 0 ? clock(remain) : "+" + clock(-remain) }}</b><span class="tl-label">{{ remain >= 0 ? "剩余" : "超时" }}</span><button ref="pauseBtn" type="button" class="pause" title="暂停" aria-label="暂停计时" :disabled="s.submitting" @click="pause"><Icon name="pause" size="xs" /></button></div>
      </div>
      <div class="right">
        <input ref="fileEl" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="onFile" />
        <button v-if="showRef" class="bar-btn ref-toggle" :class="{ on: s.left === 'ref' }" title="提纲、范文与好用表达（建议写完再看）" @click="s.left = s.left === 'ref' ? 'prompt' : 'ref'"><Icon name="book" />参考</button>
        <button class="bar-btn" :disabled="s.submitting" title="拍照或扫描的手写稿，识别后可修改" @click="fileEl?.click()"><Icon name="image" />上传手写稿</button>
      </div>
    </header>
    <div v-if="part" class="part-band" :inert="paused"><b>{{ task === "task1" ? "Task 1" : "Task 2" }}</b><span class="grow">{{ part.description }}</span></div>
    <div v-if="s.loading" class="exam-loading"><div class="skel" style="width: 40%; height: 26px" /><div class="skel" style="width: 80%; height: 14px" /></div>
    <EmptyState v-else-if="s.error" icon="info" title="这道题打不开" :body="s.error"><button class="btn primary" @click="exit(false, true)">{{ back.text }}</button></EmptyState>
    <div v-else-if="part" class="exam-body" :inert="paused">
      <div class="passage w-prompt" :style="{ flex: `0 0 ${s.split * 100}%` }">
        <div v-if="showRef" class="w-ltabs"><div class="seg sm"><button :class="{ on: s.left === 'prompt' }" @click="s.left = 'prompt'">题目</button><button :class="{ on: s.left === 'ref' }" @click="s.left = 'ref'">参考</button></div></div>
        <div v-if="s.left === 'ref' && showRef && part.reference" class="w-refpane">
          <p class="w-refnote"><Icon name="info" size="sm" />建议先独立写完，再对照参考；不想在做题时看到，可以在设置里隐藏。</p>
          <WritingReference :data="part.reference" :task="task" :source="`写作 · ${s.u?.unit.titleZh || s.u?.unit.title}`" />
        </div>
        <div v-else class="selectable">
          <h1 class="p-title">{{ s.u?.unit.title }}</h1>
          <p v-for="(p, i) in promptText(part).split(/\n\n/)" :key="i" class="para">{{ p }}</p>
          <ZoomImage v-for="src in images(part)" :key="src" :src="src" class="w-img" />
        </div>
      </div>
      <div class="splitter" @pointerdown="splitDown" />
      <div class="questions w-answer">
        <div v-if="s.submittedCleanFail" class="w-notice w-notice-warn" role="alert">
          <Icon name="info" size="sm" />
          <div class="grow w-notice-copy">
            <p><b>作文已提交成功，但本机草稿副本未能清除。</b>请勿重复交卷；你可以重试清理本机旧副本，或直接前往复盘页。</p>
            <p v-if="s.submittedCleanFail.retryErr" class="w-notice-suberr">{{ s.submittedCleanFail.retryErr }}</p>
          </div>
          <div class="w-notice-actions">
            <button class="btn sm primary" type="button" @click="retryPostSubmitClear">重试清理本机副本</button>
            <button class="btn sm" type="button" @click="openSubmittedReview">直接前往复盘</button>
          </div>
        </div>
        <DraftConflictBanner
          v-if="!s.submittedCleanFail && activeConflict"
          :conflict="activeConflict"
          :busy="s.conflictBusy"
          :action-error="s.conflictErr"
          variant="card"
          upload-button-class="w-retry-sync"
          :discard-open="s.conflictDiscardAsk"
          :discard-detail="conflictDiscardDetail"
          @upload="uploadConflictDraft"
          @open-discard="openConflictDiscard"
          @confirm-discard="confirmConflictDiscard"
          @cancel-discard="cancelConflictDiscard"
          @pull="pullConflictRemote"
          @dismiss="dismissConflict"
        />
        <div v-if="!s.submittedCleanFail && s.clearErr" class="w-notice w-notice-err" role="alert">
          <Icon name="info" size="sm" />
          <span class="grow">{{ s.clearErr.message }}</span>
          <div class="w-notice-actions">
            <button class="btn sm primary" type="button" @click="retryClearFailure">{{ s.clearErr.kind === "fresh" ? "重试清除并重新开始" : "重试清除" }}</button>
            <button class="btn sm" type="button" @click="dismissClearFailure">继续原草稿</button>
          </div>
        </div>
        <div v-if="!s.submittedCleanFail && s.saveState === 'error'" class="w-notice w-notice-err" role="alert">
          <Icon name="info" size="sm" />
          <span class="grow">{{ s.saveErr }}</span>
          <button class="btn sm" type="button" @click="retrySave">重试保存</button>
          <button v-if="s.text.trim()" class="btn sm" type="button" @click="copyEssay">复制全文</button>
        </div>
        <div v-else-if="!s.submittedCleanFail && s.submitErr" class="w-notice w-notice-err" role="alert">
          <Icon name="info" size="sm" />
          <span class="grow">{{ s.submitErr }}</span>
          <button v-if="s.submitErrKind === 'auth'" class="btn sm primary" type="button" @click="openAuth('login')">重新登录</button>
          <button class="btn sm" type="button" :disabled="!canSubmit" @click="submit">重试提交</button>
          <button class="btn ghost sm" type="button" aria-label="关闭提示" @click="s.submitErr = ''"><Icon name="x" size="xs" /></button>
        </div>
        <div v-else-if="!s.submittedCleanFail && authState.status === 'expired'" class="w-notice w-notice-warn" role="status">
          <Icon name="info" size="sm" />
          <span class="grow">登录已失效，作文仍保存在本机，重新登录后可提交。</span>
          <button class="btn sm primary" type="button" @click="openAuth('login')">重新登录</button>
        </div>
        <div v-else-if="!s.submittedCleanFail && s.draftNotice" class="w-notice w-notice-warn" role="status">
          <Icon name="info" size="sm" />
          <span class="grow">{{ s.draftNotice }}</span>
          <button class="btn ghost sm" type="button" aria-label="关闭提示" @click="s.draftNotice = ''"><Icon name="x" size="xs" /></button>
        </div>
        <textarea
          v-model="s.text"
          class="essay"
          :readonly="s.submitting || Boolean(s.submittedCleanFail)"
          spellcheck="false"
          autocomplete="off"
          autocorrect="off"
          data-gramm="false"
          placeholder="在这里写作文…"
          @focus="!s.started && !s.freshConflict && !s.submittedCleanFail && start()"
        />
        <div class="wc-bar">
          <span class="wc-n num" :class="{ low: words < minWords, ok: words >= minWords }"><Icon v-if="words >= minWords" name="check" size="xs" />字数：<b>{{ words }}</b></span>
          <span class="muted">至少 {{ minWords }} 词</span>
          <span class="grow" />
          <span class="w-draft-status row gap-1" :class="`is-${draftStatus.kind}`" role="status" aria-live="polite">
            <Icon :name="draftStatus.icon" size="xs" />{{ draftStatus.text }}
          </span>
          <button v-if="showRetryWriteSync" class="btn ghost sm w-retry-sync" type="button" @click="retrySync">重试同步</button>
        </div>
      </div>
    </div>
    <footer v-if="s.u" class="exam-nav" :inert="paused"><span class="grow" /><button class="btn primary lg finish" :disabled="!canSubmit" @click="askSubmit">{{ s.submittedCleanFail ? "已交卷" : s.submitting ? "提交中…" : "交卷" }}</button></footer>

    <Modal v-if="s.setup && s.u && (s.freshConflict || (!activeConflict && !s.clearErr && !s.submittedCleanFail))" :title="s.freshConflict ? '发现未交卷草稿' : '设定时间'" :subtitle="`写作 · ${task === 'task1' ? 'Task 1' : 'Task 2'} · ${s.freshConflict ? '避免误删已有内容，请先选择如何处理旧草稿。' : '进入考试前，先选择本次的计时时长。'}`" :width="460" @close="exit(false, true)">
      <div v-if="s.freshConflict" class="w-fresh-box">
        <p>这道题还有一份未交卷草稿（<b>{{ s.freshConflict.words }}</b> 词）。你可以继续接着写，或确认清空后重新开始。</p>
        <p v-if="s.freshClearErr" class="w-fresh-err" role="alert">{{ s.freshClearErr }}</p>
      </div>
      <div v-else class="ts-min" style="margin-top: 4px"><span class="muted-2">时长</span><div class="stepper"><button type="button" class="btn sm icon" aria-label="减少 1 分钟" title="减少 1 分钟" @click="s.minutes = Math.max(1, s.minutes - 1)"><Icon name="minus" size="sm" /></button><b class="num">{{ s.minutes }}</b><span class="muted">分钟</span><button type="button" class="btn sm icon" aria-label="增加 1 分钟" title="增加 1 分钟" @click="s.minutes = Math.min(60, s.minutes + 1)"><Icon name="plus" size="sm" /></button></div><span class="muted ts-note">到时进入超时计数</span></div>
      <template #footer>
        <template v-if="s.freshConflict">
          <button class="btn danger" @click="discardFreshDraft">清空并重来</button>
          <span class="grow" />
          <button class="btn" @click="exit(false, true)">{{ back.text }}</button>
          <button class="btn primary" @click="keepFreshDraft">继续这份草稿</button>
        </template>
        <template v-else>
          <button class="btn" @click="exit(false, true)"><Icon name="arrow-l" size="sm" />{{ back.text }}</button>
          <button class="btn primary" @click="start">开始写作<Icon name="chev-r" size="sm" /></button>
        </template>
      </template>
    </Modal>
    <div v-if="paused" class="pause-lock" role="dialog" aria-modal="true" aria-label="已暂停" @click="resume">
      <div class="pause-card"><div class="pause-ic"><Icon name="pause" size="lg" /></div><h3 class="serif">已暂停</h3><p>计时已暂停，页面暂时锁定</p><button ref="resumeBtn" class="btn primary lg" @keydown.tab.prevent @click.stop="resume"><Icon name="play" size="sm" />点击继续</button></div>
    </div>
    <Modal v-if="s.submitAsk" title="提交作文？" :width="420" @close="s.submitAsk = false">
      <p class="confirm-body">提交后进入复盘页面，可以用 AI 改卷。<template v-if="words < minWords">现在只有 {{ words }} 词，少于建议的 {{ minWords }} 词。</template></p>
      <template #footer><button class="btn" @click="s.submitAsk = false">取消</button><button class="btn primary" @click="submit">提交</button></template>
    </Modal>
    <Modal v-if="s.exitAsk" title="退出写作？" :width="440" @close="s.exitAsk = false">
      <p v-if="s.saveState === 'error'" class="confirm-body">草稿未能存到本机，现在离开可能会丢失尚未保存的作文。建议先复制全文或重试保存。</p>
      <p v-else class="confirm-body">作文草稿会保存在本机，下次打开这道题可以接着写；也可以放弃这次写作。退出后{{ back.text }}。</p>
      <template #footer>
        <template v-if="s.saveState === 'error'">
          <button class="btn danger" @click="exit(false, true)">仍要离开</button>
          <span class="grow" />
          <button class="btn" @click="s.exitAsk = false">留在页面</button>
          <button v-if="s.text.trim()" class="btn primary" @click="copyEssay">复制全文</button>
        </template>
        <template v-else>
          <button class="btn danger" @click="exit(true)">放弃本次写作</button>
          <span class="grow" />
          <button class="btn" @click="s.exitAsk = false">取消</button>
          <button class="btn primary" @click="exit(false)">保存并{{ back.text }}</button>
        </template>
      </template>
    </Modal>
    <Modal v-if="s.ocr.open && !paused" title="识别手写稿" subtitle="请核对识别结果，改好后再放进作文框" :width="640" @close="s.ocr.open = false">
      <div v-if="s.ocr.busy" class="ocr-busy"><div class="typing"><i /><i /><i /></div><span class="muted">正在识别…</span></div>
      <p v-else-if="s.ocr.err" class="confirm-body">{{ s.ocr.err }} <button v-if="needsLogin()" type="button" class="link" @click="s.ocr.open = false; openAccessCode()">{{ aiState.status === "needs_code" || aiState.status === "invalid_code" ? "填访问码" : "登录" }}</button></p>
      <textarea v-else v-model="s.ocr.text" class="textarea ocr-text" rows="14" />
      <template #footer><button class="btn" @click="s.ocr.open = false">取消</button><button class="btn primary" :disabled="s.ocr.busy || !s.ocr.text.trim()" @click="useOcr">确认，放进作文框</button></template>
    </Modal>
  </div>
</template>

<style>
.write .w-prompt .para { font-size: calc(17px * var(--text-scale)); }
.write .w-prompt .p-title { margin-bottom: 14px; }
.w-img { display: block; margin: 8px 0 16px; }
.w-ltabs { position: sticky; top: -1px; z-index: 2; display: flex; justify-content: flex-start; padding: 0 0 14px; margin-bottom: 4px; background: linear-gradient(var(--c-exam-paper) 75%, transparent); }
.w-refnote { display: flex; gap: 6px; align-items: center; font-size: var(--fs-12); color: var(--c-text-2); margin-bottom: 12px; line-height: 1.5; }
.w-refnote .ic { color: var(--c-text-3); flex: none; }
.bar-btn.ref-toggle.on { color: var(--c-primary-text); background: var(--c-primary-soft); }
.w-answer { display: flex; flex-direction: column; padding: 20px 28px 14px; }
.w-notice { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 10px; padding: 8px 12px; border-radius: var(--r-lg); font-size: var(--fs-12); line-height: 1.45; }
.w-notice .ic { flex: none; }
.w-notice-copy { min-width: 0; }
.w-notice-copy p { margin: 0; overflow-wrap: anywhere; }
.w-notice-suberr { margin-top: 4px; color: var(--c-wrong-text); font-weight: 500; }
.w-notice-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; flex: none; }
.w-notice-err { background: var(--c-wrong-soft); color: var(--c-wrong-text); }
.w-notice-warn { background: var(--c-warn-soft); color: var(--c-warn-text); }
.w-fresh-box { font-size: var(--fs-13); line-height: 1.6; color: var(--c-text-2); padding: 4px 0; }
.w-fresh-box b { color: var(--c-text); }
.w-fresh-err { margin-top: 8px; padding: 8px 10px; border-radius: var(--r-md, 8px); background: var(--c-wrong-soft); color: var(--c-wrong-text); font-size: var(--fs-12); line-height: 1.45; }
.essay { flex: 1; width: 100%; resize: none; border: 1px solid var(--c-border); border-radius: var(--r-xl); background: var(--n-0); padding: 20px 24px; font-family: var(--font-read); font-size: calc(17px * var(--text-scale)); line-height: 1.8; color: var(--c-text); outline: none; user-select: text; cursor: text; transition: border-color var(--dur-fast) var(--ease), box-shadow var(--dur-fast) var(--ease); }
.essay::placeholder { color: var(--c-text-4); }
.essay:focus { border-color: var(--c-primary); box-shadow: 0 0 0 3px var(--c-focus); }
.wc-bar { display: flex; gap: 12px; align-items: center; padding: 10px 6px 0; font-size: var(--fs-12); color: var(--c-text-3); }
.wc-bar .wc-n { display: inline-flex; align-items: center; gap: 4px; font-size: var(--fs-13); color: var(--c-text-2); }
.wc-bar .wc-n b { font-weight: 600; min-width: 2ch; }
/* 不足字数：暖黄的深色版本（原 warn 色在浅底上对比度不足 4.5:1） */
.wc-bar .wc-n.low { color: var(--c-warn-text); }
.wc-bar .wc-n.ok { color: var(--c-correct-text); }
.w-draft-status { color: var(--c-text-3); }
.w-draft-status.is-ok { color: var(--c-correct-text); }
.w-draft-status.is-warn { color: var(--c-warn-text); }
.w-draft-status.is-err { color: var(--c-wrong-text); font-weight: 500; }
.ocr-busy { display: flex; align-items: center; gap: 12px; padding: 30px 0; justify-content: center; }
.ocr-text { font-family: var(--font-read); font-size: 15px; }
@media (max-width: 720px) {
  .w-answer { padding: 10px 12px 8px; }
  .w-notice { padding: 7px 10px; gap: 6px; margin-bottom: 8px; }
  .essay { padding: 12px 14px; font-size: calc(16px * var(--text-scale)); line-height: 1.7; border-radius: 14px; }
  .wc-bar { flex-wrap: wrap; gap: 4px 10px; padding-top: 8px; }
  .w-ltabs { padding-bottom: 10px; }
}
</style>

<style scoped>
button.link {
  display: inline;
  border: 0;
  background: transparent;
  padding: 0;
  font: inherit;
  color: var(--c-primary-text);
  cursor: pointer;
}
button.link:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}
</style>
