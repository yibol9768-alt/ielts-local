// 口语模块共享的会话归属与代次守卫（仅作用于口语记录、练习标记与贴回反馈，不修改公共认证与写作模块）
import { reactive, watch } from "vue";
import { ApiError } from "./api";
import { authState } from "./auth";
import { cloudSync } from "./cloudSync";
import {
  currentBoundAccountId,
  currentDraftOwner,
  draftSessionState,
  reconcileDraftOwner
} from "./drafts";

export interface DesktopKvMeta {
  accountSwitchSeq?: number | null;
  authGeneration?: number | null;
  boundAccountId?: string | null;
  pendingOfflineAccountId?: string | null;
  trustedAccountId?: string | null;
}

export interface SpeakingSessionContext {
  epoch: number;
  switchSeq: number;
  owner: string | null;
  accountId: string | null;
}

export const speakingSession = reactive({
  epoch: 0,
  owner: currentDraftOwner() as string | null,
  switchSeq: cloudSync.accountSwitchSeq
});

let lastObservedOwner: string | null = speakingSession.owner;
let lastObservedSwitchSeq = speakingSession.switchSeq;
let cachedMeta: { epoch: number; meta: DesktopKvMeta } | null = null;
const resetListeners = new Set<() => void>();

export function onSpeakingSessionReset(cb: () => void): () => void {
  resetListeners.add(cb);
  return () => resetListeners.delete(cb);
}

function notifyReset() {
  cachedMeta = null;
  for (const cb of resetListeners) {
    try { cb(); } catch { /* 单个监听异常不影响其余清理 */ }
  }
}

watch(
  () => [
    authState.status,
    authState.user?.id ?? "",
    authState.user?.phone ?? "",
    cloudSync.accountSwitchSeq,
    draftSessionState.stale
  ] as const,
  ([status, _uid, _phone, switchSeq, stale]) => {
    const nextOwner = currentDraftOwner();
    const seqChanged = switchSeq !== lastObservedSwitchSeq;
    lastObservedSwitchSeq = switchSeq;
    speakingSession.switchSeq = switchSeq;
    if (stale || seqChanged) {
      speakingSession.epoch += 1;
      speakingSession.owner = nextOwner;
      lastObservedOwner = nextOwner;
      notifyReset();
      return;
    }
    if (nextOwner !== lastObservedOwner) {
      speakingSession.epoch += 1;
      speakingSession.owner = nextOwner;
      lastObservedOwner = nextOwner;
      notifyReset();
      return;
    }
    if (status === "expired") {
      speakingSession.epoch += 1;
      notifyReset();
    }
  },
  { flush: "sync" }
);

export function currentSpeakingAccountId(): string | null {
  if (authState.status !== "signedIn" && authState.status !== "offline") return null;
  const raw = authState.user?.id;
  if (raw != null && String(raw).trim()) return String(raw).trim();
  return currentBoundAccountId();
}

export function makeSpeakingOwnershipError(reason: string, msg = "当前账号状态已变更，已阻止口语记录读写"): ApiError {
  return new ApiError(msg, "ACCOUNT_MISMATCH", { reason });
}

export function isSpeakingOwnershipError(err: unknown): boolean {
  const e = err as { code?: unknown } | null;
  const code = String(e?.code ?? "").toUpperCase();
  return code === "ACCOUNT_MISMATCH" || code === "409";
}

export function isUnsupportedSpeakingEndpointError(err: unknown): boolean {
  const e = err as { code?: unknown; status?: unknown } | null;
  const code = String(e?.code ?? e?.status ?? "").toUpperCase();
  return code === "404" || code === "40404" || code === "501" || code === "NOT_FOUND" || code === "NOT_AVAILABLE";
}

export function rememberSpeakingKvMeta(epoch: number, meta?: DesktopKvMeta | null) {
  if (!meta || typeof meta !== "object") return;
  if (epoch !== speakingSession.epoch) return;
  cachedMeta = { epoch, meta: { ...meta } };
}

export function captureSpeakingContext(): SpeakingSessionContext {
  if (draftSessionState.stale) {
    throw makeSpeakingOwnershipError("stale_tab", "当前账号已在其他标签页退出或切换，已阻止操作口语记录");
  }
  if (authState.status === "expired") {
    throw new ApiError("登录已失效，重新登录后可同步口语记录", "TOKEN_EXPIRED", { reason: "expired" });
  }
  const rec = reconcileDraftOwner();
  if (!rec.allowed) {
    throw makeSpeakingOwnershipError(rec.reason || "blocked");
  }
  const owner = currentDraftOwner();
  if (owner === "acct:unknown" || owner === "expired") {
    throw makeSpeakingOwnershipError(owner === "expired" ? "expired" : "unconfirmed_identity");
  }
  return {
    epoch: speakingSession.epoch,
    switchSeq: cloudSync.accountSwitchSeq,
    owner,
    accountId: currentSpeakingAccountId()
  };
}

