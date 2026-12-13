// 背单词：词书、学习卡片、日志、设置与打卡（存本地后端 /local/vocab/*；优先 52 原子提交 POST /local/vocab/commit，平滑降级旧版两步请求）
import { reactive, toRaw } from "vue";
import { api } from "../api";
import { authState, isExplicitLogout } from "../auth";
import { requestId } from "../../web/session";
import { newCard, review, isMastered, type Card, type Rating } from "./fsrs";
import {
  captureVocabContext,
  configureVocabLifecycle,
  forceResetVocabSession,
  getExpiredVocabAccountId,
  isVocabAuthExpiredError,
  isVocabContextCurrent,
  isVocabForbiddenError,
  isVocabInvalidCommitError,
  isVocabNotFoundError,
  isVocabOpConflictError,
  isVocabOwnershipError,
  noteVocabSessionExpired,
  rememberVocabKvMeta,
  sendKeepaliveVocabWrite,
  syncWebProviderIdentity,
  vocabRequest,
  vocabSession,
  type DesktopVocabMeta,
  type VocabSessionContext
} from "./vocabSession";
import {
  buildCommitBatches,
  clearPersistedBatches,
  countPendingItems,
  isKeepaliveSafeSize,
  isVocabAtomicCommitReceipt,
  loadPersistedBatches,
  makeVocabEventId,
  makeVocabOpId,
  mergePendingIntoCards,
  mergePendingIntoLog,
  savePersistedBatches,
  scopeOfContext,
  shouldCardReplace,
  vocabSaveState,
  type VocabCommitBatch,
  type VocabCommitCard,
  type VocabCommitEvent
} from "./commitQueue";

export { vocabSaveState, isVocabAtomicCommitReceipt } from "./commitQueue";
export type { VocabCommitBatch, VocabCommitCard, VocabCommitEvent, VocabCommitReceipt, VocabSaveStatus } from "./commitQueue";

export interface Sense { partOfSpeech: string; zh: string; ieltsCommon?: boolean }
export interface Example { id: string; en: string; zh: string; senseIndex?: number; matchedForm?: string; audio?: Record<string, { url: string }> }
export interface WordRef { word: string; zh?: string; partOfSpeech?: string; differenceZh?: string }
export interface Entry {
  id: string; headword: string; lemma?: string; phonetic?: string | null; partOfSpeech?: string[]; senses: Sense[]; examples?: Example[];
  audio?: Record<string, { url: string; durationMs?: number }>; forms?: Record<string, string>; topicIds?: string[]; collinsStars?: number | null; oxford3000?: boolean | null;
  ielts?: { rank: number; level: string }; lists?: Record<string, { rank: number }>;
  collocations?: { en: string; zh: string }[]; synonyms?: WordRef[]; near?: WordRef[]; antonyms?: WordRef[]; derivatives?: WordRef[];
  morphology?: { segment: string; zh: string }[]; mnemonic?: { text: string } | null; confusables?: WordRef[];
  distractors?: { senseIndex: number; meaningsZh: string[]; lookalikes: string[] }[]; imageRef?: { url: string; senseIndex?: number; sourceId?: string; assetId?: string } | null;
}
export interface Book { packId: string; version: string; enabled: boolean; vocabVersion: number; book: { id: string; title: string; description?: string; kind?: string; level?: string; entryCount: number; topics?: Record<string, string> } }
/** reviewCap ≥ REVIEW_UNLIMITED 表示“不限”；followPlan=false 表示有学习计划时也用自己的每日量（默认跟随计划） */
export interface Settings { book: string; newPerDay: number; reviewCap: number; accent: "en-GB" | "en-US"; autoPlay: boolean; followPlan?: boolean }
export const REVIEW_UNLIMITED = 9999;
export interface LogEvent { id: string; book?: string | null; at: string; kind: "new" | "review" | "test" | "kill"; mode?: string; rating?: number | null; correct?: boolean | null; ms?: number | null; eventId?: string }
export interface Star { at: string; word: string; source?: { title?: string; unitId?: string; text?: string; sentenceIndex?: number } }

const DEFAULT_SETTINGS: Settings = { book: "", newPerDay: 20, reviewCap: 200, accent: "en-GB", autoPlay: true };

export const vs = reactive({
  loaded: false, loading: false, error: "",
  books: [] as Book[],
  entries: {} as Record<string, Entry[]>,
  byId: {} as Record<string, Entry>,
  cards: {} as Record<string, Card>,
  log: [] as LogEvent[],
  settings: { ...DEFAULT_SETTINGS } as Settings,
  checkins: [] as string[],
  stars: {} as Record<string, Star>,
  stamp: 0,
  /** 卡片改动计数（putCard / 重新加载时加一），供下面按原始对象遍历的统计函数做依赖 */
  cardsRev: 0
});

// ---------------------------------------------------------------- 大数据量下的读取
// 用一年后日志有几万条、卡片上千张。经过响应式代理逐条遍历（每条都要 track）在单词首页一次就要好几秒，
// 所以统计类函数只登记一个依赖（日志长度 / 卡片计数），实际遍历原始数组和对象。
/** 原始卡片列表；依赖：putCard（cardsRev）和新增卡片（Object.keys 登记的迭代依赖） */
export function cardList(): Card[] { void vs.cardsRev; void Object.keys(vs.cards).length; return Object.values(toRaw(vs.cards)); }
const rawCards = () => { void vs.cardsRev; void Object.keys(vs.cards).length; return toRaw(vs.cards); };
const rawById = () => { void vs.stamp; return toRaw(vs.byId); };
/** 按本地日期分好的日志（增量维护：只处理新追加的事件；整份重新加载时重建） */
let dayIx: { log: LogEvent[]; n: number; map: Map<string, LogEvent[]> } | null = null;
export function logByDay(): Map<string, LogEvent[]> {
  const n = vs.log.length; const log = toRaw(vs.log) as LogEvent[];
  if (!dayIx || dayIx.log !== log || n < dayIx.n) dayIx = { log, n: 0, map: new Map() };
  for (let i = dayIx.n; i < n; i++) {
    const e = log[i]; const k = dayKey(new Date(e.at)); const a = dayIx.map.get(k);
    if (a) a.push(e); else dayIx.map.set(k, [e]);
  }
  dayIx.n = n;
  return dayIx.map;
}
const lookupIx = new Map<string, string>(); // 词面/词元/屈折形 → entryId

