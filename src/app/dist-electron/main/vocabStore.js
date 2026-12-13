import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { vocabLogKey } from "./account/syncMerge.js";
import { bankConnection, readBankConfig } from "./ai/bank-config.js";
import { hasSpeakingAudioTable, saveSpeakingAnswer, speakingState, writeSpeakingKv } from "./speakingStore.js";
// localapp: 背单词（新前端用）。读取已安装词书包（contentType: "vocab"，见 vocab/SCHEMA-vocab.md），
// 保存学习记录（FSRS 卡片、作答日志、设置/打卡/生词本等键值），以及在已装题包原文里检索真题例句。
// 另：口语题（题包 content/speaking/*.json）与前端的小块状态（/local/kv/*，如 AI 改卷结果、口语记录）。
import { studyRoutes } from "./studyStore.js";

const PROTECTED_KV_KEYS = new Set(["writing-history", "speaking-history", "speaking-practiced"]);
const isProtectedKvKey = (key) => PROTECTED_KV_KEYS.has(key) || key.startsWith("writing-grade:");

export function isWritingTombstone(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  if (item.deleted === true) return true;
  if (typeof item.deletedAt === "string" && item.deletedAt.trim() !== "") return true;
  if (item.state === "deleted" || item.status === "deleted") return true;
  return false;
}

function parseOptionalId(raw) {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: null };
  if (typeof raw !== "string" && !Number.isInteger(raw)) return { ok: false, value: null };
  const s = String(raw).trim();
  if (!s || s.length > 128) return { ok: false, value: null };
  return { ok: true, value: s };
}

function parseOptionalNonNegInt(raw, allowString = false) {
  if (raw === undefined || raw === null || (allowString && raw === "")) return { ok: true, value: null };
  if (allowString && typeof raw === "string") {
    const s = raw.trim();
    if (!/^\d{1,15}$/.test(s)) return { ok: false, value: null };
    const n = Number(s);
    return Number.isSafeInteger(n) && n >= 0 ? { ok: true, value: n } : { ok: false, value: null };
  }
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 0) return { ok: false, value: null };
  return { ok: true, value: raw };
}

function parseKvGuard(body, { fromQuery = false } = {}) {
  const b = body && typeof body === "object" ? body : {};
  const acc = parseOptionalId(b.accountId !== undefined ? b.accountId : b.expectedAccountId);
  const owner = parseOptionalId(b.owner);
  const switchSeq = parseOptionalNonNegInt(b.accountSwitchSeq, fromQuery);
  const authGen = parseOptionalNonNegInt(b.authGeneration, fromQuery);
  const invalid = !acc.ok || !owner.ok || !switchSeq.ok || !authGen.ok;
  return {
    invalid,
    accountId: acc.value,
    owner: owner.value,
    accountSwitchSeq: switchSeq.value,
    authGeneration: authGen.value,
    hasAny: acc.value !== null || owner.value !== null || switchSeq.value !== null || authGen.value !== null
  };
}

function readTrustedStoreMeta(sync) {
  if (!sync?.userDataDir) return { exists: false, valid: true, signedIn: false, accountId: null, source: null };
  const file = path.join(sync.userDataDir, "trainer-account.json");
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { exists: true, valid: false, signedIn: false, accountId: null, source: null };
    }
    const session = parsed.session;
    if (session == null) {
      return { exists: true, valid: true, signedIn: false, accountId: null, source: null };
    }
    if (typeof session !== "object" || Array.isArray(session)) {
      return { exists: true, valid: false, signedIn: false, accountId: null, source: null };
    }
    // 仅只读核对非敏感账号 ID 与题库源地址，绝不读取/记录 refreshToken、密文或手机号
    const rawId = session.user?.id;
    const accountId = (Number.isInteger(rawId) || (typeof rawId === "string" && rawId.trim() !== ""))
      ? String(rawId).trim()
      : null;
    const source = typeof session.source === "string" && session.source.trim() ? session.source.trim() : null;
    return { exists: true, valid: true, signedIn: Boolean(accountId), accountId, source };
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { exists: false, valid: true, signedIn: false, accountId: null, source: null };
    }
    return { exists: true, valid: false, signedIn: false, accountId: null, source: null };
  }
}

async function resolveTrustedDesktopSession(sync) {
  if (!sync) return { known: false, signedIn: false, accountId: null, fromStore: false, storeCorrupted: false };
  const acc = sync.account;
  if (!acc) return { known: true, signedIn: false, accountId: null, fromStore: false, storeCorrupted: false };
  if (Object.prototype.hasOwnProperty.call(acc, "session")) {
    const s = acc.session;
    const rawId = s && typeof s === "object" ? s.user?.id : null;
    const uid = (Number.isInteger(rawId) || (typeof rawId === "string" && rawId.trim() !== "")) ? String(rawId).trim() : null;
    return { known: true, signedIn: s != null && Boolean(uid), accountId: uid, fromStore: false, storeCorrupted: false };
  }
  if (typeof acc.currentSession === "function") {
    try {
      const info = await acc.currentSession();
      if (info && typeof info === "object") {
        const uid = info.accountId != null && String(info.accountId).trim() !== "" ? String(info.accountId).trim() : null;
        return { known: true, signedIn: info.session != null && Boolean(uid), accountId: uid, fromStore: false, storeCorrupted: false };
      }
    } catch {
      return { known: false, signedIn: false, accountId: null, fromStore: false, storeCorrupted: false };
    }
  }
  // 兼容旧 0.3.3 外壳（无 currentSession）：只读核对 trainer-account.json 元数据与题库源
  const meta = readTrustedStoreMeta(sync);
  if (!meta.exists) return { known: false, signedIn: false, accountId: null, fromStore: false, storeCorrupted: false };
  if (!meta.valid) return { known: false, signedIn: false, accountId: null, fromStore: true, storeCorrupted: true };
  if (!meta.signedIn || !meta.accountId) {
    return { known: false, signedIn: false, accountId: null, fromStore: true, storeCorrupted: false };
  }
  try {
    const getCfg = typeof sync.getBankConfig === "function" ? sync.getBankConfig : readBankConfig;
    const config = await getCfg();
    const expectedSource = bankConnection(() => config).source;
    if (expectedSource && meta.source && meta.source !== expectedSource) {
      return { known: false, signedIn: false, accountId: null, fromStore: true, storeCorrupted: false };
    }
  } catch {
    return { known: false, signedIn: false, accountId: null, fromStore: true, storeCorrupted: false };
  }
  return { known: true, signedIn: true, accountId: meta.accountId, fromStore: true, storeCorrupted: false };
}

