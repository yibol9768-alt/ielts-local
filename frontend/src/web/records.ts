// 网页版跨设备草稿：本机 localStorage 仍是即时副本，同时把同一份内容推到服务器的版本化记录
// （/v1/learning/records/{kind}/{id}，docs/WEB-API.md「版本化记录」）。
// - 推送去抖 2.5 秒；带 baseRevision，服务端 409 时比较 savedAt：本机较新就以最新版本号重推（服务端两份都留），否则采用服务器版本。
// - 进入做题/写作页前先拉一次：服务器较新（换了设备、清过浏览器存储）就写回本机。
// - 删除（交卷、放弃）推送 data:null 删除标记，别的设备拉到后也会删掉本机旧草稿。
// - 账号切换、主动登出或旧标签页失效时通过代次与归属守卫立即中止并丢弃在途/排队同步，绝不跨账号补传或写回。
import { reactive } from "vue";
import { IS_WEB, WEB_API, requestId, webJson, webWrite } from "./session";

export const syncState = reactive({
  pending: 0,
  failed: false,
  conflict: false,
  conflictCount: 0,
  conflictTick: 0,
  lastOkAt: 0,
  receiptTick: 0
});

export type RecordKind = "exam-draft" | "writing-draft";
type Kind = RecordKind;

export type RecordConflictReason =
  | "stale-clear-remote-updated"
  | "remote-clear-vs-unsynced-local";

export interface RecordConflict {
  kind: Kind;
  id: string;
  owner: string | null;
  reason: RecordConflictReason;
  localAction: "clear" | "pull";
  baseRevision: number;
  remoteRevision: number;
  remoteUpdatedAt?: string;
  remoteSavedAt?: number;
  localSavedAt?: number;
  localVersion?: string;
  channel?: "reading" | "listening" | "writing";
  detectedAt: number;
}

export interface ClearRecordContext {
  clearedVersion?: string;
  clearedSavedAt?: number;
  clearedSyncedVersion?: string;
  clearedSyncedRevision?: number;
  tombstoneTs?: number;
}

export interface SyncRecordOptions {
  clearContext?: ClearRecordContext;
  /** 自动保存/后台保活调用：遇到当前账号未解决的冲突时绝不隐式代选覆盖 */
  auto?: boolean;
  /** 显式由用户触发的冲突上传决策 */
  resolveConflict?: boolean;
}

export interface ConflictUploadResult {
  ok: boolean;
  outcome: "synced" | "adopted_remote" | "failed" | "aborted" | "no_local";
  error?: string;
}

export interface ConflictPullResult {
  ok: boolean;
  outcome: "pulled" | "remote_empty" | "local_changed" | "storage_error" | "error" | "aborted";
  revision?: number;
  data?: any;
  error?: string;
}

export interface SyncedReceiptInfo {
  savedAt: number;
  version?: string;
  revision?: number;
}
/** Chromium Fetch keepalive 单页在途请求体硬上限为 64 KiB（65536 字节）；按 UTF-8 真实字节留安全余量 */
export const KEEPALIVE_MAX_BYTES = 60_000;