export const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const activeBooks = () => vs.books.filter((b) => b.enabled);
export const currentBook = () => activeBooks().find((b) => b.packId === vs.settings.book) || activeBooks()[0];

async function kv<T>(key: string, d: T, ctx: VocabSessionContext): Promise<{ value: T; meta: DesktopVocabMeta | null }> {
  try {
    const r = await vocabRequest<{ value: T | null; _kvMeta?: DesktopVocabMeta }>("GET", `/local/vocab/kv/${key}`, ctx);
    return { value: (r.value ?? d) as T, meta: r._kvMeta ?? null };
  } catch (err) {
    if (isVocabOwnershipError(err) || isVocabAuthExpiredError(err)) throw err;
    return { value: d, meta: null };
  }
}

function putKv(key: string, value: unknown) {
  syncWebProviderIdentity();
  if (vocabSession.staleTab) return Promise.resolve(null);
  const ctx = captureVocabContext();
  if (ctx.owner === "expired") {
    const expiredId = getExpiredVocabAccountId();
    if (expiredId) parkExpiredKv(expiredId, key, value);
    return Promise.resolve(null);
  }
  return vocabRequest("PUT", `/local/vocab/kv/${key}`, ctx, { body: { value } }).catch((err) => {
    if (isVocabOwnershipError(err)) {
      if (isVocabContextCurrent(ctx)) forceResetVocabSession("kv_put_account_mismatch");
      return null;
    }
    if (isVocabAuthExpiredError(err)) {
      if (ctx.accountId && !isExplicitLogout() && !vocabSession.staleTab) {
        parkExpiredKv(ctx.accountId, key, value);
        noteVocabSessionExpired(ctx.accountId);
      }
      return null;
    }
    return null;
  });
}

// ---------------------------------------------------------------- 保存（52 原子批写 + 账号隔离持久化队列 + 旧端两步兼容）
const dirty = new Map<string, VocabCommitCard>();
const pendingLog: VocabCommitEvent[] = [];
let pendingCtx: VocabSessionContext | null = null;
let draftOpId = "";
let draftIdempotencyKey = "";
let flushT = 0;

/** 已封箱待提交的不可变批次（FIFO 串行发送，持久化到当前账号隔离作用域） */
const queuedBatches: VocabCommitBatch[] = [];
/** keepalive 已派发但页面未卸载时的防重集合（防止同帧双调用重复派发） */
const keepaliveDispatchedOps = new Set<string>();
let flushLoopPromise: Promise<void> | null = null;
let atomicCommitCapability: "unknown" | "supported" | "unsupported" = "unknown";
let hydratedScope: string | null = null;
let lastUpdatedAtMs = 0;

interface PausedExpiredQueue {
  accountId: string;
  batches: VocabCommitBatch[];
  cards: Map<string, VocabCommitCard>;
  events: VocabCommitEvent[];
  kv: Map<string, unknown>;
}
let pausedExpired: PausedExpiredQueue | null = null;
let resumeInflight: { accountId: string; promise: Promise<void> } | null = null;

function nextMonotonicUpdatedAt(prev?: string | null): string {
  const prevMs = prev ? Date.parse(prev) : 0;
  const base = Math.max(Date.now(), lastUpdatedAtMs + 1, Number.isFinite(prevMs) ? prevMs + 1 : 0);
  lastUpdatedAtMs = base;
  return new Date(base).toISOString();
}

function withMonotonicUpdatedAt(card: Card): VocabCommitCard {
  const existing = vs.cards[card.id] as VocabCommitCard | undefined;
  const prevUpd = (card as VocabCommitCard).updatedAt || existing?.updatedAt || card.last || existing?.last;
  return { ...card, updatedAt: nextMonotonicUpdatedAt(prevUpd) };
}

function isLikelyNetworkError(err: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  if (err instanceof TypeError) return true;
  const e = err as { code?: unknown; message?: unknown } | null;
  const code = String(e?.code ?? "").toUpperCase();
  if (code === "NETWORK" || code === "OFFLINE" || code === "TIMEOUT") return true;
  const msg = String(e?.message ?? "");
  return /Failed to fetch|Network|没有响应|连不上|超时|offline|disconnect/i.test(msg);
}

function updateSaveState(hint?: { status?: "idle" | "saving" | "saved" | "offline" | "error"; error?: string }) {
  const pending = countPendingItems(queuedBatches, dirty.size, pendingLog.length);
  vocabSaveState.pendingCount = pending;
  vocabSaveState.atomicSupported =
    atomicCommitCapability === "supported" ? true : atomicCommitCapability === "unsupported" ? false : null;
  if (hint?.status) {
    vocabSaveState.status = hint.status;
    if (hint.status === "saved") {
      vocabSaveState.lastSavedAt = Date.now();
      vocabSaveState.lastError = "";
    } else if (hint.status === "idle") {
      vocabSaveState.lastError = "";
    } else if (hint.error !== undefined) {
      vocabSaveState.lastError = hint.error;
    }
    return;
  }
  if (pending === 0) {
    if (vocabSaveState.status === "saving" || vocabSaveState.status === "offline" || vocabSaveState.status === "error") {
      vocabSaveState.status = "saved";
      vocabSaveState.lastSavedAt = Date.now();
      vocabSaveState.lastError = "";
    }
  } else if (typeof navigator !== "undefined" && navigator.onLine === false) {
    vocabSaveState.status = "offline";
  }
}

function persistQueueForScope(scope: string | null) {
  if (!scope) return;
  const list: VocabCommitBatch[] = queuedBatches.filter((b) => b.scope === scope);
  if ((dirty.size > 0 || pendingLog.length > 0) && scopeOfContext(pendingCtx) === scope) {
    if (!draftOpId) draftOpId = makeVocabOpId();
    if (!draftIdempotencyKey) draftIdempotencyKey = requestId();
    list.push({
      opId: draftOpId,
      idempotencyKey: draftIdempotencyKey,
      scope,
      accountId: pendingCtx?.accountId ?? null,
      createdAt: new Date().toISOString(),
      cards: [...dirty.values()].map((c) => ({ ...c })),
      events: pendingLog.map((e) => ({ ...e })),
      attempts: 0
    });
  }
  savePersistedBatches(scope, list);
}