export function isSpeakingContextCurrent(ctx: SpeakingSessionContext): boolean {
  if (draftSessionState.stale) return false;
  if (speakingSession.epoch !== ctx.epoch) return false;
  if (cloudSync.accountSwitchSeq !== ctx.switchSeq) return false;
  if (currentDraftOwner() !== ctx.owner) return false;
  if (currentSpeakingAccountId() !== ctx.accountId) return false;
  return true;
}

export function assertSpeakingContext(ctx: SpeakingSessionContext, meta?: DesktopKvMeta | null) {
  if (draftSessionState.stale) {
    throw makeSpeakingOwnershipError("stale_tab", "当前账号已在其他标签页退出或切换，已阻止操作口语记录");
  }
  if (speakingSession.epoch !== ctx.epoch) {
    throw makeSpeakingOwnershipError("session_changed");
  }
  if (cloudSync.accountSwitchSeq !== ctx.switchSeq) {
    throw makeSpeakingOwnershipError("switch_seq_changed");
  }
  if (currentDraftOwner() !== ctx.owner) {
    throw makeSpeakingOwnershipError("owner_changed");
  }
  if (currentSpeakingAccountId() !== ctx.accountId) {
    throw makeSpeakingOwnershipError("account_changed");
  }
  const rec = reconcileDraftOwner();
  if (!rec.allowed || rec.switched) {
    throw makeSpeakingOwnershipError(rec.reason || "owner_switched");
  }
  if (ctx.owner?.startsWith("acct:") && rec.owner !== ctx.owner) {
    throw makeSpeakingOwnershipError("owner_mismatch");
  }
  if (meta && typeof meta === "object") {
    if (ctx.accountId) {
      if (meta.trustedAccountId && meta.trustedAccountId !== ctx.accountId) {
        throw makeSpeakingOwnershipError("session_account_mismatch");
      }
      if (meta.boundAccountId && meta.boundAccountId !== ctx.accountId) {
        throw makeSpeakingOwnershipError("account_mismatch");
      }
      if (meta.pendingOfflineAccountId && meta.pendingOfflineAccountId !== ctx.accountId) {
        throw makeSpeakingOwnershipError("pending_offline_account_mismatch");
      }
    } else if (ctx.owner === "guest") {
      if (meta.boundAccountId || meta.trustedAccountId || meta.pendingOfflineAccountId) {
        throw makeSpeakingOwnershipError("owner_mismatch");
      }
    }
    rememberSpeakingKvMeta(ctx.epoch, meta);
  }
}

export function buildSpeakingGuardQuery(ctx: SpeakingSessionContext): Record<string, string> {
  const query: Record<string, string> = {};
  if (ctx.accountId) query.accountId = ctx.accountId;
  if (ctx.owner) query.owner = ctx.owner;
  return query;
}

export function buildSpeakingGuardBody(ctx: SpeakingSessionContext, meta?: DesktopKvMeta | null): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (ctx.accountId) out.accountId = ctx.accountId;
  if (ctx.owner) out.owner = ctx.owner;
  const effectiveMeta = meta ?? (cachedMeta && cachedMeta.epoch === ctx.epoch ? cachedMeta.meta : null);
  if (typeof effectiveMeta?.accountSwitchSeq === "number" && Number.isSafeInteger(effectiveMeta.accountSwitchSeq) && effectiveMeta.accountSwitchSeq >= 0) {
    out.accountSwitchSeq = effectiveMeta.accountSwitchSeq;
  }
  if (typeof effectiveMeta?.authGeneration === "number" && Number.isSafeInteger(effectiveMeta.authGeneration) && effectiveMeta.authGeneration >= 0) {
    out.authGeneration = effectiveMeta.authGeneration;
  }
  return out;
}

let speakingKvChain: Promise<unknown> = Promise.resolve();
export function enqueueSpeakingKvWrite<T>(task: () => Promise<T>): Promise<T> {
  const next = speakingKvChain.catch(() => undefined).then(task);
  speakingKvChain = next.catch(() => undefined);
  return next;
}
