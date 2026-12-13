import { reactive, watch } from "vue";
import type { Annotation } from "./types";
import { authState, isExplicitLogout, registerBeforeLogout } from "./auth";
import * as webRecords from "../web/records";
import * as webSession from "../web/session";
import { IS_WEB } from "../web/session";
import * as deskSync from "./cloudSync";

// 未交卷进度（本机 localStorage，按账号隔离）：答案、书签、批注、当前 Part/题、计时、写作草稿
export interface TimerState {
  mode: "timed" | "untimed" | "manual" | "auto_audio";
  durationMin: number;
  startedAt: number;
  pausedMs: number;
  pausedAt: number | null;
  pauseCount: number;
  overtime: boolean;
}
export type DraftMediaKind = "intro" | "main" | "endcheck" | "outro";
export interface DraftMedia {
  idx: number;
  time: number;
  /** 非敏感稳定音轨角色与 Part 标识（用于引导音变更/请求失败时精确定位，不存 URL 或认证元数据） */
  kind?: DraftMediaKind;
  partId?: string;
  partNum?: number;
  /** 正式模考（auto_audio）录音已全部播完：恢复后禁止重放 */
  done?: boolean;
}
export interface Draft {
  v: 1;
  unitId: string;
  channel: string;
  title?: string;
  answers: Record<string, string>;
  bookmarks: Record<string, boolean>;
  annotations: Annotation[];
  partIdx: number;
  currentQ: string | null;
  timer: TimerState | null;
  savedAt: number;
  split?: number;
  /** 听力：录音播到哪（播放计划里的第几段、第几秒及非敏感稳定定位信息），继续作答时从这里接着放 */
  media?: DraftMedia;
  /** 组卷 / 整套模考：各篇标题（题库页「没做完的整套」列表用） */
  parts?: string[];
}
export interface WriteDraft {
  text: string;
  started: number;
  pausedMs: number;
  minutes: number;
  savedAt: number;
  pauseCount?: number;
}
export interface DraftWriteResult {
  ok: boolean;
  savedAt?: number;
  reason?: "quota" | "unavailable" | "mismatch";
  error?: string;
}

export interface VersionedClearResult {
  ok: boolean;
  reason: "cleared" | "already_absent" | "changed" | "mismatch" | "storage_error";
  error?: string;
}

export interface ConflictDecisionResult {
  ok: boolean;
  reason:
    | "ok"
    | "synced"
    | "adopted_remote"
    | "pulled"
    | "remote_empty"
    | "draft_changed"
    | "no_conflict"
    | "mismatch"
    | "storage_error"
    | "network_error"
    | "aborted";
  data?: unknown;
  error?: string;
}
export interface WriteDraftReadResult {
  draft: WriteDraft | null;
  corrupted: boolean;
  blocked: boolean;
}
export type ReconcileReason =
  | "ok"
  | "storage_error"
  | "purge_failed"
  | "unconfirmed_identity"
  | "stale_tab"
  | "guest_web";

export interface ReconcileResult {
  allowed: boolean;
  switched: boolean;
  purged: boolean;
  owner: string | null;
  reason?: ReconcileReason;
}

export interface PurgeDraftsResult {
  /** 是否完整清空（无异常且复检确认无残留草稿键） */
  complete: boolean;
  /** 至少移除了一条草稿键 */
  removed: boolean;
  /** 清理后仍残留的草稿键数量（-1 表示扫描失败） */
  remaining: number;
  /** 清理或复检过程中是否发生存储异常 */
  error: boolean;
}

export interface UnsyncedDraftItem {
  kind: "writing-draft" | "exam-draft";
  unitId: string;
  localKey: string;
  title: string;
  channel: "writing" | "reading" | "listening";
  savedAt: number;
  words?: number;
  answered?: number;
  preview: string;
  data: WriteDraft | Draft;
}

export interface UnsyncedDraftReport {
  items: UnsyncedDraftItem[];
  writingCount: number;
  examCount: number;
  totalCount: number;
  storageError: boolean;
}

export interface DraftBackupExportResult {
  ok: boolean;
  method: "desktop" | "download" | "none";
  file?: string;
  cancelled?: boolean;
  error?: string;
}

const EXAM_PREFIX = "trainer.exam.v1:";
const WRITE_PREFIX = "trainer.write.v1:";
const WEB_REV_PREFIX = "trainer.web.rev:";
const WEB_UID_KEY = "trainer.web.uid";
const WEB_SIGNED_KEY = "trainer.web.signedIn";
export const DRAFT_OWNER_KEY = "trainer.draft.owner.v1";
export const DRAFT_SESSION_KEY = "trainer.draft.session.v1";
export const DRAFT_SYNCED_KEY = "trainer.draft.synced.v1";
// 仅内存按真实归属账号/题型/题号记录最近一次已确认清除或观察到的删除标记时间（不落盘、不含敏感信息、不跨账号传递）
const draftClearedAt = new Map<string, number>();

function draftScopeKey(owner: string | null, kind: "exam-draft" | "writing-draft", unitId: string): string {
  return `${owner || "guest"}\0${kind}\0${unitId}`;
}

function recordClearedAtFor(owner: string | null, kind: "exam-draft" | "writing-draft", unitId: string, ts: number) {
  if (!Number.isFinite(ts) || ts <= 0) return;
  const sk = draftScopeKey(owner, kind, unitId);
  const prev = draftClearedAt.get(sk) || 0;
  if (ts > prev) draftClearedAt.set(sk, ts);
}

function getClearedAtFor(owner: string | null, kind: "exam-draft" | "writing-draft", unitId: string): number {
  const localTs = draftClearedAt.get(draftScopeKey(owner, kind, unitId)) || 0;
  const deskInfo = optFn<(k: "exam-draft" | "writing-draft", id: string, o?: string | null) => { liveTs: number; clearedTs: number }>(
    deskSync as any,
    "getKnownDesktopDraftTimestamp"
  )?.(kind, unitId, owner);
  return Math.max(localTs, deskInfo?.clearedTs || 0);
}

function removeLocalDraftStrict(storageKey: string): boolean {
  if (!tryRemove(storageKey)) return false;
  const verify = tryGet(storageKey);
  return verify.ok && verify.value === null;
}

/** 响应式草稿会话状态（供 WriteExam 等视图感知旧标签页失效或清理失败） */
export const draftSessionState = reactive({
  stale: false,
  reason: "" as "" | ReconcileReason
});

/** 响应式草稿同步回执版本号（每次远端回执或桌面后台接纳状态更新时递增） */
export const draftReceiptState = reactive({
  tick: 0
});

const key = (unitId: string) => `${EXAM_PREFIX}${unitId}`;
/** 写作草稿（views/WriteExam.vue 的 trainer.write.v1:*） */
export const writeKey = (unitId: string) => `${WRITE_PREFIX}${unitId}`;

function optFn<T extends (...args: any[]) => any>(mod: Record<string, any>, name: string): T | null {
  try {
    if (!Object.prototype.hasOwnProperty.call(mod, name)) return null;
    const fn = mod[name];
    return typeof fn === "function" ? (fn as T) : null;
  } catch {
    return null;
  }
}
const cancelWebRecords = () => { optFn<() => void>(webRecords as any, "cancelPendingRecords")?.(); };
const flushWebRecords = () => optFn<() => Promise<void>>(webRecords as any, "flushRecords")?.() ?? Promise.resolve();
const runDesktopSyncNow = () => optFn<() => Promise<boolean>>(deskSync as any, "syncNow");

type ReadKeyResult = { ok: true; value: string | null } | { ok: false };

function tryGet(k: string, store: Pick<Storage, "getItem"> = localStorage): ReadKeyResult {
  try { return { ok: true, value: store.getItem(k) }; } catch { return { ok: false }; }
}
function trySet(k: string, v: string, store: Pick<Storage, "setItem"> = localStorage): boolean {
  try { store.setItem(k, v); return true; } catch { return false; }
}
function tryRemove(k: string, store: Pick<Storage, "removeItem"> = localStorage): boolean {
  try { store.removeItem(k); return true; } catch { return false; }
}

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

/** 计算与桌面后台一致的草稿内容版本摘要（不含敏感明文，用于精确区分同毫秒/同题不同版本草稿） */
export function draftVersionToken(kind: "exam-draft" | "writing-draft", data: unknown): string {
  if (data === null || data === undefined) return "deleted";
  const payload = `${kind}\0${stableStringify(data)}`;
  return `v1:${fnv1a32(payload, 0x811c9dc5)}${fnv1a32(payload, 0x9e3779b1)}`;
}