function sealPendingIntoQueue(ctx: VocabSessionContext): VocabCommitBatch[] {
  const cards = [...dirty.values()];
  dirty.clear();
  const events = pendingLog.splice(0);
  const opId = draftOpId;
  const idemKey = draftIdempotencyKey;
  draftOpId = "";
  draftIdempotencyKey = "";
  if (!cards.length && !events.length) return [];

  const scope = scopeOfContext(ctx);
  if (!scope) return [];

  let sealed: VocabCommitBatch[];
  if (cards.length <= 500 && events.length <= 1000 && opId && idemKey) {
    sealed = [{
      opId,
      idempotencyKey: idemKey,
      scope,
      accountId: ctx.accountId,
      createdAt: new Date().toISOString(),
      cards: cards.map((c) => ({ ...c })),
      events: events.map((e) => ({ ...e })),
      attempts: 0
    }];
  } else {
    sealed = buildCommitBatches(scope, ctx.accountId, cards, events);
  }
  queuedBatches.push(...sealed);
  persistQueueForScope(scope);
  updateSaveState();
  return sealed;
}

function hydratePersistedQueueForContext(ctx: VocabSessionContext): boolean {
  const scope = scopeOfContext(ctx);
  if (!scope || hydratedScope === scope) return false;
  hydratedScope = scope;
  const saved = loadPersistedBatches(scope);
  if (!saved.length) return false;
  const existingOps = new Set(queuedBatches.map((b) => b.opId));
  const toPrepend = saved.filter((b) => !existingOps.has(b.opId));
  if (!toPrepend.length) return false;
  queuedBatches.unshift(...toPrepend);
  if (!pendingCtx) pendingCtx = ctx;
  updateSaveState();
  return true;
}

function ensurePausedBucket(accountId: string): PausedExpiredQueue {
  if (!pausedExpired || pausedExpired.accountId !== accountId) {
    pausedExpired = { accountId, batches: [], cards: new Map(), events: [], kv: new Map() };
  }
  return pausedExpired;
}

function parkExpiredBatch(accountId: string, batch: VocabCommitBatch) {
  const bucket = ensurePausedBucket(accountId);
  if (!bucket.batches.some((b) => b.opId === batch.opId)) {
    bucket.batches.push(batch);
  }
}

function parkExpiredItems(accountId: string, cards: VocabCommitCard[], events: VocabCommitEvent[]) {
  if (!cards.length && !events.length) return;
  const bucket = ensurePausedBucket(accountId);
  for (const c of cards) {
    if (!bucket.cards.has(c.id) || shouldCardReplace(bucket.cards.get(c.id), c)) {
      bucket.cards.set(c.id, c);
    }
  }
  if (events.length) bucket.events.push(...events);
}

function parkExpiredKv(accountId: string, key: string, value: unknown) {
  const bucket = ensurePausedBucket(accountId);
  bucket.kv.set(key, value);
}

function clearPendingMemoryOnly() {
  clearTimeout(flushT);
  flushT = 0;
  dirty.clear();
  pendingLog.length = 0;
  queuedBatches.length = 0;
  keepaliveDispatchedOps.clear();
  draftOpId = "";
  draftIdempotencyKey = "";
  pendingCtx = null;
  pausedExpired = null;
  resumeInflight = null;
  hydratedScope = null;
  atomicCommitCapability = "unknown";
  updateSaveState({ status: "idle", error: "" });
}

function resetVocabViewState() {
  inflight = null;
  vs.loaded = false;
  vs.loading = false;
  vs.error = "";
  vs.cards = {};
  vs.cardsRev++;
  vs.log = [];
  dayIx = null;
  vs.settings = { ...DEFAULT_SETTINGS };
  vs.checkins = [];
  vs.stars = {};
  vs.stamp++;
  planQuota.active = false;
  planQuota.newPerDay = 0;
  planQuota.reviewCap = 0;
  planQuota.streak = null;
  planQuota.date = "";
}

function schedule(delayMs = 600) {
  if (vocabSession.staleTab || authState.status === "expired") return;
  clearTimeout(flushT);
  flushT = window.setTimeout(() => { flushT = 0; void flush(); }, delayMs);
}

function retryDelayMs(attempts: number): number {
  if (attempts <= 1) return 600;
  return Math.min(10000, 600 * Math.pow(2, attempts - 1));
}

function prepareWriteContext(): VocabSessionContext | null {
  syncWebProviderIdentity();
  if (vocabSession.staleTab) return null;
  const ctx = captureVocabContext();
  if (ctx.owner === "expired") return ctx;
  const nextScope = scopeOfContext(ctx);
  if (pendingCtx && (pendingCtx.epoch !== ctx.epoch || pendingCtx.accountId !== ctx.accountId || pendingCtx.owner !== ctx.owner)) {
    // 队列原归属与当前会话不一致：绝不混批，清理内存旧队列（原账号离线持久化保留在其独立作用域中）
    clearTimeout(flushT);
    flushT = 0;
    dirty.clear();
    pendingLog.length = 0;
    queuedBatches.length = 0;
    draftOpId = "";
    draftIdempotencyKey = "";
    pendingCtx = null;
    hydratedScope = null;
  }
  if (!pendingCtx) pendingCtx = ctx;
  if (nextScope && hydratedScope !== nextScope) {
    hydratePersistedQueueForContext(ctx);
  }
  return ctx;
}

async function commitLegacyTwoStep(batch: VocabCommitBatch, ctx: VocabSessionContext): Promise<void> {
  if (batch.cards.length && !batch.legacyCardsCommitted) {
    await vocabRequest("PUT", "/local/vocab/cards", ctx, {
      body: { cards: batch.cards },
      idempotencyKey: `${batch.idempotencyKey}:c`
    });
    batch.legacyCardsCommitted = true;
    persistQueueForScope(batch.scope);
  }
  if (batch.events.length) {
    if (!isVocabContextCurrent(ctx)) return;
    await vocabRequest("POST", "/local/vocab/log", ctx, {
      body: { events: batch.events },
      idempotencyKey: `${batch.idempotencyKey}:e`
    });
  }
}

