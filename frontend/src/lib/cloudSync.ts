// 学习进度自动云同步（桌面端 + 手机网页端统一状态）。
// 桌面端走本地后端 HTTP（/local/sync/*），不改 Electron preload；
// 网页端直连服务器，通过轻量探测感知桌面同步来的更新并刷新首屏/页面缓存。
// 界面文案保持小白友好，不暴露任何技术术语。
import { reactive, watch } from "vue";
import * as apiMod from "./api";
import { api } from "./api";
import { authState, initAuth, registerBeforeLogout } from "./auth";
import { IS_WEB, webJson } from "../web/session";
import { invalidateSeeds } from "../web/prefetch";
import { flushRecords, syncState as webDraftSync } from "../web/records";

export type SyncUiState = "guest" | "idle" | "syncing" | "synced" | "offline";

export interface SyncDraftEntry {
  kind: "exam-draft" | "writing-draft";
  id: string;
  updatedAt: string;
  data: any;
}

export interface SyncDraftReceipt {
  kind: "exam-draft" | "writing-draft";
  id: string;
  savedAt: number;
  updatedAt?: string;
  version?: string;
  deleted?: boolean;
  revision?: number;
}

export interface DesktopDraftPushOptions {
  keepalive?: boolean;
  /** 显式单调时间戳（毫秒），用于清除标记 data=null 时避免受同毫秒或系统时钟回拨影响 */
  updatedAt?: number;
}

export interface DesktopSyncResponse {
  supported?: boolean;
  state?: string;
  syncing?: boolean;
  lastSyncAt?: string | null;
  pendingChanges?: boolean;
  accountId?: string | null;
  revision?: number;
  dataVersion?: number;
  accountSwitchSeq?: number;
  drafts?: SyncDraftEntry[];
  receiptProtocol?: number;
  syncedDrafts?: SyncDraftReceipt[];
  synced?: boolean;
  pulled?: boolean;
  pushed?: boolean;
  switchedAccount?: boolean;
}

export const cloudSync = reactive({
  supported: true,
  state: "guest" as SyncUiState,
  syncing: false,
  lastSyncAt: 0,
  pendingChanges: false,
  dataVersion: 0,
  accountSwitchSeq: 0,
  tick: 0,
  receiptTick: 0
});

const EXAM_PREFIX = "trainer.exam.v1:";
const WRITE_PREFIX = "trainer.write.v1:";
const DRAFT_OWNER_KEY = "trainer.draft.owner.v1";
const DRAFT_SESSION_KEY = "trainer.draft.session.v1";
const DRAFT_SYNCED_KEY = "trainer.draft.synced.v1";