function countDraftWords(t: string): number {
  return (String(t || "").match(/[£$€¥]?[\p{L}\p{M}\p{N}]+(?:(?:[’'-]|(?<=\p{N})[.,](?=\p{N}))[\p{L}\p{M}\p{N}]+)*/gu) || []).length;
}

function isQuotaError(err: unknown): boolean {
  const e = err as { name?: string; code?: number } | null;
  return !!e && (
    e.name === "QuotaExceededError" ||
    e.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    e.code === 22 ||
    e.code === 1014
  );
}

function writeErrorResult(err: unknown): DraftWriteResult {
  if (isQuotaError(err)) {
    return { ok: false, reason: "quota", error: "本机存储空间已满，草稿未能存到本机，请先复制全文或清理空间。" };
  }
  return { ok: false, reason: "unavailable", error: "本机存储暂不可用，草稿仅保留在当前页面，请先复制全文或稍后重试。" };
}

function isDraftRelatedKey(k: string): boolean {
  return (
    k.startsWith(EXAM_PREFIX) ||
    k.startsWith(WRITE_PREFIX) ||
    k.startsWith(WEB_REV_PREFIX) ||
    k === DRAFT_SYNCED_KEY
  );
}

let sessionNonceSeq = 0;
function makeSessionToken(ownerTag: string): string {
  sessionNonceSeq += 1;
  let rand = "";
  try {
    if (typeof crypto !== "undefined" && crypto.getRandomValues) {
      const b = new Uint8Array(6);
      crypto.getRandomValues(b);
      rand = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    }
  } catch { /* fallback */ }
  if (!rand) rand = Math.random().toString(16).slice(2, 10);
  return `${ownerTag}:${Date.now().toString(36)}-${sessionNonceSeq}-${rand}`;
}

// 当前标签页已确认绑定的账号归属（用于识别其他标签页切号/退出造成的旧标签页延迟写入）
let tabBoundOwner: string | null = null;
let tabSawWebUid = false;

function markTabStale(reason: ReconcileReason = "stale_tab") {
  draftSessionState.stale = true;
  draftSessionState.reason = reason;
  cancelWebRecords();
}

function clearTabStale() {
  draftSessionState.stale = false;
  draftSessionState.reason = "";
}

function writeSessionMarker(ownerTag: string) {
  trySet(DRAFT_SESSION_KEY, makeSessionToken(ownerTag));
}

function isForeignSessionMarker(expectedOwner: string, store: Pick<Storage, "getItem"> = localStorage): boolean {
  const res = tryGet(DRAFT_SESSION_KEY, store);
  if (!res.ok) return true;
  if (!res.value) return false;
  return !res.value.startsWith(`${expectedOwner}:`);
}

function ownerToAccountId(owner: string | null): string | null {
  if (!owner || !owner.startsWith("acct:") || owner === "acct:unknown" || owner.startsWith("acct:p-")) return null;
  const id = owner.slice("acct:".length).trim();
  return id || null;
}

/** 当前标签页内存绑定的账号 ID（用于随请求头 X-Expected-Account-Id 对照服务端真实会话；绝不读可被其他标签页改写的 localStorage） */
export function currentBoundAccountId(): string | null {
  const st = authState.status;
  if ((st === "signedIn" || st === "offline") && authState.user?.id != null && String(authState.user.id).trim()) {
    return String(authState.user.id).trim();
  }
  return ownerToAccountId(tabBoundOwner);
}

/** 当前草稿归属标识（不落明文手机号）：acct:<id> | acct:p-<hash> | acct:unknown | guest | expired | null(checking) */
export function currentDraftOwner(opts?: { web?: boolean }): string | null {
  const web = opts?.web ?? IS_WEB;
  const st = authState.status;
  if (st === "checking") return null;
  if (st === "signedIn") {
    const id = authState.user?.id;
    if (id != null && String(id).trim()) return `acct:${String(id).trim()}`;
    const phone = String(authState.user?.phone || "").trim();
    if (phone) return `acct:p-${fnv1a(phone)}`;
    return "acct:unknown";
  }
  if (st === "offline") {
    const id = authState.user?.id;
    if (id != null && String(id).trim()) return `acct:${String(id).trim()}`;
    if (web) {
      const uidRes = tryGet(WEB_UID_KEY);
      if (uidRes.ok && uidRes.value && uidRes.value.trim()) return `acct:${uidRes.value.trim()}`;
    }
    const phone = String(authState.user?.phone || "").trim();
    if (phone) return `acct:p-${fnv1a(phone)}`;
    return "acct:unknown";
  }
  if (st === "expired") return "expired";
  if (st === "guest") return "guest";
  return null;
}

/** 清理本机全部做题/写作明文草稿、网页同步版本号与同步回执，并复检确认无残留 */
export function purgeLocalDraftsDetailed(
  store: Pick<Storage, "length" | "key" | "removeItem"> & Partial<Pick<Storage, "getItem">> = localStorage
): PurgeDraftsResult {
  let removed = false;
  let hadError = false;
  const keys: string[] = [];
  try {
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i) || "";
      if (isDraftRelatedKey(k)) keys.push(k);
    }
  } catch {
    return { complete: false, removed: false, remaining: -1, error: true };
  }

  for (const k of keys) {
    try {
      store.removeItem(k);
      removed = true;
    } catch {
      hadError = true;
    }
  }

  // 复检：确认没有任何草稿键残留（防止 removeItem 抛错或静默失败后继续放行）
  let remaining = 0;
  try {
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i) || "";
      if (isDraftRelatedKey(k)) remaining += 1;
    }
    if (remaining === 0 && typeof store.getItem === "function") {
      for (const k of keys) {
        if (store.getItem(k) !== null) remaining += 1;
      }
    }
  } catch {
    return { complete: false, removed, remaining: -1, error: true };
  }

  if (store === localStorage) draftClearedAt.clear();
  return {
    complete: !hadError && remaining === 0,
    removed,
    remaining,
    error: hadError
  };
}

/** 清理本机全部做题/写作明文草稿与网页同步版本号，不影响外观偏好与设备标识；仅完整清理且确有删除时返回 true */
export function purgeLocalDrafts(
  store: Pick<Storage, "length" | "key" | "removeItem"> & Partial<Pick<Storage, "getItem">> = localStorage
): boolean {
  const res = purgeLocalDraftsDetailed(store);
  return res.complete && res.removed;
}

/**
 * 核对当前账号与本机草稿归属（fail-closed）：
 * - 存储访问报错、清理部分失败、账号身份尚未确认、旧标签页延迟保存：一律 allowed=false 且绝不重标归属；
 * - 切账号（acct:A -> acct:B）或主动登出（acct:A -> guest）：完整清空后才更新归属；
 * - 登录过期（expired）：保留原账号草稿不误删，同账号重登继续用，换号时清空；
 * - 桌面未登录/旧版记录首次登录（null/guest -> acct:A）：兼容保留，不误删。
 */
export function reconcileDraftOwner(opts?: { web?: boolean }): ReconcileResult {
  const web = opts?.web ?? IS_WEB;
  const storedRes = tryGet(DRAFT_OWNER_KEY);
  if (!storedRes.ok) {
    cancelWebRecords();
    return { allowed: false, switched: false, purged: false, owner: null, reason: "storage_error" };
  }
  const stored = storedRes.value;
  const current = currentDraftOwner({ web });

  // 1) 身份尚未确认（checking 或 acct:unknown）
  if (current === "acct:unknown") {
    cancelWebRecords();
    return { allowed: false, switched: false, purged: false, owner: null, reason: "unconfirmed_identity" };
  }
  if (current === null) {
    if (web || stored?.startsWith("acct:")) {
      return { allowed: false, switched: false, purged: false, owner: null, reason: "unconfirmed_identity" };
    }
    return { allowed: true, switched: false, purged: false, owner: stored, reason: "ok" };
  }

  // 2) 被动过期（expired）：不误删原账号草稿；停止云同步；若外层标签页已切号则拒绝
  if (current === "expired") {
    cancelWebRecords();
    if (draftSessionState.stale) {
      return { allowed: false, switched: false, purged: false, owner: stored, reason: "stale_tab" };
    }
    if (web) {
      if (!stored?.startsWith("acct:")) {
        return { allowed: false, switched: false, purged: false, owner: null, reason: "unconfirmed_identity" };
      }
      const uidRes = tryGet(WEB_UID_KEY);
      if (!uidRes.ok) {
        return { allowed: false, switched: false, purged: false, owner: null, reason: "storage_error" };
      }
      if (!uidRes.value || `acct:${uidRes.value.trim()}` !== stored) {
        return { allowed: false, switched: false, purged: false, owner: stored, reason: "stale_tab" };
      }
      if (isForeignSessionMarker(stored)) {
        markTabStale("stale_tab");
        return { allowed: false, switched: false, purged: false, owner: stored, reason: "stale_tab" };
      }
      if (!tabBoundOwner) tabBoundOwner = stored;
      return { allowed: true, switched: false, purged: false, owner: stored, reason: "ok" };
    }
    if (stored?.startsWith("acct:") && isForeignSessionMarker(stored)) {
      markTabStale("stale_tab");
      return { allowed: false, switched: false, purged: false, owner: stored, reason: "stale_tab" };
    }
    if (!tabBoundOwner && stored?.startsWith("acct:")) tabBoundOwner = stored;
    return { allowed: true, switched: false, purged: false, owner: stored, reason: "ok" };
  }

  // 3) 已确认账号（acct:*）
  if (current.startsWith("acct:")) {
    // 3a) 已标记旧标签页失效（例如收到 storage 跨标签切号/退出事件）
    if (draftSessionState.stale) {
      return { allowed: false, switched: false, purged: false, owner: stored, reason: "stale_tab" };
    }

    // 3b) 检测其他标签页已切号或登出（当前标签页 authState 未变，但 localStorage 归属已变）
    if (tabBoundOwner === current) {
      let stale = stored !== current || isForeignSessionMarker(current);
      if (!stale && web) {
        const uidRes = tryGet(WEB_UID_KEY);
        if (!uidRes.ok) {
          cancelWebRecords();
          return { allowed: false, switched: false, purged: false, owner: null, reason: "storage_error" };
        }
        const uid = uidRes.value?.trim() || "";
        if (!current.startsWith("acct:p-")) {
          if (uid && `acct:${uid}` !== current) stale = true;
          else if (tabSawWebUid && !uid) stale = true;
        }
      }
      if (stale) {
        markTabStale("stale_tab");
        return { allowed: false, switched: false, purged: false, owner: stored, reason: "stale_tab" };
      }
    }

    // 3c) 本标签页发生账号切换（acct:A -> acct:B）：必须先完整清理旧账号草稿，失败则拒绝且保留旧归属
    if (stored?.startsWith("acct:") && stored !== current) {
      cancelWebRecords();
      const purge = purgeLocalDraftsDetailed();
      if (!purge.complete) {
        return { allowed: false, switched: true, purged: purge.removed, owner: stored, reason: "purge_failed" };
      }
      if (!trySet(DRAFT_OWNER_KEY, current)) {
        return { allowed: false, switched: true, purged: purge.removed, owner: null, reason: "storage_error" };
      }
      writeSessionMarker(current);
      tabBoundOwner = current;
      if (web) {
        const uidRes = tryGet(WEB_UID_KEY);
        tabSawWebUid = Boolean(uidRes.ok && uidRes.value && `acct:${uidRes.value.trim()}` === current);
      }
      return { allowed: true, switched: true, purged: purge.removed, owner: current, reason: "ok" };
    }

    // 3d) 首次建立归属（无旧归属或桌面游客升级）
    if (!stored) {
      let purged = false;
      if (web) {
        const uidRes = tryGet(WEB_UID_KEY);
        if (!uidRes.ok) {
          return { allowed: false, switched: false, purged: false, owner: null, reason: "storage_error" };
        }
        const uid = uidRes.value?.trim() || "";
        if (!uid || `acct:${uid}` !== current) {
          const purge = purgeLocalDraftsDetailed();
          if (!purge.complete) {
            return { allowed: false, switched: false, purged: purge.removed, owner: null, reason: "purge_failed" };
          }
          purged = purge.removed;
        }
      }
      if (!trySet(DRAFT_OWNER_KEY, current)) {
        return { allowed: false, switched: false, purged, owner: null, reason: "storage_error" };
      }
      writeSessionMarker(current);
      tabBoundOwner = current;
      if (web) {
        const uidRes = tryGet(WEB_UID_KEY);
        tabSawWebUid = Boolean(uidRes.ok && uidRes.value && `acct:${uidRes.value.trim()}` === current);
      }
      return { allowed: true, switched: false, purged, owner: current, reason: "ok" };
    }

    if (stored === "guest") {
      let purged = false;
      if (web) {
        const purge = purgeLocalDraftsDetailed();
        if (!purge.complete) {
          return { allowed: false, switched: false, purged: purge.removed, owner: stored, reason: "purge_failed" };
        }
        purged = purge.removed;
      }
      if (!trySet(DRAFT_OWNER_KEY, current)) {
        return { allowed: false, switched: purged, purged, owner: null, reason: "storage_error" };
      }
      writeSessionMarker(current);
      tabBoundOwner = current;
      if (web) {
        const uidRes = tryGet(WEB_UID_KEY);
        tabSawWebUid = Boolean(uidRes.ok && uidRes.value && `acct:${uidRes.value.trim()}` === current);
      }
      return { allowed: true, switched: purged, purged, owner: current, reason: "ok" };
    }

    // 3e) stored === current：校验 Web UID 未被外层切号污染
    if (web && !current.startsWith("acct:p-")) {
      const uidRes = tryGet(WEB_UID_KEY);
      if (!uidRes.ok) {
        cancelWebRecords();
        return { allowed: false, switched: false, purged: false, owner: null, reason: "storage_error" };
      }
      const uid = uidRes.value?.trim() || "";
      if (uid && `acct:${uid}` !== current) {
        markTabStale("stale_tab");
        return { allowed: false, switched: false, purged: false, owner: stored, reason: "stale_tab" };
      }
      tabSawWebUid = Boolean(uid && `acct:${uid}` === current);
    }
    tabBoundOwner = current;
    const sessRes = tryGet(DRAFT_SESSION_KEY);
    if (sessRes.ok && (!sessRes.value || !sessRes.value.startsWith(`${current}:`))) {
      writeSessionMarker(current);
    }
    return { allowed: true, switched: false, purged: false, owner: current, reason: "ok" };
  }

  // 4) current === "guest"
  cancelWebRecords();
  if (stored?.startsWith("acct:")) {
    // 网页被动失效防护：若非主动登出且 trainer.web.uid 仍与 stored 匹配，不误删原账号草稿，同时禁止游客读取
    if (web && !isExplicitLogout()) {
      const uidRes = tryGet(WEB_UID_KEY);
      if (!uidRes.ok) {
        return { allowed: false, switched: false, purged: false, owner: stored, reason: "storage_error" };
      }
      if (uidRes.value && `acct:${uidRes.value.trim()}` === stored) {
        return { allowed: false, switched: false, purged: false, owner: stored, reason: "unconfirmed_identity" };
      }
    }
    const purge = purgeLocalDraftsDetailed();
    if (!purge.complete) {
      // 清理不完整：保留原 DRAFT_OWNER_KEY 绝不删除，防止后续新账号/游客误认归属
      return { allowed: false, switched: true, purged: purge.removed, owner: stored, reason: "purge_failed" };
    }
    if (!tryRemove(DRAFT_OWNER_KEY)) {
      return { allowed: false, switched: true, purged: purge.removed, owner: stored, reason: "storage_error" };
    }
    writeSessionMarker("guest");
    tabBoundOwner = null;
    tabSawWebUid = false;
    return { allowed: !web, switched: true, purged: purge.removed, owner: web ? null : "guest", reason: web ? "guest_web" : "ok" };
  }
  if (web) {
    const purge = purgeLocalDraftsDetailed();
    if (!purge.complete) {
      return { allowed: false, switched: false, purged: purge.removed, owner: null, reason: "purge_failed" };
    }
    tryRemove(DRAFT_OWNER_KEY);
    tabBoundOwner = null;
    tabSawWebUid = false;
    return { allowed: false, switched: false, purged: purge.removed, owner: null, reason: "guest_web" };
  }
  tabBoundOwner = null;
  tabSawWebUid = false;
  return { allowed: true, switched: false, purged: false, owner: "guest", reason: "ok" };
}

/** 仅用于只读扫描自定义 store（如 writeDrafts(customStore)）时判断是否属于其他账号或不可信状态 */
export function isForeignDraftStore(store: Pick<Storage, "getItem">, opts?: { web?: boolean }): boolean {
  const web = opts?.web ?? IS_WEB;
  if (draftSessionState.stale) return true;
  const storedRes = tryGet(DRAFT_OWNER_KEY, store);
  if (!storedRes.ok) return true;
  const stored = storedRes.value;
  const current = currentDraftOwner({ web });
  if (current === "acct:unknown") return true;
  if (current === null) {
    if (web || stored?.startsWith("acct:")) return true;
    return false;
  }
  if (current === "expired") {
    if (web) {
      if (!stored?.startsWith("acct:")) return true;
      const uidRes = tryGet(WEB_UID_KEY, store);
      return !uidRes.ok || !uidRes.value || `acct:${uidRes.value.trim()}` !== stored;
    }
    return false;
  }
  if (current === "guest") return web || Boolean(stored?.startsWith("acct:"));
  if (current.startsWith("acct:")) {
    if (stored?.startsWith("acct:") && stored !== current) return true;
    if (web && !stored) {
      const uidRes = tryGet(WEB_UID_KEY, store);
      return !uidRes.ok || !uidRes.value || `acct:${uidRes.value.trim()}` !== current;
    }
  }
  return false;
}

// ------------------------------------------------------------ 同步回执（仅存不透明 owner、时间戳与内容版本摘要，不含正文或手机号）
export interface SyncedReceiptDetail {
  savedAt: number;
  version?: string;
  revision?: number;
}

interface SyncedReceiptMap {
  owner: string;
  items: Record<string, number>;
  versions?: Record<string, SyncedReceiptDetail>;
}

const receiptKey = (kind: "exam-draft" | "writing-draft", unitId: string) =>
  `${kind === "writing-draft" ? "w" : "e"}:${unitId}`;

function readLocalRawDraft(kind: "exam-draft" | "writing-draft", unitId: string): unknown | undefined {
  const storageKey = kind === "writing-draft" ? writeKey(unitId) : key(unitId);
  const res = tryGet(storageKey);
  if (!res.ok || !res.value) return undefined;
  try {
    return JSON.parse(res.value);
  } catch {
    return undefined;
  }
}

function readSyncedReceiptMap(expectedOwner: string | null): { items: Record<string, number>; versions: Record<string, SyncedReceiptDetail> } {
  if (!expectedOwner) return { items: {}, versions: {} };
  const res = tryGet(DRAFT_SYNCED_KEY);
  if (!res.ok || !res.value) return { items: {}, versions: {} };
  try {
    const parsed = JSON.parse(res.value) as SyncedReceiptMap;
    if (!parsed || typeof parsed !== "object" || parsed.owner !== expectedOwner || !parsed.items || typeof parsed.items !== "object") {
      return { items: {}, versions: {} };
    }
    const versions: Record<string, SyncedReceiptDetail> = {};
    if (parsed.versions && typeof parsed.versions === "object") {
      for (const [k, v] of Object.entries(parsed.versions)) {
        if (!v || typeof v !== "object") continue;
        const ts = Number((v as SyncedReceiptDetail).savedAt);
        if (!Number.isFinite(ts) || ts <= 0) continue;
        versions[k] = {
          savedAt: ts,
          ...(typeof (v as SyncedReceiptDetail).version === "string" && (v as SyncedReceiptDetail).version ? { version: (v as SyncedReceiptDetail).version } : {}),
          ...(Number.isSafeInteger(Number((v as SyncedReceiptDetail).revision)) && Number((v as SyncedReceiptDetail).revision) >= 0
            ? { revision: Number((v as SyncedReceiptDetail).revision) }
            : {})
        };
      }
    }
    return { items: parsed.items, versions };
  } catch {
    return { items: {}, versions: {} };
  }
}

export function markDraftSynced(
  kind: "exam-draft" | "writing-draft",
  unitId: string,
  savedAt: number,
  owner?: string | null,
  opts?: { version?: string; revision?: number }
) {
  const who = owner ?? currentDraftOwner();
  if (!who || !who.startsWith("acct:") || who === "acct:unknown" || !Number.isFinite(savedAt) || savedAt <= 0) return;
  if (draftSessionState.stale) return;
  const cur = currentDraftOwner();
  if (cur && cur.startsWith("acct:") && cur !== who) return;
  if (cur === "guest") return;
  const ownerRes = tryGet(DRAFT_OWNER_KEY);
  if (!ownerRes.ok || ownerRes.value !== who) return;
  const map = readSyncedReceiptMap(who);
  const items = { ...map.items };
  const versions = { ...map.versions };
  const rk = receiptKey(kind, unitId);
  const prevTs = Number(items[rk]) || 0;
  const prevDetail = versions[rk];
  const nextVersion = typeof opts?.version === "string" && opts.version ? opts.version : undefined;
  const nextRevision = Number.isSafeInteger(Number(opts?.revision)) && Number(opts?.revision) >= 0 ? Number(opts?.revision) : undefined;

  // 忽略比已确认回执更旧的迟到响应
  if (prevTs > savedAt) return;
  if (prevTs === savedAt) {
    if (nextVersion && prevDetail?.version === nextVersion && (nextRevision === undefined || prevDetail.revision === nextRevision)) {
      return;
    }
    if (!nextVersion && !prevDetail?.version) {
      return;
    }
    // 同毫秒内若已确认当前本机版本，绝不被迟到的同毫秒旧内容回执覆写
    if (nextVersion && prevDetail?.version && prevDetail.version !== nextVersion) {
      const localObj = readLocalRawDraft(kind, unitId);
      const localVer = localObj !== undefined ? draftVersionToken(kind, localObj) : "";
      if (localVer && prevDetail.version === localVer && nextVersion !== localVer) return;
    }
  }

  items[rk] = savedAt;
  if (nextVersion || nextRevision !== undefined) {
    versions[rk] = {
      savedAt,
      ...(nextVersion ? { version: nextVersion } : {}),
      ...(nextRevision !== undefined ? { revision: nextRevision } : {})
    };
  } else {
    versions[rk] = { savedAt };
  }
  const payload: SyncedReceiptMap = { owner: who, items, ...(Object.keys(versions).length ? { versions } : {}) };
  if (trySet(DRAFT_SYNCED_KEY, JSON.stringify(payload))) {
    draftReceiptState.tick += 1;
  }
}

export function clearDraftSynced(
  kind: "exam-draft" | "writing-draft",
  unitId: string,
  owner?: string | null,
  opts?: { maxSavedAt?: number }
) {
  const who = owner ?? currentDraftOwner();
  if (!who || !who.startsWith("acct:")) return;
  const map = readSyncedReceiptMap(who);
  const items = { ...map.items };
  const versions = { ...map.versions };
  const rk = receiptKey(kind, unitId);
  if (!(rk in items) && !(rk in versions)) return;
  if (opts?.maxSavedAt !== undefined && Number.isFinite(opts.maxSavedAt) && opts.maxSavedAt > 0) {
    const prevTs = Math.max(Number(items[rk]) || 0, Number(versions[rk]?.savedAt) || 0);
    if (prevTs > opts.maxSavedAt) return;
  }
  delete items[rk];
  delete versions[rk];
  const payload: SyncedReceiptMap = { owner: who, items, ...(Object.keys(versions).length ? { versions } : {}) };
  if (trySet(DRAFT_SYNCED_KEY, JSON.stringify(payload))) {
    draftReceiptState.tick += 1;
  }
}

function readSyncedReceiptDetail(
  kind: "exam-draft" | "writing-draft",
  unitId: string,
  owner: string | null
): SyncedReceiptDetail | null {
  if (!owner || !owner.startsWith("acct:") || owner === "acct:unknown") return null;
  if (draftSessionState.stale) return null;
  const ownerRes = tryGet(DRAFT_OWNER_KEY);
  if (!ownerRes.ok || ownerRes.value !== owner) return null;
  const map = readSyncedReceiptMap(owner);
  const rk = receiptKey(kind, unitId);
  const detail = map.versions[rk];
  if (detail && detail.savedAt > 0) return { ...detail };
  const legacyTs = Number(map.items[rk]) || 0;
  return legacyTs > 0 ? { savedAt: legacyTs } : null;
}

/** 按账号、题型、题号与具体草稿版本核验是否存在真实的远端同步确认回执（绝不凭时间经过或跨题同步推断） */
export function hasDraftSyncedReceipt(
  kind: "exam-draft" | "writing-draft",
  unitId: string,
  savedAt: number,
  owner: string | null,
  draftData?: unknown
): boolean {
  if (!owner || !owner.startsWith("acct:") || owner === "acct:unknown" || !Number.isFinite(savedAt) || savedAt <= 0) return false;
  if (draftSessionState.stale) return false;
  const ownerRes = tryGet(DRAFT_OWNER_KEY);
  if (!ownerRes.ok || ownerRes.value !== owner) return false;
  const map = readSyncedReceiptMap(owner);
  const rk = receiptKey(kind, unitId);
  const detail = map.versions[rk];
  const legacyTs = Number(map.items[rk]) || 0;

  if (detail && detail.version) {
    if (detail.savedAt !== savedAt) return false;
    const raw = draftData !== undefined ? draftData : readLocalRawDraft(kind, unitId);
    if (raw === undefined) return false;
    return draftVersionToken(kind, raw) === detail.version;
  }
  // 兼容旧版回执或未携带内容摘要的网页/单测回执：必须严格匹配同一账号、题型、题号及保存版本时间戳
  return legacyTs > 0 && legacyTs === savedAt;
}

function isDraftConfirmedSynced(
  kind: "exam-draft" | "writing-draft",
  unitId: string,
  savedAt: number,
  owner: string | null,
  rawDraft: unknown
): boolean {
  return hasDraftSyncedReceipt(kind, unitId, savedAt, owner, rawDraft);
}

/** 扫描当前账号尚未确认同步到云端的本地写作与阅读/听力草稿（绝不假装已同步） */
export function inspectUnsyncedDrafts(opts?: { web?: boolean }): UnsyncedDraftReport {
  const web = opts?.web ?? IS_WEB;
  const guard = reconcileDraftOwner({ web });
  if (!guard.allowed) {
    return {
      items: [],
      writingCount: 0,
      examCount: 0,
      totalCount: 0,
      storageError: guard.reason === "storage_error" || guard.reason === "purge_failed"
    };
  }
  const items: UnsyncedDraftItem[] = [];
  let storageError = false;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) || "";
      if (k.startsWith(WRITE_PREFIX) && k.length > WRITE_PREFIX.length) {
        const unitId = k.slice(WRITE_PREFIX.length);
        const raw = localStorage.getItem(k);
        if (!raw) continue;
        let parsedRaw: unknown = null;
        let d: WriteDraft | null = null;
        try {
          parsedRaw = JSON.parse(raw);
          d = normalizeWriteDraft(parsedRaw);
        } catch { continue; }
        if (!d) continue;
        const words = countDraftWords(d.text);
        if (!words && !d.text.trim()) continue;
        if (isDraftConfirmedSynced("writing-draft", unitId, d.savedAt, guard.owner, parsedRaw)) continue;
        const snippet = d.text.trim().replace(/\s+/g, " ").slice(0, 60);
        items.push({
          kind: "writing-draft",
          unitId,
          localKey: k,
          title: `写作题 ${unitId}`,
          channel: "writing",
          savedAt: d.savedAt,
          words,
          preview: snippet ? `${words} 词 · ${snippet}${d.text.trim().length > 60 ? "…" : ""}` : `${words} 词`,
          data: d
        });
      } else if (k.startsWith(EXAM_PREFIX) && k.length > EXAM_PREFIX.length) {
        const unitId = k.slice(EXAM_PREFIX.length);
        const raw = localStorage.getItem(k);
        if (!raw) continue;
        let d: Draft | null = null;
        try {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.v === 1) d = parsed as Draft;
        } catch { continue; }
        if (!d) continue;
        const answered = Object.values(d.answers || {}).filter((v) => String(v ?? "").trim()).length;
        const notes = (d.annotations || []).length;
        if (!answered && !notes && !d.timer) continue;
        if (isDraftConfirmedSynced("exam-draft", unitId, d.savedAt, guard.owner, d)) continue;
        const ch = d.channel === "listening" ? "listening" : "reading";
        const chLabel = ch === "listening" ? "听力" : "阅读";
        const summaryParts: string[] = [];
        if (answered) summaryParts.push(`已答 ${answered} 题`);
        if (notes) summaryParts.push(`${notes} 条标注/笔记`);
        if (!summaryParts.length && d.timer) summaryParts.push("已开始计时");
        items.push({
          kind: "exam-draft",
          unitId,
          localKey: k,
          title: d.title?.trim() || `${chLabel}练习 ${unitId}`,
          channel: ch,
          savedAt: d.savedAt,
          answered,
          preview: summaryParts.join(" · "),
          data: d
        });
      }
    }
  } catch {
    storageError = true;
  }

  items.sort((a, b) => b.savedAt - a.savedAt);
  const writingCount = items.filter((x) => x.kind === "writing-draft").length;
  const examCount = items.length - writingCount;
  return {
    items,
    writingCount,
    examCount,
    totalCount: items.length,
    storageError
  };
}