async function commitSingleBatch(batch: VocabCommitBatch, ctx: VocabSessionContext): Promise<void> {
  if (atomicCommitCapability !== "unsupported") {
    try {
      const receipt = await vocabRequest<unknown>("POST", "/local/vocab/commit", ctx, {
        body: {
          opId: batch.opId,
          cards: batch.cards,
          events: batch.events
        },
        idempotencyKey: batch.idempotencyKey
      });
      if (isVocabAtomicCommitReceipt(receipt, batch.opId)) {
        atomicCommitCapability = "supported";
        vocabSaveState.atomicSupported = true;
        return;
      }
      // 旧 Desktop 未知路由返回假 200（{code:"200", data:null}）：零写入 -> 严格降级为两步兼容
      atomicCommitCapability = "unsupported";
      vocabSaveState.atomicSupported = false;
    } catch (err) {
      if (isVocabNotFoundError(err)) {
        // 旧 WebAPI 404/40404：零写入 -> 严格降级为两步兼容
        atomicCommitCapability = "unsupported";
        vocabSaveState.atomicSupported = false;
      } else {
        // 400 / 401 / 403 / 409 / VOCAB_OP_CONFLICT / 5xx / NETWORK：严禁降级
        throw err;
      }
    }
  }
  await commitLegacyTwoStep(batch, ctx);
}

async function drainCommitQueue(): Promise<void> {
  let conflictReissued = false;
  while (true) {
    syncWebProviderIdentity();
    const ctx = pendingCtx ?? captureVocabContext();
    if (dirty.size > 0 || pendingLog.length > 0) {
      sealPendingIntoQueue(ctx);
    }
    if (!queuedBatches.length) {
      pendingCtx = null;
      if (vocabSaveState.status === "saving" || vocabSaveState.status === "offline" || vocabSaveState.status === "error") {
        updateSaveState({ status: "saved" });
      } else {
        updateSaveState();
      }
      return;
    }

    const batch = queuedBatches[0];
    const activeCtx = captureVocabContext();
    const activeScope = scopeOfContext(activeCtx);

    if (vocabSession.staleTab || activeCtx.owner === "expired" || !activeScope || activeScope !== batch.scope || !isVocabContextCurrent(ctx)) {
      if (batch.accountId && authState.status === "expired" && !isExplicitLogout() && !vocabSession.staleTab) {
        for (const b of queuedBatches.splice(0)) parkExpiredBatch(batch.accountId, b);
        pendingCtx = null;
        updateSaveState({ status: "offline", error: "登录已失效，重新登录后自动同步" });
      } else {
        // 归属已变更：仅清空内存队列，原账号离线持久化保留在其独立作用域
        queuedBatches.length = 0;
        pendingCtx = null;
        updateSaveState({ status: "idle", error: "" });
      }
      return;
    }

    // 使用当前最新有效上下文（确保同号重登后携带最新 desktopMeta/authGeneration）
    const sendCtx: VocabSessionContext = activeCtx.accountId === batch.accountId ? activeCtx : ctx;
    updateSaveState({ status: "saving" });

    try {
      await commitSingleBatch(batch, sendCtx);
      // 仅移除刚提交成功的批（不触碰后续新产生的批）
      const idx = queuedBatches.findIndex((b) => b.opId === batch.opId);
      if (idx >= 0) queuedBatches.splice(idx, 1);
      keepaliveDispatchedOps.delete(batch.opId);
      persistQueueForScope(batch.scope);
      conflictReissued = false;
      updateSaveState(queuedBatches.length === 0 && dirty.size === 0 && pendingLog.length === 0 ? { status: "saved" } : undefined);
    } catch (err: any) {
      if (isVocabOwnershipError(err)) {
        queuedBatches.length = 0;
        dirty.clear();
        pendingLog.length = 0;
        draftOpId = "";
        draftIdempotencyKey = "";
        pendingCtx = null;
        if (isVocabContextCurrent(sendCtx)) forceResetVocabSession("flush_account_mismatch");
        return;
      }
      if (isVocabAuthExpiredError(err)) {
        const ownerId = batch.accountId || sendCtx.accountId;
        if (ownerId && !isExplicitLogout() && !vocabSession.staleTab && (authState.status === "expired" || isVocabContextCurrent(sendCtx))) {
          for (const b of queuedBatches.splice(0)) parkExpiredBatch(ownerId, b);
          pendingCtx = null;
          noteVocabSessionExpired(ownerId);
          updateSaveState({ status: "offline", error: "登录已失效，重新登录后自动同步" });
        }
        return;
      }
      if (isVocabOpConflictError(err)) {
        // 严禁混同为 ACCOUNT_MISMATCH：为新批次重新分配 opId 并有限重试一次
        if (!conflictReissued) {
          conflictReissued = true;
          batch.opId = makeVocabOpId();
          batch.idempotencyKey = requestId();
          persistQueueForScope(batch.scope);
          continue;
        }
        updateSaveState({ status: "error", error: err?.message || "提交冲突，请点击重试" });
        return;
      }
      if (isVocabInvalidCommitError(err) || isVocabForbiddenError(err)) {
        // 校验失败或禁止操作：丢弃非法批次防止死循环，保留其余合法批次并提示错误
        const idx = queuedBatches.findIndex((b) => b.opId === batch.opId);
        if (idx >= 0) queuedBatches.splice(idx, 1);
        persistQueueForScope(batch.scope);
        updateSaveState({ status: "error", error: err?.message || "保存失败，请稍后重试" });
        return;
      }
      if (!isVocabContextCurrent(sendCtx)) {
        queuedBatches.length = 0;
        pendingCtx = null;
        updateSaveState({ status: "idle", error: "" });
        return;
      }
      // 网络瞬断或 5xx：保留原 opId 与原载荷不变，持久化并按指数退避自动重试
      batch.attempts = (batch.attempts || 0) + 1;
      persistQueueForScope(batch.scope);
      const offline = isLikelyNetworkError(err);
      updateSaveState({
        status: offline ? "offline" : "error",
        error: offline ? "网络连接中断，已离线暂存" : (err?.message || "保存失败")
      });
      schedule(retryDelayMs(batch.attempts));
      return;
    }
  }
}

export function flush(): Promise<void> {
  clearTimeout(flushT);
  flushT = 0;
  syncWebProviderIdentity();
  if (flushLoopPromise) {
    // 已有在途批次时串行等待并在结束后继续冲刷期间新产生的变更
    return flushLoopPromise.then(() => {
      if (dirty.size > 0 || pendingLog.length > 0 || queuedBatches.length > 0) {
        return flush();
      }
    });
  }
  const run = drainCommitQueue().finally(() => {
    if (flushLoopPromise === run) flushLoopPromise = null;
  });
  flushLoopPromise = run;
  return run;
}

export function retryVocabSync(): Promise<void> {
  syncWebProviderIdentity();
  const ctx = captureVocabContext();
  hydratePersistedQueueForContext(ctx);
  if (queuedBatches.length) {
    for (const b of queuedBatches) b.attempts = 0;
  }
  return flush();
}

