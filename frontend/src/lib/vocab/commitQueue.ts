// 生词提交队列：原子提交回执校验、按账号隔离的非明文离线持久化、单调合并与保存状态指示
import { reactive } from "vue";
import type { Card } from "./fsrs";
import type { LogEvent } from "./store";
import type { VocabSessionContext } from "./vocabSession";
import { requestId } from "../../web/session";

export type VocabCommitCard = Card & { updatedAt?: string };
export type VocabCommitEvent = LogEvent & { eventId?: string };

export interface VocabCommitReceipt {
  committed: true;
  atomic: true;
  commitVersion: number;
  opId: string | null;
  replayed: boolean;
  cards: { submitted: number; applied: number; skipped: number; staleIds: string[] };
  events: { submitted: number; inserted: number; duplicate: number };
}

export interface VocabCommitBatch {
  opId: string;
  idempotencyKey: string;
  scope: string;
  accountId: string | null;
  createdAt: string;
  cards: VocabCommitCard[];
  events: VocabCommitEvent[];
  /** 仅用于旧端两步降级：记录 cards PUT 已落盘，日志重试时绝不再重复 PUT */
  legacyCardsCommitted?: boolean;
  attempts: number;
}

export type VocabSaveStatus = "idle" | "saving" | "saved" | "offline" | "error";

export const vocabSaveState = reactive({
  status: "idle" as VocabSaveStatus,
  pendingCount: 0,
  lastSavedAt: 0,
  lastError: "",
  atomicSupported: null as boolean | null
});

export const VOCAB_COMMIT_MAX_CARDS = 500;
export const VOCAB_COMMIT_MAX_EVENTS = 1000;
const MAX_PERSISTED_BATCHES = 64;
const KEEPALIVE_SAFE_BYTES = 58 * 1024;
const QUEUE_KEY_PREFIX = "trainer.vocab.q2.";
const ENVELOPE_VERSION = 1;

/** 52 原子提交确切支持判别函数（必须同时校验回执字段，严禁将旧 Desktop 假 200 {code:"200", data:null} 当成功） */
export function isVocabAtomicCommitReceipt(data: unknown, expectedOpId?: string | null): data is VocabCommitReceipt {
  if (!data || typeof data !== "object") return false;
  const d = data as Record<string, unknown>;
  return (
    d.committed === true &&
    d.atomic === true &&
    Number(d.commitVersion) >= 1 &&
    (expectedOpId == null || d.opId === expectedOpId)
  );
}

let seqCounter = 0;
function shortRand(): string {
  seqCounter = (seqCounter + 1) % 100000;
  const raw = requestId().replace(/[^A-Za-z0-9]/g, "").slice(0, 12);
  return `${Date.now().toString(36)}-${seqCounter.toString(36)}-${raw || "r"}`;
}

export function makeVocabOpId(): string {
  return `vc-${shortRand()}`.slice(0, 128);
}

export function makeVocabEventId(): string {
  return `ve-${shortRand()}`.slice(0, 128);
}

export function scopeOfContext(ctx: Pick<VocabSessionContext, "owner" | "accountId"> | null | undefined): string | null {
  if (!ctx) return null;
  if (ctx.owner === "expired") return null;
  if (ctx.accountId) return `acct:${ctx.accountId}`;
  if (ctx.owner === "guest") return "guest";
  if (ctx.owner && ctx.owner.startsWith("acct:")) return ctx.owner;
  return "guest";
}