/** 真实尝试把当前账号未同步草稿上传到云端，仅在服务端实际确认后更新状态，绝不假装同步成功 */
export async function trySyncUnsyncedDrafts(opts?: { web?: boolean }): Promise<{ syncedAll: boolean; report: UnsyncedDraftReport }> {
  const web = opts?.web ?? IS_WEB;
  const before = inspectUnsyncedDrafts({ web });
  if (before.storageError || before.totalCount === 0) {
    return { syncedAll: !before.storageError, report: before };
  }
  const guard = reconcileDraftOwner({ web });
  if (!guard.allowed || !guard.owner?.startsWith("acct:")) {
    return { syncedAll: false, report: before };
  }

  let desktopOk = true;
  if (web) {
    for (const item of before.items) {
      webRecords.syncRecord(item.kind, item.unitId, item.localKey, item.data, 0, guard.owner);
    }
    try { await flushWebRecords(); } catch { /* 由下方重新核对决定 */ }
  } else {
    desktopOk = false;
    const syncNowFn = runDesktopSyncNow();
    if (syncNowFn) {
      try {
        // 桌面端由 cloudSync.syncNow 依据后端返回的逐条真实回执写入 DRAFT_SYNCED_KEY，此处绝不盲目批量写回执
        desktopOk = Boolean(await syncNowFn());
      } catch {
        desktopOk = false;
      }
    }
  }

  const afterGuard = reconcileDraftOwner({ web });
  const after = inspectUnsyncedDrafts({ web });
  const ownerIntact = afterGuard.allowed && afterGuard.owner === guard.owner;
  return {
    syncedAll: Boolean(ownerIntact && (web || desktopOk) && !after.storageError && after.totalCount === 0),
    report: after
  };
}