function dispatchKeepaliveBatch(batch: VocabCommitBatch, ctx: VocabSessionContext, removeFromMemoryAfter: boolean) {
  if (keepaliveDispatchedOps.has(batch.opId)) return;
  keepaliveDispatchedOps.add(batch.opId);

  const finalizeSuccess = () => {
    keepaliveDispatchedOps.delete(batch.opId);
    const idx = queuedBatches.findIndex((b) => b.opId === batch.opId);
    if (idx >= 0) queuedBatches.splice(idx, 1);
    const persisted = loadPersistedBatches(batch.scope).filter((b) => b.opId !== batch.opId);
    savePersistedBatches(batch.scope, persisted);
    if (!removeFromMemoryAfter) {
      updateSaveState(queuedBatches.length === 0 && dirty.size === 0 && pendingLog.length === 0 ? { status: "saved" } : undefined);
    }
  };
  const finalizeFailure = () => {
    keepaliveDispatchedOps.delete(batch.opId);
  };

  const atomicPayload = { opId: batch.opId, cards: batch.cards, events: batch.events };
  const useAtomic = atomicCommitCapability === "supported" && isKeepaliveSafeSize(atomicPayload);

  if (useAtomic) {
    const sent = sendKeepaliveVocabWrite("POST", "/local/vocab/commit", atomicPayload, ctx, {
      idempotencyKey: batch.idempotencyKey,
      onSettled(ok, data) {
        if (ok && isVocabAtomicCommitReceipt(data, batch.opId)) finalizeSuccess();
        else finalizeFailure();
      }
    });
    if (!sent) finalizeFailure();
    return;
  }

  // 旧端或尚未探测能力或单批超 keepalive 载荷上限时：平滑降级为旧版两步 keepalive
  const needCards = batch.cards.length > 0 && !batch.legacyCardsCommitted;
  const needEvents = batch.events.length > 0;
  let remaining = (needCards ? 1 : 0) + (needEvents ? 1 : 0);
  let allOk = true;
  if (remaining === 0) {
    finalizeSuccess();
    return;
  }
  const onPart = (ok: boolean, isCards: boolean) => {
    if (ok && isCards) batch.legacyCardsCommitted = true;
    if (!ok) allOk = false;
    remaining -= 1;
    if (remaining <= 0) {
      if (allOk) finalizeSuccess();
      else {
        persistQueueForScope(batch.scope);
        finalizeFailure();
      }
    }
  };
  if (needCards) {
    const sentC = sendKeepaliveVocabWrite("PUT", "/local/vocab/cards", { cards: batch.cards }, ctx, {
      idempotencyKey: `${batch.idempotencyKey}:c`,
      onSettled: (ok) => onPart(ok, true)
    });
    if (!sentC) onPart(false, true);
  }
  if (needEvents) {
    const sentE = sendKeepaliveVocabWrite("POST", "/local/vocab/log", { events: batch.events }, ctx, {
      idempotencyKey: `${batch.idempotencyKey}:e`,
      onSettled: (ok) => onPart(ok, false)
    });
    if (!sentE) onPart(false, false);
  }
}

/** 关窗口 / pagehide / 切后台（visibilitychange:hidden）时同步 keepalive 提交并先落本地离线队列 */
export function flushOnUnload() {
  clearTimeout(flushT);
  flushT = 0;
  syncWebProviderIdentity();
  const ctx = pendingCtx ?? captureVocabContext();
  if (vocabSession.staleTab || ctx.owner === "expired" || !isVocabContextCurrent(ctx)) return;
  if (dirty.size > 0 || pendingLog.length > 0) {
    sealPendingIntoQueue(ctx);
  }
  if (!queuedBatches.length) return;
  const scope = scopeOfContext(ctx);
  for (const batch of [...queuedBatches]) {
    if (scope && batch.scope !== scope) continue;
    dispatchKeepaliveBatch(batch, ctx, false);
  }
}

window.addEventListener("beforeunload", flushOnUnload);
window.addEventListener("pagehide", flushOnUnload);
if (typeof document !== "undefined") {
  const VIS_KEY = "__ieltsVocabVisHandler__";
  const prevVis = (document as any)[VIS_KEY];
  if (typeof prevVis === "function") document.removeEventListener("visibilitychange", prevVis);
  const onVis = () => {
    if (document.visibilityState === "hidden") flushOnUnload();
  };
  (document as any)[VIS_KEY] = onVis;
  document.addEventListener("visibilitychange", onVis);
}