const utf8Encoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;
/** 计算字符串实际 UTF-8 编码字节数（避免中文/emoji 下 body.length 远小于真实传输字节导致 keepalive 拒收） */
export function utf8ByteLength(str: string): number {
  if (!str) return 0;
  if (utf8Encoder) return utf8Encoder.encode(str).byteLength;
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

function recordVersionToken(kind: Kind, data: unknown): string {
  if (data === null || data === undefined) return "deleted";
  const payload = `${kind}\0${stableStringify(data)}`;
  return `v1:${fnv1a32(payload, 0x811c9dc5)}${fnv1a32(payload, 0x9e3779b1)}`;
}

const revKey = (kind: Kind, id: string) => `trainer.web.rev:${kind}:${id}`;
const metaKey = (kind: Kind, id: string) => `trainer.web.rev:meta:${kind}:${id}`;
const META_KEY_PREFIX = "trainer.web.rev:meta:";
const getRev = (kind: Kind, id: string) => { try { return Number(localStorage.getItem(revKey(kind, id))) || 0; } catch { return 0; } };
const setRev = (kind: Kind, id: string, n: number) => { try { localStorage.setItem(revKey(kind, id), String(n)); } catch { /* */ } };
const setRevMax = (kind: Kind, id: string, n: number) => { if (Number.isFinite(n) && n > getRev(kind, id)) setRev(kind, id, n); };
const path = (kind: Kind, id: string) => `/v1/learning/records/${kind}/${encodeURIComponent(id)}`;
const savedAtOf = (d: any) => (d && typeof d === "object" && Number.isFinite(d.savedAt) ? Number(d.savedAt) : 0);
const readLocalDraft = (localKey: string): any => {
  try { return JSON.parse(localStorage.getItem(localKey) || "null"); } catch { return null; }
};

interface PendingClearMeta {
  baseRev: number;
  localKey: string;
  clearedVersion?: string;
  clearedSavedAt?: number;
  clearedSyncedVersion?: string;
  clearedSyncedRevision?: number;
  tombstoneTs?: number;
}

interface WebRecordMeta {
  owner: string | null;
  dirtyVersion?: string;
  dirtySavedAt?: number;
  dirtyBaseRev?: number;
  tombstoneRev?: number;
  tombstoneUpdatedAt?: string;
  pendingClear?: PendingClearMeta;
  conflict?: RecordConflict;
}

function inferChannel(kind: Kind, data: unknown): "reading" | "listening" | "writing" {
  if (kind === "writing-draft") return "writing";
  const ch = (data as any)?.channel;
  return ch === "listening" || ch === "1" ? "listening" : "reading";
}

function sanitizePersistedConflict(c: RecordConflict): RecordConflict {
  return {
    kind: c.kind,
    id: c.id,
    owner: c.owner ?? null,
    reason: c.reason,
    localAction: c.localAction,
    baseRevision: c.baseRevision,
    remoteRevision: c.remoteRevision,
    ...(c.remoteUpdatedAt ? { remoteUpdatedAt: c.remoteUpdatedAt } : {}),
    ...(c.remoteSavedAt && c.remoteSavedAt > 0 ? { remoteSavedAt: c.remoteSavedAt } : {}),
    ...(c.localSavedAt && c.localSavedAt > 0 ? { localSavedAt: c.localSavedAt } : {}),
    ...(c.localVersion ? { localVersion: c.localVersion } : {}),
    ...(c.channel ? { channel: c.channel } : {}),
    detectedAt: c.detectedAt
  };
}

function readRecordMeta(kind: Kind, id: string, expectedOwner: string | null): WebRecordMeta | null {
  try {
    const raw = localStorage.getItem(metaKey(kind, id));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WebRecordMeta;
    if (!parsed || typeof parsed !== "object") return null;
    const storedOwner = parsed.owner ?? null;
    if (expectedOwner !== null) {
      if (storedOwner !== expectedOwner) return null;
    } else if (storedOwner !== null) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeRecordMeta(kind: Kind, id: string, meta: WebRecordMeta | null) {
  try {
    if (!meta) {
      localStorage.removeItem(metaKey(kind, id));
      return;
    }
    const hasFields = Boolean(
      meta.dirtyVersion ||
      (meta.tombstoneRev && meta.tombstoneRev > 0) ||
      meta.pendingClear ||
      meta.conflict
    );
    if (!hasFields) {
      localStorage.removeItem(metaKey(kind, id));
      return;
    }
    localStorage.setItem(metaKey(kind, id), JSON.stringify(meta));
  } catch { /* */ }
}

function markLocalDirtyMeta(kind: Kind, id: string, data: unknown, owner: string | null) {
  if (data === null || data === undefined) return;
  const prev = readRecordMeta(kind, id, owner);
  const ver = recordVersionToken(kind, data);
  const savedAt = savedAtOf(data);
  const knownRev = Math.max(prev?.dirtyBaseRev ?? 0, getRev(kind, id), prev?.tombstoneRev ?? 0);
  const next: WebRecordMeta = {
    owner,
    ...(prev?.tombstoneRev ? { tombstoneRev: prev.tombstoneRev } : {}),
    ...(prev?.tombstoneUpdatedAt ? { tombstoneUpdatedAt: prev.tombstoneUpdatedAt } : {}),
    ...(prev?.conflict ? { conflict: prev.conflict } : {}),
    dirtyVersion: ver,
    ...(savedAt > 0 ? { dirtySavedAt: savedAt } : {}),
    dirtyBaseRev: knownRev
  };
  writeRecordMeta(kind, id, next);
}

function clearDirtyMetaIfMatches(kind: Kind, id: string, owner: string | null, version?: string) {
  const prev = readRecordMeta(kind, id, owner);
  if (!prev || !prev.dirtyVersion) return;
  if (version && prev.dirtyVersion !== version) return;
  const { dirtyVersion: _dv, dirtySavedAt: _ds, dirtyBaseRev: _db, ...rest } = prev;
  writeRecordMeta(kind, id, rest);
}

function recordPendingClearMeta(kind: Kind, id: string, localKey: string, owner: string | null, clearCtx?: ClearRecordContext) {
  const prev = readRecordMeta(kind, id, owner);
  const next: WebRecordMeta = {
    owner,
    ...(prev?.tombstoneRev ? { tombstoneRev: prev.tombstoneRev } : {}),
    ...(prev?.tombstoneUpdatedAt ? { tombstoneUpdatedAt: prev.tombstoneUpdatedAt } : {}),
    pendingClear: {
      baseRev: getRev(kind, id),
      localKey,
      ...(clearCtx?.clearedVersion ? { clearedVersion: clearCtx.clearedVersion } : {}),
      ...(clearCtx?.clearedSavedAt && clearCtx.clearedSavedAt > 0 ? { clearedSavedAt: clearCtx.clearedSavedAt } : {}),
      ...(clearCtx?.clearedSyncedVersion ? { clearedSyncedVersion: clearCtx.clearedSyncedVersion } : {}),
      ...(clearCtx?.clearedSyncedRevision !== undefined ? { clearedSyncedRevision: clearCtx.clearedSyncedRevision } : {}),
      ...(clearCtx?.tombstoneTs && clearCtx.tombstoneTs > 0 ? { tombstoneTs: clearCtx.tombstoneTs } : {})
    }
  };
  writeRecordMeta(kind, id, next);
}

function clearPendingClearMeta(kind: Kind, id: string, owner: string | null) {
  const prev = readRecordMeta(kind, id, owner);
  if (!prev || !prev.pendingClear) return;
  const { pendingClear: _pc, ...rest } = prev;
  writeRecordMeta(kind, id, rest);
}

function recordTombstoneMeta(kind: Kind, id: string, owner: string | null, rev: number, updatedAt?: string, dropPendingClear = true) {
  const prev = readRecordMeta(kind, id, owner);
  const nextRev = Math.max(prev?.tombstoneRev ?? 0, Number.isFinite(rev) && rev > 0 ? rev : 0);
  const next: WebRecordMeta = {
    ...(prev || { owner }),
    owner,
    ...(nextRev > 0 ? { tombstoneRev: nextRev } : {}),
    ...(updatedAt ? { tombstoneUpdatedAt: updatedAt } : {})
  };
  if (dropPendingClear) delete next.pendingClear;
  writeRecordMeta(kind, id, next);
}

function matchesClearTarget(
  kind: Kind,
  latestData: unknown,
  latestRev: number,
  ctx?: ClearRecordContext | PendingClearMeta
): boolean {
  if (!ctx || latestData === null || latestData === undefined) return false;
  const latestVer = recordVersionToken(kind, latestData);
  if (ctx.clearedVersion && latestVer === ctx.clearedVersion) return true;
  if (
    ctx.clearedSyncedVersion &&
    latestVer === ctx.clearedSyncedVersion &&
    (ctx.clearedSyncedRevision === undefined || latestRev === ctx.clearedSyncedRevision)
  ) {
    return true;
  }
  return false;
}

interface Pending {
  kind: Kind;
  id: string;
  localKey: string;
  data: any;
  timer: ReturnType<typeof setTimeout> | null;
  gen: number;
  seq: number;
  owner: string | null;
  clearCtx?: ClearRecordContext;
}

export interface RecordSyncedMeta {
  version?: string;
  revision?: number;
  clearedAt?: number;
}

const queue = new Map<string, Pending>();
const chains = new Map<string, Promise<void>>();
const failedKeys = new Set<string>();
const conflictMap = new Map<string, RecordConflict>();
const keySeq = new Map<string, number>();
const inFlightAborts = new Set<AbortController>();
const beforeHideFlushers = new Set<() => void>();
let generation = 0;
let inFlightKeepaliveBytes = 0;
let syncGuard: ((expectedOwner: string | null) => boolean) | null = null;
let onSyncedHook: ((kind: Kind, id: string, savedAt: number, owner: string | null, meta?: RecordSyncedMeta) => void) | null = null;
let isSyncedHook: ((kind: Kind, id: string, savedAt: number, owner: string | null, data?: unknown) => boolean) | null = null;
let getReceiptHook: ((kind: Kind, id: string, owner: string | null) => SyncedReceiptInfo | null) | null = null;

function ownerToAccountId(owner: string | null): string | null {
  if (!owner || !owner.startsWith("acct:") || owner === "acct:unknown" || owner.startsWith("acct:p-")) return null;
  const id = owner.slice("acct:".length).trim();
  return id || null;
}

function isAccountMismatchResponse(status: number, body: any): boolean {
  if (status !== 409 && status !== 403) return false;
  const code = String(body?.error || body?.code || "");
  return code === "ACCOUNT_MISMATCH";
}

function dispatchRecordEvent(name: string) {
  try {
    if (typeof window !== "undefined" && typeof CustomEvent !== "undefined") {
      window.dispatchEvent(new CustomEvent(name));
    }
  } catch { /* 非浏览器环境忽略 */ }
}

/** 由编辑视图注册：在切后台 / pagehide 发起 keepalive PUT 之前先同步把 <400ms 防抖草稿落盘并入队 */
export function registerBeforeHideFlusher(fn: () => void): () => void {
  beforeHideFlushers.add(fn);
  return () => { beforeHideFlushers.delete(fn); };
}

function runBeforeHideFlushers() {
  for (const fn of [...beforeHideFlushers]) {
    try { fn(); } catch { /* 单个视图回调失败不阻断其他草稿刷盘 */ }
  }
}

/** 由 drafts.ts 注册账号归属守卫与同步回执回调 */
export function configureRecordSync(opts: {
  guard?: ((expectedOwner: string | null) => boolean) | null;
  onSynced?: ((kind: Kind, id: string, savedAt: number, owner: string | null, meta?: RecordSyncedMeta) => void) | null;
  isSynced?: ((kind: Kind, id: string, savedAt: number, owner: string | null, data?: unknown) => boolean) | null;
  getReceipt?: ((kind: Kind, id: string, owner: string | null) => SyncedReceiptInfo | null) | null;
}) {
  if ("guard" in opts) syncGuard = opts.guard ?? null;
  if ("onSynced" in opts) onSyncedHook = opts.onSynced ?? null;
  if ("isSynced" in opts) isSyncedHook = opts.isSynced ?? null;
  if ("getReceipt" in opts) getReceiptHook = opts.getReceipt ?? null;
}

function persistConflictMeta(conflict: RecordConflict) {
  const prev = readRecordMeta(conflict.kind, conflict.id, conflict.owner);
  const next: WebRecordMeta = {
    ...(prev || { owner: conflict.owner }),
    owner: conflict.owner,
    conflict: sanitizePersistedConflict(conflict)
  };
  writeRecordMeta(conflict.kind, conflict.id, next);
}

function clearConflictMeta(kind: Kind, id: string, owner: string | null) {
  const prev = readRecordMeta(kind, id, owner);
  if (!prev || !prev.conflict) return;
  const { conflict: _c, ...rest } = prev;
  writeRecordMeta(kind, id, rest);
}

function parseRecKey(k: string): { kind: Kind; id: string } | null {
  const colon = k.indexOf(":");
  if (colon <= 0) return null;
  const kind = k.slice(0, colon);
  const id = k.slice(colon + 1);
  if ((kind !== "exam-draft" && kind !== "writing-draft") || !id) return null;
  return { kind, id };
}

function syncConflictSummary() {
  syncState.conflictCount = conflictMap.size;
  syncState.conflict = conflictMap.size > 0;
  syncState.conflictTick += 1;
}

function markKeyConflict(k: string, conflict: RecordConflict) {
  const clean = sanitizePersistedConflict(conflict);
  conflictMap.set(k, clean);
  persistConflictMeta(clean);
  syncConflictSummary();
  markKeyFailed(k);
}

function clearKeyConflict(k: string) {
  const existing = conflictMap.get(k);
  const removed = conflictMap.delete(k);
  if (existing) {
    clearConflictMeta(existing.kind, existing.id, existing.owner);
  } else {
    const parsed = parseRecKey(k);
    if (parsed) {
      try {
        const raw = localStorage.getItem(metaKey(parsed.kind, parsed.id));
        if (raw) {
          const parsedMeta = JSON.parse(raw) as WebRecordMeta;
          if (parsedMeta?.conflict) {
            const { conflict: _c, ...rest } = parsedMeta;
            writeRecordMeta(parsed.kind, parsed.id, rest);
          }
        }
      } catch { /* */ }
    }
  }
  if (removed) {
    syncConflictSummary();
  }
}

/** 从当前账号的本地元数据恢复页面重载前尚未处理的冲突记录（绝不跨账号恢复） */
export function hydratePersistedConflicts(expectedOwner: string | null): RecordConflict[] {
  if (!IS_WEB || !expectedOwner || !expectedOwner.startsWith("acct:")) return [];
  const gen = generation;
  if (!canRun(gen, expectedOwner)) return [];
  let changed = false;
  try {
    if (typeof localStorage.length !== "number" || typeof localStorage.key !== "function") {
      return listRecordConflicts(expectedOwner);
    }
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const mk = localStorage.key(i) || "";
      if (mk.startsWith(META_KEY_PREFIX)) keys.push(mk);
    }
    for (const mk of keys) {
      const rest = mk.slice(META_KEY_PREFIX.length);
      const parsedKey = parseRecKey(rest);
      if (!parsedKey) continue;
      const meta = readRecordMeta(parsedKey.kind, parsedKey.id, expectedOwner);
      const c = meta?.conflict;
      if (!c || c.owner !== expectedOwner) continue;
      const k = `${parsedKey.kind}:${parsedKey.id}`;
      if (c.reason === "remote-clear-vs-unsynced-local") {
        const localKey = parsedKey.kind === "writing-draft" ? `trainer.write.v1:${parsedKey.id}` : `trainer.exam.v1:${parsedKey.id}`;
        if (readLocalDraft(localKey) === null) {
          clearConflictMeta(parsedKey.kind, parsedKey.id, expectedOwner);
          continue;
        }
      }
      if (!conflictMap.has(k)) {
        conflictMap.set(k, sanitizePersistedConflict(c));
        failedKeys.add(k);
        changed = true;
      }
    }
  } catch { /* */ }
  if (changed) {
    syncState.failed = failedKeys.size > 0;
    syncConflictSummary();
  }
  return listRecordConflicts(expectedOwner);
}

/** 查询某条草稿当前是否存在未解决的同步冲突（可按账号归属过滤） */
export function getRecordConflict(kind: Kind, id: string, owner?: string | null): RecordConflict | null {
  const c = conflictMap.get(`${kind}:${id}`);
  if (!c) return null;
  if (owner !== undefined && c.owner !== owner) return null;
  return { ...c };
}

/** 列出当前所有未解决的同步冲突（可按账号归属过滤） */
export function listRecordConflicts(owner?: string | null): RecordConflict[] {
  const out: RecordConflict[] = [];
  for (const c of conflictMap.values()) {
    if (owner !== undefined && c.owner !== owner) continue;
    out.push({ ...c });
  }
  return out;
}

export function isRecordFailed(kind: Kind, id: string): boolean {
  return failedKeys.has(`${kind}:${id}`);
}

export function hasTrackedFailures(): boolean {
  return failedKeys.size > 0;
}

/** 由 drafts.ts 在网页端本地落盘后登记未同步内容摘要与基准修订号（即使 opts.sync=false 或离线/过期也保留因果标记） */
export function noteLocalWebDraftWritten(kind: Kind, id: string, data: unknown, owner: string | null) {
  if (!IS_WEB || data === null || data === undefined) return;
  markLocalDirtyMeta(kind, id, data, owner);
  const k = `${kind}:${id}`;
  const existing = conflictMap.get(k);
  if (existing && existing.owner === owner && existing.reason === "remote-clear-vs-unsynced-local") {
    const updated: RecordConflict = {
      ...existing,
      localSavedAt: savedAtOf(data) || existing.localSavedAt,
      localVersion: recordVersionToken(kind, data),
      channel: inferChannel(kind, data)
    };
    conflictMap.set(k, updated);
    persistConflictMeta(updated);
    syncConflictSummary();
  }
}

function canRun(gen: number, owner: string | null): boolean {
  if (gen !== generation) return false;
  if (syncGuard && !syncGuard(owner)) return false;
  return true;
}

function nextKeySeq(k: string): number {
  const n = (keySeq.get(k) ?? 0) + 1;
  keySeq.set(k, n);
  return n;
}

function isLatestForKey(k: string, seq: number): boolean {
  return keySeq.get(k) === seq && !queue.has(k);
}

function markKeyFailed(k: string) {
  failedKeys.add(k);
  syncState.failed = true;
}

function clearKeyFailed(k: string) {
  failedKeys.delete(k);
  syncState.failed = failedKeys.size > 0;
}

/** 退出登录、切号或检测到旧标签页失效时立即取消所有待同步/在途草稿请求 */
export function cancelPendingRecords() {
  generation++;
  for (const p of queue.values()) {
    if (p.timer) clearTimeout(p.timer);
    p.timer = null;
  }
  queue.clear();
  chains.clear();
  failedKeys.clear();
  conflictMap.clear();
  keySeq.clear();
  for (const ac of inFlightAborts) {
    try { ac.abort(); } catch { /* */ }
  }
  inFlightAborts.clear();
  syncState.failed = false;
  syncConflictSummary();
}

function buildClearContext(kind: Kind, id: string, localKey: string, owner: string | null, provided?: ClearRecordContext): ClearRecordContext {
  const ctx: ClearRecordContext = { ...(provided || {}) };
  if (!ctx.clearedVersion) {
    const local = readLocalDraft(localKey);
    if (local) {
      ctx.clearedVersion = recordVersionToken(kind, local);
      const ts = savedAtOf(local);
      if (ts > 0 && !ctx.clearedSavedAt) ctx.clearedSavedAt = ts;
    }
  }
  if (!ctx.clearedSyncedVersion) {
    const receipt = getReceiptHook?.(kind, id, owner) ?? null;
    if (receipt?.version) ctx.clearedSyncedVersion = receipt.version;
    if (receipt?.revision !== undefined && ctx.clearedSyncedRevision === undefined) {
      ctx.clearedSyncedRevision = receipt.revision;
    }
    if (receipt?.savedAt && !ctx.clearedSavedAt) ctx.clearedSavedAt = receipt.savedAt;
  }
  return ctx;
}

async function push(p: Pending) {
  if (!canRun(p.gen, p.owner)) return;
  const { kind, id, localKey } = p;
  const k = `${kind}:${id}`;
  let data = p.data;
  let base = getRev(kind, id);
  const ac = new AbortController();
  inFlightAborts.add(ac);
  try {
    const expectedAccountId = ownerToAccountId(p.owner);
    for (let i = 0; i < 3; i++) {
      if (!canRun(p.gen, p.owner)) return;
      const r = await webWrite<any>(
        "PUT",
        path(kind, id),
        { baseRevision: base, data },
        requestId(),
        { signal: ac.signal, guard: () => canRun(p.gen, p.owner), ...(expectedAccountId ? { expectedAccountId } : {}) }
      );
      if (!canRun(p.gen, p.owner)) return;
      if (isAccountMismatchResponse(r.status, r.body)) {
        // 绝不将跨账号不一致当作普通版本冲突重试，也不触碰本机草稿
        cancelPendingRecords();
        dispatchRecordEvent("trainer-web-account-mismatch");
        return;
      }
      if (r.status === 401) {
        if (p.gen === generation && isLatestForKey(k, p.seq)) {
          clearKeyConflict(k);
          clearKeyFailed(k);
        }
        dispatchRecordEvent("trainer-web-auth");
        return;
      }
      if (r.status === 200 && String(r.body?.code) === "200") {
        const nextRev = Number(r.body.data?.revision) || base + 1;
        const updatedAt = typeof r.body.data?.updatedAt === "string" ? r.body.data.updatedAt : undefined;
        setRevMax(kind, id, nextRev);
        syncState.lastOkAt = Date.now();
        if (data === null) {
          recordTombstoneMeta(kind, id, p.owner, nextRev, updatedAt, isLatestForKey(k, p.seq));
          if (isLatestForKey(k, p.seq)) {
            clearKeyConflict(k);
            clearKeyFailed(k);
          }
          const clearedAt = p.clearCtx?.clearedSavedAt || p.clearCtx?.tombstoneTs;
          if (isLatestForKey(k, p.seq) || (clearedAt && clearedAt > 0)) {
            onSyncedHook?.(
              kind,
              id,
              -1,
              p.owner,
              { revision: nextRev, ...(clearedAt && clearedAt > 0 ? { clearedAt } : {}) }
            );
          }
        } else {
          const ver = recordVersionToken(kind, data);
          clearDirtyMetaIfMatches(kind, id, p.owner, ver);
          const metaNow = readRecordMeta(kind, id, p.owner);
          if (isLatestForKey(k, p.seq)) {
            clearKeyConflict(k);
            clearKeyFailed(k);
          }
          // 若在途期间已有后续清稿待发，绝不再为已清旧稿补写已同步回执
          if (!metaNow?.pendingClear) {
            onSyncedHook?.(kind, id, savedAtOf(data), p.owner, { version: ver, revision: nextRev });
          }
        }
        syncState.receiptTick += 1;
        return;
      }
      if (r.status === 409 && r.body?.data && "latest" in r.body.data) {
        const latest = r.body.data.latest;
        const latestRev = Number(latest?.revision) || 0;

        // 若本记录已有更新的本地操作入队或发车，绝不用过时在途请求覆写服务端或本机；
        // 且当 latest.data !== null 时不盲目推高本地 rev，防止后续排队中的 data:null 跳过冲突校验直接覆写他端新稿。
        if (queue.has(k) || keySeq.get(k) !== p.seq) {
          if (latest && latest.data === null) {
            setRevMax(kind, id, latestRev);
            recordTombstoneMeta(kind, id, p.owner, latestRev, latest.updatedAt, false);
          }
          return;
        }

        // ---- 场景 A：本端尝试清除（data === null）遇 409 ----
        if (data === null) {
          if (!latest || latest.data === null) {
            // 服务端已无记录或已是删除标记：无需再次 PUT 推高修订号，直接收敛
            if (latest && latest.data === null) {
              setRevMax(kind, id, latestRev);
              recordTombstoneMeta(kind, id, p.owner, latestRev, latest.updatedAt, true);
            } else {
              setRev(kind, id, 0);
              clearPendingClearMeta(kind, id, p.owner);
            }
            clearKeyConflict(k);
            clearKeyFailed(k);
            syncState.lastOkAt = Date.now();
            const clearedAt = p.clearCtx?.clearedSavedAt || p.clearCtx?.tombstoneTs;
            onSyncedHook?.(
              kind,
              id,
              -1,
              p.owner,
              { revision: latestRev, ...(clearedAt && clearedAt > 0 ? { clearedAt } : {}) }
            );
            syncState.receiptTick += 1;
            return;
          }
          // 服务端存在非空草稿：仅当内容版本与本端本次所清草稿（或已同步基线版本）严格一致时才允许重发清除
          if (matchesClearTarget(kind, latest.data, latestRev, p.clearCtx)) {
            base = latestRev;
            continue;
          }
          // 他端已推进到未观察过的新版本：严禁无条件重发 data:null 覆盖！保留远端新稿并明确冲突与待处理状态
          clearPendingClearMeta(kind, id, p.owner);
          markKeyConflict(k, {
            kind,
            id,
            owner: p.owner,
            reason: "stale-clear-remote-updated",
            localAction: "clear",
            baseRevision: base,
            remoteRevision: latestRev,
            ...(typeof latest.updatedAt === "string" ? { remoteUpdatedAt: latest.updatedAt } : {}),
            ...(savedAtOf(latest.data) > 0 ? { remoteSavedAt: savedAtOf(latest.data) } : {}),
            channel: inferChannel(kind, latest.data),
            detectedAt: Date.now()
          });
          syncState.receiptTick += 1;
          return;
        }

        // ---- 场景 B：本端保存非空草稿（data !== null）遇 409 ----
        if (!latest) {
          base = 0;
          continue;
        }
        if (latest.data === null) {
          // 服务端已是删除标记：若当前推送的正是此前已同步过的旧版本，严禁借 409 重试复活已删旧稿
          const dataTs = savedAtOf(data);
          const dataVer = recordVersionToken(kind, data);
          const receipt = getReceiptHook?.(kind, id, p.owner) ?? null;
          const alreadySyncedBeforeTombstone = Boolean(
            dataTs > 0 &&
            isSyncedHook?.(kind, id, dataTs, p.owner, data) &&
            (receipt?.revision === undefined || receipt.revision < latestRev)
          );
          if (alreadySyncedBeforeTombstone) {
            const curLocal = readLocalDraft(localKey);
            if (curLocal && recordVersionToken(kind, curLocal) === dataVer) {
              try { localStorage.removeItem(localKey); } catch { /* */ }
            }
            setRevMax(kind, id, latestRev);
            clearDirtyMetaIfMatches(kind, id, p.owner, dataVer);
            recordTombstoneMeta(kind, id, p.owner, latestRev, latest.updatedAt, true);
            clearKeyConflict(k);
            clearKeyFailed(k);
            onSyncedHook?.(kind, id, -1, p.owner, { revision: latestRev, clearedAt: dataTs });
            syncState.receiptTick += 1;
            return;
          }
          // 本机确有未同步的新内容（离线复练 / 显式重试 / 离线编辑）：以最新修订号重推保护未同步内容
          base = latestRev;
          continue;
        }

        const dataVer = recordVersionToken(kind, data);
        const latestVer = recordVersionToken(kind, latest.data);
        const latestTs = savedAtOf(latest.data);
        if (dataVer === latestVer) {
          // 服务端已是同一份内容：直接采纳修订号与回执，不浪费额外 PUT
          setRevMax(kind, id, latestRev);
          clearDirtyMetaIfMatches(kind, id, p.owner, dataVer);
          clearKeyConflict(k);
          clearKeyFailed(k);
          syncState.lastOkAt = Date.now();
          onSyncedHook?.(kind, id, latestTs, p.owner, { version: latestVer, revision: latestRev });
          syncState.receiptTick += 1;
          return;
        }
        if (savedAtOf(data) >= latestTs) {
          base = latestRev;
          continue;
        }
        const curLocal = readLocalDraft(localKey);
        const curLocalTs = savedAtOf(curLocal);
        if (
          curLocal &&
          (curLocalTs > latestTs ||
            (curLocalTs === latestTs && recordVersionToken(kind, curLocal) !== latestVer))
        ) {
          data = curLocal;
          base = latestRev;
          continue;
        }
        // 服务器上的版本更新（另一台设备后来又改过）：仅在归属未变化时采用
        if (!canRun(p.gen, p.owner)) return;
        try { localStorage.setItem(localKey, JSON.stringify(latest.data)); } catch { /* */ }
        setRevMax(kind, id, latestRev);
        clearDirtyMetaIfMatches(kind, id, p.owner);
        clearKeyConflict(k);
        clearKeyFailed(k);
        onSyncedHook?.(kind, id, latestTs, p.owner, {
          version: latestVer,
          revision: latestRev
        });
        syncState.receiptTick += 1;
        return;
      }
      throw new Error(r.body?.message || r.body?.msg || `同步失败（${r.status}）`);
    }
    throw new Error("同步冲突未解决");
  } finally {
    inFlightAborts.delete(ac);
  }
}

function run(p: Pending) {
  const k = `${p.kind}:${p.id}`;
  if (p.timer) { clearTimeout(p.timer); p.timer = null; }
  if (queue.get(k) === p) queue.delete(k);
  if (!canRun(p.gen, p.owner)) return Promise.resolve();
  syncState.pending++;
  const prev = chains.get(k) ?? Promise.resolve();
  const next = prev
    .then(() => push(p))
    .then(
      () => {
        if (p.gen === generation && isLatestForKey(k, p.seq) && !conflictMap.has(k)) {
          clearKeyFailed(k);
        }
      },
      (err: any) => {
        if (err?.code === "ABORTED" || !canRun(p.gen, p.owner)) return;
        if (isLatestForKey(k, p.seq)) markKeyFailed(k);
      }
    )
    .finally(() => {
      syncState.pending = Math.max(0, syncState.pending - 1);
      if (chains.get(k) === next) chains.delete(k);
    });
  chains.set(k, next);
  return next;
}

/** 本机草稿写入后调用：去抖后推到服务器。data=null 表示删除 */
export function syncRecord(
  kind: Kind,
  id: string,
  localKey: string,
  data: any,
  delay = 2500,
  expectedOwner: string | null = null,
  opts?: SyncRecordOptions
) {
  if (!IS_WEB) return;
  const gen = generation;
  if (!canRun(gen, expectedOwner)) return;
  const k = `${kind}:${id}`;
  // 自动保存/保活链路遇到当前账号未解决冲突时，绝不隐式代选上传或清除
  if (opts?.auto && !opts?.resolveConflict) {
    const existingConflict = conflictMap.get(k);
    if (existingConflict && existingConflict.owner === expectedOwner) {
      return;
    }
  }
  const seq = nextKeySeq(k);
  const clearCtx = data === null ? buildClearContext(kind, id, localKey, expectedOwner, opts?.clearContext) : undefined;
  if (data === null) {
    recordPendingClearMeta(kind, id, localKey, expectedOwner, clearCtx);
  } else {
    markLocalDirtyMeta(kind, id, data, expectedOwner);
  }
  const old = queue.get(k);
  // 已排队且归属代次一致：只换成最新内容，不重置计时器。做题页计时进行中每 2 秒写一次草稿，若每次都重新去抖，草稿永远推不上去
  if (old?.timer && delay > 0 && old.gen === gen && old.owner === expectedOwner) {
    old.data = data;
    old.localKey = localKey;
    old.seq = seq;
    old.clearCtx = clearCtx;
    return;
  }
  if (old?.timer) clearTimeout(old.timer);
  const p: Pending = { kind, id, localKey, data, timer: null, gen, seq, owner: expectedOwner, ...(clearCtx ? { clearCtx } : {}) };
  queue.set(k, p);
  if (delay <= 0) { void run(p); return; }
  p.timer = setTimeout(() => void run(p), delay);
}

function retryAfterKeepaliveFailure(p: Pending) {
  const k = `${p.kind}:${p.id}`;
  if (!canRun(p.gen, p.owner)) return;
  // 若已有更新的草稿入队或发车，绝不用迟到的旧 keepalive 载荷覆写新草稿
  if (queue.has(k) || keySeq.get(k) !== p.seq) return;
  let retryData = p.data;
  if (retryData !== null) {
    const curLocal = readLocalDraft(p.localKey);
    if (curLocal && savedAtOf(curLocal) > savedAtOf(retryData)) {
      retryData = curLocal;
    }
  }
  syncRecord(
    p.kind,
    p.id,
    p.localKey,
    retryData,
    0,
    p.owner,
    retryData === null && p.clearCtx ? { clearContext: p.clearCtx } : undefined
  );
}

function sendKeepalive(p: Pending) {
  if (p.timer) { clearTimeout(p.timer); p.timer = null; }
  const k = `${p.kind}:${p.id}`;
  if (queue.get(k) === p) queue.delete(k);
  if (!canRun(p.gen, p.owner)) return;
  const body = JSON.stringify({ baseRevision: getRev(p.kind, p.id), data: p.data });
  const bodyBytes = utf8ByteLength(body);
  // 按真实 UTF-8 字节数与页内总在途 keepalive 预算共同判定，超限直接回退普通单包 PUT（不截断、不撞 Chromium 64 KiB 拒收）
  if (bodyBytes > KEEPALIVE_MAX_BYTES || inFlightKeepaliveBytes + bodyBytes > KEEPALIVE_MAX_BYTES) {
    void run(p);
    return;
  }
  const expectedAccountId = ownerToAccountId(p.owner);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Idempotency-Key": requestId(),
    ...(expectedAccountId ? { "X-Expected-Account-Id": expectedAccountId } : {})
  };
  let reqPromise: Promise<Response>;
  inFlightKeepaliveBytes += bodyBytes;
  syncState.pending += 1;
  try {
    // 必须在 pagehide / beforeunload / visibilitychange 同步调用栈内直接发起 fetch(keepalive:true)
    reqPromise = fetch(WEB_API + path(p.kind, p.id), {
      method: "PUT",
      keepalive: true,
      credentials: "same-origin",
      headers,
      body
    });
  } catch {
    inFlightKeepaliveBytes = Math.max(0, inFlightKeepaliveBytes - bodyBytes);
    syncState.pending = Math.max(0, syncState.pending - 1);
    if (canRun(p.gen, p.owner) && !queue.has(k) && keySeq.get(k) === p.seq) void run(p);
    return;
  }

  let settledFallback = false;
  const tracked = reqPromise
    .then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }))
    .then(({ status, body: j }) => {
      if (isAccountMismatchResponse(status, j)) {
        cancelPendingRecords();
        dispatchRecordEvent("trainer-web-account-mismatch");
        return;
      }
      if (status === 401) {
        if (canRun(p.gen, p.owner)) settledFallback = true;
        else dispatchRecordEvent("trainer-web-auth");
        return;
      }
      if (!canRun(p.gen, p.owner)) return;
      if (status === 200 && String(j?.code) === "200") {
        const nextRev = Number(j.data?.revision) || 0;
        const updatedAt = typeof j.data?.updatedAt === "string" ? j.data.updatedAt : undefined;
        if (nextRev > 0) setRevMax(p.kind, p.id, nextRev);
        syncState.lastOkAt = Date.now();
        if (p.data === null) {
          recordTombstoneMeta(p.kind, p.id, p.owner, nextRev, updatedAt, isLatestForKey(k, p.seq));
          if (isLatestForKey(k, p.seq)) {
            clearKeyConflict(k);
            clearKeyFailed(k);
          }
          const clearedAt = p.clearCtx?.clearedSavedAt || p.clearCtx?.tombstoneTs;
          if (isLatestForKey(k, p.seq) || (clearedAt && clearedAt > 0)) {
            onSyncedHook?.(
              p.kind,
              p.id,
              -1,
              p.owner,
              { ...(nextRev > 0 ? { revision: nextRev } : {}), ...(clearedAt && clearedAt > 0 ? { clearedAt } : {}) }
            );
          }
        } else {
          const ver = recordVersionToken(p.kind, p.data);
          clearDirtyMetaIfMatches(p.kind, p.id, p.owner, ver);
          const metaNow = readRecordMeta(p.kind, p.id, p.owner);
          if (isLatestForKey(k, p.seq)) {
            clearKeyConflict(k);
            clearKeyFailed(k);
          }
          if (!metaNow?.pendingClear) {
            onSyncedHook?.(
              p.kind,
              p.id,
              savedAtOf(p.data),
              p.owner,
              { version: ver, ...(nextRev > 0 ? { revision: nextRev } : {}) }
            );
          }
        }
        syncState.receiptTick += 1;
      } else {
        settledFallback = true;
      }
    })
    .catch(() => {
      if (!canRun(p.gen, p.owner)) return;
      settledFallback = true;
    })
    .finally(() => {
      inFlightKeepaliveBytes = Math.max(0, inFlightKeepaliveBytes - bodyBytes);
      syncState.pending = Math.max(0, syncState.pending - 1);
      if (chains.get(k) === tracked) chains.delete(k);
      if (settledFallback) retryAfterKeepaliveFailure(p);
    });
  chains.set(k, tracked);
}