/** 生成不含手机号与凭据的未同步草稿备份 JSON */
export function buildUnsyncedDraftsBackup(report: UnsyncedDraftReport) {
  return {
    format: "ielts-trainer-unsynced-drafts",
    version: 1,
    exportedAt: new Date().toISOString(),
    writing: report.items
      .filter((x) => x.kind === "writing-draft")
      .map((x) => ({ unitId: x.unitId, title: x.title, words: x.words || 0, savedAt: x.savedAt, draft: x.data })),
    exams: report.items
      .filter((x) => x.kind === "exam-draft")
      .map((x) => ({ unitId: x.unitId, title: x.title, channel: x.channel, answered: x.answered || 0, savedAt: x.savedAt, draft: x.data }))
  };
}

/** 生成可读的未同步草稿纯文本（用于一键复制备份） */
export function formatUnsyncedDraftsText(report: UnsyncedDraftReport): string {
  const lines: string[] = [];
  for (const item of report.items) {
    if (item.kind === "writing-draft") {
      const d = item.data as WriteDraft;
      lines.push(`=== ${item.title}（${item.words || 0} 词）===`);
      lines.push(d.text);
      lines.push("");
    } else {
      const d = item.data as Draft;
      lines.push(`=== ${item.title}（${item.preview}）===`);
      const entries = Object.entries(d.answers || {}).filter(([, v]) => String(v ?? "").trim());
      for (const [q, a] of entries) lines.push(`Q${q}: ${a}`);
      if ((d.annotations || []).length) lines.push(`标注/笔记：${d.annotations.length} 条`);
      lines.push("");
    }
  }
  return lines.join("\n").trim();
}