function fnv1a32(str: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function hashScope(scope: string): string {
  const a = fnv1a32(scope, 0x811c9dc5).toString(16).padStart(8, "0");
  const b = fnv1a32(`${scope}#ielts-vq`, 0x9e3779b9).toString(16).padStart(8, "0");
  return `${a}${b}`;
}

export function queueStorageKeyForScope(scope: string): string {
  return `${QUEUE_KEY_PREFIX}${hashScope(scope)}`;
}

function utf8Encode(str: string): Uint8Array {
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(str);
  const bin = unescape(encodeURIComponent(str));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function utf8Decode(bytes: Uint8Array): string {
  if (typeof TextDecoder !== "undefined") return new TextDecoder().decode(bytes);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return decodeURIComponent(escape(bin));
}

function xorMask(bytes: Uint8Array, scope: string): Uint8Array {
  let state = fnv1a32(`${scope}:ielts-vocab-queue-v1`, 0x85ebca6b) || 0x27d4eb2d;
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    out[i] = bytes[i] ^ (state & 0xff);
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function getStorage(): Storage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

function cloneCard(c: VocabCommitCard): VocabCommitCard {
  return { ...c };
}

function cloneEvent(e: VocabCommitEvent): VocabCommitEvent {
  return { ...e };
}

function isValidBatch(raw: unknown, scope: string): raw is VocabCommitBatch {
  if (!raw || typeof raw !== "object") return false;
  const b = raw as Record<string, unknown>;
  if (typeof b.opId !== "string" || !b.opId) return false;
  if (typeof b.idempotencyKey !== "string" || !b.idempotencyKey) return false;
  if (b.scope !== scope) return false;
  if (!Array.isArray(b.cards) || !Array.isArray(b.events)) return false;
  return b.cards.length > 0 || b.events.length > 0;
}

/** 读取指定账号作用域的离线待提交批次（与其它账号完全隔离） */
export function loadPersistedBatches(scope: string): VocabCommitBatch[] {
  const storage = getStorage();
  if (!storage || !scope) return [];
  const key = queueStorageKeyForScope(scope);
  const expectedHash = hashScope(scope);
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const env = JSON.parse(raw) as { v?: number; s?: string; d?: string } | null;
    if (!env || env.v !== ENVELOPE_VERSION || env.s !== expectedHash || typeof env.d !== "string") {
      storage.removeItem(key);
      return [];
    }
    const plain = utf8Decode(xorMask(base64ToBytes(env.d), scope));
    const parsed = JSON.parse(plain);
    if (!Array.isArray(parsed)) {
      storage.removeItem(key);
      return [];
    }
    return parsed.filter((item): item is VocabCommitBatch => isValidBatch(item, scope)).slice(-MAX_PERSISTED_BATCHES);
  } catch {
    try { storage.removeItem(key); } catch { /* ignore */ }
    return [];
  }
}

/** 将指定账号作用域的待提交批次以非明文形式持久化；队列为空时立即删键 */
export function savePersistedBatches(scope: string, batches: VocabCommitBatch[]): void {
  const storage = getStorage();
  if (!storage || !scope) return;
  const key = queueStorageKeyForScope(scope);
  const valid = batches.filter((b) => b.scope === scope && (b.cards.length > 0 || b.events.length > 0)).slice(-MAX_PERSISTED_BATCHES);
  if (!valid.length) {
    try { storage.removeItem(key); } catch { /* ignore */ }
    return;
  }
  try {
    const json = JSON.stringify(valid);
    const encoded = bytesToBase64(xorMask(utf8Encode(json), scope));
    storage.setItem(key, JSON.stringify({ v: ENVELOPE_VERSION, s: hashScope(scope), d: encoded }));
  } catch { /* 存储配额满或隐私模式禁用时静默降级为内存队列 */ }
}

export function clearPersistedBatches(scope: string): void {
  const storage = getStorage();
  if (!storage || !scope) return;
  try { storage.removeItem(queueStorageKeyForScope(scope)); } catch { /* ignore */ }
}

export function isKeepaliveSafeSize(payload: unknown): boolean {
  try {
    return utf8Encode(JSON.stringify(payload)).byteLength <= KEEPALIVE_SAFE_BYTES;
  } catch {
    return false;
  }
}

/** 按服务端单批上限（cards≤500, events≤1000）封箱不可变提交批次 */
export function buildCommitBatches(
  scope: string,
  accountId: string | null,
  cards: VocabCommitCard[],
  events: VocabCommitEvent[]
): VocabCommitBatch[] {
  const cardList = cards.map(cloneCard);
  const eventList = events.map(cloneEvent);
  if (!cardList.length && !eventList.length) return [];
  const createdAt = new Date().toISOString();
  const batches: VocabCommitBatch[] = [];
  let ci = 0;
  let ei = 0;
  while (ci < cardList.length || ei < eventList.length) {
    const cSlice = cardList.slice(ci, ci + VOCAB_COMMIT_MAX_CARDS);
    const eSlice = eventList.slice(ei, ei + VOCAB_COMMIT_MAX_EVENTS);
    ci += cSlice.length;
    ei += eSlice.length;
    batches.push({
      opId: makeVocabOpId(),
      idempotencyKey: requestId(),
      scope,
      accountId,
      createdAt,
      cards: cSlice,
      events: eSlice,
      attempts: 0
    });
  }
  return batches;
}

export function countPendingItems(batches: VocabCommitBatch[], dirtyCardsCount: number, pendingEventsCount: number): number {
  let total = 0;
  for (const b of batches) {
    total += b.events.length > 0 ? b.events.length : b.cards.length;
  }
  total += pendingEventsCount > 0 ? pendingEventsCount : dirtyCardsCount;
  return total;
}

function parseTimeMs(v?: string | null): number {
  if (!v) return 0;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : 0;
}

/** 判断 incoming 卡片是否应覆盖 existing（与 52 后端 shouldApplyVocabCard 单调规则一致） */
export function shouldCardReplace(existing: VocabCommitCard | undefined, incoming: VocabCommitCard): boolean {
  if (!existing) return true;
  const repsA = Number(existing.reps) || 0;
  const repsB = Number(incoming.reps) || 0;
  if (repsB > repsA) return true;
  if (repsB < repsA) return false;

  const lastA = parseTimeMs(existing.last);
  const lastB = parseTimeMs(incoming.last);
  if (lastB > lastA) return true;
  if (lastB < lastA) return false;

  const updA = parseTimeMs(existing.updatedAt);
  const updB = parseTimeMs(incoming.updatedAt);
  if (updA > 0 || updB > 0) {
    const effA = Math.max(updA, lastA);
    const effB = Math.max(updB, lastB);
    if (effB > effA) return true;
    if (effB < effA) return false;
  }

  const mA = !!existing.mastered;
  const mB = !!incoming.mastered;
  if (mA !== mB) {
    if (mA && !mB) {
      const dueA = parseTimeMs(existing.due);
      const dueB = parseTimeMs(incoming.due);
      return incoming.mastered === false && incoming.state === existing.state && incoming.lapses === existing.lapses && incoming.s <= 5 && dueB >= lastA && (dueA === 0 || dueB < dueA);
    }
    return true;
  }

  if ((incoming.lapses || 0) > (existing.lapses || 0)) return true;
  if ((incoming.lapses || 0) < (existing.lapses || 0)) return false;

  if ((incoming.wrong || 0) > (existing.wrong || 0) || (incoming.unsure || 0) > (existing.unsure || 0)) return true;
  return false;
}

/** 将尚未落盘或仍在途的本地卡片单调叠加到服务端读取结果上，防止 loadVocab(true) 回退页面状态 */
export function mergePendingIntoCards(
  serverCards: Record<string, Card>,
  batches: VocabCommitBatch[],
  dirtyCards: Map<string, VocabCommitCard>
): Record<string, Card> {
  const out: Record<string, VocabCommitCard> = {};
  for (const [id, c] of Object.entries(serverCards)) out[id] = { ...c };
  for (const b of batches) {
    for (const c of b.cards) {
      if (shouldCardReplace(out[c.id], c)) out[c.id] = { ...c };
    }
  }
  for (const c of dirtyCards.values()) {
    if (shouldCardReplace(out[c.id], c)) out[c.id] = { ...c };
  }
  return out;
}

function logNaturalKey(e: VocabCommitEvent): string {
  const correct = e.correct == null ? "" : e.correct ? "1" : "0";
  return [
    e.id || "",
    e.at || "",
    e.kind || "",
    e.mode || "",
    e.rating == null ? "" : String(e.rating),
    correct,
    e.ms == null ? "" : String(e.ms)
  ].join("\0");
}

/** 将尚未落盘的日志事件去重叠加到服务端读取结果上 */
export function mergePendingIntoLog(
  serverLog: LogEvent[],
  batches: VocabCommitBatch[],
  pendingEvents: VocabCommitEvent[]
): LogEvent[] {
  const out: VocabCommitEvent[] = serverLog.map((e) => ({ ...e }));
  const seenKeys = new Set<string>(out.map(logNaturalKey));
  const seenIds = new Set<string>();
  for (const e of out) if (e.eventId) seenIds.add(e.eventId);

  const append = (e: VocabCommitEvent) => {
    if (e.eventId && seenIds.has(e.eventId)) return;
    const k = logNaturalKey(e);
    if (seenKeys.has(k)) return;
    seenKeys.add(k);
    if (e.eventId) seenIds.add(e.eventId);
    out.push({ ...e });
  };
  for (const b of batches) for (const e of b.events) append(e);
  for (const e of pendingEvents) append(e);
  return out;
}