function checkDesktopKvSyncState(sync, guard, { enforce }) {
  if (!enforce) return null;
  if (sync.disposed) return "disposed";
  const p = sync.persisted || {};
  if (p.pendingClearAccountId || p.unattributedBlocked || sync.unattributedIsolationBlocked) return "isolation_blocked";
  if (sync.unattributedAtStartup && !p.boundAccountId) return "unattributed_blocked";
  if (sync.inAccountSwitch) return "switch_in_progress";
  if (guard) {
    if (guard.accountSwitchSeq !== null && guard.accountSwitchSeq !== sync.accountSwitchSeq) return "switch_seq_mismatch";
    if (guard.authGeneration !== null && guard.authGeneration !== sync.authGeneration) return "auth_generation_mismatch";
  }
  return null;
}

function checkDesktopKvOwnership(sync, guard, trusted, { write }) {
  const p = sync.persisted || {};
  const bound = p.boundAccountId ?? null;
  const stashed = p.stashedAccountId ?? null;
  const pendingOffline = p.pendingOfflineAccountId ?? null;

  if (bound !== null) {
    if (guard?.accountId !== null && guard?.accountId !== undefined && guard.accountId !== bound) return "account_mismatch";
    if (guard?.owner === "guest") return "owner_mismatch";
    if (guard?.owner?.startsWith("acct:") && !guard.owner.startsWith("acct:p-") && guard.owner !== `acct:${bound}`) {
      return "owner_mismatch";
    }
    if (trusted.known) {
      if (trusted.signedIn && trusted.accountId && trusted.accountId !== bound) return "session_account_mismatch";
      if ((write || (guard?.accountId !== null && guard?.accountId !== undefined)) && !trusted.signedIn) return "signed_out";
    }
    return null;
  }

  if (stashed !== null) {
    if (!write) {
      if (pendingOffline && trusted.known && trusted.signedIn && trusted.accountId && trusted.accountId !== pendingOffline) {
        return "pending_offline_account_mismatch";
      }
      if (guard?.accountId !== null && guard?.accountId !== undefined) {
        if (pendingOffline && pendingOffline !== guard.accountId) return "pending_offline_account_mismatch";
        if (trusted.known) {
          if (!trusted.signedIn) return "signed_out";
          if (trusted.accountId && trusted.accountId !== guard.accountId) return "session_account_mismatch";
        } else {
          return "pending_account_switch";
        }
      } else if (guard?.owner?.startsWith("acct:")) {
        if (trusted.known && !trusted.signedIn) return "signed_out";
      } else if (guard?.owner === "guest") {
        if (pendingOffline) return "pending_offline_account_mismatch";
        if (trusted.known && trusted.signedIn) return "owner_mismatch";
      }
      return null;
    }
    if (guard?.accountId !== null && guard?.accountId !== undefined) {
      if (!trusted.known || !trusted.signedIn || trusted.accountId !== guard.accountId) return "session_account_mismatch";
      if (pendingOffline && pendingOffline !== guard.accountId) return "pending_offline_account_mismatch";
      return null;
    }
    if (guard?.owner === "guest") {
      if (pendingOffline) return "pending_offline_account_mismatch";
      const confirmedGuest = (trusted.known && !trusted.signedIn) || (trusted.fromStore && !trusted.signedIn && !trusted.storeCorrupted);
      return confirmedGuest ? null : "pending_account_switch";
    }
    return "pending_account_switch";
  }

  // bound === null && stashed === null：纯游客离线或首次登录未完成首次同步
  if (trusted.storeCorrupted) return "unconfirmed_identity";
  if (trusted.known) {
    if (trusted.signedIn && trusted.accountId) {
      if (guard?.accountId !== null && guard?.accountId !== undefined && guard.accountId !== trusted.accountId) {
        return "session_account_mismatch";
      }
      if (guard?.owner === "guest") return "owner_mismatch";
      return null;
    }
    if (guard?.accountId !== null && guard?.accountId !== undefined) return "signed_out";
    if (guard?.owner?.startsWith("acct:")) return "owner_mismatch";
  }
  return null;
}

export function guardDesktopProtectedRead(B, query, readFn, ok, fail, label = "写作记录") {
  const guard = parseKvGuard(query, { fromQuery: true });
  if (guard.invalid) return fail("400", "无效的账号校验参数");
  if (!B.sync) {
    if (guard.accountId !== null && B.userId && B.userId !== "local-user" && guard.accountId !== String(B.userId)) {
      return fail("ACCOUNT_MISMATCH", `当前登录账号已变更，暂不读取${label}。`, { reason: "account_mismatch" });
    }
    return ok(readFn());
  }
  return (async () => {
    const sync = B.sync;
    const preErr = checkDesktopKvSyncState(sync, guard, { enforce: true });
    if (preErr) return fail("ACCOUNT_MISMATCH", `当前账号状态正在切换或已变更，暂不读取${label}`, { reason: preErr });
    const trusted = await resolveTrustedDesktopSession(sync);
    const postErr = checkDesktopKvSyncState(sync, guard, { enforce: true })
      || checkDesktopKvOwnership(sync, guard, trusted, { write: false });
    if (postErr) return fail("ACCOUNT_MISMATCH", `当前账号状态正在切换或已变更，暂不读取${label}`, { reason: postErr });

    const snapSeq = sync.accountSwitchSeq;
    const snapGen = sync.authGeneration;
    const snapBound = sync.persisted?.boundAccountId ?? null;
    const snapStashed = sync.persisted?.stashedAccountId ?? null;
    const snapPendingOffline = sync.persisted?.pendingOfflineAccountId ?? null;

    const payload = readFn();
    const afterErr = checkDesktopKvSyncState(sync, guard, { enforce: true });
    if (
      afterErr ||
      sync.accountSwitchSeq !== snapSeq ||
      sync.authGeneration !== snapGen ||
      (sync.persisted?.boundAccountId ?? null) !== snapBound ||
      (sync.persisted?.stashedAccountId ?? null) !== snapStashed ||
      (sync.persisted?.pendingOfflineAccountId ?? null) !== snapPendingOffline
    ) {
      return fail("ACCOUNT_MISMATCH", `当前账号状态正在切换或已变更，暂不读取${label}`, { reason: afterErr || "concurrent_account_change" });
    }
    return ok({
      ...payload,
      _kvMeta: {
        accountSwitchSeq: sync.accountSwitchSeq,
        authGeneration: sync.authGeneration,
        boundAccountId: sync.persisted?.boundAccountId ?? null,
        pendingOfflineAccountId: sync.persisted?.pendingOfflineAccountId ?? null,
        trustedAccountId: trusted.known && trusted.signedIn ? trusted.accountId : null
      }
    });
  })();
}

function writingHistoryKey(item) {
  return typeof item?.attemptId === "string" && item.attemptId ? item.attemptId : JSON.stringify(item);
}

function writingHistoryTime(at) {
  const t = typeof at === "string" ? Date.parse(at) : NaN;
  return Number.isFinite(t) ? t : 0;
}