/** 将未同步草稿导出到用户自主保管的文件（桌面端优先走原生导出对话框，网页端走本地 JSON 下载，不在共享存储留明文副本） */
export async function exportUnsyncedDraftsBackup(report: UnsyncedDraftReport): Promise<DraftBackupExportResult> {
  if (!report.items.length) return { ok: false, method: "none", error: "当前没有需要备份的草稿。" };

  if (typeof window !== "undefined" && typeof window.trainer?.exportLearning === "function") {
    try {
      const rawMap: Record<string, string> = {};
      for (const item of report.items) rawMap[item.localKey] = JSON.stringify(item.data);
      const r = await window.trainer.exportLearning(rawMap);
      if (r?.ok) return { ok: true, method: "desktop", file: r.file || "" };
      if (r?.code === "CANCELLED") return { ok: false, method: "desktop", cancelled: true };
    } catch { /* 回退到浏览器文件下载 */ }
  }

  if (typeof document === "undefined" || typeof Blob === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return { ok: false, method: "none", error: "当前环境不支持文件下载，请点击「复制草稿」手动保存。" };
  }

  try {
    const payload = JSON.stringify(buildUnsyncedDraftsBackup(report), null, 2);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const file = `ielts-unsynced-drafts-${stamp}.json`;
    const blob = new Blob([payload], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = file;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* */ } }, 1000);
    return { ok: true, method: "download", file };
  } catch {
    return { ok: false, method: "download", error: "导出文件失败，请点击「复制草稿」手动保存。" };
  }
}

// ------------------------------------------------------------ 注册网页记录守卫、期望账号提供器、登出钩子与跨标签页监听
optFn<typeof webSession.setExpectedAccountProvider>(webSession as any, "setExpectedAccountProvider")?.(currentBoundAccountId);

optFn<typeof webRecords.configureRecordSync>(webRecords as any, "configureRecordSync")?.({
  guard: (expectedOwner) => {
    if (draftSessionState.stale) return false;
    const cur = currentDraftOwner({ web: true });
    if (!cur || !cur.startsWith("acct:") || cur === "acct:unknown") return false;
    if (expectedOwner && expectedOwner !== cur) return false;
    const ownerRes = tryGet(DRAFT_OWNER_KEY);
    if (!ownerRes.ok || ownerRes.value !== cur) return false;
    if (isForeignSessionMarker(cur)) return false;
    if (!cur.startsWith("acct:p-")) {
      const uidRes = tryGet(WEB_UID_KEY);
      if (!uidRes.ok || !uidRes.value || `acct:${uidRes.value.trim()}` !== cur) return false;
    }
    return true;
  },
  onSynced: (kind: webRecords.RecordKind, id: string, savedAt: number, owner: string | null, meta?: webRecords.RecordSyncedMeta) => {
    if (!owner || !owner.startsWith("acct:")) return;
    if (savedAt < 0) {
      clearDraftSynced(kind, id, owner, meta?.clearedAt && meta.clearedAt > 0 ? { maxSavedAt: meta.clearedAt } : undefined);
    } else {
      markDraftSynced(kind, id, savedAt, owner, meta);
    }
  },
  isSynced: (kind: webRecords.RecordKind, id: string, savedAt: number, owner: string | null, data?: unknown) =>
    hasDraftSyncedReceipt(kind, id, savedAt, owner, data),
  getReceipt: (kind: webRecords.RecordKind, id: string, owner: string | null) =>
    readSyncedReceiptDetail(kind, id, owner)
});

optFn<(opts: {
  onSynced?: (kind: "exam-draft" | "writing-draft", id: string, savedAt: number, owner: string | null, meta?: { version?: string; revision?: number }) => void;
  onCleared?: (kind: "exam-draft" | "writing-draft", id: string, owner: string | null, clearedAt?: number) => void;
  onTombstoneObserved?: (kind: "exam-draft" | "writing-draft", id: string, owner: string | null, clearedAt: number) => void;
  onStageChanged?: () => void;
}) => void>(deskSync as any, "configureDesktopReceiptSync")?.({
  onSynced: (kind, id, savedAt, owner, meta) => {
    markDraftSynced(kind, id, savedAt, owner, meta);
  },
  onCleared: (kind, id, owner, clearedAt) => {
    clearDraftSynced(kind, id, owner, clearedAt && clearedAt > 0 ? { maxSavedAt: clearedAt } : undefined);
    if (clearedAt && clearedAt > 0) recordClearedAtFor(owner, kind, id, clearedAt);
  },
  onTombstoneObserved: (kind, id, owner, clearedAt) => {
    if (clearedAt > 0) recordClearedAtFor(owner, kind, id, clearedAt);
  },
  onStageChanged: () => {
    draftReceiptState.tick += 1;
  }
});

registerBeforeLogout(() => {
  cancelWebRecords();
});