/** 立即推送所有排队的草稿（离开页面、切后台时；keepalive=true 用于页面即将隐藏/关闭通道） */
export function flushRecords(opts?: { keepalive?: boolean }) {
  if (opts?.keepalive) {
    for (const p of [...queue.values()]) sendKeepalive(p);
    return Promise.all([...chains.values()]).then(() => undefined);
  }
  for (const p of [...queue.values()]) void run(p);
  return Promise.all([...chains.values()]).then(() => undefined);
}

/** 重新尝试此前因断网/失联未能送达服务器的清除标记（严格校验当前归属且仅当本机仍无新草稿时触发） */
export function retryPendingClears(expectedOwner?: string | null): Promise<void> {
  if (!IS_WEB) return Promise.resolve();
  const gen = generation;
  try {
    if (typeof localStorage.length !== "number" || typeof localStorage.key !== "function") {
      return Promise.resolve();
    }
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) || "";
      if (k.startsWith(META_KEY_PREFIX)) keys.push(k);
    }
    for (const mk of keys) {
      const rest = mk.slice(META_KEY_PREFIX.length);
      const colon = rest.indexOf(":");
      if (colon <= 0) continue;
      const kind = rest.slice(0, colon) as Kind;
      const id = rest.slice(colon + 1);
      if (kind !== "exam-draft" && kind !== "writing-draft") continue;
      const raw = localStorage.getItem(mk);
      if (!raw) continue;
      let parsed: WebRecordMeta | null = null;
      try { parsed = JSON.parse(raw) as WebRecordMeta; } catch { continue; }
      if (!parsed?.pendingClear) continue;
      const owner = parsed.owner ?? null;
      if (expectedOwner !== undefined && owner !== expectedOwner) continue;
      if (!canRun(gen, owner)) continue;
      const recKey = `${kind}:${id}`;
      if (queue.has(recKey) || chains.has(recKey) || conflictMap.has(recKey)) continue;
      const localKey = parsed.pendingClear.localKey || (kind === "writing-draft" ? `trainer.write.v1:${id}` : `trainer.exam.v1:${id}`);
      // 若本机已重新写入新草稿，取消旧待清标记，绝不把新稿清掉
      if (readLocalDraft(localKey) !== null) {
        clearPendingClearMeta(kind, id, owner);
        continue;
      }
      syncRecord(kind, id, localKey, null, 0, owner, { clearContext: parsed.pendingClear });
    }
  } catch { /* */ }
  return Promise.all([...chains.values()]).then(() => undefined);
}