configureVocabLifecycle({
  onBeforeLogout(ctx) {
    // 正常退出优先尽力用 keepalive 提交旧号待写，严格绑定旧号守卫且绝不重试；
    // 同步清理内存队列、定时器和视图状态，避免污染下一账号。
    clearTimeout(flushT);
    flushT = 0;
    const commitCtx = pendingCtx ?? ctx;
    if (commitCtx && (dirty.size > 0 || pendingLog.length > 0)) {
      sealPendingIntoQueue(commitCtx);
    }
    const batches = queuedBatches.splice(0);
    pendingCtx = null;

    const canCommit =
      Boolean(commitCtx) &&
      !vocabSession.staleTab &&
      commitCtx!.owner !== "expired" &&
      (!ctx?.accountId || !commitCtx!.accountId || commitCtx!.accountId === ctx.accountId);

    if (canCommit && commitCtx && batches.length) {
      for (const batch of batches) {
        if (commitCtx.accountId && batch.accountId && batch.accountId !== commitCtx.accountId) continue;
        dispatchKeepaliveBatch(batch, commitCtx, true);
      }
    }
    dirty.clear();
    pendingLog.length = 0;
    draftOpId = "";
    draftIdempotencyKey = "";
    pausedExpired = null;
    hydratedScope = null;
    atomicCommitCapability = "unknown";
    updateSaveState({ status: "idle", error: "" });
    resetVocabViewState();
  },
  onSessionReset() {
    clearPendingMemoryOnly();
    resetVocabViewState();
  },
  onSessionExpired(accountId) {
    clearTimeout(flushT);
    flushT = 0;
    const ownerId = accountId ?? pendingCtx?.accountId ?? null;
    if (ownerId && (dirty.size > 0 || pendingLog.length > 0)) {
      const ctxForPark: VocabSessionContext = {
        epoch: vocabSession.epoch,
        owner: `acct:${ownerId}`,
        accountId: ownerId,
        desktopMeta: pendingCtx?.desktopMeta ?? null
      };
      sealPendingIntoQueue(ctxForPark);
    }
    const batches = queuedBatches.splice(0);
    dirty.clear();
    pendingLog.length = 0;
    draftOpId = "";
    draftIdempotencyKey = "";
    pendingCtx = null;
    if (ownerId && batches.length) {
      for (const b of batches) parkExpiredBatch(ownerId, b);
    }
    if (ownerId && (batches.length || pausedExpired?.batches.length || pausedExpired?.cards.size || pausedExpired?.events.length)) {
      updateSaveState({ status: "offline", error: "登录已失效，重新登录后自动同步" });
    }
  },
  onSameAccountResume(accountId) {
    // 同一账号重新登录或从离线恢复：恢复内存暂存与离线持久化队列并立即补传，不丢已有进度
    const ctx = captureVocabContext();
    if (ctx.accountId !== accountId || vocabSession.staleTab) return;
    const kvTasks: Promise<unknown>[] = [];
    if (pausedExpired && pausedExpired.accountId === accountId) {
      const bucket = pausedExpired;
      pausedExpired = null;
      if (bucket.batches.length) {
        const existingOps = new Set(queuedBatches.map((b) => b.opId));
        for (const b of bucket.batches) {
          if (!existingOps.has(b.opId)) queuedBatches.push(b);
        }
      }
      if (bucket.cards.size || bucket.events.length) {
        pendingCtx = ctx;
        for (const [id, c] of bucket.cards) {
          if (!dirty.has(id) || shouldCardReplace(dirty.get(id), c)) dirty.set(id, c);
        }
        if (bucket.events.length) pendingLog.push(...bucket.events);
        draftOpId = makeVocabOpId();
        draftIdempotencyKey = requestId();
        persistQueueForScope(scopeOfContext(ctx));
      }
      for (const [k, v] of bucket.kv) {
        kvTasks.push(putKv(k, v));
      }
    }
    hydratedScope = null;
    hydratePersistedQueueForContext(ctx);
    const hasWork = dirty.size > 0 || pendingLog.length > 0 || queuedBatches.length > 0;
    const flushTask = hasWork ? ((pendingCtx = ctx), flush()) : Promise.resolve();
    if (kvTasks.length || hasWork) {
      const p = Promise.allSettled([flushTask, ...kvTasks]).then(() => {});
      resumeInflight = { accountId, promise: p };
      void p.finally(() => {
        if (resumeInflight?.promise === p) resumeInflight = null;
      });
    }
  },
  onOnline() {
    syncWebProviderIdentity();
    const ctx = captureVocabContext();
    hydratePersistedQueueForContext(ctx);
    if (dirty.size || pendingLog.length || queuedBatches.length) {
      if (!pendingCtx) pendingCtx = ctx;
      void flush();
    }
  }
});

let inflight: { token: object; epoch: number; owner: string | null; accountId: string | null; promise: Promise<void> } | null = null;
export function loadVocab(force = false) {
  syncWebProviderIdentity();
  const ctx = captureVocabContext();
  if (inflight && inflight.epoch === ctx.epoch && inflight.owner === ctx.owner && inflight.accountId === ctx.accountId) {
    return inflight.promise;
  }
  if (vs.loaded && !force) return Promise.resolve();
  const token = {};
  const run = (async () => {
    vs.loading = true; vs.error = "";
    try {
      if (resumeInflight && resumeInflight.accountId === ctx.accountId) {
        await resumeInflight.promise.catch(() => null);
        if (!isVocabContextCurrent(ctx)) return;
      }
      // 1) 水合当前账号作用域的离线持久化待提交队列，并在拉取前先冲刷待写/在途队列（消除 VR-07 竞态与 VR-09 离线重开恢复）
      hydratePersistedQueueForContext(ctx);
      if (dirty.size > 0 || pendingLog.length > 0 || queuedBatches.length > 0 || flushLoopPromise) {
        await flush().catch(() => null);
        if (!isVocabContextCurrent(ctx)) return;
      }

      const [b, c, l, st, ck, stars] = await Promise.all([
        api.get<{ books: Book[] }>("/local/vocab/books"),
        vocabRequest<{ cards: Card[]; _kvMeta?: DesktopVocabMeta; _vocabCapabilities?: { atomicCommit?: number } }>("GET", "/local/vocab/cards", ctx),
        vocabRequest<{ events: LogEvent[]; _kvMeta?: DesktopVocabMeta }>("GET", "/local/vocab/log", ctx, { query: { since: "1970-01-01" } }),
        kv<Partial<Settings>>("settings", {}, ctx),
        kv<string[]>("checkins", [], ctx),
        kv<Record<string, Star>>("stars", {}, ctx)
      ]);
      if (!isVocabContextCurrent(ctx)) return;
      for (const m of [c._kvMeta, l._kvMeta, st.meta, ck.meta, stars.meta]) {
        if (m) rememberVocabKvMeta(ctx, m);
      }
      if (!isVocabContextCurrent(ctx)) return;

      // 识别后端是否支持 52 原子提交端点
      if (Number(c._vocabCapabilities?.atomicCommit) >= 1) {
        atomicCommitCapability = "supported";
        vocabSaveState.atomicSupported = true;
      } else {
        atomicCommitCapability = "unsupported";
        vocabSaveState.atomicSupported = false;
      }

      // 若桌面端刚从 _kvMeta 解析出真实登录账号，再水合并补传该账号作用域下的离线持久化队列
      const resolvedCtx = captureVocabContext();
      if (hydratePersistedQueueForContext(resolvedCtx) && queuedBatches.length > 0) {
        await flush().catch(() => null);
        if (!isVocabContextCurrent(ctx)) return;
      }

      const books = b.books || [];
      const enabledBooks = books.filter((x) => x.enabled);
      await Promise.all(enabledBooks.map((x) => loadBook(x.packId)));
      if (!isVocabContextCurrent(ctx)) return;

      const serverCards = Object.fromEntries((c.cards || []).map((x) => [x.id, x]));
      const activeScope = scopeOfContext(resolvedCtx);
      const scopeBatches = activeScope ? queuedBatches.filter((x) => x.scope === activeScope) : [];

      vs.books = books;
      vs.cards = mergePendingIntoCards(serverCards, scopeBatches, dirty);
      vs.cardsRev++;
      vs.log = mergePendingIntoLog(l.events || [], scopeBatches, pendingLog);
      dayIx = null;
      vs.settings = { ...DEFAULT_SETTINGS, ...(st.value || {}) };
      if (!activeBooks().some((x) => x.packId === vs.settings.book)) vs.settings.book = activeBooks()[0]?.packId || "";
      vs.checkins = Array.isArray(ck.value) ? ck.value : [];
      vs.stars = stars.value && typeof stars.value === "object" ? stars.value : {};
      vs.loaded = true; vs.stamp++;
      updateSaveState();
    } catch (e: any) {
      if (!isVocabContextCurrent(ctx)) return;
      if (isVocabOwnershipError(e)) {
        forceResetVocabSession("load_vocab_account_mismatch");
        return;
      }
      if (isVocabAuthExpiredError(e)) {
        noteVocabSessionExpired(ctx.accountId);
      }
      vs.error = e?.message || "词书加载失败";
    } finally {
      if (inflight?.token === token) {
        vs.loading = false;
        inflight = null;
      }
    }
  })();
  inflight = { token, epoch: ctx.epoch, owner: ctx.owner, accountId: ctx.accountId, promise: run };
  return run;
}