if (typeof window !== "undefined") {
  window.addEventListener("trainer-web-account-mismatch", () => {
    markTabStale("stale_tab");
  });
  window.addEventListener("storage", (e: StorageEvent) => {
    if (!tabBoundOwner?.startsWith("acct:")) return;
    if (e.key === null) {
      markTabStale("stale_tab");
      return;
    }
    if (e.key === DRAFT_OWNER_KEY && e.newValue !== tabBoundOwner) {
      markTabStale("stale_tab");
      return;
    }
    if (e.key === DRAFT_SESSION_KEY && e.newValue && !e.newValue.startsWith(`${tabBoundOwner}:`)) {
      markTabStale("stale_tab");
      return;
    }
    if (e.key === WEB_UID_KEY && !tabBoundOwner.startsWith("acct:p-")) {
      const uid = String(e.newValue || "").trim();
      if (!uid || `acct:${uid}` !== tabBoundOwner) {
        markTabStale("stale_tab");
        return;
      }
    }
    if (e.key === WEB_SIGNED_KEY && e.newValue === "0") {
      markTabStale("stale_tab");
    }
  });
}

// 同步监听账号切换、主动登出（包括 signedIn(A) -> signedIn(B) 直接切号）
watch(
  () => [authState.status, authState.user?.id ?? "", authState.user?.phone ?? ""] as const,
  ([status]) => {
    // 当前标签页的 authState 发生真实变更，解除旧标签页锁定并重新核对
    clearTabStale();
    if (status === "checking") {
      tabBoundOwner = null;
      tabSawWebUid = false;
      cancelWebRecords();
      return;
    }
    reconcileDraftOwner();
  },
  { flush: "sync" }
);

function computeTombstoneTimestamp(
  owner: string | null,
  kind: "exam-draft" | "writing-draft",
  unitId: string,
  prevLocalTs: number
): number {
  const now = Date.now();
  const receiptMap = owner && owner.startsWith("acct:") ? readSyncedReceiptMap(owner) : { items: {}, versions: {} };
  const rk = receiptKey(kind, unitId);
  const receiptTs = Math.max(Number(receiptMap.items[rk]) || 0, Number(receiptMap.versions[rk]?.savedAt) || 0);
  const deskInfo = optFn<(k: "exam-draft" | "writing-draft", id: string, o?: string | null) => { liveTs: number; clearedTs: number }>(
    deskSync as any,
    "getKnownDesktopDraftTimestamp"
  )?.(kind, unitId, owner);
  const knownLiveTs = Math.max(
    Number.isFinite(prevLocalTs) && prevLocalTs > 0 ? prevLocalTs : 0,
    receiptTs,
    deskInfo?.liveTs || 0
  );
  const prevClearedTs = Math.max(
    draftClearedAt.get(draftScopeKey(owner, kind, unitId)) || 0,
    deskInfo?.clearedTs || 0
  );
  if (knownLiveTs > 0) {
    return Math.max(now, knownLiveTs + 1, prevClearedTs);
  }
  return Math.max(now, prevClearedTs);
}

// ------------------------------------------------------------ 阅读 / 听力做题草稿
export function readDraft(unitId: string): Draft | null {
  if (!reconcileDraftOwner().allowed) return null;
  try {
    const d = JSON.parse(localStorage.getItem(key(unitId)) || "null");
    return d && d.v === 1 ? d : null;
  } catch {
    return null;
  }
}

export function writeDraft(
  d: Draft,
  opts: { immediateSync?: boolean; desktopImmediate?: boolean; desktopKeepalive?: boolean; sync?: boolean; monotonic?: boolean } = {}
): DraftWriteResult {
  const guard = reconcileDraftOwner();
  if (!guard.allowed) {
    return {
      ok: false,
      reason: "mismatch",
      error: guard.reason === "stale_tab"
        ? "当前账号已在其他标签页退出或切换，已停止自动保存。"
        : "当前账号状态已变化或存储不可用，未保存本机草稿。"
    };
  }
  const now = Date.now();
  let savedAt = now;
  const monotonic = Boolean(opts.monotonic || d.channel === "listening" || d.media);
  const clearedTs = getClearedAtFor(guard.owner, "exam-draft", d.unitId);
  const prevRaw = readLocalRawDraft("exam-draft", d.unitId);
  const prev = prevRaw && typeof prevRaw === "object" && (prevRaw as Draft).v === 1 ? (prevRaw as Draft) : null;
  const prevTs = prev && Number.isFinite(Number(prev.savedAt)) && Number(prev.savedAt) > 0 ? Number(prev.savedAt) : 0;
  if (prev && prevTs > 0 && (monotonic ? now <= prevTs : now < prevTs)) {
    const changed =
      draftVersionToken("exam-draft", { ...prev, savedAt: 0 }) !==
      draftVersionToken("exam-draft", { ...d, savedAt: 0 });
    savedAt = changed ? prevTs + 1 : prevTs;
  }
  if (clearedTs > 0 && savedAt <= clearedTs) {
    savedAt = clearedTs + 1;
  }
  const v = { ...d, savedAt };
  let res: DraftWriteResult = { ok: true, savedAt: v.savedAt };
  try {
    localStorage.setItem(key(d.unitId), JSON.stringify(v));
  } catch (e) {
    res = writeErrorResult(e);
  }
  if (res.ok) {
    if (clearedTs > 0 && savedAt > clearedTs) draftClearedAt.delete(draftScopeKey(guard.owner, "exam-draft", d.unitId));
    optFn<(kind: webRecords.RecordKind, id: string, data: unknown, owner: string | null) => void>(
      webRecords as any,
      "noteLocalWebDraftWritten"
    )?.("exam-draft", d.unitId, v, guard.owner);
    draftReceiptState.tick += 1;
  }
  if (opts.sync !== false && authState.status !== "expired") {
    const webDelay = opts.immediateSync ? 0 : 2500;
    const deskDelay = (opts.immediateSync || opts.desktopImmediate) ? 0 : 2500;
    const hasWebConflict = Boolean(
      IS_WEB &&
      optFn<typeof webRecords.getRecordConflict>(webRecords as any, "getRecordConflict")?.("exam-draft", d.unitId, guard.owner)
    );
    if (!hasWebConflict) {
      webRecords.syncRecord("exam-draft", d.unitId, key(d.unitId), v, webDelay, guard.owner, { auto: true });   // 网页版：同步到账号
    }
    if (opts.desktopKeepalive) {
      (deskSync.pushDesktopDraft as any)("exam-draft", d.unitId, v, deskDelay, { keepalive: true });
    } else {
      deskSync.pushDesktopDraft("exam-draft", d.unitId, v, deskDelay);                        // 桌面版：交给本地后台自动云同步
    }
  }
  return res;
}

export function clearDraft(unitId: string): boolean {
  const guard = reconcileDraftOwner();
  if (!guard.allowed) return false;
  const prevRaw = readLocalRawDraft("exam-draft", unitId);
  const prevTs = prevRaw && typeof prevRaw === "object" && Number.isFinite(Number((prevRaw as Draft).savedAt))
    ? Number((prevRaw as Draft).savedAt)
    : 0;
  const prevReceipt = readSyncedReceiptDetail("exam-draft", unitId, guard.owner);
  const tombstoneTs = computeTombstoneTimestamp(guard.owner, "exam-draft", unitId, prevTs);
  if (!removeLocalDraftStrict(key(unitId))) {
    return false;
  }
  recordClearedAtFor(guard.owner, "exam-draft", unitId, tombstoneTs);
  clearDraftSynced("exam-draft", unitId, guard.owner);
  if (authState.status !== "expired") {
    const clearContext: webRecords.ClearRecordContext = {
      ...(prevRaw ? { clearedVersion: draftVersionToken("exam-draft", prevRaw) } : {}),
      ...(prevTs > 0 ? { clearedSavedAt: prevTs } : {}),
      ...(prevReceipt?.version ? { clearedSyncedVersion: prevReceipt.version } : {}),
      ...(prevReceipt?.revision !== undefined ? { clearedSyncedRevision: prevReceipt.revision } : {}),
      tombstoneTs
    };
    webRecords.syncRecord("exam-draft", unitId, key(unitId), null, 0, guard.owner, { clearContext });
    deskSync.pushDesktopDraft("exam-draft", unitId, null, 0, { updatedAt: tombstoneTs });
  }
  return true;
}

/** 进入做题页前拉一次云端草稿（换设备、清过浏览器存储后接着做） */
export const pullDraft = async (unitId: string) => {
  const guard = reconcileDraftOwner();
  if (!guard.allowed || authState.status === "expired") return;
  await webRecords.pullRecord("exam-draft", unitId, key(unitId), 4000, guard.owner);
  await deskSync.pullDesktopDraft("exam-draft", unitId);
};

// ------------------------------------------------------------ 写作草稿
export function normalizeWriteDraft(raw: unknown): WriteDraft | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  const text = typeof d.text === "string" ? d.text : "";
  const started = Number.isFinite(Number(d.started)) && Number(d.started) > 0 ? Number(d.started) : 0;
  const pausedMs = Number.isFinite(Number(d.pausedMs)) && Number(d.pausedMs) > 0 ? Number(d.pausedMs) : 0;
  const minutes = Number.isFinite(Number(d.minutes)) && Number(d.minutes) > 0 ? Math.min(60, Math.max(1, Math.round(Number(d.minutes)))) : 0;
  const savedAt = Number.isFinite(Number(d.savedAt)) && Number(d.savedAt) > 0 ? Number(d.savedAt) : 0;
  const pauseCount = Number.isFinite(Number(d.pauseCount)) && Number(d.pauseCount) > 0 ? Math.floor(Number(d.pauseCount)) : 0;
  if (!text && !started && !savedAt && !minutes) return null;
  return { text, started, pausedMs, minutes, savedAt, ...(pauseCount ? { pauseCount } : {}) };
}