function mergeWritingHistoryKv(existing, incoming) {
  if (!Array.isArray(incoming)) return null;
  const byId = new Map();
  const order = new Map();
  let seq = 0;

  // 先按 incoming 顺序建立期望条目与顺序（保留调用方对同时间戳新条目的前置顺序）
  for (const item of incoming) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const key = writingHistoryKey(item);
    if (!order.has(key)) order.set(key, seq++);
    byId.set(key, { ...item });
  }

  // 与现有存储安全合并：绝不因并发旧快照丢失其他已提交记录，也不因不带 band 的重试擦除已保存的分数
  const existingArr = Array.isArray(existing) ? existing : [];
  for (const cur of existingArr) {
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) continue;
    const key = writingHistoryKey(cur);
    if (!byId.has(key)) {
      if (!order.has(key)) order.set(key, seq++);
      byId.set(key, { ...cur });
    } else {
      const inc = byId.get(key);
      const merged = { ...cur, ...inc };
      if (inc.band == null && cur.band != null) merged.band = cur.band;
      if (inc.grade == null && cur.grade != null) merged.grade = cur.grade;
      if (isWritingTombstone(cur) && inc.deleted !== false) {
        merged.deleted = true;
        if (cur.deletedAt && !merged.deletedAt) merged.deletedAt = cur.deletedAt;
        if (cur.state === "deleted") merged.state = "deleted";
        if (cur.status === "deleted") merged.status = "deleted";
      }
      byId.set(key, merged);
    }
  }

  const out = [...byId.entries()]
    .sort((a, b) => {
      const dt = writingHistoryTime(b[1].at) - writingHistoryTime(a[1].at);
      if (dt !== 0) return dt;
      return (order.get(a[0]) ?? 0) - (order.get(b[0]) ?? 0);
    })
    .map(([, v]) => v);
  const cap = Math.max(500, existingArr.length);
  return out.slice(0, cap);
}

function writeLocalKvAtomic(B, key, value) {
  if (key === "writing-history") {
    const run = () => {
      const merged = mergeWritingHistoryKv(B.kvGet("ui:writing-history", []), value);
      if (!merged) return false;
      B.kvSet("ui:writing-history", merged);
      return true;
    };
    return typeof B.db?.transaction === "function" ? B.db.transaction(run)() : run();
  }
  writeSpeakingKv(B, `ui:${key}`, value ?? null);
  return true;
}