export async function loadBook(id: string) {
  if (vs.entries[id]) return vs.entries[id];
  const r = await api.get<{ entries: Entry[] }>(`/local/vocab/books/${encodeURIComponent(id)}/entries`);
  const list = r.entries || [];
  vs.entries[id] = list;
  for (const e of list) {
    const prev = vs.byId[e.id];
    if (!prev) vs.byId[e.id] = e;
    // 同一词条在多本词书里：配图可能只在其中一本（如只有核心册做了配图），合并到共用词条上
    else if (!prev.imageRef && e.imageRef) prev.imageRef = e.imageRef;
    if (!e.imageRef && vs.byId[e.id].imageRef) e.imageRef = vs.byId[e.id].imageRef;
    for (const k of [e.headword, e.lemma, ...Object.entries(e.forms || {}).filter(([f]) => !["0", "1"].includes(f)).map(([, v]) => v)]) {
      const key = String(k || "").toLowerCase().trim();
      if (key && !lookupIx.has(key)) lookupIx.set(key, e.id);
    }
  }
  return list;
}
export function lookupWord(word: string): Entry | null {
  const w = word.toLowerCase().replace(/[^a-z'-]/g, "");
  if (!w) return null;
  const id = lookupIx.get(w) || lookupIx.get(w.replace(/(ies)$/, "y")) || lookupIx.get(w.replace(/(es|s|ed|ing|ly)$/, ""));
  return id ? vs.byId[id] : null;
}
export function searchWords(q: string, limit = 60): Entry[] {
  const s = q.trim().toLowerCase(); if (!s) return [];
  const all = Object.values(vs.byId);
  const zh = /[一-龥]/.test(s);
  const hits = all.filter((e) => zh ? e.senses.some((x) => x.zh.includes(s)) : e.headword.toLowerCase().startsWith(s) || (lookupIx.get(s) === e.id));
  // 中文查词：某个义项正好是这个词（“环境” → environment）排最前，义项以它开头次之，只是包含（“适应（新环境）”）最后
  const zhRank = (e: Entry) => Math.min(...e.senses.map((x) => { const parts = x.zh.split(/[；;，,、]/).map((t) => t.replace(/[（(][^）)]*[）)]/g, "").trim()); return parts.includes(s) ? 0 : parts.some((t) => t.startsWith(s)) ? 1 : x.zh.includes(s) ? 2 : 3; }));
  const rank = new Map(zh ? hits.map((e) => [e.id, zhRank(e)] as const) : []);
  hits.sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0) || (a.headword.toLowerCase() === s ? -1 : 0) - (b.headword.toLowerCase() === s ? -1 : 0) || a.headword.length - b.headword.length);
  if (!zh && hits.length < limit) for (const e of all) if (!hits.includes(e) && e.headword.toLowerCase().includes(s)) { hits.push(e); if (hits.length >= limit) break; }
  return hits.slice(0, limit);
}

export function putCard(c: Card) {
  const ctx = prepareWriteContext();
  if (!ctx) return;
  const stamped = withMonotonicUpdatedAt(c);
  vs.cards[stamped.id] = stamped;
  vs.cardsRev++;
  if (ctx.owner === "expired") {
    const expiredId = getExpiredVocabAccountId();
    if (expiredId) {
      parkExpiredItems(expiredId, [stamped], []);
    }
    return;
  }
  dirty.set(stamped.id, stamped);
  // 草稿载荷发生变动：换新 draftOpId（防止复用到已有 opId 触发 VOCAB_OP_CONFLICT）
  draftOpId = makeVocabOpId();
  draftIdempotencyKey = requestId();
  persistQueueForScope(scopeOfContext(ctx));
  updateSaveState();
  schedule();
}
export function logEvent(e: Omit<LogEvent, "at">) {
  const ctx = prepareWriteContext();
  if (!ctx) return;
  const ev: VocabCommitEvent = { ...e, at: new Date().toISOString(), eventId: e.eventId || makeVocabEventId() };
  vs.log.push(ev);
  if (ctx.owner === "expired") {
    const expiredId = getExpiredVocabAccountId();
    if (expiredId) {
      parkExpiredItems(expiredId, [], [ev]);
    }
    return;
  }
  pendingLog.push(ev);
  draftOpId = makeVocabOpId();
  draftIdempotencyKey = requestId();
  persistQueueForScope(scopeOfContext(ctx));
  updateSaveState();
  schedule();
}
// wrong：本次客观答错次数（进错词本）；unsure：本次自评“不认识”（单独标注，不算答错）
export function rate(entryId: string, g: Rating, meta: { kind: LogEvent["kind"]; mode?: string; correct?: boolean | null; ms?: number; wrong?: number; unsure?: boolean }) {
  const book = vs.cards[entryId]?.book || currentBook()?.packId || "";
  const c = review(vs.cards[entryId] || newCard(entryId, book), g);
  if (meta.wrong) c.wrong = (c.wrong || 0) + meta.wrong;
  if (meta.unsure) c.unsure = (c.unsure || 0) + 1;
  putCard(c);
  logEvent({ id: entryId, book, kind: meta.kind, mode: meta.mode, rating: g, correct: meta.correct ?? null, ms: meta.ms ?? null });
  return c;
}
export function kill(entryId: string) {
  const book = vs.cards[entryId]?.book || currentBook()?.packId || "";
  const nowIso = new Date().toISOString();
  const c = { ...(vs.cards[entryId] || newCard(entryId, book)), mastered: true, state: 2 as const, s: Math.max(vs.cards[entryId]?.s || 0, 365), due: new Date(Date.now() + 365 * 86400000).toISOString(), last: nowIso, learnedAt: vs.cards[entryId]?.learnedAt || nowIso };
  putCard(c); logEvent({ id: entryId, book, kind: "kill" });
}
export function unkill(entryId: string) {
  const c = vs.cards[entryId];
  if (c) putCard({ ...c, mastered: false, s: Math.min(c.s, 5), due: new Date().toISOString() });
}
export function saveSettings() { putKv("settings", { ...vs.settings }); }
export function toggleStar(word: string, entry?: Entry | null, source?: Star["source"]) {
  const key = entry?.id || `w:${word.toLowerCase()}`;
  if (vs.stars[key]) delete vs.stars[key]; else vs.stars[key] = { at: new Date().toISOString(), word: entry?.headword || word, source };
  putKv("stars", { ...vs.stars });
  // 生词进复习队列：没有卡片的建一张新卡（到期 = 现在）
  if (entry && vs.stars[key] && !vs.cards[entry.id]) putCard(newCard(entry.id, currentBook()?.packId || ""));
  return !!vs.stars[key];
}
export const isStarred = (entry?: Entry | null, word?: string) => !!vs.stars[entry?.id || `w:${String(word || "").toLowerCase()}`];