/** 进入页面前拉服务器版本：利用修订号、内容摘要与回执判定因果，不盲信两端墙钟；无法区分时保留可找回内容并暴露冲突/待重试状态 */
export async function pullRecord(kind: Kind, id: string, localKey: string, timeout = 4000, expectedOwner: string | null = null): Promise<void> {
  if (!IS_WEB) return;
  const gen = generation;
  if (!canRun(gen, expectedOwner)) return;
  const k = `${kind}:${id}`;
  await Promise.race([chains.get(k), new Promise((r) => setTimeout(r, timeout))]);
  if (!canRun(gen, expectedOwner)) return;
  const expectedAccountId = ownerToAccountId(expectedOwner);
  let finished = false;
  const markOfflineUnsyncedIfNeeded = () => {
    if (!canRun(gen, expectedOwner) || queue.has(k)) return;
    const local = readLocalDraft(localKey);
    const localTs = savedAtOf(local);
    if (local && localTs > 0 && !(isSyncedHook?.(kind, id, localTs, expectedOwner, local))) {
      markKeyFailed(k);
      syncState.receiptTick += 1;
    }
  };
  const job = (async () => {
    const startSeq = keySeq.get(k) ?? 0;
    const localBefore = readLocalDraft(localKey);
    const localBeforeVer = localBefore ? recordVersionToken(kind, localBefore) : null;
    const prevRev = getRev(kind, id);
    const prevMeta = readRecordMeta(kind, id, expectedOwner);

    const r = await webJson<any>(
      path(kind, id),
      {},
      { guard: () => canRun(gen, expectedOwner), ...(expectedAccountId ? { expectedAccountId } : {}) }
    );
    if (!canRun(gen, expectedOwner)) return;
    // GET 在途期间若本机发生新的编辑或清除，绝不拿旧拉取结果覆写或删除
    if (queue.has(k) || (keySeq.get(k) ?? 0) !== startSeq) return;
    const local = readLocalDraft(localKey);
    const localVer = local ? recordVersionToken(kind, local) : null;
    if (localVer !== localBeforeVer) return;
    if (!canRun(gen, expectedOwner)) return;

    const rec = r?.data ?? null;
    const localTs = savedAtOf(local);

    if (!rec) {
      if (prevMeta?.pendingClear) {
        clearPendingClearMeta(kind, id, expectedOwner);
        clearKeyConflict(k);
        clearKeyFailed(k);
      }
      setRev(kind, id, 0);
      if (local && localTs > 0 && !queue.has(k) && canRun(gen, expectedOwner)) {
        syncRecord(kind, id, localKey, local, 0, expectedOwner);
      }
      return;
    }

    const recRev = Number(rec.revision) || 0;

    if (rec.data === null) {
      const deletedAt = Date.parse(rec.updatedAt || "0") || 0;
      if (!local) {
        setRevMax(kind, id, recRev);
        recordTombstoneMeta(kind, id, expectedOwner, recRev, rec.updatedAt, true);
        clearKeyConflict(k);
        clearKeyFailed(k);
        onSyncedHook?.(kind, id, -1, expectedOwner, { revision: recRev });
        syncState.receiptTick += 1;
        return;
      }

      const receipt = getReceiptHook?.(kind, id, expectedOwner) ?? null;
      const localIsSynced = Boolean(localTs > 0 && isSyncedHook?.(kind, id, localTs, expectedOwner, local));
      const hasReceiptForKey = Boolean(receipt && receipt.savedAt > 0);
      const isMarkedDirty = Boolean(prevMeta?.dirtyVersion && localVer && prevMeta.dirtyVersion === localVer);
      const knownBeforePullRev = Math.max(prevRev, prevMeta?.tombstoneRev ?? 0, prevMeta?.dirtyBaseRev ?? 0);
      const clientNow = Date.now();

      // 1) 已同步旧稿（与当前已确认回执完全一致）遇到更新修订号的远端删除标记：因果明确，直接删除本机旧稿，不依赖墙钟、绝不复活
      if (localIsSynced) {
        if (receipt?.revision === undefined || recRev > receipt.revision) {
          try { localStorage.removeItem(localKey); } catch { /* */ }
          setRevMax(kind, id, recRev);
          clearDirtyMetaIfMatches(kind, id, expectedOwner, localVer || undefined);
          recordTombstoneMeta(kind, id, expectedOwner, recRev, rec.updatedAt, true);
          clearKeyConflict(k);
          clearKeyFailed(k);
          onSyncedHook?.(kind, id, -1, expectedOwner, { revision: recRev, clearedAt: localTs });
          syncState.receiptTick += 1;
          return;
        }
        // 修订号未推进却收到 data:null：保守留稿并标记冲突
        markKeyConflict(k, {
          kind,
          id,
          owner: expectedOwner,
          reason: "remote-clear-vs-unsynced-local",
          localAction: "pull",
          baseRevision: prevRev,
          remoteRevision: recRev,
          ...(typeof rec.updatedAt === "string" ? { remoteUpdatedAt: rec.updatedAt } : {}),
          localSavedAt: localTs,
          ...(localVer ? { localVersion: localVer } : {}),
          channel: inferChannel(kind, local),
          detectedAt: clientNow
        });
        syncState.receiptTick += 1;
        return;
      }

      // 2) 本机在拉取前已知修订号已 >= 远端删除修订号且本地存在未同步新稿：因果明确为删除后的真实离线复练，保留并自动补传
      if (knownBeforePullRev >= recRev && recRev > 0) {
        setRevMax(kind, id, recRev);
        clearKeyConflict(k);
        if (!queue.has(k) && canRun(gen, expectedOwner)) {
          syncRecord(kind, id, localKey, local, 0, expectedOwner);
        }
        return;
      }

      // 3) 服务端删除标记时间晚于当前本机墙钟（明确检测到本机时钟落后于服务端）：
      //    严禁以 localTs <= deletedAt 删除未同步本机草稿；因尚未观测过该修订号，保留可找回内容并明确冲突/待重试状态
      const serverClockAheadOfClient = deletedAt > clientNow;
      if (serverClockAheadOfClient) {
        markKeyConflict(k, {
          kind,
          id,
          owner: expectedOwner,
          reason: "remote-clear-vs-unsynced-local",
          localAction: "pull",
          baseRevision: prevRev,
          remoteRevision: recRev,
          ...(typeof rec.updatedAt === "string" ? { remoteUpdatedAt: rec.updatedAt } : {}),
          localSavedAt: localTs,
          ...(localVer ? { localVersion: localVer } : {}),
          channel: inferChannel(kind, local),
          detectedAt: clientNow
        });
        syncState.receiptTick += 1;
        return;
      }

      // 4) 本机有未同步草稿且本地时间戳严格晚于未超前的远端删除时间：保留并补传
      if (localTs > deletedAt) {
        setRevMax(kind, id, recRev);
        clearKeyConflict(k);
        if (!queue.has(k) && canRun(gen, expectedOwner)) {
          syncRecord(kind, id, localKey, local, 0, expectedOwner);
        }
        return;
      }

      // 5) 已确认为本客户端写入的未同步改动或相对旧回执的新修改（如时钟落后后过数分钟重连、同毫秒改稿或离线编辑撞他端清稿）：
      //    绝不无条件删除未同步内容，也不静默覆盖服务端；保留本机草稿并明确冲突/待重试状态
      if (isMarkedDirty || hasReceiptForKey) {
        markKeyConflict(k, {
          kind,
          id,
          owner: expectedOwner,
          reason: "remote-clear-vs-unsynced-local",
          localAction: "pull",
          baseRevision: prevRev,
          remoteRevision: recRev,
          ...(typeof rec.updatedAt === "string" ? { remoteUpdatedAt: rec.updatedAt } : {}),
          localSavedAt: localTs,
          ...(localVer ? { localVersion: localVer } : {}),
          channel: inferChannel(kind, local),
          detectedAt: clientNow
        });
        syncState.receiptTick += 1;
        return;
      }

      // 6) 旧客户端兼容兜底：无回执、无本客户端未同步标记、无时钟超前迹象，且 localTs <= deletedAt -> 清理旧稿不复活
      try { localStorage.removeItem(localKey); } catch { /* */ }
      setRevMax(kind, id, recRev);
      recordTombstoneMeta(kind, id, expectedOwner, recRev, rec.updatedAt, true);
      clearKeyConflict(k);
      clearKeyFailed(k);
      onSyncedHook?.(kind, id, -1, expectedOwner, { revision: recRev, clearedAt: localTs });
      syncState.receiptTick += 1;
      return;
    }

    const remoteTs = savedAtOf(rec.data);
    const remoteVer = recordVersionToken(kind, rec.data);

    // 若本端此前离线清稿尚未送达服务端（本机无稿但有 pendingClear）：
    // - 远端仍是被清对象（或修订号未超出 baseRev）-> 不复活旧稿，立即重发清除
    // - 远端已被他端推进为未见新稿 -> 取消旧待清标记，绝不覆盖他端新稿，转交下方正常拉取
    if (!local && prevMeta?.pendingClear) {
      const pc = prevMeta.pendingClear;
      const matchesPending =
        matchesClearTarget(kind, rec.data, recRev, pc) ||
        (pc.baseRev > 0 && recRev === pc.baseRev);
      if (matchesPending) {
        setRevMax(kind, id, recRev);
        if (!queue.has(k) && canRun(gen, expectedOwner)) {
          syncRecord(kind, id, localKey, null, 0, expectedOwner, { clearContext: pc });
        }
        return;
      }
      clearPendingClearMeta(kind, id, expectedOwner);
    }

    if (!queue.has(k) && canRun(gen, expectedOwner)) setRev(kind, id, recRev);

    if (!local || remoteTs > localTs) {
      try { localStorage.setItem(localKey, JSON.stringify(rec.data)); } catch { /* */ }
      clearDirtyMetaIfMatches(kind, id, expectedOwner);
      clearPendingClearMeta(kind, id, expectedOwner);
      clearKeyConflict(k);
      clearKeyFailed(k);
      onSyncedHook?.(kind, id, remoteTs, expectedOwner, { version: remoteVer, revision: recRev });
      syncState.receiptTick += 1;
    } else if (remoteTs === localTs && remoteTs > 0) {
      if (localVer === remoteVer) {
        clearDirtyMetaIfMatches(kind, id, expectedOwner, localVer);
        clearKeyConflict(k);
        clearKeyFailed(k);
        onSyncedHook?.(kind, id, remoteTs, expectedOwner, { version: remoteVer, revision: recRev });
        syncState.receiptTick += 1;
      } else if (!queue.has(k) && canRun(gen, expectedOwner)) {
        // 同毫秒但本机内容与云端不同：绝不误报已同步，立即补传本机内容
        clearKeyConflict(k);
        syncRecord(kind, id, localKey, local, 0, expectedOwner);
      }
    } else if (local && localTs > remoteTs && !queue.has(k) && canRun(gen, expectedOwner)) {
      // 断网关页后再联网重开：本机草稿比云端新，自动以最新版本号立即补传，不要求用户再次输入
      clearKeyConflict(k);
      syncRecord(kind, id, localKey, local, 0, expectedOwner);
    }
  })()
    .then(() => { finished = true; })
    .catch((err: any) => {
      finished = true;
      if (err?.code === "ABORTED" || err?.code === "ACCOUNT_MISMATCH" || err?.status === 401) return;
      markOfflineUnsyncedIfNeeded();
    });
  await Promise.race([job, new Promise((r) => setTimeout(r, timeout))]);
  if (!finished) {
    markOfflineUnsyncedIfNeeded();
  }
}