export function initVocabDb(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS vocab_cards (id TEXT PRIMARY KEY, data TEXT NOT NULL, due TEXT, updated_at TEXT);
    CREATE INDEX IF NOT EXISTS vocab_cards_due ON vocab_cards(due);
    CREATE TABLE IF NOT EXISTS vocab_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, entry_id TEXT, book TEXT, at TEXT NOT NULL,
      kind TEXT, mode TEXT, rating INTEGER, correct INTEGER, ms INTEGER);
    CREATE INDEX IF NOT EXISTS vocab_log_at ON vocab_log(at);
    CREATE INDEX IF NOT EXISTS vocab_log_entry_at ON vocab_log(entry_id, at);
  `);
}

const VOCAB_COMMIT_VERSION = 1;
const VOCAB_COMMIT_OPS_KV_KEY = "sync:vocab-commit-ops";
const VOCAB_COMMIT_OPS_MAX = 256;
const VOCAB_COMMIT_MAX_CARDS = 500;
const VOCAB_COMMIT_MAX_EVENTS = 1000;
const VOCAB_OP_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const FORBIDDEN_VOCAB_KEYS = new Set(["__proto__", "prototype", "constructor"]);

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function parseTimeMs(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v) {
    const n = Date.parse(v);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

function safeJsonParse(text, fallback = null) {
  if (typeof text !== "string") return fallback;
  try { return JSON.parse(text); } catch { return fallback; }
}

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",")}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined && !FORBIDDEN_VOCAB_KEYS.has(k)).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

function sha256Hex(input) {
  return crypto.createHash("sha256").update(input).digest("hex");
}

function normalizeVocabEventRow(e, { fallbackAt = null } = {}) {
  const entryId = String(e.id ?? e.entry_id ?? "");
  const book = e.book == null ? null : String(e.book);
  const at = typeof e.at === "string" && e.at.trim() !== "" ? e.at : fallbackAt;
  const kind = e.kind == null ? null : String(e.kind);
  const mode = e.mode == null ? null : String(e.mode);
  const rating = e.rating == null ? null : Number(e.rating);
  const correct = e.correct == null ? null : (e.correct ? 1 : 0);
  const ms = e.ms == null ? null : Number(e.ms);
  return { entry_id: entryId, book, at, kind, mode, rating, correct, ms };
}

function validateVocabCommitCard(card, index) {
  if (!isPlainObject(card)) return `cards[${index}] 必须是对象`;
  if (typeof card.id !== "string" || !card.id.trim() || card.id.length > 256 || /[\x00-\x1f]/.test(card.id)) {
    return `cards[${index}].id 无效`;
  }
  if (card.book !== undefined && card.book !== null && (typeof card.book !== "string" || card.book.length > 256)) {
    return `cards[${index}].book 无效`;
  }
  for (const field of ["reps", "lapses", "state", "s", "d", "wrong", "unsure"]) {
    if (card[field] !== undefined && card[field] !== null) {
      if (typeof card[field] !== "number" || !Number.isFinite(card[field])) {
        return `cards[${index}].${field} 必须是有限数字`;
      }
    }
  }
  if (card.mastered !== undefined && card.mastered !== null && typeof card.mastered !== "boolean") {
    return `cards[${index}].mastered 必须是布尔值`;
  }
  for (const field of ["due", "last", "addedAt", "learnedAt", "updatedAt"]) {
    if (card[field] !== undefined && card[field] !== null && (typeof card[field] !== "string" || card[field].length > 64)) {
      return `cards[${index}].${field} 必须是有效时间字符串`;
    }
  }
  return null;
}

function validateVocabCommitEvent(ev, index) {
  if (!isPlainObject(ev)) return `events[${index}] 必须是对象`;
  const rawId = ev.id !== undefined ? ev.id : ev.entry_id;
  if (typeof rawId !== "string" || !rawId.trim() || rawId.length > 256 || /[\x00-\x1f]/.test(rawId)) {
    return `events[${index}].id 无效`;
  }
  if (typeof ev.at !== "string" || !ev.at.trim() || ev.at.length > 64 || !Number.isFinite(Date.parse(ev.at))) {
    return `events[${index}].at 必须是有效时间字符串`;
  }
  if (ev.book !== undefined && ev.book !== null && (typeof ev.book !== "string" || ev.book.length > 256)) {
    return `events[${index}].book 无效`;
  }
  if (ev.kind !== undefined && ev.kind !== null && (typeof ev.kind !== "string" || ev.kind.length > 32)) {
    return `events[${index}].kind 无效`;
  }
  if (ev.mode !== undefined && ev.mode !== null && (typeof ev.mode !== "string" || ev.mode.length > 64)) {
    return `events[${index}].mode 无效`;
  }
  if (ev.rating !== undefined && ev.rating !== null && (typeof ev.rating !== "number" || !Number.isFinite(ev.rating))) {
    return `events[${index}].rating 无效`;
  }
  if (ev.correct !== undefined && ev.correct !== null && typeof ev.correct !== "boolean" && ev.correct !== 0 && ev.correct !== 1) {
    return `events[${index}].correct 无效`;
  }
  if (ev.ms !== undefined && ev.ms !== null && (typeof ev.ms !== "number" || !Number.isFinite(ev.ms))) {
    return `events[${index}].ms 无效`;
  }
  if (ev.eventId !== undefined && ev.eventId !== null && (typeof ev.eventId !== "string" || !VOCAB_OP_ID_RE.test(ev.eventId))) {
    return `events[${index}].eventId 无效`;
  }
  return null;
}

function parseVocabCommitRequest(body) {
  if (!isPlainObject(body)) return { ok: false, msg: "提交请求体必须是对象" };
  let opId = null;
  if (body.opId !== undefined && body.opId !== null && body.opId !== "") {
    if (typeof body.opId !== "string" || !VOCAB_OP_ID_RE.test(body.opId)) {
      return { ok: false, msg: "无效的提交操作标识 opId" };
    }
    opId = body.opId;
  }
  const cards = body.cards === undefined ? [] : body.cards;
  if (!Array.isArray(cards) || cards.length > VOCAB_COMMIT_MAX_CARDS) {
    return { ok: false, msg: `cards 必须是数组且单批不超过 ${VOCAB_COMMIT_MAX_CARDS} 条` };
  }
  for (let i = 0; i < cards.length; i++) {
    const err = validateVocabCommitCard(cards[i], i);
    if (err) return { ok: false, msg: err };
  }
  const events = body.events === undefined ? [] : body.events;
  if (!Array.isArray(events) || events.length > VOCAB_COMMIT_MAX_EVENTS) {
    return { ok: false, msg: `events 必须是数组且单批不超过 ${VOCAB_COMMIT_MAX_EVENTS} 条` };
  }
  for (let i = 0; i < events.length; i++) {
    const err = validateVocabCommitEvent(events[i], i);
    if (err) return { ok: false, msg: err };
  }
  return { ok: true, opId, cards, events };
}

function shouldApplyVocabCard(existingRow, incomingCard) {
  const existing = safeJsonParse(existingRow?.data, null);
  const candidate = isPlainObject(existing) && isPlainObject(existing.word)
    ? { ...incomingCard, word: existing.word }
    : { ...incomingCard };
  const candidateJson = JSON.stringify(candidate);
  const candidateDue = candidate.due ?? null;

  if (!existingRow || !isPlainObject(existing)) {
    return { apply: true, reason: "insert", data: candidateJson, due: candidateDue };
  }
  if (candidateJson === existingRow.data && candidateDue === (existingRow.due ?? null)) {
    return { apply: false, reason: "identical", data: existingRow.data, due: existingRow.due ?? null };
  }

  const a = existing;
  const b = candidate;
  const repsA = Number(a.reps) || 0;
  const repsB = Number(b.reps) || 0;
  if (repsB > repsA) return { apply: true, reason: "reps_advanced", data: candidateJson, due: candidateDue };
  if (repsB < repsA) return { apply: false, reason: "stale", data: existingRow.data, due: existingRow.due ?? null };

  const lastA = parseTimeMs(a.last);
  const lastB = parseTimeMs(b.last);
  if (lastB > lastA) return { apply: true, reason: "last_advanced", data: candidateJson, due: candidateDue };
  if (lastB < lastA) return { apply: false, reason: "stale", data: existingRow.data, due: existingRow.due ?? null };

  const updA = parseTimeMs(a.updatedAt);
  const updB = parseTimeMs(b.updatedAt);
  if (updA > 0 || updB > 0) {
    const effA = Math.max(updA, lastA);
    const effB = Math.max(updB, lastB);
    if (effB > effA) return { apply: true, reason: "updated_at_advanced", data: candidateJson, due: candidateDue };
    if (effB < effA) return { apply: false, reason: "stale", data: existingRow.data, due: existingRow.due ?? null };
  }

  const masteredA = !!a.mastered;
  const masteredB = !!b.mastered;
  const stateA = Number(a.state) || 0;
  const stateB = Number(b.state) || 0;
  const lapsesA = Number(a.lapses) || 0;
  const lapsesB = Number(b.lapses) || 0;
  const dueA = parseTimeMs(a.due);
  const dueB = parseTimeMs(b.due);

  if (masteredA !== masteredB) {
    if (masteredA && !masteredB) {
      const isLegacyUnkill =
        b.mastered === false &&
        stateB === stateA &&
        lapsesB === lapsesA &&
        Number.isFinite(Number(b.s)) &&
        Number(b.s) <= 5 &&
        dueB >= lastA &&
        (dueA === 0 || dueB < dueA);
      return isLegacyUnkill
        ? { apply: true, reason: "unkill", data: candidateJson, due: candidateDue }
        : { apply: false, reason: "stale", data: existingRow.data, due: existingRow.due ?? null };
    }
    const isStaleKillAfterUnkill =
      a.mastered === false &&
      Number.isFinite(Number(a.s)) &&
      Number(a.s) <= 5 &&
      dueA > lastA &&
      (dueB === 0 || dueA < dueB);
    return isStaleKillAfterUnkill
      ? { apply: false, reason: "stale", data: existingRow.data, due: existingRow.due ?? null }
      : { apply: true, reason: "kill", data: candidateJson, due: candidateDue };
  }

  if (lapsesB > lapsesA) return { apply: true, reason: "lapses_advanced", data: candidateJson, due: candidateDue };
  if (lapsesB < lapsesA) return { apply: false, reason: "stale", data: existingRow.data, due: existingRow.due ?? null };

  const wrongA = Number(a.wrong) || 0;
  const wrongB = Number(b.wrong) || 0;
  const unsureA = Number(a.unsure) || 0;
  const unsureB = Number(b.unsure) || 0;
  if ((wrongB > wrongA || unsureB > unsureA) && wrongB >= wrongA && unsureB >= unsureA) {
    return { apply: true, reason: "counters_advanced", data: candidateJson, due: candidateDue };
  }
  if (wrongB < wrongA || unsureB < unsureA) {
    return { apply: false, reason: "stale", data: existingRow.data, due: existingRow.due ?? null };
  }

  if (repsA === 0 && lastA === 0) {
    if (stateB > stateA) return { apply: true, reason: "state_advanced", data: candidateJson, due: candidateDue };
    if (stateB < stateA) return { apply: false, reason: "stale", data: existingRow.data, due: existingRow.due ?? null };
  }

  return { apply: false, reason: "stale", data: existingRow.data, due: existingRow.due ?? null };
}

function upsertVocabCardsMonotonic(db, cards, nowIso) {
  const selectCard = db.prepare("SELECT id, data, due, updated_at FROM vocab_cards WHERE id=?");
  const upsertCard = db.prepare(`
    INSERT INTO vocab_cards(id,data,due,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET data=excluded.data, due=excluded.due, updated_at=excluded.updated_at
  `);
  let submitted = 0;
  let applied = 0;
  let skipped = 0;
  const staleSet = new Set();
  for (const raw of cards) {
    if (!raw?.id) continue;
    submitted++;
    const id = String(raw.id);
    const existingRow = selectCard.get(id) ?? null;
    const decision = shouldApplyVocabCard(existingRow, { ...raw, id });
    if (decision.apply) {
      upsertCard.run(id, decision.data, decision.due, nowIso);
      applied++;
    } else {
      skipped++;
      if (decision.reason === "stale") staleSet.add(id);
    }
  }
  return { submitted, applied, skipped, staleIds: [...staleSet] };
}

function insertVocabEventsDedup(db, events, nowIso) {
  const selectSameAt = db.prepare(
    "SELECT entry_id, book, at, kind, mode, rating, correct, ms FROM vocab_log WHERE entry_id=? AND at=?"
  );
  const insertLog = db.prepare(
    "INSERT INTO vocab_log(entry_id,book,at,kind,mode,rating,correct,ms) VALUES(?,?,?,?,?,?,?,?)"
  );
  const seenKeysInBatch = new Set();
  const seenEventIdsInBatch = new Set();
  const existingKeysCache = new Map();
  let inserted = 0;
  let duplicate = 0;

  for (const raw of events) {
    if (!isPlainObject(raw)) continue;
    const eventId = typeof raw.eventId === "string" && raw.eventId ? raw.eventId : null;
    if (eventId && seenEventIdsInBatch.has(eventId)) {
      duplicate++;
      continue;
    }
    const row = normalizeVocabEventRow(raw, { fallbackAt: nowIso });
    const key = vocabLogKey(row);
    if (seenKeysInBatch.has(key)) {
      duplicate++;
      continue;
    }
    const bucketKey = `${row.entry_id}\0${row.at}`;
    let existingKeys = existingKeysCache.get(bucketKey);
    if (!existingKeys) {
      const existingRows = selectSameAt.all(row.entry_id, row.at);
      existingKeys = new Set(existingRows.map((r) => vocabLogKey(r)));
      existingKeysCache.set(bucketKey, existingKeys);
    }
    if (existingKeys.has(key)) {
      duplicate++;
      seenKeysInBatch.add(key);
      if (eventId) seenEventIdsInBatch.add(eventId);
      continue;
    }
    insertLog.run(row.entry_id, row.book, row.at, row.kind, row.mode, row.rating, row.correct, row.ms);
    existingKeys.add(key);
    seenKeysInBatch.add(key);
    if (eventId) seenEventIdsInBatch.add(eventId);
    inserted++;
  }
  return { submitted: events.length, inserted, duplicate };
}

function hasKvTable(db) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='kv'").get();
}

function readVocabCommitOps(db) {
  if (!hasKvTable(db)) return null;
  const row = db.prepare("SELECT v FROM kv WHERE k=?").get(VOCAB_COMMIT_OPS_KV_KEY);
  const parsed = row ? safeJsonParse(row.v, []) : [];
  return Array.isArray(parsed) ? parsed : [];
}

function writeVocabCommitOps(db, ops, nowIso) {
  const trimmed = ops.length > VOCAB_COMMIT_OPS_MAX ? ops.slice(ops.length - VOCAB_COMMIT_OPS_MAX) : ops;
  db.prepare("INSERT INTO kv(k,v,updated_at) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, updated_at=excluded.updated_at")
    .run(VOCAB_COMMIT_OPS_KV_KEY, JSON.stringify(trimmed), nowIso);
}

function vocabCommitPayloadHash(cards, events) {
  const normEvents = events.map((e) => {
    const r = normalizeVocabEventRow(e);
    return e.eventId ? { ...r, eventId: e.eventId } : r;
  });
  return sha256Hex(canonicalJson({ cards, events: normEvents }));
}

function checkWebLearningVocabOwner(B, guard, label, write, fail) {
  if (B.userId && B.userId !== "local-user") {
    const uid = String(B.userId);
    if (guard.accountId !== null && guard.accountId !== uid) {
      return fail(
        "ACCOUNT_MISMATCH",
        write ? `当前登录账号已变更，已拒绝写入${label}以保护原账号数据。` : `当前登录账号已变更，暂不读取${label}。`,
        { reason: "account_mismatch" }
      );
    }
    if (guard.owner === "guest" || (guard.owner?.startsWith("acct:") && !guard.owner.startsWith("acct:p-") && guard.owner !== `acct:${uid}`)) {
      return fail(
        "ACCOUNT_MISMATCH",
        write ? `当前登录账号已变更，已拒绝写入${label}以保护原账号数据。` : `当前登录账号已变更，暂不读取${label}。`,
        { reason: "owner_mismatch" }
      );
    }
  }
  return null;
}

function guardDesktopVocabRead(B, query, readFn, ok, fail, label = "生词记录") {
  const guard = parseKvGuard(query, { fromQuery: true });
  if (guard.invalid) return fail("400", "无效的账号校验参数");
  if (!B.sync) {
    const webErr = checkWebLearningVocabOwner(B, guard, label, false, fail);
    if (webErr) return webErr;
    return ok(readFn());
  }
  return (async () => {
    const sync = B.sync;
    const preErr = checkDesktopKvSyncState(sync, guard, { enforce: true });
    if (preErr) return fail("ACCOUNT_MISMATCH", `当前账号状态正在切换或已变更，暂不读取${label}`, { reason: preErr });
    const trusted = await resolveTrustedDesktopSession(sync);
    const postErr = checkDesktopKvSyncState(sync, guard, { enforce: true })
      || checkDesktopKvOwnership(sync, guard, trusted, { write: false });
    if (postErr) return fail("ACCOUNT_MISMATCH", `当前账号状态正在切换或已变更，暂不读取${label}`, { reason: postErr });

    const snapSeq = sync.accountSwitchSeq;
    const snapGen = sync.authGeneration;
    const snapBound = sync.persisted?.boundAccountId ?? null;
    const snapStashed = sync.persisted?.stashedAccountId ?? null;
    const snapPendingOffline = sync.persisted?.pendingOfflineAccountId ?? null;

    const payload = readFn();
    const afterErr = checkDesktopKvSyncState(sync, guard, { enforce: true });
    if (
      afterErr ||
      sync.accountSwitchSeq !== snapSeq ||
      sync.authGeneration !== snapGen ||
      (sync.persisted?.boundAccountId ?? null) !== snapBound ||
      (sync.persisted?.stashedAccountId ?? null) !== snapStashed ||
      (sync.persisted?.pendingOfflineAccountId ?? null) !== snapPendingOffline
    ) {
      return fail("ACCOUNT_MISMATCH", `当前账号状态正在切换或已变更，暂不读取${label}`, { reason: afterErr || "concurrent_account_change" });
    }
    return ok({
      ...payload,
      _kvMeta: {
        accountSwitchSeq: sync.accountSwitchSeq,
        authGeneration: sync.authGeneration,
        boundAccountId: sync.persisted?.boundAccountId ?? null,
        pendingOfflineAccountId: sync.persisted?.pendingOfflineAccountId ?? null,
        trustedAccountId: trusted.known && trusted.signedIn ? trusted.accountId : null
      }
    });
  })();
}

function guardDesktopVocabWrite(B, guardSource, writeFn, ok, fail, label = "生词记录", { fromQuery = false, immediate = false } = {}) {
  const guard = parseKvGuard(guardSource, { fromQuery });
  if (guard.invalid) return fail("400", "无效的账号校验参数");
  const runAtomic = (fn) => {
    if (typeof B.db?.transaction !== "function") return fn();
    const tx = B.db.transaction(fn);
    return immediate && typeof tx.immediate === "function" ? tx.immediate() : tx();
  };
  const unwrapWriteResult = (out) => {
    if (out && typeof out === "object" && out.__vocabFail === true) {
      return fail(out.code, out.msg, out.data ?? null);
    }
    return ok(out);
  };
  if (!B.sync) {
    const webErr = checkWebLearningVocabOwner(B, guard, label, true, fail);
    if (webErr) return webErr;
    const scope = B.userId && B.userId !== "local-user" ? `acct:${String(B.userId)}` : "guest";
    return unwrapWriteResult(runAtomic(() => writeFn({ scope })));
  }
  return (async () => {
    const sync = B.sync;
    const preErr = checkDesktopKvSyncState(sync, guard, { enforce: true });
    if (preErr) return fail("ACCOUNT_MISMATCH", `当前账号状态已变更，已拒绝写入${label}以保护原账号数据。`, { reason: preErr });

    const trusted = await resolveTrustedDesktopSession(sync);
    const postErr = checkDesktopKvSyncState(sync, guard, { enforce: true })
      || checkDesktopKvOwnership(sync, guard, trusted, { write: true });
    if (postErr) return fail("ACCOUNT_MISMATCH", `当前账号状态已变更，已拒绝写入${label}以保护原账号数据。`, { reason: postErr });

    const snapSeq = sync.accountSwitchSeq;
    const snapGen = sync.authGeneration;
    const snapBound = sync.persisted?.boundAccountId ?? null;
    const snapStashed = sync.persisted?.stashedAccountId ?? null;
    const snapPendingOffline = sync.persisted?.pendingOfflineAccountId ?? null;

    const commit = () => {
      const txErr = checkDesktopKvSyncState(sync, guard, { enforce: true });
      if (txErr) return { ok: false, reason: txErr };
      if (
        sync.accountSwitchSeq !== snapSeq ||
        sync.authGeneration !== snapGen ||
        (sync.persisted?.boundAccountId ?? null) !== snapBound ||
        (sync.persisted?.stashedAccountId ?? null) !== snapStashed ||
        (sync.persisted?.pendingOfflineAccountId ?? null) !== snapPendingOffline
      ) {
        return { ok: false, reason: "concurrent_account_change" };
      }
      const activeAccountId =
        (trusted.known && trusted.signedIn && trusted.accountId) ||
        snapBound ||
        snapPendingOffline ||
        null;
      const scope = activeAccountId ? `acct:${String(activeAccountId)}` : "guest";
      return { ok: true, data: writeFn({ scope }) };
    };

    const res = runAtomic(commit);
    if (!res.ok) {
      return fail("ACCOUNT_MISMATCH", `当前账号状态已变更，已拒绝写入${label}以保护原账号数据。`, { reason: res.reason });
    }
    return unwrapWriteResult(res.data);
  })();
}

export function vocabRoutes(B, on, ok, fail) {
  initVocabDb(B.db);
  studyRoutes(B, on, ok, fail);
  on("GET", "/local/vocab/books", () => ok({ books: B.vocabContent.books() }));
  on("GET", "/local/vocab/books/{id}/entries", (c) => B.vocabContent.entries(c.params.id, ok, fail));

  // ---- 学习记录（受账号归属与切号代次守卫保护；WebLearning 保持同步返回）
  on("GET", "/local/vocab/cards", (c) =>
    guardDesktopVocabRead(
      B,
      c.query,
      () => ({
        cards: B.db.prepare("SELECT data FROM vocab_cards").all().map((r) => JSON.parse(r.data)),
        _vocabCapabilities: { atomicCommit: VOCAB_COMMIT_VERSION }
      }),
      ok,
      fail,
      "生词卡片"
    )
  );
  on("POST", "/local/vocab/commit", (c) => {
    const parsed = parseVocabCommitRequest(c.body);
    if (!parsed.ok) {
      return fail("INVALID_VOCAB_COMMIT", parsed.msg);
    }
    const { opId, cards, events } = parsed;
    const payloadHash = opId ? vocabCommitPayloadHash(cards, events) : null;
    return guardDesktopVocabWrite(
      B,
      c.body,
      ({ scope }) => {
        const now = new Date().toISOString();
        let ops = null;
        let opKey = null;
        if (opId) {
          ops = readVocabCommitOps(B.db);
          opKey = sha256Hex(`${scope}\0${opId}`).slice(0, 32);
          if (ops) {
            const hit = ops.find((item) => item && item.k === opKey);
            if (hit) {
              if (hit.h !== payloadHash) {
                return {
                  __vocabFail: true,
                  code: "VOCAB_OP_CONFLICT",
                  msg: "该提交操作标识已被用于不同的学习批次。",
                  data: { opId }
                };
              }
              return {
                committed: true,
                atomic: true,
                commitVersion: VOCAB_COMMIT_VERSION,
                opId,
                replayed: true,
                cards: {
                  submitted: hit.s?.cs ?? cards.length,
                  applied: 0,
                  skipped: hit.s?.cs ?? cards.length,
                  staleIds: []
                },
                events: {
                  submitted: hit.s?.es ?? events.length,
                  inserted: 0,
                  duplicate: hit.s?.es ?? events.length
                }
              };
            }
          }
        }

        const cardStats = upsertVocabCardsMonotonic(B.db, cards, now);
        const eventStats = insertVocabEventsDedup(B.db, events, now);

        if (opId && ops && opKey) {
          ops.push({
            k: opKey,
            h: payloadHash,
            at: now,
            s: {
              cs: cardStats.submitted,
              ca: cardStats.applied,
              ck: cardStats.skipped,
              es: eventStats.submitted,
              ei: eventStats.inserted,
              ed: eventStats.duplicate
            }
          });
          writeVocabCommitOps(B.db, ops, now);
        }

        return {
          committed: true,
          atomic: true,
          commitVersion: VOCAB_COMMIT_VERSION,
          opId,
          replayed: false,
          cards: cardStats,
          events: eventStats
        };
      },
      ok,
      fail,
      "生词复习提交",
      { immediate: true }
    );
  });
  on("PUT", "/local/vocab/cards", (c) => {
    const list = Array.isArray(c.body?.cards) ? c.body.cards : [];
    return guardDesktopVocabWrite(
      B,
      c.body,
      () => {
        const now = new Date().toISOString();
        const stats = upsertVocabCardsMonotonic(B.db, list, now);
        return { saved: stats.applied, applied: stats.applied, skipped: stats.skipped, staleIds: stats.staleIds };
      },
      ok,
      fail,
      "生词卡片",
      { immediate: true }
    );
  });
  on("DELETE", "/local/vocab/cards/{id}", (c) => {
    const hasBodyGuard = c.body && typeof c.body === "object" && Object.keys(c.body).length > 0;
    return guardDesktopVocabWrite(
      B,
      hasBodyGuard ? c.body : c.query,
      () => {
        B.db.prepare("DELETE FROM article_word_marks WHERE word_id=?").run(c.params.id);
        const deleted = B.db.prepare("DELETE FROM vocab_cards WHERE id=? RETURNING data").get(c.params.id);
        if (deleted && JSON.parse(deleted.data).word) {
          const stars = B.kvGet("vocab:stars", {}) ?? {};
          if (Object.hasOwn(stars, c.params.id)) {
            delete stars[c.params.id];
            B.kvSet("vocab:stars", stars);
          }
        }
        return true;
      },
      ok,
      fail,
      "生词卡片",
      { fromQuery: !hasBodyGuard, immediate: true }
    );
  });
  on("POST", "/local/vocab/log", (c) => {
    const ev = Array.isArray(c.body?.events) ? c.body.events : [];
    return guardDesktopVocabWrite(
      B,
      c.body,
      () => {
        const now = new Date().toISOString();
        const stats = insertVocabEventsDedup(B.db, ev, now);
        return { saved: stats.inserted, inserted: stats.inserted, duplicate: stats.duplicate };
      },
      ok,
      fail,
      "生词复习日志",
      { immediate: true }
    );
  });
  on("GET", "/local/vocab/log", (c) =>
    guardDesktopVocabRead(
      B,
      c.query,
      () => {
        const since = String(c.query?.since || "1970-01-01");
        const rows = B.db.prepare("SELECT entry_id id, book, at, kind, mode, rating, correct, ms FROM vocab_log WHERE at >= ? ORDER BY seq").all(since);
        return { events: rows.map((r) => ({ ...r, correct: r.correct == null ? null : !!r.correct })) };
      },
      ok,
      fail,
      "生词复习日志"
    )
  );
  on("GET", "/local/vocab/kv/{key}", (c) =>
    guardDesktopVocabRead(
      B,
      c.query,
      () => ({ value: B.kvGet(`vocab:${c.params.key}`, null) }),
      ok,
      fail,
      "生词学习状态"
    )
  );
  on("PUT", "/local/vocab/kv/{key}", (c) =>
    guardDesktopVocabWrite(
      B,
      c.body,
      () => {
        B.kvSet(`vocab:${c.params.key}`, c.body?.value ?? null);
        return true;
      },
      ok,
      fail,
      "生词学习状态"
    )
  );

  // ---- 真题例句：在已装题包原文里按词形检索（第一次调用时建倒排索引）
  let corpus = null;
  const buildCorpus = () => {
    const idx = new Map();
    for (const unitId of B.content.unitIds ? B.content.unitIds() : []) {
      const exam = B.getExam(unitId);
      for (const part of exam?.parts || []) {
        let aj = part.articleJson; if (typeof aj === "string") { try { aj = JSON.parse(aj); } catch { aj = null; } }
        for (const seg of aj?.segments || []) for (const s of seg.sentences || []) {
          const text = String(s.text || ""); if (!text) continue;
          const ref = { unitId: String(unitId), partId: String(part.id), title: String(exam.title || part.title || "").trim(), channel: exam.channel, sentenceIndex: s.sentence_index, text };
          for (const w of new Set(text.toLowerCase().match(/[a-z][a-z'-]*/g) || [])) { if (!idx.has(w)) idx.set(w, []); const a = idx.get(w); if (a.length < 40) a.push(ref); }
        }
      }
    }
    return idx;
  };
  on("GET", "/local/vocab/corpus", (c) => {
    if (!corpus || corpus.stamp !== B.packs.enabled.length) { corpus = { idx: buildCorpus(), stamp: B.packs.enabled.length }; }
    const forms = String(c.query.forms || c.query.word || "").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
    const seen = new Set(); const out = [];
    for (const f of forms) for (const r of corpus.idx.get(f) || []) { const k = `${r.unitId}:${r.sentenceIndex}`; if (!seen.has(k)) { seen.add(k); out.push({ ...r, form: f }); } }
    out.sort((a, b) => (a.channel === b.channel ? a.text.length - b.text.length : a.channel === "reading" ? -1 : 1));
    return ok({ list: out.slice(0, Number(c.query.limit) || 6), total: out.length });
  });

  on("GET", "/local/speaking/sets", () => ok({ sets: B.vocabContent.speakingSets() }));
  // ---- 前端小块状态（键值，存 kv 表 ui:<key>）
  on("GET", "/local/kv/{key}", (c) => {
    const key = String(c.params.key || "");
    const guard = parseKvGuard(c.query, { fromQuery: true });
    if (guard.invalid) return fail("400", "无效的账号校验参数");
    if (!B.sync) {
      if (guard.accountId !== null && B.userId && B.userId !== "local-user" && guard.accountId !== String(B.userId)) {
        return fail("ACCOUNT_MISMATCH", "当前登录账号已变更，暂不读取本地记录。", { reason: "account_mismatch" });
      }
      return ok({ value: B.kvGet(`ui:${key}`, null) });
    }
    return (async () => {
      const sync = B.sync;
      const enforce = isProtectedKvKey(key) || guard.hasAny;
      const preErr = checkDesktopKvSyncState(sync, guard, { enforce });
      if (preErr) return fail("ACCOUNT_MISMATCH", "当前账号状态正在切换或已变更，暂不读取本地记录", { reason: preErr });
      const trusted = await resolveTrustedDesktopSession(sync);
      const postErr = checkDesktopKvSyncState(sync, guard, { enforce })
        || (enforce ? checkDesktopKvOwnership(sync, guard, trusted, { write: false }) : null);
      if (postErr) return fail("ACCOUNT_MISMATCH", "当前账号状态正在切换或已变更，暂不读取本地记录", { reason: postErr });
      return ok({
        value: B.kvGet(`ui:${key}`, null),
        _kvMeta: {
          accountSwitchSeq: sync.accountSwitchSeq,
          authGeneration: sync.authGeneration,
          boundAccountId: sync.persisted?.boundAccountId ?? null,
          pendingOfflineAccountId: sync.persisted?.pendingOfflineAccountId ?? null,
          trustedAccountId: trusted.known && trusted.signedIn ? trusted.accountId : null
        }
      });
    })();
  });
  on("GET", "/local/speaking/records", (c) =>
    guardDesktopProtectedRead(
      B,
      c.query,
      () => {
        const { practiced, visibleHistory } = speakingState(B);
        return { practiced, history: c.query.markersOnly === "1" ? [] : visibleHistory };
      },
      ok,
      fail,
      "口语记录"
    )
  );
  on("PUT", "/local/speaking/answers/{id}", (c) => {
    const guard = parseKvGuard(c.body);
    if (guard.invalid) return fail("400", "无效的账号校验参数");
    if (!B.sync) {
      if (guard.accountId !== null && B.userId && B.userId !== "local-user" && guard.accountId !== String(B.userId)) {
        return fail("ACCOUNT_MISMATCH", "当前登录账号已变更，已拒绝写入以保护原账号数据。", { reason: "account_mismatch" });
      }
      if (c.body?.audio != null && !hasSpeakingAudioTable(B.db)) {
        return fail("400", "网页版不保存原始口语录音，仅保存文字和评分");
      }
      const saved = saveSpeakingAnswer(B, { ...c.body, id: c.params.id });
      return saved ? ok(saved) : fail("400", "需要有效的口语答案");
    }
    return (async () => {
      const sync = B.sync;
      const preErr = checkDesktopKvSyncState(sync, guard, { enforce: true });
      if (preErr) return fail("ACCOUNT_MISMATCH", "当前账号状态已变更，已拒绝写入以保护原账号数据。", { reason: preErr });

      const trusted = await resolveTrustedDesktopSession(sync);
      const postErr = checkDesktopKvSyncState(sync, guard, { enforce: true })
        || checkDesktopKvOwnership(sync, guard, trusted, { write: true });
      if (postErr) return fail("ACCOUNT_MISMATCH", "当前账号状态已变更，已拒绝写入以保护原账号数据。", { reason: postErr });

      const snapSeq = sync.accountSwitchSeq;
      const snapGen = sync.authGeneration;
      const snapBound = sync.persisted?.boundAccountId ?? null;
      const snapStashed = sync.persisted?.stashedAccountId ?? null;
      const snapPendingOffline = sync.persisted?.pendingOfflineAccountId ?? null;

      const commit = () => {
        const txErr = checkDesktopKvSyncState(sync, guard, { enforce: true });
        if (txErr) return { ok: false, mismatch: true, reason: txErr };
        if (
          sync.accountSwitchSeq !== snapSeq ||
          sync.authGeneration !== snapGen ||
          (sync.persisted?.boundAccountId ?? null) !== snapBound ||
          (sync.persisted?.stashedAccountId ?? null) !== snapStashed ||
          (sync.persisted?.pendingOfflineAccountId ?? null) !== snapPendingOffline
        ) {
          return { ok: false, mismatch: true, reason: "concurrent_account_change" };
        }
        const saved = saveSpeakingAnswer(B, { ...c.body, id: c.params.id });
        if (!saved) return { ok: false, mismatch: false };
        return { ok: true, saved };
      };

      const res = typeof B.db?.transaction === "function" ? B.db.transaction(commit)() : commit();
      if (!res.ok) {
        if (res.mismatch) {
          return fail("ACCOUNT_MISMATCH", "当前账号状态已变更，已拒绝写入以保护原账号数据。", { reason: res.reason });
        }
        return fail("400", "需要有效的口语答案");
      }
      return ok(res.saved);
    })();
  });
  on("PUT", "/local/kv/{key}", (c) => {
    const key = String(c.params.key || "");
    const guard = parseKvGuard(c.body);
    if (guard.invalid) return fail("400", "无效的账号校验参数");
    if (key === "writing-history" && !Array.isArray(c.body?.value)) {
      return fail("400", "历史记录必须是数组");
    }
    if (key === "speaking-history" && !Array.isArray(c.body?.value)) {
      return fail("400", "口语历史必须是数组");
    }
    if (key === "speaking-practiced" && (!c.body?.value || typeof c.body.value !== "object" || Array.isArray(c.body.value))) {
      return fail("400", "口语练习标记必须是对象");
    }
    if (!B.sync) {
      if (guard.accountId !== null && B.userId && B.userId !== "local-user" && guard.accountId !== String(B.userId)) {
        return fail("ACCOUNT_MISMATCH", "当前登录账号已变更，已拒绝写入以保护原账号数据。", { reason: "account_mismatch" });
      }
      if (!writeLocalKvAtomic(B, key, c.body?.value ?? null)) {
        return fail("400", "历史记录必须是数组");
      }
      return ok(true);
    }
    return (async () => {
      const sync = B.sync;
      const enforce = isProtectedKvKey(key) || guard.hasAny;
      const preErr = checkDesktopKvSyncState(sync, guard, { enforce });
      if (preErr) return fail("ACCOUNT_MISMATCH", "当前账号状态已变更，已拒绝写入以保护原账号数据。", { reason: preErr });

      const trusted = await resolveTrustedDesktopSession(sync);
      const postErr = checkDesktopKvSyncState(sync, guard, { enforce })
        || (enforce ? checkDesktopKvOwnership(sync, guard, trusted, { write: true }) : null);
      if (postErr) return fail("ACCOUNT_MISMATCH", "当前账号状态已变更，已拒绝写入以保护原账号数据。", { reason: postErr });

      const snapSeq = sync.accountSwitchSeq;
      const snapGen = sync.authGeneration;
      const snapBound = sync.persisted?.boundAccountId ?? null;
      const snapStashed = sync.persisted?.stashedAccountId ?? null;
      const snapPendingOffline = sync.persisted?.pendingOfflineAccountId ?? null;

      const commit = () => {
        const txErr = checkDesktopKvSyncState(sync, guard, { enforce });
        if (txErr) return { ok: false, reason: txErr };
        if (
          sync.accountSwitchSeq !== snapSeq ||
          sync.authGeneration !== snapGen ||
          (sync.persisted?.boundAccountId ?? null) !== snapBound ||
          (sync.persisted?.stashedAccountId ?? null) !== snapStashed ||
          (sync.persisted?.pendingOfflineAccountId ?? null) !== snapPendingOffline
        ) {
          return { ok: false, reason: "concurrent_account_change" };
        }
        if (key === "writing-history") {
          const merged = mergeWritingHistoryKv(B.kvGet("ui:writing-history", []), c.body?.value);
          if (!merged) return { ok: false, invalidValue: true };
          B.kvSet("ui:writing-history", merged);
        } else {
          writeSpeakingKv(B, `ui:${key}`, c.body?.value ?? null);
        }
        return { ok: true };
      };

      const res = typeof B.db?.transaction === "function" ? B.db.transaction(commit)() : commit();
      if (!res.ok) {
        if (res.invalidValue) return fail("400", "历史记录必须是数组");
        return fail("ACCOUNT_MISMATCH", "当前账号状态已变更，已拒绝写入以保护原账号数据。", { reason: res.reason });
      }
      return ok(true);
    })();
  });
}