/** 测试或排障辅助：清理指定账号（或当前账号）的本地待提交持久化队列 */
export function clearVocabPersistedQueueForCurrentAccount() {
  const scope = scopeOfContext(captureVocabContext());
  if (scope) clearPersistedBatches(scope);
}

// ---------------------------------------------------------------- 今日计划
/** 学习计划当天的单词任务（由 planQuota.ts 从 coach.today() 只读同步）。有计划时单词页、背词页都以它为准（PM-SPEC §3.5） */
export const planQuota = reactive({ active: false, newPerDay: 0, reviewCap: 0, streak: null as number | null, date: "" });
export const followsPlan = () => planQuota.active && vs.settings.followPlan !== false;
export function quota() {
  return followsPlan() ? { newPerDay: planQuota.newPerDay, reviewCap: planQuota.reviewCap } : { newPerDay: vs.settings.newPerDay, reviewCap: vs.settings.reviewCap };
}
export function todayEvents() { return logByDay().get(dayKey()) || []; }
export function newLearnedToday() { return new Set(todayEvents().filter((e) => e.kind === "new" || e.kind === "kill").map((e) => e.id)).size; }
export function reviewedToday() { return new Set(todayEvents().filter((e) => e.kind === "review").map((e) => e.id)).size; }
export function dueCards(now = Date.now()) {
  const byId = rawById();
  return cardList().filter((c) => !c.mastered && c.state !== 0 && Date.parse(c.due) <= now && byId[c.id]).sort((a, b) => a.due.localeCompare(b.due));
}
export function starredNew() { const cards = rawCards(), byId = rawById(); return Object.keys(vs.stars).filter((k) => cards[k] && cards[k].state === 0 && byId[k]); }
export function newQueue(n: number, bookId = currentBook()?.packId) {
  const out: Entry[] = []; const cards = rawCards();
  for (const id of starredNew()) { if (out.length >= n) break; out.push(vs.byId[id]); }
  for (const e of (bookId && toRaw(vs.entries[bookId])) || []) {
    if (out.length >= n) break;
    const c = cards[e.id];
    if ((!c || c.state === 0) && !c?.mastered && !out.includes(e)) out.push(e);
  }
  return out;
}
export function bookProgress(bookId: string) {
  const list = toRaw(vs.entries[bookId] || []) as Entry[]; const cards = rawCards();
  let learned = 0, mastered = 0;
  for (const e of list) { const c = cards[e.id]; if (c && c.state !== 0) learned++; if (isMastered(c)) mastered++; }
  return { total: list.length, learned, mastered };
}
export function plan() {
  const learned = newLearnedToday();
  const remainingInBook = (() => { const b = currentBook(); if (!b) return 0; const p = bookProgress(b.packId); return p.total - p.learned; })();
  const q = quota();
  const newLeft = Math.max(0, Math.min(q.newPerDay - learned, remainingInBook + starredNew().length));
  const due = dueCards().length;
  const reviewLeft = Math.max(0, Math.min(due, q.reviewCap - reviewedToday()));
  const minutes = Math.ceil(newLeft * 0.9 + reviewLeft * 0.25);
  const done = newLeft === 0 && reviewLeft === 0 && learned + reviewedToday() > 0;
  return { learned, newLeft, due, reviewLeft, reviewed: reviewedToday(), minutes, done };
}
export function checkinIfDone() {
  const d = dayKey();
  if (plan().done && !vs.checkins.includes(d)) { vs.checkins = [...vs.checkins, d]; putKv("checkins", vs.checkins); return true; }
  return false;
}
export function streak() {
  const set = new Set(vs.checkins); let n = 0; const d = new Date();
  if (!set.has(dayKey(d))) d.setDate(d.getDate() - 1);
  while (set.has(dayKey(d))) { n++; d.setDate(d.getDate() - 1); }
  return n;
}
// 错词本：客观答错过的词在前（按错的次数），只是自评“不认识”的词排在后面
export function wrongIds() {
  const byId = rawById();
  return cardList().filter((c) => ((c.wrong || 0) > 0 || (c.unsure || 0) > 0) && !c.mastered && byId[c.id])
    .sort((a, b) => (b.wrong || 0) - (a.wrong || 0) || (b.unsure || 0) - (a.unsure || 0)).map((c) => c.id);
}
export function wrongLabel(id: string) {
  const c = vs.cards[id]; if (!c) return "";
  return [c.wrong ? `答错 ${c.wrong} 次` : "", c.unsure ? "自评不认识" : ""].filter(Boolean).join(" · ");
}
export function statusOf(id: string): { label: string; cls: string } {
  const c = vs.cards[id];
  if (!c || c.state === 0) return { label: "未学", cls: "" };
  if (c.mastered) return { label: "已斩", cls: "kill" };
  if (isMastered(c)) return { label: "掌握", cls: "ok" };
  return { label: c.state === 3 || c.state === 1 ? "重学中" : "学习中", cls: "learning" };
}