/** 显式冲突决策 1：用户明确选择「上传本机草稿」，等待真实结果，绝不以失败冒充成功 */
export async function resolveConflictUploadLocal(
  kind: Kind,
  id: string,
  localKey: string,
  expectedOwner: string | null
): Promise<ConflictUploadResult> {
  if (!IS_WEB) return { ok: false, outcome: "aborted", error: "当前不是网页同步模式。" };
  const gen = generation;
  if (!canRun(gen, expectedOwner)) {
    return { ok: false, outcome: "aborted", error: "当前账号状态已变化，已取消上传。" };
  }
  const k = `${kind}:${id}`;
  const prevChain = chains.get(k);
  if (prevChain) {
    try { await prevChain; } catch { /* 由下方重新核对 */ }
  }
  if (!canRun(gen, expectedOwner)) {
    return { ok: false, outcome: "aborted", error: "当前账号状态已变化，已取消上传。" };
  }
  const local = readLocalDraft(localKey);
  if (!local) {
    return { ok: false, outcome: "no_local", error: "本机已没有待上传的草稿。" };
  }
  const sendVer = recordVersionToken(kind, local);
  const sendSavedAt = savedAtOf(local);
  syncRecord(kind, id, localKey, local, 0, expectedOwner, { resolveConflict: true });
  const activeChain = chains.get(k);
  if (activeChain) {
    try { await activeChain; } catch { /* */ }
  }
  if (!canRun(gen, expectedOwner)) {
    return { ok: false, outcome: "aborted", error: "上传期间账号状态已变化，已中止同步。" };
  }
  if (conflictMap.has(k) || failedKeys.has(k)) {
    return { ok: false, outcome: "failed", error: "上传本机草稿未成功，原草稿仍保留在本机，请稍后重试。" };
  }
  const afterLocal = readLocalDraft(localKey);
  if (afterLocal) {
    const afterVer = recordVersionToken(kind, afterLocal);
    const afterTs = savedAtOf(afterLocal);
    if (afterVer !== sendVer) {
      const metaNow = readRecordMeta(kind, id, expectedOwner);
      if (isSyncedHook?.(kind, id, afterTs, expectedOwner, afterLocal) && !metaNow?.dirtyVersion) {
        return { ok: true, outcome: "adopted_remote" };
      }
      // 上传期间用户又进行了新编辑，先前版本已成功解决冲突，新编辑将按正常链路同步
      if (isSyncedHook?.(kind, id, sendSavedAt, expectedOwner, local)) {
        return { ok: true, outcome: "synced" };
      }
      const receipt = getReceiptHook?.(kind, id, expectedOwner) ?? null;
      if (receipt && receipt.version === sendVer) {
        return { ok: true, outcome: "synced" };
      }
    }
    if (isSyncedHook?.(kind, id, sendSavedAt, expectedOwner, local)) {
      return { ok: true, outcome: "synced" };
    }
  }
  return { ok: false, outcome: "failed", error: "未收到服务器同步确认，本机草稿仍已保留，请稍后重试。" };
}