export const syncWriteDraft = (
  unitId: string,
  v: unknown,
  delay?: number,
  expectedOwner?: string | null,
  opts?: { updatedAt?: number; clearContext?: webRecords.ClearRecordContext; auto?: boolean }
) => {
  const wait = delay ?? (v === null ? 0 : 2500);
  if (opts?.clearContext || opts?.auto) {
    webRecords.syncRecord("writing-draft", unitId, writeKey(unitId), v, wait, expectedOwner ?? null, {
      ...(opts.clearContext ? { clearContext: opts.clearContext } : {}),
      ...(opts.auto ? { auto: true } : {})
    });
  } else {
    webRecords.syncRecord("writing-draft", unitId, writeKey(unitId), v, wait, expectedOwner ?? null);
  }
  if (opts?.updatedAt !== undefined) {
    deskSync.pushDesktopDraft("writing-draft", unitId, v, wait, { updatedAt: opts.updatedAt });
  } else {
    deskSync.pushDesktopDraft("writing-draft", unitId, v, wait);
  }
};

export function readWriteDraft(unitId: string): WriteDraftReadResult {
  const guard = reconcileDraftOwner();
  if (!guard.allowed) return { draft: null, corrupted: false, blocked: true };
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(writeKey(unitId));
  } catch {
    return { draft: null, corrupted: false, blocked: false };
  }
  if (!raw) return { draft: null, corrupted: false, blocked: false };
  try {
    const parsed = JSON.parse(raw);
    const draft = normalizeWriteDraft(parsed);
    return { draft, corrupted: draft === null, blocked: false };
  } catch {
    return { draft: null, corrupted: true, blocked: false };
  }
}

export function writeWriteDraft(
  unitId: string,
  draft: Omit<WriteDraft, "savedAt"> & { savedAt?: number },
  opts: { immediateSync?: boolean; desktopImmediate?: boolean; desktopKeepalive?: boolean; sync?: boolean } = {}
): DraftWriteResult {
  const guard = reconcileDraftOwner();
  if (!guard.allowed) {
    return {
      ok: false,
      reason: "mismatch",
      error: guard.reason === "stale_tab"
        ? "当前账号已在其他标签页退出或切换，已停止自动保存。请先复制全文备份，再刷新页面。"
        : "当前账号状态已变化或存储不可用，未保存本机草稿。"
    };
  }
  let savedAt = draft.savedAt && Number.isFinite(draft.savedAt) ? draft.savedAt : Date.now();
  const clearedTs = getClearedAtFor(guard.owner, "writing-draft", unitId);
  const prevRaw = readLocalRawDraft("writing-draft", unitId);
  const prev = normalizeWriteDraft(prevRaw);
  const prevTs = prev && prev.savedAt > 0 ? prev.savedAt : 0;
  const nextBase: WriteDraft = {
    text: draft.text,
    started: draft.started,
    pausedMs: Math.max(0, draft.pausedMs || 0),
    minutes: Math.min(60, Math.max(1, Math.round(draft.minutes || 40))),
    savedAt: 0,
    ...(draft.pauseCount && draft.pauseCount > 0 ? { pauseCount: Math.floor(draft.pauseCount) } : {})
  };
  if (prev && prevTs > 0 && savedAt < prevTs) {
    const changed =
      draftVersionToken("writing-draft", { ...prev, savedAt: 0 }) !==
      draftVersionToken("writing-draft", nextBase);
    savedAt = changed ? prevTs + 1 : prevTs;
  }
  if (clearedTs > 0 && savedAt <= clearedTs) {
    savedAt = clearedTs + 1;
  }
  const v: WriteDraft = { ...nextBase, savedAt };
  let res: DraftWriteResult = { ok: true, savedAt: v.savedAt };
  try {
    localStorage.setItem(writeKey(unitId), JSON.stringify(v));
  } catch (e) {
    res = writeErrorResult(e);
  }
  if (res.ok) {
    if (clearedTs > 0 && savedAt > clearedTs) draftClearedAt.delete(draftScopeKey(guard.owner, "writing-draft", unitId));
    optFn<(kind: webRecords.RecordKind, id: string, data: unknown, owner: string | null) => void>(
      webRecords as any,
      "noteLocalWebDraftWritten"
    )?.("writing-draft", unitId, v, guard.owner);
    draftReceiptState.tick += 1;
  }
  if (opts.sync !== false && authState.status !== "expired") {
    const webDelay = opts.immediateSync ? 0 : 2500;
    const deskDelay = (opts.immediateSync || opts.desktopImmediate) ? 0 : 2500;
    const hasWebConflict = Boolean(
      IS_WEB &&
      optFn<typeof webRecords.getRecordConflict>(webRecords as any, "getRecordConflict")?.("writing-draft", unitId, guard.owner)
    );
    if (opts.desktopImmediate || opts.desktopKeepalive) {
      if (!hasWebConflict) {
        webRecords.syncRecord("writing-draft", unitId, writeKey(unitId), v, webDelay, guard.owner, { auto: true });
      }
      if (opts.desktopKeepalive) {
        (deskSync.pushDesktopDraft as any)("writing-draft", unitId, v, deskDelay, { keepalive: true });
      } else {
        deskSync.pushDesktopDraft("writing-draft", unitId, v, deskDelay);
      }
    } else if (hasWebConflict) {
      deskSync.pushDesktopDraft("writing-draft", unitId, v, deskDelay);
    } else {
      syncWriteDraft(unitId, v, webDelay, guard.owner, { auto: true });
    }
  }
  return res;
}

export function clearWriteDraft(unitId: string): boolean {
  const guard = reconcileDraftOwner();
  if (!guard.allowed) return false;
  const prevRaw = readLocalRawDraft("writing-draft", unitId);
  const prev = normalizeWriteDraft(prevRaw);
  const prevTs = prev && prev.savedAt > 0 ? prev.savedAt : 0;
  const prevReceipt = readSyncedReceiptDetail("writing-draft", unitId, guard.owner);
  const tombstoneTs = computeTombstoneTimestamp(guard.owner, "writing-draft", unitId, prevTs);
  if (!removeLocalDraftStrict(writeKey(unitId))) {
    return false;
  }
  recordClearedAtFor(guard.owner, "writing-draft", unitId, tombstoneTs);
  clearDraftSynced("writing-draft", unitId, guard.owner);
  if (authState.status !== "expired") {
    const clearContext: webRecords.ClearRecordContext = {
      ...(prevRaw ? { clearedVersion: draftVersionToken("writing-draft", prevRaw) } : {}),
      ...(prevTs > 0 ? { clearedSavedAt: prevTs } : {}),
      ...(prevReceipt?.version ? { clearedSyncedVersion: prevReceipt.version } : {}),
      ...(prevReceipt?.revision !== undefined ? { clearedSyncedRevision: prevReceipt.revision } : {}),
      tombstoneTs
    };
    syncWriteDraft(unitId, null, 0, guard.owner, { updatedAt: tombstoneTs, clearContext });
  }
  return true;
}

export const pullWriteDraft = async (unitId: string): Promise<{ ok: boolean; blocked: boolean }> => {
  const guard = reconcileDraftOwner();
  if (!guard.allowed) return { ok: false, blocked: true };
  if (authState.status === "expired") return { ok: false, blocked: false };
  let ok = true;
  try { await webRecords.pullRecord("writing-draft", unitId, writeKey(unitId), 4000, guard.owner); } catch { ok = false; }
  try { await deskSync.pullDesktopDraft("writing-draft", unitId); } catch { ok = false; }
  return { ok, blocked: false };
};

export function draftSummary(unitId: string): { answered: number; lastQ: string | null; savedAt: number } | null {
  const d = readDraft(unitId);
  if (!d) return null;
  const answered = Object.values(d.answers || {}).filter((v) => String(v ?? "").trim()).length;
  if (!answered && !(d.annotations || []).length && !d.timer) return null;
  return { answered, lastQ: d.currentQ, savedAt: d.savedAt };
}

// ------------------------------------------------------------ 版本校验清除与网页草稿冲突显式操作接口
export function captureLocalDraftVersion(kind: "exam-draft" | "writing-draft", unitId: string): string | null {
  const raw = readLocalRawDraft(kind, unitId);
  return raw !== undefined ? draftVersionToken(kind, raw) : null;
}

/** 仅当当前账号归属一致且本机仍是指定旧版本时才清除，绝不误删交卷/失败后新写的草稿 */
export function clearDraftIfVersionMatches(
  kind: "exam-draft" | "writing-draft",
  unitId: string,
  opts: { expectedOwner: string | null; expectedVersion: string | null }
): VersionedClearResult {
  const guard = reconcileDraftOwner();
  if (!guard.allowed) {
    return { ok: false, reason: "mismatch", error: "当前账号状态已变化或存储不可用，未清理本机草稿。" };
  }
  if (opts.expectedOwner && guard.owner !== opts.expectedOwner) {
    return { ok: false, reason: "mismatch", error: "当前账号已切换，已取消清理旧账号草稿。" };
  }
  const storageKey = kind === "writing-draft" ? writeKey(unitId) : key(unitId);
  const res = tryGet(storageKey);
  if (!res.ok) {
    return { ok: false, reason: "storage_error", error: "本机存储暂不可用，未能清理旧草稿副本。" };
  }
  if (res.value === null) {
    return { ok: true, reason: "already_absent" };
  }
  if (opts.expectedVersion) {
    let parsed: unknown = undefined;
    try { parsed = JSON.parse(res.value); } catch { parsed = undefined; }
    if (parsed !== undefined && draftVersionToken(kind, parsed) !== opts.expectedVersion) {
      return { ok: false, reason: "changed", error: "检测到该题已保存新的本机草稿，已跳过清理以免误删后续新稿。" };
    }
  }
  const ok = kind === "writing-draft" ? clearWriteDraft(unitId) : clearDraft(unitId);
  if (!ok) {
    return { ok: false, reason: "storage_error", error: "本机草稿副本仍未能清除，请稍后重试。" };
  }
  return { ok: true, reason: "cleared" };
}