function fnv1a(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

function stableStringify(val: unknown): string {
  if (val === null || typeof val !== "object") return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map((x) => (x === undefined ? "null" : stableStringify(x))).join(",")}]`;
  const obj = val as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

function fnv1a32(input: string, seed: number): string {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function draftVersionToken(kind: "exam-draft" | "writing-draft", data: unknown): string {
  if (data === null || data === undefined) return "deleted";
  const payload = `${kind}\0${stableStringify(data)}`;
  return `v1:${fnv1a32(payload, 0x811c9dc5)}${fnv1a32(payload, 0x9e3779b1)}`;
}

// ------------------------------------------------------------ 桌面端回执回调与后台接纳阶段跟踪
type ReceiptSyncHook = {
  onSynced?: (kind: "exam-draft" | "writing-draft", id: string, savedAt: number, owner: string | null, meta?: { version?: string; revision?: number }) => void;
  onCleared?: (kind: "exam-draft" | "writing-draft", id: string, owner: string | null, clearedAt?: number) => void;
  onTombstoneObserved?: (kind: "exam-draft" | "writing-draft", id: string, owner: string | null, clearedAt: number) => void;
  onStageChanged?: () => void;
};

let receiptHooks: ReceiptSyncHook = {};

export function configureDesktopReceiptSync(hooks: ReceiptSyncHook) {
  receiptHooks = { ...receiptHooks, ...hooks };
}

function receiptStorageKey(kind: "exam-draft" | "writing-draft", id: string): string {
  return `${kind === "writing-draft" ? "w" : "e"}:${id}`;
}

function bumpReceiptTick() {
  cloudSync.receiptTick += 1;
  receiptHooks.onStageChanged?.();
}

function writeSyncedReceiptDirect(
  kind: "exam-draft" | "writing-draft",
  id: string,
  savedAt: number,
  owner: string,
  meta?: { version?: string; revision?: number }
) {
  if (typeof localStorage === "undefined" || !owner.startsWith("acct:") || !Number.isFinite(savedAt) || savedAt <= 0) return;
  try {
    if (localStorage.getItem(DRAFT_OWNER_KEY) !== owner) return;
    let parsed: { owner?: string; items?: Record<string, number>; versions?: Record<string, { savedAt: number; version?: string; revision?: number }> } = {};
    const raw = localStorage.getItem(DRAFT_SYNCED_KEY);
    if (raw) {
      try {
        const tmp = JSON.parse(raw);
        if (tmp && typeof tmp === "object" && tmp.owner === owner && tmp.items && typeof tmp.items === "object") {
          parsed = tmp;
        }
      } catch { /* ignore */ }
    }
    const items = { ...(parsed.items || {}) };
    const versions = { ...(parsed.versions || {}) };
    const rk = receiptStorageKey(kind, id);
    const prevTs = Number(items[rk]) || 0;
    if (prevTs > savedAt) return;
    const prevDetail = versions[rk];
    if (prevTs === savedAt && meta?.version && prevDetail?.version && prevDetail.version !== meta.version) {
      let localObj: unknown = undefined;
      try { localObj = JSON.parse(localStorage.getItem(draftKey(kind, id)) || "null"); } catch { /* ignore */ }
      if (localObj && draftVersionToken(kind, localObj) === prevDetail.version) return;
    }
    items[rk] = savedAt;
    versions[rk] = {
      savedAt,
      ...(meta?.version ? { version: meta.version } : {}),
      ...(meta?.revision !== undefined && Number.isSafeInteger(meta.revision) && meta.revision >= 0 ? { revision: meta.revision } : {})
    };
    localStorage.setItem(DRAFT_SYNCED_KEY, JSON.stringify({ owner, items, versions }));
  } catch { /* ignore */ }
}

function clearSyncedReceiptDirect(kind: "exam-draft" | "writing-draft", id: string, owner: string, maxSavedAt?: number) {
  if (typeof localStorage === "undefined" || !owner.startsWith("acct:")) return;
  try {
    const raw = localStorage.getItem(DRAFT_SYNCED_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || parsed.owner !== owner || !parsed.items) return;
    const rk = receiptStorageKey(kind, id);
    if (!(rk in parsed.items) && !(parsed.versions && rk in parsed.versions)) return;
    if (maxSavedAt !== undefined && Number.isFinite(maxSavedAt) && maxSavedAt > 0) {
      const prevTs = Math.max(Number(parsed.items[rk]) || 0, Number(parsed.versions?.[rk]?.savedAt) || 0);
      if (prevTs > maxSavedAt) return;
    }
    delete parsed.items[rk];
    if (parsed.versions) delete parsed.versions[rk];
    localStorage.setItem(DRAFT_SYNCED_KEY, JSON.stringify(parsed));
  } catch { /* ignore */ }
}

function recordRemoteDraftReceipt(
  kind: "exam-draft" | "writing-draft",
  id: string,
  savedAt: number,
  owner: string,
  meta?: { version?: string; revision?: number }
) {
  if (receiptHooks.onSynced) {
    receiptHooks.onSynced(kind, id, savedAt, owner, meta);
  } else {
    writeSyncedReceiptDirect(kind, id, savedAt, owner, meta);
  }
  bumpReceiptTick();
}

function clearRemoteDraftReceipt(kind: "exam-draft" | "writing-draft", id: string, owner: string, maxSavedAt?: number) {
  if (receiptHooks.onCleared) {
    receiptHooks.onCleared(kind, id, owner, maxSavedAt);
  } else {
    clearSyncedReceiptDirect(kind, id, owner, maxSavedAt);
  }
  bumpReceiptTick();
}

// 按真实归属账号/题型/题号仅在内存维护已观察到的草稿与删除标记时序（不落盘、不含敏感信息、严禁跨账号传递）
interface PendingDesktopClear {
  kind: "exam-draft" | "writing-draft";
  id: string;
  owner: string;
  ownerId: string;
  ts: number;
}
const knownLiveDraftTs = new Map<string, number>();
const knownClearedDraftTs = new Map<string, number>();
const pendingDesktopClears = new Map<string, PendingDesktopClear>();

function draftTimelineKey(owner: string | null, kind: "exam-draft" | "writing-draft", id: string): string {
  return `${owner || "guest"}\0${kind}\0${id}`;
}

function clearAccountTimeline() {
  knownLiveDraftTs.clear();
  knownClearedDraftTs.clear();
  pendingDesktopClears.clear();
}

function noteLiveDraftTs(owner: string | null, kind: "exam-draft" | "writing-draft", id: string, ts: number) {
  if (!Number.isFinite(ts) || ts <= 0) return;
  const sk = draftTimelineKey(owner, kind, id);
  const prev = knownLiveDraftTs.get(sk) || 0;
  if (ts > prev) knownLiveDraftTs.set(sk, ts);
  const pendingClear = pendingDesktopClears.get(sk);
  if (pendingClear && pendingClear.ts <= ts) pendingDesktopClears.delete(sk);
}

function noteClearedDraftTs(
  owner: string | null,
  kind: "exam-draft" | "writing-draft",
  id: string,
  ts: number,
  notifyDrafts = true
) {
  if (!Number.isFinite(ts) || ts <= 0) return;
  const sk = draftTimelineKey(owner, kind, id);
  const prev = knownClearedDraftTs.get(sk) || 0;
  if (ts > prev) knownClearedDraftTs.set(sk, ts);
  const live = knownLiveDraftTs.get(sk) || 0;
  if (live <= ts) knownLiveDraftTs.delete(sk);
  if (notifyDrafts) {
    receiptHooks.onTombstoneObserved?.(kind, id, owner, ts);
  }
}

function readLocalDraftTsForScope(owner: string | null, kind: "exam-draft" | "writing-draft", id: string): number {
  if (typeof localStorage === "undefined") return 0;
  try {
    const storedOwner = localStorage.getItem(DRAFT_OWNER_KEY);
    if (owner && owner.startsWith("acct:")) {
      if (storedOwner && storedOwner !== owner) return 0;
    } else if (storedOwner?.startsWith("acct:")) {
      return 0;
    }
    const raw = localStorage.getItem(draftKey(kind, id));
    if (!raw) return 0;
    return savedAtOf(JSON.parse(raw));
  } catch {
    return 0;
  }
}

/** 供 drafts.ts 按真实归属账号/题型/题号查询本端已观察到的草稿与删除标记时间 */
export function getKnownDesktopDraftTimestamp(
  kind: "exam-draft" | "writing-draft",
  id: string,
  owner?: string | null
): { liveTs: number; clearedTs: number } {
  const scope = owner ?? expectedDraftOwner() ?? "guest";
  const sk = draftTimelineKey(scope, kind, id);
  return {
    liveTs: knownLiveDraftTs.get(sk) || 0,
    clearedTs: knownClearedDraftTs.get(sk) || 0
  };
}

type DesktopBackgroundStage = "pending" | "accepted" | "failed";
interface DesktopDraftStageEntry {
  owner: string;
  savedAt: number;
  version: string;
  stage: DesktopBackgroundStage;
}
const desktopDraftStages = new Map<string, DesktopDraftStageEntry>();

function setDesktopDraftStage(
  kind: "exam-draft" | "writing-draft",
  id: string,
  owner: string | null,
  savedAt: number,
  version: string,
  stage: DesktopBackgroundStage
) {
  if (!owner || !owner.startsWith("acct:") || savedAt <= 0) return;
  const k = `${kind}:${id}`;
  const prev = desktopDraftStages.get(k);
  if (prev && prev.owner === owner && prev.savedAt === savedAt && prev.version === version && prev.stage === stage) {
    return;
  }
  desktopDraftStages.set(k, { owner, savedAt, version, stage });
  bumpReceiptTick();
}

function clearDesktopDraftStages() {
  if (!desktopDraftStages.size) return;
  desktopDraftStages.clear();
  bumpReceiptTick();
}

/** 区分桌面后台接纳阶段（本机 local_only / 桌面后台已收 desktop_queued / 交接失败 desktop_failed；绝不等同于远端确认） */
export function getDesktopDraftStage(
  kind: "exam-draft" | "writing-draft",
  id: string,
  savedAt: number,
  owner: string | null,
  draftData?: unknown
): "desktop_queued" | "desktop_failed" | "local_only" {
  void cloudSync.receiptTick;
  if (!owner || !owner.startsWith("acct:") || savedAt <= 0) return "local_only";
  const entry = desktopDraftStages.get(`${kind}:${id}`);
  if (!entry || entry.owner !== owner || entry.savedAt !== savedAt) return "local_only";
  let version = "";
  if (draftData !== undefined) {
    version = draftVersionToken(kind, draftData);
  } else if (typeof localStorage !== "undefined") {
    try {
      const raw = localStorage.getItem(draftKey(kind, id));
      if (raw) version = draftVersionToken(kind, JSON.parse(raw));
    } catch { /* ignore */ }
  }
  if (version && entry.version && entry.version !== version) return "local_only";
  if (entry.stage === "accepted") return "desktop_queued";
  if (entry.stage === "failed") return "desktop_failed";
  return "local_only";
}

function currentAccountId(): string | null {
  if (authState.status !== "signedIn" && authState.status !== "offline") return null;
  const id = authState.user?.id;
  return id != null && String(id).trim() ? String(id).trim() : null;
}

function expectedDraftOwner(): string | null {
  const st = authState.status;
  if (st === "checking") return null;
  if (st === "signedIn" || st === "offline") {
    const id = currentAccountId();
    if (id) return `acct:${id}`;
    const phone = String(authState.user?.phone || "").trim();
    if (phone) return `acct:p-${fnv1a(phone)}`;
    return "acct:unknown";
  }
  if (st === "expired") return "expired";
  if (st === "guest") return "guest";
  return null;
}

function isLocalDraftStoreForeign(): boolean {
  if (typeof localStorage === "undefined") return false;
  let owner: string | null = null;
  let session: string | null = null;
  try {
    owner = localStorage.getItem(DRAFT_OWNER_KEY);
    session = localStorage.getItem(DRAFT_SESSION_KEY);
  } catch {
    return true;
  }
  const expected = expectedDraftOwner();
  if (expected === "acct:unknown" || expected === "expired") return true;
  if (expected === null) return Boolean(owner?.startsWith("acct:"));
  if (expected === "guest") return Boolean(owner?.startsWith("acct:"));
  if (expected.startsWith("acct:")) {
    if (owner?.startsWith("acct:") && owner !== expected) return true;
    if (session && !session.startsWith(`${expected}:`)) return true;
  }
  return false;
}

function isLocalDraftStoreExplicitlyOwnedBy(accountId: string | null): boolean {
  if (!accountId || typeof localStorage === "undefined") return false;
  if (isLocalDraftStoreForeign()) return false;
  try {
    return localStorage.getItem(DRAFT_OWNER_KEY) === `acct:${accountId}`;
  } catch {
    return false;
  }
}

/** 生成面向考生的极简中文状态文案（纯函数，单测覆盖） */
export function syncStatusText(
  signedIn: boolean,
  state: SyncUiState,
  lastSyncAt: number,
  now = Date.now(),
  pendingDrafts = false,
  draftFailed = false
): string {
  if (!signedIn || state === "guest") return "登录后电脑和手机自动同步学习进度";
  if (state === "syncing" || pendingDrafts) return "正在同步学习进度…";
  if (state === "offline" || draftFailed) return "网络恢复后自动同步";
  if (lastSyncAt > 0) {
    const diff = Math.max(0, now - lastSyncAt);
    if (diff < 60_000) return "学习进度已自动同步 · 刚刚";
    if (diff < 3_600_000) return `学习进度已自动同步 · ${Math.floor(diff / 60_000)} 分钟前`;
    if (diff < 86_400_000) return `学习进度已自动同步 · ${Math.floor(diff / 3_600_000)} 小时前`;
    return `学习进度已自动同步 · ${Math.floor(diff / 86_400_000)} 天前`;
  }
  return "学习进度已开启自动同步";
}

export function currentSyncText(now = Date.now()): string {
  void cloudSync.tick;
  const signedIn = authState.status === "signedIn" || authState.status === "offline";
  const st: SyncUiState = authState.status === "offline" ? "offline" : cloudSync.state;
  const pendingDrafts = IS_WEB && webDraftSync.pending > 0;
  const draftFailed = IS_WEB && webDraftSync.failed;
  const lastAt = IS_WEB ? Math.max(cloudSync.lastSyncAt, webDraftSync.lastOkAt) : cloudSync.lastSyncAt;
  return syncStatusText(signedIn, st, lastAt, now, pendingDrafts, draftFailed);
}

function draftKey(kind: "exam-draft" | "writing-draft", id: string) {
  return (kind === "exam-draft" ? EXAM_PREFIX : WRITE_PREFIX) + id;
}

function savedAtOf(data: any): number {
  const n = data && typeof data === "object" ? Number(data.savedAt) : NaN;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function collectLocalDrafts(): SyncDraftEntry[] {
  const out: SyncDraftEntry[] = [];
  if (typeof localStorage === "undefined") return out;
  if (isLocalDraftStoreForeign()) return out;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) || "";
      let kind: "exam-draft" | "writing-draft" | null = null;
      let id = "";
      if (k.startsWith(EXAM_PREFIX) && k.length > EXAM_PREFIX.length) {
        kind = "exam-draft";
        id = k.slice(EXAM_PREFIX.length);
      } else if (k.startsWith(WRITE_PREFIX) && k.length > WRITE_PREFIX.length) {
        kind = "writing-draft";
        id = k.slice(WRITE_PREFIX.length);
      }
      if (!kind) continue;
      const raw = localStorage.getItem(k);
      if (!raw) continue;
      let parsed: any = null;
      try { parsed = JSON.parse(raw); } catch { continue; }
      const ts = savedAtOf(parsed) || Date.now();
      out.push({ kind, id, updatedAt: new Date(ts).toISOString(), data: parsed });
    }
  } catch { /* localStorage 不可用时跳过 */ }
  return out;
}

function isDraftStorageKey(k: string): boolean {
  return k.startsWith(EXAM_PREFIX) || k.startsWith(WRITE_PREFIX) || k === DRAFT_SYNCED_KEY;
}

function purgeLocalDraftKeysDetailed(): { complete: boolean; removed: boolean; remaining: number; error: boolean } {
  if (typeof localStorage === "undefined") return { complete: true, removed: false, remaining: 0, error: false };
  const keys: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) || "";
      if (isDraftStorageKey(k)) keys.push(k);
    }
  } catch {
    return { complete: false, removed: false, remaining: -1, error: true };
  }
  let removed = false;
  let hadError = false;
  for (const k of keys) {
    try {
      localStorage.removeItem(k);
      removed = true;
    } catch {
      hadError = true;
    }
  }
  let remaining = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) || "";
      if (isDraftStorageKey(k)) remaining += 1;
    }
    if (remaining === 0) {
      for (const k of keys) {
        if (localStorage.getItem(k) !== null) remaining += 1;
      }
    }
  } catch {
    return { complete: false, removed, remaining: -1, error: true };
  }
  return { complete: !hadError && remaining === 0, removed, remaining, error: hadError };
}

export function applyRemoteDrafts(
  drafts: SyncDraftEntry[] | undefined,
  resetAll = false,
  targetAccountId: string | null = null
): boolean {
  if (typeof localStorage === "undefined") return false;
  let storedOwner: string | null = null;
  let storedSession: string | null = null;
  try {
    storedOwner = localStorage.getItem(DRAFT_OWNER_KEY);
    storedSession = localStorage.getItem(DRAFT_SESSION_KEY);
  } catch {
    return false;
  }

  const expected = expectedDraftOwner();
  if (expected === "acct:unknown" || expected === "expired" || expected === "guest") return false;
  if (expected === null && storedOwner?.startsWith("acct:")) return false;
  const normalizedTarget = targetAccountId != null && String(targetAccountId).trim() ? String(targetAccountId).trim() : null;
  if (normalizedTarget && expected && expected.startsWith("acct:") && !expected.startsWith("acct:p-") && expected !== `acct:${normalizedTarget}`) {
    return false;
  }
  const targetOwner = normalizedTarget
    ? `acct:${normalizedTarget}`
    : (expected && expected.startsWith("acct:") ? expected : null);

  if (storedOwner?.startsWith("acct:") && (!targetOwner || storedOwner !== targetOwner)) {
    // 仍归属旧账号（如 purge_failed 保留旧归属）：非切号直接拒绝；切号必须完整清理旧草稿并重标归属，清理失败严禁混写
    if (!resetAll) return false;
    const purge = purgeLocalDraftKeysDetailed();
    if (!purge.complete) return false;
    if (targetOwner) {
      try { localStorage.setItem(DRAFT_OWNER_KEY, targetOwner); } catch { return false; }
    }
  } else if (targetOwner && storedOwner === targetOwner) {
    // localStorage 已干净归属当前目标账号（例如切号离线期间写入的新稿）：校验会话未失效后按时间戳合并，绝不用空列表抹掉新稿
    if (storedSession && !storedSession.startsWith(`${targetOwner}:`)) return false;
  } else if (resetAll) {
    // 无归属或游客态切号：先完整清理旧草稿，失败则阻断写入
    const purge = purgeLocalDraftKeysDetailed();
    if (!purge.complete) return false;
    if (targetOwner) {
      try { localStorage.setItem(DRAFT_OWNER_KEY, targetOwner); } catch { return false; }
    }
  }

  const effectiveOwnerScope = targetOwner || (storedOwner?.startsWith("acct:") ? storedOwner : "guest");
  const isAccountReset = Boolean(resetAll && storedOwner !== targetOwner);
  if (isAccountReset) {
    clearAccountTimeline();
  }

  if (!Array.isArray(drafts) || !drafts.length) return true;
  try {
    for (const d of drafts) {
      if (!d || (d.kind !== "exam-draft" && d.kind !== "writing-draft") || !d.id) continue;
      const k = draftKey(d.kind, d.id);
      const sk = draftTimelineKey(effectiveOwnerScope, d.kind, d.id);
      let local: any = null;
      try { local = JSON.parse(localStorage.getItem(k) || "null"); } catch { /* */ }
      const localTs = savedAtOf(local);
      const remoteTs = Math.max(savedAtOf(d.data), Date.parse(d.updatedAt || "0") || 0);
      if (d.data === null) {
        if (remoteTs > 0) {
          noteClearedDraftTs(effectiveOwnerScope, d.kind, d.id, remoteTs, true);
          const pendingClear = pendingDesktopClears.get(sk);
          if (pendingClear && remoteTs >= pendingClear.ts) pendingDesktopClears.delete(sk);
        }
        if (local && localTs <= remoteTs) {
          localStorage.removeItem(k);
          if (targetOwner) clearRemoteDraftReceipt(d.kind, d.id, targetOwner, remoteTs > 0 ? remoteTs : undefined);
        }
      } else {
        const localClearedTs = isAccountReset ? 0 : (knownClearedDraftTs.get(sk) || 0);
        if (!local && localClearedTs > 0 && remoteTs <= localClearedTs) {
          // 本账号已确认清除该草稿且远端版本不晚于清除时间：拒绝复活旧稿
          continue;
        }
        if (!local || remoteTs > localTs) {
          localStorage.setItem(k, JSON.stringify(d.data));
          if (remoteTs > 0) {
            noteLiveDraftTs(effectiveOwnerScope, d.kind, d.id, remoteTs);
            if (remoteTs > localClearedTs) knownClearedDraftTs.delete(sk);
          }
        } else if (localTs > 0) {
          noteLiveDraftTs(effectiveOwnerScope, d.kind, d.id, localTs);
        }
      }
    }
  } catch {
    return false;
  }
  return true;
}

function collectPendingClearsForAccount(accountId: string | null, liveDrafts: SyncDraftEntry[]): SyncDraftEntry[] {
  if (!accountId || currentAccountId() !== accountId || !isLocalDraftStoreExplicitlyOwnedBy(accountId)) return [];
  const liveMap = new Map<string, number>();
  for (const d of liveDrafts) {
    liveMap.set(`${d.kind}:${d.id}`, savedAtOf(d.data) || (Date.parse(d.updatedAt || "0") || 0));
  }
  const out: SyncDraftEntry[] = [];
  for (const [sk, p] of [...pendingDesktopClears.entries()]) {
    if (p.ownerId !== accountId) continue;
    const liveTs = liveMap.get(`${p.kind}:${p.id}`) || 0;
    if (liveTs >= p.ts) {
      pendingDesktopClears.delete(sk);
      continue;
    }
    out.push({ kind: p.kind, id: p.id, updatedAt: new Date(p.ts).toISOString(), data: null });
  }
  return out;
}

function collectLocalDraftsWithPendingClears(accountId: string | null): SyncDraftEntry[] {
  const live = collectLocalDrafts();
  const clears = collectPendingClearsForAccount(accountId, live);
  return clears.length ? [...live, ...clears] : live;
}

function getUnreflectedOwnedDrafts(remoteDrafts: SyncDraftEntry[] | undefined, accountId: string | null): SyncDraftEntry[] {
  if (!Array.isArray(remoteDrafts) || !accountId) return [];
  if (currentAccountId() !== accountId || !isLocalDraftStoreExplicitlyOwnedBy(accountId)) return [];
  const local = collectLocalDraftsWithPendingClears(accountId);
  if (!local.length) return [];
  const remoteMap = new Map<string, { hasData: boolean; ts: number; version: string }>();
  for (const d of remoteDrafts) {
    if (!d || (d.kind !== "exam-draft" && d.kind !== "writing-draft") || !d.id) continue;
    const ts = Math.max(savedAtOf(d.data), Date.parse(d.updatedAt || "0") || 0);
    remoteMap.set(`${d.kind}:${d.id}`, {
      hasData: d.data !== null,
      ts,
      version: d.data !== null ? draftVersionToken(d.kind, d.data) : "deleted"
    });
  }
  return local.filter((ld) => {
    const rd = remoteMap.get(`${ld.kind}:${ld.id}`);
    const localTs = savedAtOf(ld.data) || (Date.parse(ld.updatedAt || "0") || 0);
    if (ld.data === null) {
      if (!rd) return true;
      if (rd.hasData && rd.ts < localTs) return true;
      if (!rd.hasData && rd.ts < localTs) return true;
      return false;
    }
    const localVer = draftVersionToken(ld.kind, ld.data);
    if (!rd || !rd.hasData) return true;
    if (rd.ts < localTs) return true;
    if (rd.ts === localTs && rd.version !== localVer) return true;
    return false;
  });
}

function getUnconfirmedOwnedDrafts(syncedDrafts: SyncDraftReceipt[] | undefined, accountId: string | null): SyncDraftEntry[] {
  if (!Array.isArray(syncedDrafts) || !accountId) return [];
  if (currentAccountId() !== accountId || !isLocalDraftStoreExplicitlyOwnedBy(accountId)) return [];
  const local = collectLocalDrafts();
  if (!local.length) return [];
  const confirmedMap = new Map<string, SyncDraftReceipt>();
  for (const r of syncedDrafts) {
    if (!r || (r.kind !== "exam-draft" && r.kind !== "writing-draft") || !r.id) continue;
    confirmedMap.set(`${r.kind}:${r.id}`, r);
  }
  return local.filter((ld) => {
    const r = confirmedMap.get(`${ld.kind}:${ld.id}`);
    if (!r || r.deleted) return true;
    const localTs = savedAtOf(ld.data);
    const localVer = draftVersionToken(ld.kind, ld.data);
    if (r.savedAt !== localTs) return true;
    if (r.version && r.version !== localVer) return true;
    return false;
  });
}

function recordDesktopBackgroundEntries(drafts: SyncDraftEntry[] | undefined, accountId: string | null) {
  if (!Array.isArray(drafts) || !accountId) return;
  if (currentAccountId() !== accountId || isLocalDraftStoreForeign()) return;
  const owner = `acct:${accountId}`;
  for (const d of drafts) {
    if (!d || (d.kind !== "exam-draft" && d.kind !== "writing-draft") || !d.id) continue;
    if (d.data === null) {
      const delTs = Date.parse(d.updatedAt || "0") || 0;
      if (delTs > 0) {
        noteClearedDraftTs(owner, d.kind, d.id, delTs, true);
        const sk = draftTimelineKey(owner, d.kind, d.id);
        const pendingClear = pendingDesktopClears.get(sk);
        if (pendingClear && delTs >= pendingClear.ts) pendingDesktopClears.delete(sk);
      }
      continue;
    }
    const ts = savedAtOf(d.data);
    if (ts <= 0) continue;
    noteLiveDraftTs(owner, d.kind, d.id, ts);
    setDesktopDraftStage(d.kind, d.id, owner, ts, draftVersionToken(d.kind, d.data), "accepted");
  }
}

function applyDesktopReceipts(
  res: DesktopSyncResponse,
  resAccountId: string | null,
  opts: { fromSyncNow?: boolean; reqAccountId?: string | null; sentDrafts?: SyncDraftEntry[] } = {}
) {
  const effectiveAccountId = resAccountId ?? (opts.fromSyncNow && opts.reqAccountId ? opts.reqAccountId : null);
  if (!effectiveAccountId) return;
  if (currentAccountId() !== effectiveAccountId || isLocalDraftStoreForeign() || !isLocalDraftStoreExplicitlyOwnedBy(effectiveAccountId)) {
    return;
  }
  const owner = `acct:${effectiveAccountId}`;

  // 1) 新版桌面后台（明确携带 receiptProtocol=1 或 syncedDrafts）：只认远端真实确认回执
  if (res.receiptProtocol === 1 || Array.isArray(res.syncedDrafts)) {
    if (!resAccountId) return;
    for (const r of res.syncedDrafts || []) {
      if (!r || (r.kind !== "exam-draft" && r.kind !== "writing-draft") || !r.id) continue;
      if (r.deleted) {
        const delTs = Math.max(Number(r.savedAt) || 0, Date.parse(r.updatedAt || "0") || 0);
        clearRemoteDraftReceipt(r.kind, r.id, owner, delTs > 0 ? delTs : undefined);
        if (delTs > 0) {
          noteClearedDraftTs(owner, r.kind, r.id, delTs, true);
          const sk = draftTimelineKey(owner, r.kind, r.id);
          const pendingClear = pendingDesktopClears.get(sk);
          if (pendingClear && delTs >= pendingClear.ts) pendingDesktopClears.delete(sk);
        }
      } else if (Number.isFinite(Number(r.savedAt)) && Number(r.savedAt) > 0) {
        noteLiveDraftTs(owner, r.kind, r.id, Number(r.savedAt));
        recordRemoteDraftReceipt(r.kind, r.id, Number(r.savedAt), owner, {
          ...(r.version ? { version: r.version } : {}),
          ...(r.revision !== undefined ? { revision: r.revision } : {})
        });
      }
    }
    return;
  }

  // 2) 兼容 0.3.3 桌面后台（返回 drafts 数组但无 syncedDrafts 字段）：仅在本次确实远端同步完成且无待传变更时按条目精确回执
  if (Array.isArray(res.drafts)) {
    if (!resAccountId || !res.synced || res.state !== "synced" || res.pendingChanges || res.syncing) return;
    for (const d of res.drafts) {
      if (!d || (d.kind !== "exam-draft" && d.kind !== "writing-draft") || !d.id) continue;
      if (d.data === null) {
        const delTs = Date.parse(d.updatedAt || "0") || 0;
        clearRemoteDraftReceipt(d.kind, d.id, owner, delTs > 0 ? delTs : undefined);
        if (delTs > 0) noteClearedDraftTs(owner, d.kind, d.id, delTs, true);
      } else {
        const ts = savedAtOf(d.data);
        if (ts > 0) {
          noteLiveDraftTs(owner, d.kind, d.id, ts);
          recordRemoteDraftReceipt(d.kind, d.id, ts, owner, {
            version: draftVersionToken(d.kind, d.data),
            ...(res.revision !== undefined ? { revision: res.revision } : {})
          });
        }
      }
    }
    return;
  }

  // 3) 兼容仅返回极简 { synced: true, state: "synced", pendingChanges: false } 且未回传 drafts 字段的旧版接口/测试替身：
  // 仅限 POST /local/sync/now 且本次请求明确附带了本账号草稿时，只回执本次实际发送的草稿版本
  if (
    opts.fromSyncNow &&
    Array.isArray(opts.sentDrafts) &&
    opts.sentDrafts.length > 0 &&
    res.synced === true &&
    res.state === "synced" &&
    !res.pendingChanges &&
    !res.syncing &&
    !res.switchedAccount
  ) {
    for (const sd of opts.sentDrafts) {
      if (!sd || (sd.kind !== "exam-draft" && sd.kind !== "writing-draft") || !sd.id || sd.data === null) continue;
      const ts = savedAtOf(sd.data);
      if (ts > 0) {
        recordRemoteDraftReceipt(sd.kind, sd.id, ts, owner, {
          version: draftVersionToken(sd.kind, sd.data),
          ...(res.revision !== undefined ? { revision: res.revision } : {})
        });
      }
    }
  }
}

async function refreshActiveViews() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("trainer-cloud-synced"));
  await Promise.allSettled([
    import("./coach").then((m) => m.loadCoach(true)),
    import("./library").then((m) => m.loadLibrary(true)),
    import("./speaking").then((m) => m.loadSpeaking(true))
  ]);
}

// ------------------------------------------------------------ 桌面端本地草稿同步
interface PendingDesktopDraft {
  kind: "exam-draft" | "writing-draft";
  id: string;
  data: any;
  ts: number;
  version: string;
  ownerId: string | null;
  capturedSeq: number;
  capturedAuthSeq: number;
  timer: ReturnType<typeof setTimeout> | null;
}

interface DispatchedDesktopDraft {
  version: string;
  ownerId: string | null;
  switchSeq: number;
  authSeq: number;
  status: "in_flight" | "accepted" | "failed";
}

const pendingDesktopDrafts = new Map<string, PendingDesktopDraft>();
const lastDispatchedDesktopDraft = new Map<string, DispatchedDesktopDraft>();
let authTransitionSeq = 0;
let latestDesktopReqSeq = 0;
let latestDesktopSyncSeq = 0;
let latestDesktopRespSeq = 0;
let latestStatusReqSeq = 0;
let activeDesktopSyncs = 0;
let confirmedAccountId: string | null = null;
let lastSignedInAccountId: string | null = null;
let desktopAuthChain: Promise<void> = Promise.resolve();
let desktopTriggerChain: Promise<void> = Promise.resolve();

export function cancelPendingDesktopDrafts() {
  for (const p of pendingDesktopDrafts.values()) {
    if (p.timer) clearTimeout(p.timer);
    p.timer = null;
  }
  pendingDesktopDrafts.clear();
  lastDispatchedDesktopDraft.clear();
  clearDesktopDraftStages();
}

function resolveDesktopApiBase(): string {
  const fromTrainer = typeof window !== "undefined" ? (window as any).trainer?.apiBase : undefined;
  if (typeof fromTrainer === "string" && fromTrainer) return fromTrainer;
  const fromMod = (apiMod as any).API_BASE;
  if (typeof fromMod === "string" && fromMod) return fromMod;
  return "http://127.0.0.1:28080/api";
}

const DESKTOP_KEEPALIVE_MAX_BYTES = 60_000;
const desktopUtf8Encoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;
let inFlightDesktopKeepaliveBytes = 0;

function desktopUtf8ByteLength(str: string): number {
  if (!str) return 0;
  if (desktopUtf8Encoder) return desktopUtf8Encoder.encode(str).byteLength;
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

class DesktopKeepaliveHttpError extends Error {}

function sendDesktopDraftRequest(body: Record<string, unknown>, keepalive: boolean): Promise<unknown> {
  if (keepalive && typeof fetch === "function") {
    const raw = JSON.stringify(body);
    const bytes = desktopUtf8ByteLength(raw);
    if (bytes <= DESKTOP_KEEPALIVE_MAX_BYTES && inFlightDesktopKeepaliveBytes + bytes <= DESKTOP_KEEPALIVE_MAX_BYTES) {
      const url = `${resolveDesktopApiBase()}/local/sync/drafts`;
      inFlightDesktopKeepaliveBytes += bytes;
      try {
        return fetch(url, {
          method: "PUT",
          keepalive: true,
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: raw
        })
          .then(
            async (res) => {
              const j = await res.json().catch(() => null);
              if (!res.ok || !j || String(j.code) !== "200") {
                throw new DesktopKeepaliveHttpError(j?.msg || `HTTP ${res.status}`);
              }
              return j.data;
            },
            (err) => {
              // 浏览器 keepalive 配额拒收（TypeError）等非业务响应错误时，平滑回退普通 api.put，避免误丢待传草稿
              if (err instanceof DesktopKeepaliveHttpError) throw err;
              return api.put("/local/sync/drafts", body);
            }
          )
          .finally(() => {
            inFlightDesktopKeepaliveBytes = Math.max(0, inFlightDesktopKeepaliveBytes - bytes);
          });
      } catch {
        inFlightDesktopKeepaliveBytes = Math.max(0, inFlightDesktopKeepaliveBytes - bytes);
        // 同步异常回退普通请求
      }
    }
  }
  return api.put("/local/sync/drafts", body);
}

function dispatchDesktopDraft(entry: PendingDesktopDraft, keepalive: boolean) {
  const k = `${entry.kind}:${entry.id}`;
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  if (pendingDesktopDrafts.get(k) === entry) {
    pendingDesktopDrafts.delete(k);
  }
  if (
    entry.capturedAuthSeq !== authTransitionSeq ||
    cloudSync.accountSwitchSeq !== entry.capturedSeq ||
    authState.status === "expired" ||
    currentAccountId() !== entry.ownerId ||
    isLocalDraftStoreForeign()
  ) {
    return;
  }

  // 重复生命周期事件（beforeunload -> pagehide -> visibilitychange:hidden -> unmount）去重：
  // 同一账号/代次/版本的在途或已接纳请求不重复发送；若上次失败则允许重发恢复
  const prev = lastDispatchedDesktopDraft.get(k);
  if (
    prev &&
    prev.ownerId === entry.ownerId &&
    prev.switchSeq === entry.capturedSeq &&
    prev.authSeq === entry.capturedAuthSeq &&
    prev.version === entry.version &&
    (prev.status === "in_flight" || prev.status === "accepted")
  ) {
    return;
  }

  const record: DispatchedDesktopDraft = {
    version: entry.version,
    ownerId: entry.ownerId,
    switchSeq: entry.capturedSeq,
    authSeq: entry.capturedAuthSeq,
    status: "in_flight"
  };
  lastDispatchedDesktopDraft.set(k, record);
  latestDesktopReqSeq += 1;

  const ownerTag = entry.ownerId ? `acct:${entry.ownerId}` : null;
  if (entry.data !== null && ownerTag) {
    setDesktopDraftStage(entry.kind, entry.id, ownerTag, entry.ts, entry.version, "pending");
  }

  const payload = {
    kind: entry.kind,
    id: entry.id,
    data: entry.data === undefined ? null : entry.data,
    updatedAt: new Date(entry.ts).toISOString(),
    ...(entry.ownerId ? { accountId: entry.ownerId } : {}),
    accountSwitchSeq: entry.capturedSeq
  };

  void Promise.resolve(sendDesktopDraftRequest(payload, keepalive)).then(
    () => {
      if (lastDispatchedDesktopDraft.get(k) !== record) return;
      if (
        entry.capturedAuthSeq !== authTransitionSeq ||
        cloudSync.accountSwitchSeq !== entry.capturedSeq ||
        currentAccountId() !== entry.ownerId ||
        isLocalDraftStoreForeign()
      ) {
        return;
      }
      record.status = "accepted";
      // 仅代表已交桌面后台（cloud-sync-drafts.json），绝不在此写入远端确认回执
      if (entry.data !== null && ownerTag) {
        setDesktopDraftStage(entry.kind, entry.id, ownerTag, entry.ts, entry.version, "accepted");
      } else if (entry.data === null && ownerTag) {
        const sk = draftTimelineKey(ownerTag, entry.kind, entry.id);
        const pendingClear = pendingDesktopClears.get(sk);
        if (pendingClear && pendingClear.ts === entry.ts) {
          pendingDesktopClears.delete(sk);
        }
      }
    },
    () => {
      if (lastDispatchedDesktopDraft.get(k) !== record) return;
      record.status = "failed";
      if (
        entry.capturedAuthSeq === authTransitionSeq &&
        currentAccountId() === entry.ownerId &&
        !isLocalDraftStoreForeign()
      ) {
        cloudSync.pendingChanges = true;
        if (entry.data !== null && ownerTag) {
          setDesktopDraftStage(entry.kind, entry.id, ownerTag, entry.ts, entry.version, "failed");
        } else if (entry.data === null && ownerTag && entry.ownerId) {
          const sk = draftTimelineKey(ownerTag, entry.kind, entry.id);
          const pendingNext = pendingDesktopDrafts.get(k);
          const superseded =
            (knownLiveDraftTs.get(sk) || 0) >= entry.ts ||
            Boolean(pendingNext && pendingNext.data !== null && pendingNext.ts >= entry.ts);
          if (!superseded) {
            pendingDesktopClears.set(sk, {
              kind: entry.kind,
              id: entry.id,
              owner: ownerTag,
              ownerId: entry.ownerId,
              ts: entry.ts
            });
          }
        }
      }
      return null;
    }
  );
}

export function pushDesktopDraft(
  kind: "exam-draft" | "writing-draft",
  id: string,
  data: any,
  delay = 2500,
  opts?: DesktopDraftPushOptions
) {
  if (IS_WEB || !cloudSync.supported) return;
  if (authState.status === "expired" || isLocalDraftStoreForeign()) return;
  const k = `${kind}:${id}`;
  const existing = pendingDesktopDrafts.get(k);
  const ownerId = currentAccountId();
  const ownerScope = ownerId ? `acct:${ownerId}` : (expectedDraftOwner() || "guest");
  const sk = draftTimelineKey(ownerScope, kind, id);
  const capturedSeq = cloudSync.accountSwitchSeq;
  const capturedAuthSeq = authTransitionSeq;
  const normalizedData = data === undefined ? null : data;
  let ts: number;
  let version: string;

  if (normalizedData === null) {
    const pendingLiveTs = existing && existing.data !== null && existing.ownerId === ownerId ? existing.ts : 0;
    const localLiveTs = readLocalDraftTsForScope(ownerScope, kind, id);
    const liveTs = Math.max(knownLiveDraftTs.get(sk) || 0, pendingLiveTs, localLiveTs);
    const prevClearedTs = knownClearedDraftTs.get(sk) || 0;
    const explicitRaw = opts?.updatedAt;
    const hasExplicitTs = explicitRaw !== undefined && Number.isFinite(Number(explicitRaw)) && Number(explicitRaw) > 0;
    if (hasExplicitTs) {
      const explicitTs = Number(explicitRaw);
      // 拒收显式早于或等于本账号最新草稿的旧清除，绝不用旧清除覆盖新稿
      if (liveTs > 0 && explicitTs <= liveTs) return;
      ts = Math.max(explicitTs, prevClearedTs);
    } else {
      const now = Date.now();
      ts = liveTs > 0 ? Math.max(now, liveTs + 1, prevClearedTs) : Math.max(now, prevClearedTs);
    }
    noteClearedDraftTs(ownerScope, kind, id, ts, false);
    if (ownerId) {
      pendingDesktopClears.set(sk, { kind, id, owner: ownerScope, ownerId, ts });
    }
    version = `deleted:${ts}`;
  } else {
    ts = typeof normalizedData === "object" && Number.isFinite(normalizedData.savedAt)
      ? Number(normalizedData.savedAt)
      : Date.now();
    noteLiveDraftTs(ownerScope, kind, id, ts);
    if (ts > (knownClearedDraftTs.get(sk) || 0)) {
      knownClearedDraftTs.delete(sk);
    }
    version = draftVersionToken(kind, normalizedData);
  }

  if (existing?.timer) {
    clearTimeout(existing.timer);
    existing.timer = null;
  }
  const entry: PendingDesktopDraft = {
    kind,
    id,
    data: normalizedData,
    ts,
    version,
    ownerId,
    capturedSeq,
    capturedAuthSeq,
    timer: null
  };
  if (delay <= 0) {
    pendingDesktopDrafts.delete(k);
    dispatchDesktopDraft(entry, Boolean(opts?.keepalive));
    return;
  }
  pendingDesktopDrafts.set(k, entry);
  entry.timer = setTimeout(() => dispatchDesktopDraft(entry, false), delay);
}

/** 立即冲刷桌面端所有仍在去抖队列中的待交后台草稿（关闭窗口 / 切后台 / 离开题目页时调用） */
export function flushPendingDesktopDrafts(opts?: DesktopDraftPushOptions) {
  if (IS_WEB || !cloudSync.supported) return;
  if (authState.status === "expired" || isLocalDraftStoreForeign()) return;
  for (const entry of [...pendingDesktopDrafts.values()]) {
    dispatchDesktopDraft(entry, Boolean(opts?.keepalive));
  }
}

export async function pullDesktopDraft(kind: "exam-draft" | "writing-draft", id: string): Promise<void> {
  if (IS_WEB || !cloudSync.supported) return;
  const seq = authTransitionSeq;
  const ownerId = currentAccountId();
  if (!ownerId || isLocalDraftStoreForeign()) return;
  try {
    const r = await api.get<{ drafts?: SyncDraftEntry[]; syncedDrafts?: SyncDraftReceipt[]; accountId?: string | null; receiptProtocol?: number }>(
      "/local/sync/drafts",
      { kind, id, accountId: ownerId }
    );
    if (seq !== authTransitionSeq || currentAccountId() !== ownerId || isLocalDraftStoreForeign()) return;
    const resAccountId = r?.accountId != null && String(r.accountId).trim() ? String(r.accountId).trim() : null;
    if (!resAccountId || resAccountId !== ownerId) return;
    if (Array.isArray(r?.drafts) && r.drafts.length) {
      applyRemoteDrafts(r.drafts, false, ownerId);
      recordDesktopBackgroundEntries(r.drafts, ownerId);
    }
    if (r?.receiptProtocol === 1 || Array.isArray(r?.syncedDrafts)) {
      applyDesktopReceipts(r as DesktopSyncResponse, resAccountId);
    }
  } catch { /* 离线或旧后台静默忽略 */ }
}

// ------------------------------------------------------------ 主逻辑
let initialized = false;
let webLastRev: number | null = null;
let lastFocusProbe = 0;

function applyDesktopResponse(
  res: DesktopSyncResponse | null,
  opts: { pushUnreflectedOnSwitch?: boolean; fromSyncNow?: boolean; reqAccountId?: string | null; sentDrafts?: SyncDraftEntry[] } = {}
) {
  const { pushUnreflectedOnSwitch = true } = opts;
  if (!res || typeof res !== "object") {
    cloudSync.supported = false;
    return;
  }
  const curAcct = currentAccountId();
  let resAccountId: string | null = null;
  if (res.accountId != null && String(res.accountId).trim()) {
    resAccountId = String(res.accountId).trim();
  }
  // 忽略属于其他账号的迟到旧响应，绝不覆盖当前账号同步状态或误写回执
  if (resAccountId && curAcct && resAccountId !== curAcct) {
    return;
  }

  cloudSync.supported = res.supported !== false;
  const st = res.state;
  cloudSync.state = st === "syncing" || st === "synced" || st === "offline" || st === "guest" ? st : "idle";
  cloudSync.syncing = Boolean(res.syncing || st === "syncing");
  cloudSync.pendingChanges = Boolean(res.pendingChanges);
  if (res.lastSyncAt) {
    const t = Date.parse(res.lastSyncAt);
    if (Number.isFinite(t)) cloudSync.lastSyncAt = t;
  }
  const prevDataVer = cloudSync.dataVersion;
  const prevSwitchSeq = cloudSync.accountSwitchSeq;
  if (typeof res.accountSwitchSeq === "number") cloudSync.accountSwitchSeq = res.accountSwitchSeq;
  if (typeof res.dataVersion === "number") cloudSync.dataVersion = res.dataVersion;
  if (resAccountId) {
    confirmedAccountId = resAccountId;
    lastSignedInAccountId = resAccountId;
  } else if (st === "guest") {
    confirmedAccountId = null;
  }

  const switched = Boolean(res.switchedAccount) || cloudSync.accountSwitchSeq > prevSwitchSeq;
  if (switched) {
    cancelPendingDesktopDrafts();
    clearAccountTimeline();
  }
  if (res.drafts) {
    applyRemoteDrafts(res.drafts, switched, resAccountId);
    recordDesktopBackgroundEntries(res.drafts, resAccountId);
    const unreflected = getUnreflectedOwnedDrafts(res.drafts, resAccountId);
    if (unreflected.length) {
      cloudSync.pendingChanges = true;
      if (switched && pushUnreflectedOnSwitch) {
        for (const ld of unreflected) {
          if (ld.data === null) {
            const delTs = Date.parse(ld.updatedAt || "0") || 0;
            pushDesktopDraft(ld.kind, ld.id, null, 0, delTs > 0 ? { updatedAt: delTs } : undefined);
          } else {
            pushDesktopDraft(ld.kind, ld.id, ld.data, 0);
          }
        }
      }
    }
  } else if (switched) {
    const seq = authTransitionSeq;
    const targetId = resAccountId;
    void api.get<{ drafts?: SyncDraftEntry[]; syncedDrafts?: SyncDraftReceipt[]; accountId?: string | null; receiptProtocol?: number }>("/local/sync/drafts")
      .then((d) => {
        if (seq !== authTransitionSeq) return;
        applyRemoteDrafts(d?.drafts, true, targetId);
        recordDesktopBackgroundEntries(d?.drafts, targetId);
        if (d && (d.receiptProtocol === 1 || Array.isArray(d.syncedDrafts))) {
          applyDesktopReceipts(d as DesktopSyncResponse, targetId);
        }
      })
      .catch(() => null);
  }

  applyDesktopReceipts(res, resAccountId, {
    fromSyncNow: opts.fromSyncNow,
    reqAccountId: opts.reqAccountId,
    sentDrafts: opts.sentDrafts
  });

  if (Array.isArray(res.syncedDrafts) && resAccountId && getUnconfirmedOwnedDrafts(res.syncedDrafts, resAccountId).length) {
    cloudSync.pendingChanges = true;
  }

  if (switched || cloudSync.dataVersion > prevDataVer) {
    if (!res.drafts && !switched) {
      const seq = authTransitionSeq;
      const targetId = resAccountId;
      void api.get<{ drafts?: SyncDraftEntry[]; syncedDrafts?: SyncDraftReceipt[]; accountId?: string | null; receiptProtocol?: number }>("/local/sync/drafts")
        .then((d) => {
          if (seq !== authTransitionSeq) return;
          applyRemoteDrafts(d?.drafts, false, targetId);
          recordDesktopBackgroundEntries(d?.drafts, targetId);
          if (d && (d.receiptProtocol === 1 || Array.isArray(d.syncedDrafts))) {
            applyDesktopReceipts(d as DesktopSyncResponse, targetId);
          }
        })
        .catch(() => null);
    }
    void refreshActiveViews();
  }
}

async function webProbe(forceRefresh = false): Promise<boolean> {
  if (authState.status !== "signedIn" && authState.status !== "offline") {
    cloudSync.state = "guest";
    cloudSync.syncing = false;
    return false;
  }
  cloudSync.syncing = true;
  cloudSync.state = "syncing";
  try {
    if (forceRefresh) await flushRecords().catch(() => null);
    const q = webLastRev != null && !forceRefresh ? `?sinceRevision=${webLastRev}` : "";
    const res = await webJson<{ code?: string; data?: { revision: number; changed: boolean } }>(`/v1/learning/sync/head${q}`, {}, { timeout: 10000 });
    const head = res?.data;
    const changed = Boolean(head?.changed) || (webLastRev != null && head?.revision != null && head.revision !== webLastRev);
    if (head && typeof head.revision === "number") webLastRev = head.revision;
    cloudSync.lastSyncAt = Date.now();
    cloudSync.state = "synced";
    cloudSync.syncing = false;
    if (forceRefresh || changed) {
      invalidateSeeds();
      await refreshActiveViews();
    }
    return true;
  } catch {
    cloudSync.syncing = false;
    cloudSync.state = "offline";
    return false;
  }
}

export async function refreshSyncStatus(): Promise<void> {
  const signed = authState.status === "signedIn" || authState.status === "offline";
  if (!signed) {
    cloudSync.state = "guest";
    cloudSync.syncing = false;
    return;
  }
  if (IS_WEB) {
    if (!cloudSync.lastSyncAt) await webProbe(false);
    return;
  }
  const seq = authTransitionSeq;
  const syncSeq = latestDesktopSyncSeq;
  const reqSeq = latestDesktopReqSeq;
  const respSeq = latestDesktopRespSeq;
  const statusSeq = ++latestStatusReqSeq;
  try {
    const r = await api.get<DesktopSyncResponse>("/local/sync/status");
    if (
      seq !== authTransitionSeq ||
      syncSeq !== latestDesktopSyncSeq ||
      reqSeq !== latestDesktopReqSeq ||
      respSeq !== latestDesktopRespSeq ||
      statusSeq < latestStatusReqSeq ||
      activeDesktopSyncs > 0
    ) {
      return;
    }
    applyDesktopResponse(r);
  } catch { /* 旧版后台可能未提供同步接口 */ }
}

export async function triggerSync(reason: "startup" | "login" | "logout" | "expired" | "focus" | "online" = "startup"): Promise<void> {
  if (IS_WEB) {
    if (reason === "logout" || reason === "expired") {
      webLastRev = null;
      cloudSync.state = "guest";
      cloudSync.lastSyncAt = 0;
      cloudSync.syncing = false;
      return;
    }
    if (authState.status !== "signedIn" && authState.status !== "offline") return;
    if (reason === "focus" && Date.now() - lastFocusProbe < 15_000) return;
    lastFocusProbe = Date.now();
    await webProbe(false);
    return;
  }

  if (reason === "logout" || reason === "expired") {
    cancelPendingDesktopDrafts();
    if (reason === "logout") clearAccountTimeline();
    const seq = ++authTransitionSeq;
    latestDesktopSyncSeq += 1;
    latestDesktopReqSeq += 1;
    latestDesktopRespSeq += 1;
    confirmedAccountId = null;
    cloudSync.state = "guest";
    cloudSync.syncing = false;
    const task = desktopAuthChain.catch(() => null).then(async () => {
      // 已被更新的登录/登出状态取代时，不再发出过时登出请求；且不等待前序慢同步（如慢 startup）
      if (seq !== authTransitionSeq) return;
      await api.post<DesktopSyncResponse>("/local/sync/trigger", {
        signedIn: false,
        reason: reason === "expired" ? "expired" : "logout"
      }).catch(() => null);
    });
    desktopAuthChain = task;
    desktopTriggerChain = task;
    await task;
    return;
  }

  if (authState.status !== "signedIn" && authState.status !== "offline") return;
  if (reason === "focus" && Date.now() - lastFocusProbe < 15_000) return;
  lastFocusProbe = Date.now();

  if (reason === "login") {
    cancelPendingDesktopDrafts();
    authTransitionSeq++;
    if (authState.status === "signedIn") {
      cloudSync.syncing = true;
      cloudSync.state = "syncing";
    } else if (cloudSync.state === "guest") {
      cloudSync.state = "offline";
      cloudSync.syncing = false;
    }
  } else if (reason === "startup" && authState.status === "signedIn" && cloudSync.state === "guest") {
    cloudSync.syncing = true;
    cloudSync.state = "syncing";
  }
  const seq = authTransitionSeq;
  const reqAccountId = currentAccountId();
  const baseChain = reason === "login" ? desktopAuthChain : desktopTriggerChain;
  const task = baseChain.catch(() => null).then(async () => {
    if (seq !== authTransitionSeq) return;
    if (authState.status !== "signedIn" && authState.status !== "offline") return;
    const reqSwitchSeq = cloudSync.accountSwitchSeq;
    const isConfirmedSame = reqAccountId !== null && confirmedAccountId === reqAccountId;
    const isFreshGuestBind = confirmedAccountId === null && lastSignedInAccountId === null;
    const isExplicitOwn = isLocalDraftStoreExplicitlyOwnedBy(reqAccountId);
    const allowDrafts = (reason === "startup" || reason === "login") &&
      !isLocalDraftStoreForeign() &&
      (isConfirmedSame || isFreshGuestBind || isExplicitOwn);
    const allowOnlineClears = reason === "online" &&
      !isLocalDraftStoreForeign() &&
      (isConfirmedSame || isExplicitOwn);
    let drafts: SyncDraftEntry[] | undefined;
    if (allowDrafts) {
      drafts = collectLocalDraftsWithPendingClears(reqAccountId);
    } else if (allowOnlineClears) {
      const pendingClears = collectPendingClearsForAccount(reqAccountId, collectLocalDrafts());
      if (pendingClears.length) drafts = pendingClears;
    }
    const syncSeq = ++latestDesktopSyncSeq;
    const reqSeq = ++latestDesktopReqSeq;
    if (authState.status === "signedIn" && (reason === "login" || reason === "startup" || reason === "online" || cloudSync.state === "guest")) {
      cloudSync.syncing = true;
      cloudSync.state = "syncing";
    }
    activeDesktopSyncs += 1;
    try {
      const r = await api.post<DesktopSyncResponse>("/local/sync/trigger", {
        reason,
        ...(reqAccountId ? { accountId: reqAccountId } : {}),
        accountSwitchSeq: reqSwitchSeq,
        ...(drafts?.length ? { drafts } : {})
      });
      if (seq !== authTransitionSeq || syncSeq < latestDesktopSyncSeq) return;
      applyDesktopResponse(r);
      if (reqSeq < latestDesktopReqSeq) {
        cloudSync.pendingChanges = true;
      }
      latestDesktopRespSeq += 1;
    } catch {
      if (seq === authTransitionSeq && syncSeq === latestDesktopSyncSeq) {
        cloudSync.syncing = false;
        cloudSync.state = "offline";
        latestDesktopRespSeq += 1;
      }
    } finally {
      activeDesktopSyncs = Math.max(0, activeDesktopSyncs - 1);
    }
  });
  desktopTriggerChain = task;
  await task;
}

export async function syncNow(): Promise<boolean> {
  const signed = authState.status === "signedIn" || authState.status === "offline";
  if (!signed) {
    cloudSync.state = "guest";
    return false;
  }
  if (IS_WEB) return webProbe(true);
  const seq = authTransitionSeq;
  const reqAccountId = currentAccountId();
  const reqSwitchSeq = cloudSync.accountSwitchSeq;
  const isConfirmedSame = reqAccountId !== null && confirmedAccountId === reqAccountId;
  const isFreshGuestBind = confirmedAccountId === null && lastSignedInAccountId === null;
  const isExplicitOwn = isLocalDraftStoreExplicitlyOwnedBy(reqAccountId);
  const canAttachDrafts = !isLocalDraftStoreForeign() && (isConfirmedSame || isFreshGuestBind || isExplicitOwn);
  const drafts = canAttachDrafts ? collectLocalDraftsWithPendingClears(reqAccountId) : undefined;
  let syncSeq = ++latestDesktopSyncSeq;
  let reqSeq = ++latestDesktopReqSeq;
  cloudSync.syncing = true;
  cloudSync.state = "syncing";
  activeDesktopSyncs += 1;
  try {
    let r = await api.post<DesktopSyncResponse>("/local/sync/now", {
      reason: "manual",
      ...(reqAccountId ? { accountId: reqAccountId } : {}),
      accountSwitchSeq: reqSwitchSeq,
      ...(drafts !== undefined ? { drafts } : {})
    });
    if (seq !== authTransitionSeq || syncSeq < latestDesktopSyncSeq) return false;
    applyDesktopResponse(r, {
      pushUnreflectedOnSwitch: false,
      fromSyncNow: true,
      reqAccountId,
      sentDrafts: drafts
    });
    if (reqSeq < latestDesktopReqSeq) {
      cloudSync.pendingChanges = true;
    }
    latestDesktopRespSeq += 1;

    const resAccountId = r?.accountId != null && String(r.accountId).trim() ? String(r.accountId).trim() : null;
    if (r?.synced && resAccountId && resAccountId === reqAccountId) {
      const unreflected = getUnreflectedOwnedDrafts(r.drafts, resAccountId);
      const unconfirmed = Array.isArray(r.syncedDrafts) ? getUnconfirmedOwnedDrafts(r.syncedDrafts, resAccountId) : [];
      if (unreflected.length || unconfirmed.length) {
        // 若切号刚刚收敛、此前草稿尚未入后端或在途期间有更新版本，使用最新 accountSwitchSeq 补传一次当前归属账号草稿
        const retryDrafts = collectLocalDraftsWithPendingClears(resAccountId);
        syncSeq = ++latestDesktopSyncSeq;
        reqSeq = ++latestDesktopReqSeq;
        r = await api.post<DesktopSyncResponse>("/local/sync/now", {
          reason: "manual",
          accountId: resAccountId,
          accountSwitchSeq: cloudSync.accountSwitchSeq,
          drafts: retryDrafts
        });
        if (seq !== authTransitionSeq || syncSeq < latestDesktopSyncSeq) return false;
        applyDesktopResponse(r, {
          pushUnreflectedOnSwitch: false,
          fromSyncNow: true,
          reqAccountId: resAccountId,
          sentDrafts: retryDrafts
        });
        if (reqSeq < latestDesktopReqSeq) {
          cloudSync.pendingChanges = true;
        }
        latestDesktopRespSeq += 1;
        const stillUnreflected = getUnreflectedOwnedDrafts(r?.drafts, resAccountId);
        const stillUnconfirmed = Array.isArray(r?.syncedDrafts) ? getUnconfirmedOwnedDrafts(r.syncedDrafts, resAccountId) : [];
        if (!r?.synced || stillUnreflected.length || stillUnconfirmed.length) {
          cloudSync.pendingChanges = true;
          return false;
        }
      }
    }
    return Boolean(r?.synced);
  } catch {
    if (seq === authTransitionSeq && syncSeq === latestDesktopSyncSeq) {
      cloudSync.syncing = false;
      cloudSync.state = "offline";
      latestDesktopRespSeq += 1;
    }
    return false;
  } finally {
    activeDesktopSyncs = Math.max(0, activeDesktopSyncs - 1);
  }
}

export function initCloudSync() {
  if (initialized || typeof window === "undefined") return;
  initialized = true;

  registerBeforeLogout(() => {
    cancelPendingDesktopDrafts();
    clearAccountTimeline();
    authTransitionSeq++;
    confirmedAccountId = null;
  });

  // 同步监听：账号状态或用户切换时立即取消待发送防抖草稿，避免同一 tick 内误发旧草稿
  watch(
    [() => authState.status, () => authState.user?.id ?? ""] as const,
    ([status, uid], [prevStatus, prevUid]) => {
      if (status !== prevStatus || uid !== prevUid) {
        cancelPendingDesktopDrafts();
        if (status === "guest" || (prevUid && uid && prevUid !== uid)) {
          clearAccountTimeline();
        }
      }
    },
    { flush: "sync" }
  );

  // 微任务批处理监听：合并 applyState 对 status/user 的同 tick 分步赋值，
  // 且按基本类型逐项比较，避免 afterSignIn/refreshAccount 刷新 user 对象引用时重复触发 triggerSync("login")
  watch(
    [
      () => authState.status,
      () => authState.user?.id ?? "",
      () => (authState.user?.id ? "" : (authState.user?.phone ?? ""))
    ] as const,
    ([status, uid, phone], [prevStatus, prevUid, prevPhone]) => {
      if (status === prevStatus && uid === prevUid && phone === prevPhone) return;
      cancelPendingDesktopDrafts();
      if (prevStatus === "checking") return;
      if (status === "signedIn") {
        if (prevUid && uid && prevUid !== uid) confirmedAccountId = null;
        void triggerSync("login");
      } else if (status === "guest") {
        void triggerSync("logout");
      } else if (status === "expired") {
        void triggerSync("expired");
      } else if (status === "offline") {
        cloudSync.state = "offline";
      }
    }
  );

  void initAuth().then(() => {
    if (authState.status === "signedIn") void triggerSync("startup");
    else if (authState.status === "offline") cloudSync.state = "offline";
    else cloudSync.state = "guest";
  }).catch(() => null);

  window.addEventListener("focus", () => { void triggerSync("focus"); });
  window.addEventListener("online", () => { void triggerSync("online"); });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void triggerSync("focus");
  });

  // 每 30 秒刷新相对时间显示；桌面端顺便轻轮询本地状态感知后台自动同步结果
  setInterval(() => {
    cloudSync.tick++;
    if (!IS_WEB && (authState.status === "signedIn" || authState.status === "offline") && cloudSync.supported) {
      void refreshSyncStatus();
    }
  }, 30_000);
}