/** 显式冲突决策 2（本地确认删净后调用）：仅清理本机冲突与元数据，推进本地 rev 至已知远端删除修订号，绝不向远端发 PUT data:null 误删他端后续新稿 */
export function finalizeConflictDiscardLocal(
  kind: Kind,
  id: string,
  expectedOwner: string | null,
  remoteRevision: number,
  remoteUpdatedAt?: string
): boolean {
  if (!IS_WEB) return false;
  const gen = generation;
  if (!canRun(gen, expectedOwner)) return false;
  const k = `${kind}:${id}`;
  const queued = queue.get(k);
  if (queued) {
    if (queued.timer) clearTimeout(queued.timer);
    queued.timer = null;
    queue.delete(k);
  }
  nextKeySeq(k);
  if (Number.isFinite(remoteRevision) && remoteRevision > 0) {
    setRevMax(kind, id, remoteRevision);
  }
  clearDirtyMetaIfMatches(kind, id, expectedOwner);
  recordTombstoneMeta(kind, id, expectedOwner, remoteRevision, remoteUpdatedAt, true);
  clearKeyConflict(k);
  clearKeyFailed(k);
  syncState.receiptTick += 1;
  return true;
}

/** 显式冲突决策 3：stale-clear-remote-updated 时由用户明确拉取云端最新草稿，失败绝不清除冲突或冒充成功 */
export async function resolveConflictPullRemote(
  kind: Kind,
  id: string,
  localKey: string,
  expectedOwner: string | null,
  timeout = 4000
): Promise<ConflictPullResult> {
  if (!IS_WEB) return { ok: false, outcome: "aborted", error: "当前不是网页同步模式。" };
  const gen = generation;
  if (!canRun(gen, expectedOwner)) {
    return { ok: false, outcome: "aborted", error: "当前账号状态已变化，已取消拉取。" };
  }
  const k = `${kind}:${id}`;
  const prevChain = chains.get(k);
  if (prevChain) {
    try { await Promise.race([prevChain, new Promise((r) => setTimeout(r, timeout))]); } catch { /* */ }
  }
  if (!canRun(gen, expectedOwner)) {
    return { ok: false, outcome: "aborted", error: "当前账号状态已变化，已取消拉取。" };
  }
  const startSeq = keySeq.get(k) ?? 0;
  const localBefore = readLocalDraft(localKey);
  const localBeforeVer = localBefore ? recordVersionToken(kind, localBefore) : null;
  const expectedAccountId = ownerToAccountId(expectedOwner);

  let r: any;
  try {
    r = await webJson<any>(
      path(kind, id),
      {},
      { timeout, guard: () => canRun(gen, expectedOwner), ...(expectedAccountId ? { expectedAccountId } : {}) }
    );
  } catch (err: any) {
    if (err?.code === "ABORTED" || err?.code === "ACCOUNT_MISMATCH" || !canRun(gen, expectedOwner)) {
      return { ok: false, outcome: "aborted", error: "拉取已中止，账号状态可能已变化。" };
    }
    return { ok: false, outcome: "error", error: err?.message || "拉取云端草稿失败，请检查网络后重试。" };
  }

  if (!canRun(gen, expectedOwner)) {
    return { ok: false, outcome: "aborted", error: "拉取期间账号状态已变化，已忽略旧响应。" };
  }
  if (queue.has(k) || (keySeq.get(k) ?? 0) !== startSeq) {
    return { ok: false, outcome: "local_changed", error: "拉取期间本机发生新的修改，未自动覆盖。" };
  }
  const localNow = readLocalDraft(localKey);
  const localNowVer = localNow ? recordVersionToken(kind, localNow) : null;
  if (localNowVer !== localBeforeVer) {
    return { ok: false, outcome: "local_changed", error: "拉取期间本机草稿已变动，未自动覆盖。请确认后再拉取。" };
  }

  const rec = r?.data ?? null;
  if (!rec || rec.data === null) {
    const recRev = Number(rec?.revision) || 0;
    if (recRev > 0) {
      setRevMax(kind, id, recRev);
      recordTombstoneMeta(kind, id, expectedOwner, recRev, rec?.updatedAt, true);
    } else {
      clearPendingClearMeta(kind, id, expectedOwner);
    }
    clearKeyConflict(k);
    clearKeyFailed(k);
    syncState.receiptTick += 1;
    return { ok: true, outcome: "remote_empty", revision: recRev };
  }

  const recRev = Number(rec.revision) || 0;
  const remoteTs = savedAtOf(rec.data);
  const remoteVer = recordVersionToken(kind, rec.data);
  try {
    localStorage.setItem(localKey, JSON.stringify(rec.data));
  } catch {
    return { ok: false, outcome: "storage_error", error: "云端草稿已获取，但本机存储空间不足或不可用，未能写入本机。" };
  }
  setRev(kind, id, recRev);
  clearDirtyMetaIfMatches(kind, id, expectedOwner);
  clearPendingClearMeta(kind, id, expectedOwner);
  clearKeyConflict(k);
  clearKeyFailed(k);
  onSyncedHook?.(kind, id, remoteTs, expectedOwner, { version: remoteVer, revision: recRev });
  syncState.receiptTick += 1;
  return { ok: true, outcome: "pulled", revision: recRev, data: rec.data };
}

/** 仅用于用户明确知晓并暂不拉取 stale-clear-remote-updated 时收起该条冲突提示（绝不向云端发清空请求） */
export function dismissStaleClearConflict(kind: Kind, id: string, expectedOwner: string | null): boolean {
  if (!IS_WEB) return false;
  if (!canRun(generation, expectedOwner)) return false;
  const k = `${kind}:${id}`;
  const c = conflictMap.get(k);
  if (!c || c.owner !== expectedOwner || c.reason !== "stale-clear-remote-updated") return false;
  clearKeyConflict(k);
  clearKeyFailed(k);
  syncState.receiptTick += 1;
  return true;
}

if (IS_WEB && typeof document !== "undefined") {
  // 切到后台或关闭标签页：先通知做题/写作页把 <400ms 待写草稿同步落盘入队，再一次性走 keepalive 发出
  const hide = () => {
    runBeforeHideFlushers();
    void flushRecords({ keepalive: true });
  };
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") hide(); });
  window.addEventListener("pagehide", hide);
  window.addEventListener("online", () => { void retryPendingClears(); });
}