export function hydrateCurrentDraftConflicts(): webRecords.RecordConflict[] {
  if (!IS_WEB) return [];
  const guard = reconcileDraftOwner({ web: true });
  if (!guard.allowed || !guard.owner?.startsWith("acct:")) return [];
  const fn = optFn<typeof webRecords.hydratePersistedConflicts>(webRecords as any, "hydratePersistedConflicts");
  return fn ? fn(guard.owner) : listCurrentDraftConflicts();
}

export function getCurrentDraftConflict(kind: "exam-draft" | "writing-draft", unitId: string): webRecords.RecordConflict | null {
  if (!IS_WEB || !unitId) return null;
  const owner = currentDraftOwner({ web: true });
  if (!owner || !owner.startsWith("acct:") || owner === "acct:unknown" || draftSessionState.stale) return null;
  const fn = optFn<typeof webRecords.getRecordConflict>(webRecords as any, "getRecordConflict");
  return fn ? fn(kind, unitId, owner) : null;
}

export function listCurrentDraftConflicts(): webRecords.RecordConflict[] {
  if (!IS_WEB) return [];
  const owner = currentDraftOwner({ web: true });
  if (!owner || !owner.startsWith("acct:") || owner === "acct:unknown" || draftSessionState.stale) return [];
  const fn = optFn<typeof webRecords.listRecordConflicts>(webRecords as any, "listRecordConflicts");
  return fn ? fn(owner) : [];
}

/** 显式冲突决策：上传本机草稿（仅对当前账号生效，等待真实回执，绝不以失败冒充成功） */
export async function uploadConflictedLocalDraft(
  kind: "exam-draft" | "writing-draft",
  unitId: string,
  opts?: { expectedOwner?: string | null }
): Promise<ConflictDecisionResult> {
  if (!IS_WEB) return { ok: false, reason: "aborted", error: "当前不是网页同步模式。" };
  const guard = reconcileDraftOwner({ web: true });
  if (!guard.allowed || !guard.owner?.startsWith("acct:")) {
    return { ok: false, reason: "mismatch", error: "当前账号状态已变化，已取消上传。" };
  }
  if (opts?.expectedOwner && guard.owner !== opts.expectedOwner) {
    return { ok: false, reason: "mismatch", error: "账号已切换，已取消上传旧账号草稿。" };
  }
  const fn = optFn<typeof webRecords.resolveConflictUploadLocal>(webRecords as any, "resolveConflictUploadLocal");
  const localKey = kind === "writing-draft" ? writeKey(unitId) : key(unitId);
  if (!fn) {
    return { ok: false, reason: "aborted", error: "当前环境不支持冲突上传。" };
  }
  const res = await fn(kind, unitId, localKey, guard.owner);
  if (res.ok) {
    return { ok: true, reason: res.outcome === "adopted_remote" ? "adopted_remote" : "synced" };
  }
  return {
    ok: false,
    reason: res.outcome === "aborted" ? "aborted" : "network_error",
    error: res.error || "上传本机草稿失败，请稍后重试。"
  };
}

/** 显式冲突决策：放弃本机草稿（严格校验当前账号、冲突与本机内容版本，只删本机绝不发 PUT data:null 误删他端后续更新） */
export function discardConflictedLocalDraft(
  kind: "exam-draft" | "writing-draft",
  unitId: string,
  opts: { expectedOwner: string | null; expectedVersion?: string | null; expectedRemoteRevision?: number }
): ConflictDecisionResult {
  if (!IS_WEB) return { ok: false, reason: "aborted", error: "当前不是网页同步模式。" };
  const guard = reconcileDraftOwner({ web: true });
  if (!guard.allowed || !guard.owner?.startsWith("acct:")) {
    return { ok: false, reason: "mismatch", error: "当前账号状态已变化或存储不可用，已取消放弃本机草稿。" };
  }
  if (opts.expectedOwner && guard.owner !== opts.expectedOwner) {
    return { ok: false, reason: "mismatch", error: "账号已切换，已取消放弃旧账号草稿。" };
  }
  const getConflictFn = optFn<typeof webRecords.getRecordConflict>(webRecords as any, "getRecordConflict");
  const conflict = getConflictFn?.(kind, unitId, guard.owner) ?? null;
  if (!conflict || conflict.reason !== "remote-clear-vs-unsynced-local") {
    return { ok: false, reason: "no_conflict", error: "草稿冲突状态已变化，已取消放弃操作。" };
  }
  if (opts.expectedRemoteRevision !== undefined && conflict.remoteRevision !== opts.expectedRemoteRevision) {
    return { ok: false, reason: "no_conflict", error: "远端版本状态已更新，请重新确认后再操作。" };
  }
  const storageKey = kind === "writing-draft" ? writeKey(unitId) : key(unitId);
  const rawObj = readLocalRawDraft(kind, unitId);
  const prevTs = rawObj && typeof rawObj === "object" && Number.isFinite(Number((rawObj as any).savedAt))
    ? Number((rawObj as any).savedAt)
    : 0;
  const targetVersion = opts.expectedVersion || conflict.localVersion || null;
  if (rawObj !== undefined && targetVersion) {
    const curVer = draftVersionToken(kind, rawObj);
    if (curVer !== targetVersion) {
      return { ok: false, reason: "draft_changed", error: "本机草稿刚刚发生新编辑，已取消放弃。请重新确认后再操作。" };
    }
  }
  if (!removeLocalDraftStrict(storageKey)) {
    return { ok: false, reason: "storage_error", error: "本机草稿未能清除，原内容仍保留在本机，请稍后重试。" };
  }
  const tombstoneTs = computeTombstoneTimestamp(guard.owner, kind, unitId, prevTs);
  recordClearedAtFor(guard.owner, kind, unitId, tombstoneTs);
  clearDraftSynced(kind, unitId, guard.owner, prevTs > 0 ? { maxSavedAt: prevTs } : undefined);
  optFn<typeof webRecords.finalizeConflictDiscardLocal>(webRecords as any, "finalizeConflictDiscardLocal")?.(
    kind,
    unitId,
    guard.owner,
    conflict.remoteRevision,
    conflict.remoteUpdatedAt
  );
  draftReceiptState.tick += 1;
  return { ok: true, reason: "ok" };
}

/** 显式冲突决策：stale-clear-remote-updated 时主动拉取云端最新草稿 */
export async function pullConflictedRemoteDraft(
  kind: "exam-draft" | "writing-draft",
  unitId: string,
  opts?: { expectedOwner?: string | null; timeout?: number }
): Promise<ConflictDecisionResult> {
  if (!IS_WEB) return { ok: false, reason: "aborted", error: "当前不是网页同步模式。" };
  const guard = reconcileDraftOwner({ web: true });
  if (!guard.allowed || !guard.owner?.startsWith("acct:")) {
    return { ok: false, reason: "mismatch", error: "当前账号状态已变化，已取消拉取。" };
  }
  if (opts?.expectedOwner && guard.owner !== opts.expectedOwner) {
    return { ok: false, reason: "mismatch", error: "账号已切换，已取消拉取旧账号草稿。" };
  }
  const fn = optFn<typeof webRecords.resolveConflictPullRemote>(webRecords as any, "resolveConflictPullRemote");
  if (!fn) return { ok: false, reason: "aborted", error: "当前环境不支持拉取云端草稿。" };
  const localKey = kind === "writing-draft" ? writeKey(unitId) : key(unitId);
  const res = await fn(kind, unitId, localKey, guard.owner, opts?.timeout ?? 4000);
  if (res.ok) {
    draftReceiptState.tick += 1;
    return { ok: true, reason: res.outcome === "remote_empty" ? "remote_empty" : "pulled", data: res.data };
  }
  return {
    ok: false,
    reason:
      res.outcome === "local_changed"
        ? "draft_changed"
        : res.outcome === "storage_error"
          ? "storage_error"
          : res.outcome === "aborted"
            ? "aborted"
            : "network_error",
    error: res.error || "拉取云端草稿失败，请检查网络后重试。"
  };
}

export function dismissStaleClearDraftConflict(
  kind: "exam-draft" | "writing-draft",
  unitId: string,
  opts?: { expectedOwner?: string | null }
): boolean {
  if (!IS_WEB) return false;
  const guard = reconcileDraftOwner({ web: true });
  if (!guard.allowed || !guard.owner?.startsWith("acct:")) return false;
  if (opts?.expectedOwner && guard.owner !== opts.expectedOwner) return false;
  return Boolean(
    optFn<typeof webRecords.dismissStaleClearConflict>(webRecords as any, "dismissStaleClearConflict")?.(
      kind,
      unitId,
      guard.owner
    )
  );
}
