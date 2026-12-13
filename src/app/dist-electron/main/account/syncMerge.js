// 桌面端与网页端共用的双向学习数据合并引擎（零第三方依赖，兼容 better-sqlite3 与 node:sqlite）。
// 原则：
// 1. 绝不用空数据覆盖已有数据；
// 2. 所有表按稳定 ID 或自然键幂等合并，重复同步零重复；
// 3. 单词卡 / 句子卡按更高 reps 或更新的复习时间合并，绝不倒退已背过的词；
// 4. 绝不同步登录凭据、访问码、AI 配置、原始口语录音或设备本地外观偏好。
import { createHash } from "node:crypto";

export const SYNC_PROTOCOL_VERSION = 1;
export const SYNC_TABLES = Object.freeze([
  "attempts",
  "tags",
  "tag_questions",
  "question_notes",
  "kv",
  "vocab_cards",
  "vocab_log",
  "sentence_cards",
  "article_word_marks",
  "article_annotations",
  "ai_conversations",
  "ai_messages"
]);
export const DRAFT_KINDS = Object.freeze(["exam-draft", "writing-draft"]);

const PRIVATE_KV_RE = /(?:access.?code|api.?key|token|credential|password|secret|bank.?config|^sync:)/i;
const DEVICE_ONLY_KV = new Set(["coach:reminder-sent"]);
const FORBIDDEN_FIELDS = new Set(["__proto__", "prototype", "constructor"]);
const AUDIO_FIELDS = ["audio", "recording", "audioBase64", "blob", "bytes"];
const MAX_TABLE_ROWS = 100_000;
const MAX_DRAFTS = 2000;

export function isPrivateKvKey(key) {
  return typeof key !== "string" || !key || PRIVATE_KV_RE.test(key) || DEVICE_ONLY_KV.has(key);
}

function syncError(code, message) {
  return Object.assign(new Error(message), { code });
}

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const ident = (s) => '"' + String(s).replaceAll('"', '""') + '"';

function safeJson(text, fallback = null) {
  if (typeof text !== "string") return fallback;
  try { return JSON.parse(text); } catch { return fallback; }
}

function normVal(v) {
  if (typeof v === "bigint") return Number(v);
  return v === undefined ? null : v;
}

function plainRow(row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) out[k] = normVal(v);
  return out;
}

function parseTimeMs(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v) {
    const n = Date.parse(v);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

function isoOrNow(v) {
  return typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : new Date().toISOString();
}

function hasTable(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

export function runTx(db, fn) {
  if (typeof db.transaction === "function") {
    const tx = db.transaction(fn);
    return typeof tx.immediate === "function" ? tx.immediate() : tx();
  }
  if (db.inTransaction || db.isTransaction) {
    db.exec("SAVEPOINT cloud_sync_sp");
    try {
      const res = fn();
      db.exec("RELEASE cloud_sync_sp");
      return res;
    } catch (err) {
      db.exec("ROLLBACK TO cloud_sync_sp; RELEASE cloud_sync_sp");
      throw err;
    }
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    const res = fn();
    db.exec("COMMIT");
    return res;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function stripWebReviewFromResult(raw) {
  if (typeof raw !== "string" || !raw) return raw;
  const parsed = safeJson(raw);
  if (!isObj(parsed) || !("webReview" in parsed)) return raw;
  const { webReview: _drop, ...rest } = parsed;
  return JSON.stringify(rest);
}

function stripSpeakingAudioDeep(value, { stripAudioRef = false } = {}, depth = 0) {
  if (depth > 8 || !value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => stripSpeakingAudioDeep(v, { stripAudioRef }, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (FORBIDDEN_FIELDS.has(k)) continue;
    if (AUDIO_FIELDS.includes(k)) continue;
    if (stripAudioRef && k === "audioRef") continue;
    if (v === undefined) continue;
    out[k] = stripSpeakingAudioDeep(v, { stripAudioRef }, depth + 1);
  }
  return out;
}

function sanitizeSpeakingItem(item, { stripAudioRef = false } = {}) {
  if (!isObj(item)) return null;
  return stripSpeakingAudioDeep(item, { stripAudioRef }, 0);
}

function canonicalSpeakingJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonicalSpeakingJson(v))).join(",")}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalSpeakingJson(value[k])}`).join(",")}}`;
}

function sanitizeSpeakingHistory(arr, opts) {
  if (!Array.isArray(arr)) return [];
  return arr.map((item) => sanitizeSpeakingItem(item, opts)).filter(Boolean);
}

export function vocabLogKey(row) {
  return JSON.stringify([
    row.entry_id ?? "",
    row.book ?? null,
    row.at ?? "",
    row.kind ?? null,
    row.mode ?? null,
    row.rating == null ? null : Number(row.rating),
    row.correct == null ? null : Number(row.correct),
    row.ms == null ? null : Number(row.ms)
  ]);
}

function speakingItemId(item) {
  if (typeof item?.id === "string" && item.id) return `id:${item.id}`;
  const isPasted = item?.part === 0 || (typeof item?.source === "string" && item.source !== "app-ai");
  if (isPasted) {
    return `paste:${createHash("sha256").update(canonicalSpeakingJson([
      item?.at ?? "", item?.part ?? 0, item?.question ?? "", item?.transcript ?? "",
      item?.source ?? "", item?.band ?? null, item?.feedback ?? "", item?.scope ?? null
    ])).digest("hex")}`;
  }
  return `leg:${createHash("sha256").update(JSON.stringify([item?.at ?? "", item?.part ?? null, item?.question ?? "", item?.transcript ?? ""])).digest("hex")}`;
}

function writingItemId(item) {
  if (typeof item?.attemptId === "string" && item.attemptId) return `att:${item.attemptId}`;
  return `leg:${JSON.stringify([item?.unitId ?? "", item?.at ?? "", item?.task ?? ""])}`;
}

function chatMsgId(msg) {
  if (typeof msg?.id === "string" && msg.id) return `id:${msg.id}`;
  return `leg:${JSON.stringify([msg?.at ?? "", msg?.role ?? "", msg?.text ?? ""])}`;
}

export function isValidDraftId(id) {
  return typeof id === "string" && !!id && id.length <= 256 && !/[\x00-\x1f/\\]/.test(id) && !FORBIDDEN_FIELDS.has(id);
}

export function draftTimestamp(item) {
  const savedAt = item?.data && isObj(item.data) ? Number(item.data.savedAt) : NaN;
  const updatedMs = parseTimeMs(item?.updatedAt ?? item?.updated_at);
  if (Number.isFinite(savedAt) && savedAt > 0) return Math.max(savedAt, updatedMs);
  return updatedMs;
}

export function hasLearningData(db, drafts = null) {
  for (const table of SYNC_TABLES) {
    if (!hasTable(db, table)) continue;
    if (table === "kv") {
      const rows = db.prepare("SELECT k FROM kv").all();
      if (rows.some((r) => !isPrivateKvKey(r.k))) return true;
      continue;
    }
    const row = db.prepare(`SELECT 1 AS x FROM ${ident(table)} LIMIT 1`).get();
    if (row) return true;
  }
  if (Array.isArray(drafts) && drafts.some((d) => d && d.data !== null)) return true;
  if (!drafts && hasTable(db, "web_records")) {
    const row = db.prepare("SELECT 1 AS x FROM web_records WHERE kind IN ('exam-draft','writing-draft') LIMIT 1").get();
    if (row) return true;
  }
  return false;
}

export function readSyncSnapshot(db, { drafts = null, stripWebReview = true, stripAudioRef = true } = {}) {
  const tables = {};
  for (const table of SYNC_TABLES) {
    if (!hasTable(db, table)) continue;
    let rows;
    if (table === "vocab_log") {
      rows = db.prepare("SELECT entry_id, book, at, kind, mode, rating, correct, ms FROM vocab_log ORDER BY at, seq").all().map(plainRow);
    } else {
      rows = db.prepare(`SELECT * FROM ${ident(table)}`).all().map(plainRow);
    }
    if (table === "kv") {
      rows = rows
        .filter((r) => !isPrivateKvKey(r.k))
        .map((r) => {
          if (r.k === "ui:speaking-history") {
            const parsed = safeJson(r.v, []);
            return { ...r, v: JSON.stringify(sanitizeSpeakingHistory(parsed, { stripAudioRef })) };
          }
          return r;
        });
    } else if (table === "attempts" && stripWebReview) {
      rows = rows.map((r) => ({ ...r, result: stripWebReviewFromResult(r.result) }));
    }
    if (rows.length) tables[table] = rows;
  }

  let outDrafts = [];
  if (Array.isArray(drafts)) {
    outDrafts = drafts
      .filter((d) => isObj(d) && DRAFT_KINDS.includes(d.kind) && isValidDraftId(d.id))
      .map((d) => ({
        kind: d.kind,
        id: d.id,
        updatedAt: isoOrNow(d.updatedAt ?? d.updated_at),
        data: d.data === undefined ? null : d.data
      }));
  } else if (hasTable(db, "web_records")) {
    outDrafts = db
      .prepare("SELECT kind, id, updated_at, data FROM web_records WHERE kind IN ('exam-draft','writing-draft') ORDER BY kind, id")
      .all()
      .map((r) => ({
        kind: r.kind,
        id: r.id,
        updatedAt: isoOrNow(r.updated_at),
        data: r.data === null ? null : safeJson(r.data, null)
      }));
  }

  return { protocolVersion: SYNC_PROTOCOL_VERSION, tables, drafts: outDrafts };
}

export function validateSyncSnapshot(snapshot) {
  if (!isObj(snapshot)) throw syncError("INVALID_SYNC_PAYLOAD", "同步数据格式无效。");
  if (snapshot.protocolVersion != null && snapshot.protocolVersion !== SYNC_PROTOCOL_VERSION) {
    throw syncError("SYNC_VERSION_UNSUPPORTED", "同步协议版本不受支持。");
  }
  const tables = snapshot.tables ?? {};
  if (!isObj(tables)) throw syncError("INVALID_SYNC_PAYLOAD", "同步表数据无效。");
  let totalRows = 0;
  for (const [name, rows] of Object.entries(tables)) {
    if (FORBIDDEN_FIELDS.has(name) || !SYNC_TABLES.includes(name)) {
      throw syncError("INVALID_SYNC_PAYLOAD", `包含不支持的同步数据分类：${name}`);
    }
    if (!Array.isArray(rows)) throw syncError("INVALID_SYNC_PAYLOAD", "同步记录必须是数组。");
    totalRows += rows.length;
    if (totalRows > MAX_TABLE_ROWS) throw syncError("SYNC_PAYLOAD_TOO_LARGE", "同步记录数超过上限。");
    for (const row of rows) {
      if (!isObj(row)) throw syncError("INVALID_SYNC_PAYLOAD", "同步行格式无效。");
      if (name === "kv") {
        if (typeof row.k !== "string" || isPrivateKvKey(row.k)) {
          throw syncError("INVALID_SYNC_PAYLOAD", "同步数据包含不允许的键值。");
        }
        if (row.k === "ui:speaking-history" && typeof row.v === "string") {
          if (/"(audio|recording|audioBase64|blob|bytes)"\s*:/i.test(row.v)) {
            throw syncError("INVALID_SYNC_PAYLOAD", "口语同步只接受文字与评分。");
          }
        }
      }
    }
  }
  const drafts = snapshot.drafts ?? [];
  if (!Array.isArray(drafts) || drafts.length > MAX_DRAFTS) {
    throw syncError("INVALID_SYNC_PAYLOAD", "草稿列表无效。");
  }
  for (const d of drafts) {
    if (!isObj(d) || !DRAFT_KINDS.includes(d.kind) || !isValidDraftId(d.id)) {
      throw syncError("INVALID_SYNC_PAYLOAD", "草稿标识无效。");
    }
  }
  return { protocolVersion: SYNC_PROTOCOL_VERSION, tables, drafts };
}

// ------------------------------------------------------------ 逐类智能合并

function mergeVocabCardData(existingRow, incomingRow) {
  const a = safeJson(existingRow.data, {}) || {};
  const b = safeJson(incomingRow.data, {}) || {};
  const repsA = Number(a.reps) || 0;
  const repsB = Number(b.reps) || 0;
  const lapsesA = Number(a.lapses) || 0;
  const lapsesB = Number(b.lapses) || 0;
  const lastA = parseTimeMs(a.last);
  const lastB = parseTimeMs(b.last);
  const updA = parseTimeMs(existingRow.updated_at);
  const updB = parseTimeMs(incomingRow.updated_at);
  const masteredA = !!a.mastered;
  const masteredB = !!b.mastered;

  let winner = "existing";
  if (repsB > repsA) winner = "incoming";
  else if (repsB < repsA) winner = "existing";
  else if (masteredB && !masteredA && repsA === 0) winner = "incoming";
  else if (masteredA && !masteredB && repsB === 0) winner = "existing";
  else if (lastB > lastA) winner = "incoming";
  else if (lastB < lastA) winner = "existing";
  else if (lapsesB > lapsesA) winner = "incoming";
  else if (lapsesB < lapsesA) winner = "existing";
  else if (updB > updA) winner = "incoming";

  const base = winner === "incoming" ? { ...b } : { ...a };
  const other = winner === "incoming" ? a : b;
  if (!base.word && other.word) base.word = other.word;
  else if (isObj(base.word) && isObj(other.word) && !base.word.translation && other.word.translation) {
    base.word = { ...base.word, translation: other.word.translation };
  }
  const mergedData = JSON.stringify(base);
  const mergedDue = base.due ?? (winner === "incoming" ? incomingRow.due : existingRow.due) ?? null;
  const mergedUpd = updB >= updA ? (incomingRow.updated_at ?? existingRow.updated_at) : (existingRow.updated_at ?? incomingRow.updated_at);

  const changed = mergedData !== existingRow.data || mergedDue !== existingRow.due || mergedUpd !== existingRow.updated_at;
  const serverHadRicher = winner === "existing" && (
    repsA > repsB || lastA > lastB || (masteredA && !masteredB) || mergedData !== incomingRow.data
  );
  return { row: { id: existingRow.id, data: mergedData, due: mergedDue, updated_at: mergedUpd }, changed, serverHadRicher };
}

function mergeSentenceCardData(existingRow, incomingRow) {
  const a = safeJson(existingRow.data, {}) || {};
  const b = safeJson(incomingRow.data, {}) || {};
  const ra = a.review || {};
  const rb = b.review || {};
  const repsA = Number(ra.reps) || 0;
  const repsB = Number(rb.reps) || 0;
  const lastA = parseTimeMs(ra.last);
  const lastB = parseTimeMs(rb.last);
  const dueA = parseTimeMs(existingRow.due || ra.due);
  const dueB = parseTimeMs(incomingRow.due || rb.due);

  let incomingWins = false;
  if (repsB > repsA) incomingWins = true;
  else if (repsB === repsA && lastB > lastA) incomingWins = true;
  else if (repsB === repsA && lastB === lastA && dueB > dueA) incomingWins = true;

  const base = incomingWins ? { ...b } : { ...a };
  const other = incomingWins ? a : b;
  if (!base.note && other.note) base.note = other.note;
  if (!base.translation && other.translation) base.translation = other.translation;
  // 保持本地主键 id，避免外键/引用抖动
  base.id = existingRow.id;
  const mergedData = JSON.stringify(base);
  const cmpIncoming = JSON.stringify({ ...b, id: existingRow.id });
  const mergedDue = base.review?.due ?? (incomingWins ? incomingRow.due : existingRow.due);
  const changed = mergedData !== existingRow.data || mergedDue !== existingRow.due;
  const serverHadRicher = !incomingWins && mergedData !== cmpIncoming;
  return { data: mergedData, due: mergedDue, changed, serverHadRicher };
}

function mergeSpeakingHistoryValues(existingArr, incomingArr, { preserveLocalAudioRef = true } = {}) {
  const byId = new Map();
  for (const raw of Array.isArray(existingArr) ? existingArr : []) {
    const item = sanitizeSpeakingItem(raw, { stripAudioRef: !preserveLocalAudioRef });
    if (!item) continue;
    byId.set(speakingItemId(item), item);
  }
  let changed = false;
  let existingRicher = false;
  const incomingKeys = new Set();
  for (const raw of Array.isArray(incomingArr) ? incomingArr : []) {
    const inc = sanitizeSpeakingItem(raw, { stripAudioRef: true });
    if (!inc) continue;
    const key = speakingItemId(inc);
    incomingKeys.add(key);
    const cur = byId.get(key);
    if (!cur) {
      byId.set(key, inc);
      changed = true;
      continue;
    }
    const merged = { ...cur };
    if ((!merged.transcript || !String(merged.transcript).trim()) && inc.transcript && String(inc.transcript).trim()) {
      merged.transcript = inc.transcript;
    }
    if (merged.grade == null && inc.grade != null) merged.grade = inc.grade;
    if (merged.band == null && inc.band != null) merged.band = inc.band;
    if (merged.source == null && inc.source != null) merged.source = inc.source;
    if (merged.feedback == null && inc.feedback != null) merged.feedback = inc.feedback;
    if (merged.scope == null && inc.scope != null) merged.scope = inc.scope;
    if (!merged.questionId && inc.questionId) merged.questionId = inc.questionId;
    if (!merged.topicId && inc.topicId) merged.topicId = inc.topicId;
    if (!merged.setId && inc.setId) merged.setId = inc.setId;
    if (JSON.stringify(merged) !== JSON.stringify(cur)) {
      byId.set(key, merged);
      changed = true;
    }
    const cmpCur = sanitizeSpeakingItem(merged, { stripAudioRef: true });
    if (JSON.stringify(cmpCur) !== JSON.stringify(inc)) existingRicher = true;
  }
  if (!existingRicher) {
    for (const k of byId.keys()) {
      if (!incomingKeys.has(k)) { existingRicher = true; break; }
    }
  }
  const out = [...byId.values()].sort((a, b) => parseTimeMs(b.at) - parseTimeMs(a.at));
  if (!changed && Array.isArray(existingArr) && out.length !== existingArr.length) changed = true;
  return { value: out, changed, existingRicher };
}

function mergePracticedMap(existingObj, incomingObj) {
  const out = isObj(existingObj) ? { ...existingObj } : {};
  let changed = false;
  let existingRicher = false;
  const incomingKeys = new Set();
  for (const [k, v] of Object.entries(isObj(incomingObj) ? incomingObj : {})) {
    if (FORBIDDEN_FIELDS.has(k) || !isObj(v)) continue;
    incomingKeys.add(k);
    const cur = out[k];
    if (!cur) {
      out[k] = v;
      changed = true;
      continue;
    }
    const tCur = parseTimeMs(cur.at);
    const tInc = parseTimeMs(v.at);
    if (tInc > tCur || (tInc === tCur && cur.band == null && v.band != null)) {
      out[k] = { ...cur, ...v };
      changed = true;
    } else if (JSON.stringify(cur) !== JSON.stringify(v)) {
      existingRicher = true;
    }
  }
  if (!existingRicher) {
    for (const k of Object.keys(out)) {
      if (!incomingKeys.has(k)) { existingRicher = true; break; }
    }
  }
  return { value: out, changed, existingRicher };
}

function mergeWritingHistoryValues(existingArr, incomingArr) {
  const byId = new Map();
  for (const item of Array.isArray(existingArr) ? existingArr : []) {
    if (!isObj(item)) continue;
    byId.set(writingItemId(item), { ...item });
  }
  let changed = false;
  let existingRicher = false;
  const incomingKeys = new Set();
  for (const item of Array.isArray(incomingArr) ? incomingArr : []) {
    if (!isObj(item)) continue;
    const key = writingItemId(item);
    incomingKeys.add(key);
    const cur = byId.get(key);
    if (!cur) {
      byId.set(key, { ...item });
      changed = true;
      continue;
    }
    const merged = { ...cur };
    if (merged.grade == null && item.grade != null) merged.grade = item.grade;
    if (merged.band == null && item.band != null) merged.band = item.band;
    if (JSON.stringify(merged) !== JSON.stringify(cur)) {
      byId.set(key, merged);
      changed = true;
    }
    if (JSON.stringify(merged) !== JSON.stringify(item)) existingRicher = true;
  }
  if (!existingRicher) {
    for (const k of byId.keys()) {
      if (!incomingKeys.has(k)) { existingRicher = true; break; }
    }
  }
  const out = [...byId.values()].sort((a, b) => parseTimeMs(b.at) - parseTimeMs(a.at));
  return { value: out, changed, existingRicher };
}

function mergeCoachChat(existingArr, incomingArr) {
  const byId = new Map();
  for (const msg of Array.isArray(existingArr) ? existingArr : []) {
    if (!isObj(msg)) continue;
    byId.set(chatMsgId(msg), structuredClone(msg));
  }
  let changed = false;
  let existingRicher = false;
  for (const msg of Array.isArray(incomingArr) ? incomingArr : []) {
    if (!isObj(msg)) continue;
    const key = chatMsgId(msg);
    const cur = byId.get(key);
    if (!cur) {
      byId.set(key, structuredClone(msg));
      changed = true;
      continue;
    }
    if (msg.proposal?.applied && cur.proposal && !cur.proposal.applied) {
      cur.proposal.applied = true;
      changed = true;
    } else if (cur.proposal?.applied && msg.proposal && !msg.proposal.applied) {
      existingRicher = true;
    }
  }
  const out = [...byId.values()]
    .sort((a, b) => parseTimeMs(a.at) - parseTimeMs(b.at))
    .slice(-200);
  if (Array.isArray(existingArr) && out.length > (Array.isArray(incomingArr) ? incomingArr.length : 0)) {
    existingRicher = true;
  }
  return { value: out, changed, existingRicher };
}

function mergeCoachPlan(existingPlan, incomingPlan, existingUpdatedAt, incomingUpdatedAt) {
  if (!existingPlan && !incomingPlan) return { value: null, changed: false, existingRicher: false };
  if (!existingPlan) return { value: incomingPlan, changed: true, existingRicher: false };
  if (!incomingPlan) return { value: existingPlan, changed: false, existingRicher: true };

  const tA = Math.max(parseTimeMs(existingPlan.updatedAt), parseTimeMs(existingPlan.createdAt), parseTimeMs(existingUpdatedAt));
  const tB = Math.max(parseTimeMs(incomingPlan.updatedAt), parseTimeMs(incomingPlan.createdAt), parseTimeMs(incomingUpdatedAt));
  const sameLineage =
    (existingPlan.createdAt && existingPlan.createdAt === incomingPlan.createdAt) ||
    (existingPlan.startDate && existingPlan.startDate === incomingPlan.startDate && existingPlan.endDate === incomingPlan.endDate);

  const primary = structuredClone(tB > tA ? incomingPlan : existingPlan);
  const secondary = tB > tA ? existingPlan : incomingPlan;

  // 同一份计划在双端各自勾选了不同任务：并集保留已完成状态
  if (sameLineage && Array.isArray(primary.days) && Array.isArray(secondary.days)) {
    const secByDate = new Map(secondary.days.map((d) => [d?.date, d]));
    for (const day of primary.days) {
      const secDay = secByDate.get(day?.date);
      if (!secDay || !Array.isArray(day.tasks) || !Array.isArray(secDay.tasks)) continue;
      const secTasks = new Map(secDay.tasks.map((t) => [t?.id, t]));
      for (const task of day.tasks) {
        const st = secTasks.get(task?.id);
        if (!st) continue;
        if (task.status !== "done" && st.status === "done") {
          task.status = "done";
          if (st.completedAt && !task.completedAt) task.completedAt = st.completedAt;
          if (st.doneRef && !task.doneRef) task.doneRef = st.doneRef;
        }
        if (!task.manualStatus && st.manualStatus) task.manualStatus = st.manualStatus;
      }
    }
  }
  const changed = JSON.stringify(primary) !== JSON.stringify(existingPlan);
  const existingRicher = JSON.stringify(primary) !== JSON.stringify(incomingPlan);
  return { value: primary, changed, existingRicher };
}

function mergeReviewDictionary(existingObj, incomingObj) {
  const cur = isObj(existingObj) ? existingObj : { annotations: [], favorites: [] };
  const inc = isObj(incomingObj) ? incomingObj : { annotations: [], favorites: [] };
  const annById = new Map();
  for (const a of Array.isArray(cur.annotations) ? cur.annotations : []) {
    if (isObj(a) && a.id) annById.set(String(a.id), a);
  }
  let changed = false;
  for (const a of Array.isArray(inc.annotations) ? inc.annotations : []) {
    if (!isObj(a) || !a.id) continue;
    const id = String(a.id);
    const prev = annById.get(id);
    if (!prev || parseTimeMs(a.updatedAt || a.createdAt) > parseTimeMs(prev.updatedAt || prev.createdAt)) {
      annById.set(id, a);
      changed = true;
    }
  }
  const favKey = (x) => String(x?.headword ?? x?.word ?? x?.query ?? "");
  const favByKey = new Map();
  for (const f of Array.isArray(cur.favorites) ? cur.favorites : []) {
    const k = favKey(f);
    if (k) favByKey.set(k, f);
  }
  for (const f of Array.isArray(inc.favorites) ? inc.favorites : []) {
    const k = favKey(f);
    if (!k) continue;
    const prev = favByKey.get(k);
    if (!prev || parseTimeMs(f.createdAt) > parseTimeMs(prev.createdAt)) {
      favByKey.set(k, f);
      changed = true;
    }
  }
  const out = { annotations: [...annById.values()], favorites: [...favByKey.values()] };
  const existingRicher = JSON.stringify(out) !== JSON.stringify(inc);
  return { value: out, changed, existingRicher };
}

function mergeStringSet(existingArr, incomingArr) {
  const set = new Set([...(Array.isArray(existingArr) ? existingArr : []), ...(Array.isArray(incomingArr) ? incomingArr : [])].filter((x) => typeof x === "string" && x));
  const out = [...set].sort();
  const changed = JSON.stringify(out) !== JSON.stringify(Array.isArray(existingArr) ? existingArr : []);
  const existingRicher = JSON.stringify(out) !== JSON.stringify(Array.isArray(incomingArr) ? incomingArr : []);
  return { value: out, changed, existingRicher };
}

function mergeShallowMap(existingObj, incomingObj) {
  const out = isObj(existingObj) ? { ...existingObj } : {};
  let changed = false;
  for (const [k, v] of Object.entries(isObj(incomingObj) ? incomingObj : {})) {
    if (FORBIDDEN_FIELDS.has(k)) continue;
    if (!(k in out)) {
      out[k] = v;
      changed = true;
    } else if (isObj(out[k]) && isObj(v)) {
      const tCur = parseTimeMs(out[k].at || out[k].updatedAt);
      const tInc = parseTimeMs(v.at || v.updatedAt);
      if (tInc > tCur) {
        out[k] = { ...out[k], ...v };
        changed = true;
      } else {
        const merged = { ...v, ...out[k] };
        if (JSON.stringify(merged) !== JSON.stringify(out[k])) {
          out[k] = merged;
          changed = true;
        }
      }
    }
  }
  const existingRicher = JSON.stringify(out) !== JSON.stringify(isObj(incomingObj) ? incomingObj : {});
  return { value: out, changed, existingRicher };
}

function mergeWrongHistoryMap(existingObj, incomingObj) {
  const out = isObj(existingObj) ? structuredClone(existingObj) : {};
  let changed = false;
  for (const [k, list] of Object.entries(isObj(incomingObj) ? incomingObj : {})) {
    if (FORBIDDEN_FIELDS.has(k) || !Array.isArray(list)) continue;
    const cur = Array.isArray(out[k]) ? out[k] : [];
    const seen = new Set(cur.map((x) => JSON.stringify(x)));
    const next = [...cur];
    for (const item of list) {
      const sig = JSON.stringify(item);
      if (!seen.has(sig)) {
        seen.add(sig);
        next.push(item);
        changed = true;
      }
    }
    if (changed || !(k in out)) out[k] = next;
  }
  const existingRicher = JSON.stringify(out) !== JSON.stringify(isObj(incomingObj) ? incomingObj : {});
  return { value: out, changed, existingRicher };
}

function reconcileExamReviews(db, incomingKvMap) {
  const EXAM_KEY = "coach:exam-reviews";
  const REV_KEY = "coach:exam-review-revocations";
  if (!incomingKvMap.has(EXAM_KEY) && !incomingKvMap.has(REV_KEY)) {
    return { inserted: 0, updated: 0, skipped: 0, existingRicher: false };
  }
  const getRow = db.prepare("SELECT k, v, updated_at FROM kv WHERE k=?");
  const curMarksRow = getRow.get(EXAM_KEY);
  const curRevRow = getRow.get(REV_KEY);
  const incMarksRow = incomingKvMap.get(EXAM_KEY) ?? null;
  const incRevRow = incomingKvMap.get(REV_KEY) ?? null;

  const curMarks = isObj(safeJson(curMarksRow?.v)) ? safeJson(curMarksRow.v) : {};
  const curRev = isObj(safeJson(curRevRow?.v)) ? safeJson(curRevRow.v) : {};
  const incMarks = isObj(safeJson(incMarksRow?.v)) ? safeJson(incMarksRow.v) : {};
  const incRev = isObj(safeJson(incRevRow?.v)) ? safeJson(incRevRow.v) : {};

  const curMarksT = parseTimeMs(curMarksRow?.updated_at);
  const curRevT = parseTimeMs(curRevRow?.updated_at);
  const incMarksT = parseTimeMs(incMarksRow?.updated_at);
  const incRevT = parseTimeMs(incRevRow?.updated_at);

  const allIds = new Set([...Object.keys(curMarks), ...Object.keys(curRev), ...Object.keys(incMarks), ...Object.keys(incRev)]);
  const nextMarks = {};
  const nextRev = {};

  for (const id of allIds) {
    if (FORBIDDEN_FIELDS.has(id)) continue;
    const cm = typeof curMarks[id] === "string" ? curMarks[id] : null;
    const cr = typeof curRev[id] === "string" ? curRev[id] : null;
    const im = typeof incMarks[id] === "string" ? incMarks[id] : null;
    const ir = typeof incRev[id] === "string" ? incRev[id] : null;

    if (cm && ir && !im) {
      const markT = parseTimeMs(cm) || curMarksT;
      if (incRevT > markT || (cm === ir && incRevT >= markT)) nextRev[id] = ir;
      else nextMarks[id] = cm;
    } else if (im && cr && !cm) {
      const markT = parseTimeMs(im) || incMarksT;
      if (curRevT > markT || (im === cr && curRevT >= markT)) nextRev[id] = cr;
      else nextMarks[id] = im;
    } else if (cm || im) {
      nextMarks[id] = cm && im ? (cm >= im ? cm : im) : (cm || im);
    } else if (cr || ir) {
      nextRev[id] = cr && ir ? (cr >= ir ? cr : ir) : (cr || ir);
    }
  }

  let inserted = 0, updated = 0, skipped = 0;
  let existingRicher = false;
  const upsert = db.prepare("INSERT INTO kv(k,v,updated_at) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, updated_at=excluded.updated_at");

  const saveKey = (key, nextObj, curRow, incRow) => {
    if (!curRow && !incRow) return;
    if (!curRow && !Object.keys(nextObj).length) return;
    const nextV = JSON.stringify(nextObj);
    const nextUpd = parseTimeMs(incRow?.updated_at) > parseTimeMs(curRow?.updated_at)
      ? isoOrNow(incRow?.updated_at) : isoOrNow(curRow?.updated_at ?? incRow?.updated_at);
    if (!curRow) {
      upsert.run(key, nextV, nextUpd);
      inserted++;
    } else if (nextV !== curRow.v) {
      upsert.run(key, nextV, nextUpd);
      updated++;
    } else {
      skipped++;
    }
    if (incRow && nextV !== incRow.v) existingRicher = true;
  };

  saveKey(EXAM_KEY, nextMarks, curMarksRow, incMarksRow);
  saveKey(REV_KEY, nextRev, curRevRow, incRevRow);
  return { inserted, updated, skipped, existingRicher };
}

export function mergeSyncSnapshot(db, rawSnapshot, { isServer = false, localDrafts = null, preserveIncomingAudioRef = false } = {}) {
  const snapshot = validateSyncSnapshot(rawSnapshot);
  const stats = {
    inserted: 0,
    updated: 0,
    skipped: 0,
    changed: false,
    serverHadRicherData: false,
    newExamIds: [],
    draftsChanged: false,
    mergedDrafts: null
  };

  runTx(db, () => {
    const t = snapshot.tables;

    // 1) attempts
    if (Array.isArray(t.attempts) && t.attempts.length && hasTable(db, "attempts")) {
      const sel = db.prepare("SELECT * FROM attempts WHERE id=?");
      const ins = db.prepare(`INSERT INTO attempts(id,kind,unit_id,channel,created_at,elapsed_seconds,correct,total,graded,payload,result)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`);
      const upd = db.prepare("UPDATE attempts SET correct=?, total=?, graded=?, result=? WHERE id=?");
      for (const row of t.attempts) {
        if (typeof row.id !== "string" || !row.id || typeof row.kind !== "string" || typeof row.created_at !== "string") continue;
        const cur = sel.get(row.id);
        if (!cur) {
          ins.run(
            row.id, row.kind, row.unit_id ?? null, row.channel ?? null, row.created_at,
            row.elapsed_seconds ?? null, row.correct ?? null, row.total ?? null, row.graded ?? 0,
            row.payload ?? null, row.result ?? null
          );
          stats.inserted++;
          if (row.kind === "exam") stats.newExamIds.push(row.id);
          continue;
        }
        const curRes = safeJson(cur.result, {}) || {};
        const incRes = safeJson(row.result, {}) || {};
        const curGraded = Number(cur.graded) || 0;
        const incGraded = Number(row.graded) || 0;
        if (!curGraded && incGraded) {
          const mergedRes = { ...curRes, ...incRes, ...(curRes.webReview ? { webReview: curRes.webReview } : {}) };
          upd.run(row.correct ?? cur.correct, row.total ?? cur.total, incGraded, JSON.stringify(mergedRes), row.id);
          stats.updated++;
          if (row.kind === "exam" && !mergedRes.webReview) stats.newExamIds.push(row.id);
        } else {
          // 保留本地已判分和 webReview；若服务端/本地缺少 contentRef 等轻量字段则补充
          let patched = false;
          const mergedRes = { ...curRes };
          for (const [k, v] of Object.entries(incRes)) {
            if (k === "webReview") continue;
            if (mergedRes[k] == null && v != null) { mergedRes[k] = v; patched = true; }
          }
          if (patched) {
            upd.run(cur.correct, cur.total, cur.graded, JSON.stringify(mergedRes), row.id);
            stats.updated++;
          } else {
            stats.skipped++;
            if (curGraded && !incGraded) stats.serverHadRicherData = true;
          }
        }
      }
    }

    // 2) tags
    if (Array.isArray(t.tags) && t.tags.length && hasTable(db, "tags")) {
      const sel = db.prepare("SELECT * FROM tags WHERE id=?");
      const ins = db.prepare("INSERT INTO tags(id,mode,display_name,visible,created_at,sort_no) VALUES(?,?,?,?,?,?)");
      const upd = db.prepare("UPDATE tags SET display_name=?, visible=?, sort_no=? WHERE id=?");
      for (const row of t.tags) {
        if (typeof row.id !== "string" || !row.id) continue;
        const cur = sel.get(row.id);
        if (!cur) {
          ins.run(row.id, row.mode ?? null, row.display_name ?? null, row.visible ?? 1, row.created_at ?? null, row.sort_no ?? null);
          stats.inserted++;
        } else if (!cur.display_name && row.display_name) {
          upd.run(row.display_name, row.visible ?? cur.visible, row.sort_no ?? cur.sort_no, row.id);
          stats.updated++;
        } else {
          stats.skipped++;
        }
      }
    }

    // 3) tag_questions
    if (Array.isArray(t.tag_questions) && t.tag_questions.length && hasTable(db, "tag_questions")) {
      const ins = db.prepare("INSERT OR IGNORE INTO tag_questions(tag_id,question_id,created_at) VALUES(?,?,?)");
      for (const row of t.tag_questions) {
        if (typeof row.tag_id !== "string" || typeof row.question_id !== "string") continue;
        const r = ins.run(row.tag_id, row.question_id, row.created_at ?? null);
        if (r.changes > 0) stats.inserted++;
        else stats.skipped++;
      }
    }

    // 4) question_notes
    if (Array.isArray(t.question_notes) && t.question_notes.length && hasTable(db, "question_notes")) {
      const sel = db.prepare("SELECT * FROM question_notes WHERE scope=? AND question_id=?");
      const upsert = db.prepare(`INSERT INTO question_notes(scope,question_id,content,revision,updated_at,unit_id) VALUES(?,?,?,?,?,?)
        ON CONFLICT(scope,question_id) DO UPDATE SET content=excluded.content, revision=excluded.revision, updated_at=excluded.updated_at, unit_id=COALESCE(excluded.unit_id, question_notes.unit_id)`);
      for (const row of t.question_notes) {
        if (typeof row.scope !== "string" || typeof row.question_id !== "string") continue;
        const cur = sel.get(row.scope, row.question_id);
        if (!cur) {
          upsert.run(row.scope, row.question_id, row.content ?? "", row.revision ?? 1, row.updated_at ?? null, row.unit_id ?? null);
          stats.inserted++;
          continue;
        }
        const tCur = parseTimeMs(cur.updated_at);
        const tInc = parseTimeMs(row.updated_at);
        const rCur = Number(cur.revision) || 0;
        const rInc = Number(row.revision) || 0;
        const incWins = tInc > tCur || (tInc === tCur && rInc > rCur) || (tInc === tCur && rInc === rCur && !String(cur.content || "").trim() && String(row.content || "").trim());
        if (incWins && (row.content !== cur.content || rInc !== rCur || row.updated_at !== cur.updated_at)) {
          upsert.run(row.scope, row.question_id, row.content ?? "", Math.max(rCur, rInc), row.updated_at ?? cur.updated_at, row.unit_id ?? cur.unit_id);
          stats.updated++;
        } else {
          stats.skipped++;
          if (cur.content !== row.content) stats.serverHadRicherData = true;
        }
      }
    }

    // 5) vocab_cards
    if (Array.isArray(t.vocab_cards) && t.vocab_cards.length && hasTable(db, "vocab_cards")) {
      const sel = db.prepare("SELECT * FROM vocab_cards WHERE id=?");
      const upsert = db.prepare(`INSERT INTO vocab_cards(id,data,due,updated_at) VALUES(?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET data=excluded.data, due=excluded.due, updated_at=excluded.updated_at`);
      for (const row of t.vocab_cards) {
        if (typeof row.id !== "string" || !row.id || typeof row.data !== "string") continue;
        const cur = sel.get(row.id);
        if (!cur) {
          upsert.run(row.id, row.data, row.due ?? null, row.updated_at ?? null);
          stats.inserted++;
          continue;
        }
        const m = mergeVocabCardData(plainRow(cur), row);
        if (m.changed) {
          upsert.run(m.row.id, m.row.data, m.row.due, m.row.updated_at);
          stats.updated++;
        } else {
          stats.skipped++;
        }
        if (m.serverHadRicher) stats.serverHadRicherData = true;
      }
    }

    // 6) vocab_log（按内容自然键去重，不用设备本地自增 seq）
    if (Array.isArray(t.vocab_log) && t.vocab_log.length && hasTable(db, "vocab_log")) {
      const existingKeys = new Set(
        db.prepare("SELECT entry_id, book, at, kind, mode, rating, correct, ms FROM vocab_log").all().map((r) => vocabLogKey(plainRow(r)))
      );
      const ins = db.prepare("INSERT INTO vocab_log(entry_id,book,at,kind,mode,rating,correct,ms) VALUES(?,?,?,?,?,?,?,?)");
      for (const row of t.vocab_log) {
        if (typeof row.at !== "string" || !row.at) continue;
        const key = vocabLogKey(row);
        if (existingKeys.has(key)) {
          stats.skipped++;
          continue;
        }
        existingKeys.add(key);
        ins.run(
          row.entry_id ?? "", row.book ?? null, row.at, row.kind ?? null,
          row.mode ?? null, row.rating == null ? null : Number(row.rating),
          row.correct == null ? null : Number(row.correct), row.ms == null ? null : Number(row.ms)
        );
        stats.inserted++;
      }
    }

    // 7) sentence_cards
    if (Array.isArray(t.sentence_cards) && t.sentence_cards.length && hasTable(db, "sentence_cards")) {
      const byId = db.prepare("SELECT * FROM sentence_cards WHERE id=?");
      const bySource = db.prepare("SELECT * FROM sentence_cards WHERE pack_id=? AND unit_id=? AND part_id=? AND sentence_index=?");
      const ins = db.prepare("INSERT INTO sentence_cards(id,pack_id,unit_id,part_id,sentence_index,data,due,created_at) VALUES(?,?,?,?,?,?,?,?)");
      const upd = db.prepare("UPDATE sentence_cards SET data=?, due=? WHERE id=?");
      for (const row of t.sentence_cards) {
        if (typeof row.id !== "string" || !row.id || typeof row.data !== "string") continue;
        const cur = byId.get(row.id) ?? bySource.get(row.pack_id, row.unit_id, row.part_id, row.sentence_index);
        if (!cur) {
          ins.run(row.id, row.pack_id, row.unit_id, row.part_id, row.sentence_index, row.data, row.due, row.created_at);
          stats.inserted++;
          continue;
        }
        const m = mergeSentenceCardData(plainRow(cur), row);
        if (m.changed) {
          upd.run(m.data, m.due, cur.id);
          stats.updated++;
        } else {
          stats.skipped++;
        }
        if (m.serverHadRicher) stats.serverHadRicherData = true;
      }
    }

    // 8) article_word_marks
    if (Array.isArray(t.article_word_marks) && t.article_word_marks.length && hasTable(db, "article_word_marks")) {
      const sel = db.prepare("SELECT * FROM article_word_marks WHERE pack_id=? AND unit_id=? AND part_id=? AND word_id=?");
      const upsert = db.prepare(`INSERT INTO article_word_marks(pack_id,unit_id,part_id,word_id,data) VALUES(?,?,?,?,?)
        ON CONFLICT(pack_id,unit_id,part_id,word_id) DO UPDATE SET data=excluded.data`);
      for (const row of t.article_word_marks) {
        if (typeof row.word_id !== "string" || typeof row.data !== "string") continue;
        const cur = sel.get(row.pack_id, row.unit_id, row.part_id, row.word_id);
        if (!cur) {
          upsert.run(row.pack_id, row.unit_id, row.part_id, row.word_id, row.data);
          stats.inserted++;
        } else {
          const a = safeJson(cur.data, {}) || {};
          const b = safeJson(row.data, {}) || {};
          if (!a.translation && b.translation) {
            upsert.run(row.pack_id, row.unit_id, row.part_id, row.word_id, JSON.stringify({ ...a, translation: b.translation }));
            stats.updated++;
          } else {
            stats.skipped++;
          }
        }
      }
    }

    // 9) article_annotations
    if (Array.isArray(t.article_annotations) && t.article_annotations.length && hasTable(db, "article_annotations")) {
      const sel = db.prepare("SELECT * FROM article_annotations WHERE id=?");
      const upsert = db.prepare(`INSERT INTO article_annotations(id,pack_id,unit_id,part_id,data) VALUES(?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET data=excluded.data`);
      for (const row of t.article_annotations) {
        if (typeof row.id !== "string" || !row.id || typeof row.data !== "string") continue;
        const cur = sel.get(row.id);
        if (!cur) {
          upsert.run(row.id, row.pack_id, row.unit_id, row.part_id, row.data);
          stats.inserted++;
        } else {
          const a = safeJson(cur.data, {}) || {};
          const b = safeJson(row.data, {}) || {};
          if (parseTimeMs(b.updatedAt || b.createdAt) > parseTimeMs(a.updatedAt || a.createdAt)) {
            upsert.run(row.id, row.pack_id, row.unit_id, row.part_id, row.data);
            stats.updated++;
          } else {
            stats.skipped++;
            if (cur.data !== row.data) stats.serverHadRicherData = true;
          }
        }
      }
    }

    // 10) ai_conversations & ai_messages
    if (Array.isArray(t.ai_conversations) && t.ai_conversations.length && hasTable(db, "ai_conversations")) {
      const sel = db.prepare("SELECT * FROM ai_conversations WHERE id=?");
      const upsert = db.prepare(`INSERT INTO ai_conversations(id,scope,config_id,system,created_at,updated_at) VALUES(?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at`);
      for (const row of t.ai_conversations) {
        if (typeof row.id !== "string" || !row.id) continue;
        const cur = sel.get(row.id);
        if (!cur) {
          upsert.run(row.id, row.scope ?? "", row.config_id ?? "builtin", row.system ?? "", row.created_at ?? isoOrNow(), row.updated_at ?? isoOrNow());
          stats.inserted++;
        } else if (parseTimeMs(row.updated_at) > parseTimeMs(cur.updated_at)) {
          upsert.run(row.id, cur.scope, cur.config_id, cur.system, cur.created_at, row.updated_at);
          stats.updated++;
        } else {
          stats.skipped++;
        }
      }
    }
    if (Array.isArray(t.ai_messages) && t.ai_messages.length && hasTable(db, "ai_messages")) {
      const ins = db.prepare("INSERT OR IGNORE INTO ai_messages(conversation_id,seq,role,content) VALUES(?,?,?,?)");
      for (const row of t.ai_messages) {
        if (typeof row.conversation_id !== "string" || row.seq == null) continue;
        const r = ins.run(row.conversation_id, Number(row.seq), row.role ?? "", row.content ?? "");
        if (r.changes > 0) stats.inserted++;
        else stats.skipped++;
      }
    }

    // 11) kv
    if (Array.isArray(t.kv) && t.kv.length && hasTable(db, "kv")) {
      const incomingKvMap = new Map();
      for (const row of t.kv) {
        if (!isPrivateKvKey(row.k)) incomingKvMap.set(row.k, row);
      }
      // 先协调复盘标记与撤销表
      const revRes = reconcileExamReviews(db, incomingKvMap);
      stats.inserted += revRes.inserted;
      stats.updated += revRes.updated;
      stats.skipped += revRes.skipped;
      if (revRes.existingRicher) stats.serverHadRicherData = true;

      const sel = db.prepare("SELECT k, v, updated_at FROM kv WHERE k=?");
      const upsert = db.prepare("INSERT INTO kv(k,v,updated_at) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, updated_at=excluded.updated_at");

      for (const [k, row] of incomingKvMap) {
        if (k === "coach:exam-reviews" || k === "coach:exam-review-revocations") continue;
        const cur = sel.get(k);
        const incVal = safeJson(row.v, null);

        if (!cur) {
          // 绝不把无意义的空值插入覆盖
          if (incVal === null) { stats.skipped++; continue; }
          const vStr = k === "ui:speaking-history"
            ? JSON.stringify(sanitizeSpeakingHistory(incVal, { stripAudioRef: isServer || !preserveIncomingAudioRef }))
            : row.v;
          upsert.run(k, vStr, isoOrNow(row.updated_at));
          stats.inserted++;
          continue;
        }

        const curVal = safeJson(cur.v, null);
        if (cur.v === row.v && k !== "ui:speaking-history") {
          stats.skipped++;
          continue;
        }

        let merged = null;
        if (k === "ui:speaking-history") {
          merged = mergeSpeakingHistoryValues(curVal, incVal, { preserveLocalAudioRef: !isServer });
        } else if (k === "ui:speaking-practiced") {
          merged = mergePracticedMap(curVal, incVal);
        } else if (k === "ui:writing-history") {
          merged = mergeWritingHistoryValues(curVal, incVal);
        } else if (k === "vocab:stars") {
          merged = mergePracticedMap(curVal, incVal);
        } else if (k === "vocab:checkins" || k === "review-dictionary:hidden") {
          merged = mergeStringSet(curVal, incVal);
        } else if (k === "coach:chat") {
          merged = mergeCoachChat(curVal, incVal);
        } else if (k === "coach:plan") {
          merged = mergeCoachPlan(curVal, incVal, cur.updated_at, row.updated_at);
        } else if (k === "review-dictionary") {
          merged = mergeReviewDictionary(curVal, incVal);
        } else if (k === "vocab-flags" || k === "assessment-favorites" || k === "dictation-exclusions") {
          merged = mergeShallowMap(curVal, incVal);
        } else if (k === "spelling-wrong" || k === "dictation-wrong") {
          merged = mergeWrongHistoryMap(curVal, incVal);
        }

        if (merged) {
          const nextV = JSON.stringify(merged.value);
          const nextUpd = parseTimeMs(row.updated_at) > parseTimeMs(cur.updated_at) ? isoOrNow(row.updated_at) : isoOrNow(cur.updated_at);
          if (merged.changed && nextV !== cur.v) {
            upsert.run(k, nextV, nextUpd);
            stats.updated++;
          } else {
            stats.skipped++;
          }
          if (merged.existingRicher) stats.serverHadRicherData = true;
          continue;
        }

        // 通用 kv：一方为空时保留非空方；双方非空时按 updated_at 取较新
        if (curVal === null && incVal !== null) {
          upsert.run(k, row.v, isoOrNow(row.updated_at));
          stats.updated++;
        } else if (incVal === null && curVal !== null) {
          stats.skipped++;
          stats.serverHadRicherData = true;
        } else if (parseTimeMs(row.updated_at) > parseTimeMs(cur.updated_at)) {
          upsert.run(k, row.v, isoOrNow(row.updated_at));
          stats.updated++;
        } else {
          stats.skipped++;
          if (cur.v !== row.v) stats.serverHadRicherData = true;
        }
      }
    }

    // 12) drafts（exam-draft / writing-draft）
    if (isServer && hasTable(db, "web_records")) {
      const sel = db.prepare("SELECT kind, id, revision, updated_at, data FROM web_records WHERE kind=? AND id=?");
      const upsert = db.prepare(`INSERT INTO web_records(kind,id,revision,updated_at,data) VALUES(?,?,?,?,?)
        ON CONFLICT(kind,id) DO UPDATE SET revision=excluded.revision, updated_at=excluded.updated_at, data=excluded.data`);
      for (const d of snapshot.drafts) {
        const cur = sel.get(d.kind, d.id);
        const incDataStr = d.data === null ? null : JSON.stringify(d.data);
        if (!cur) {
          upsert.run(d.kind, d.id, 1, isoOrNow(d.updatedAt), incDataStr);
          stats.inserted++;
          stats.draftsChanged = true;
          continue;
        }
        const curParsed = { updatedAt: cur.updated_at, data: cur.data === null ? null : safeJson(cur.data, null) };
        const tCur = draftTimestamp(curParsed);
        const tInc = draftTimestamp(d);
        if (tInc > tCur && incDataStr !== cur.data) {
          upsert.run(d.kind, d.id, (Number(cur.revision) || 0) + 1, isoOrNow(d.updatedAt), incDataStr);
          stats.updated++;
          stats.draftsChanged = true;
        } else {
          stats.skipped++;
          if (incDataStr !== cur.data) stats.serverHadRicherData = true;
        }
      }
    } else if (!isServer) {
      const mergedMap = new Map();
      for (const d of Array.isArray(localDrafts) ? localDrafts : []) {
        if (isObj(d) && DRAFT_KINDS.includes(d.kind) && isValidDraftId(d.id)) {
          mergedMap.set(`${d.kind}:${d.id}`, {
            kind: d.kind,
            id: d.id,
            updatedAt: isoOrNow(d.updatedAt),
            data: d.data === undefined ? null : d.data
          });
        }
      }
      for (const d of snapshot.drafts) {
        const key = `${d.kind}:${d.id}`;
        const cur = mergedMap.get(key);
        if (!cur) {
          mergedMap.set(key, { kind: d.kind, id: d.id, updatedAt: isoOrNow(d.updatedAt), data: d.data === undefined ? null : d.data });
          stats.draftsChanged = true;
          stats.inserted++;
          continue;
        }
        const tCur = draftTimestamp(cur);
        const tInc = draftTimestamp(d);
        if (tInc > tCur && JSON.stringify(cur.data) !== JSON.stringify(d.data)) {
          mergedMap.set(key, { kind: d.kind, id: d.id, updatedAt: isoOrNow(d.updatedAt), data: d.data === undefined ? null : d.data });
          stats.draftsChanged = true;
          stats.updated++;
        } else {
          stats.skipped++;
        }
      }
      stats.mergedDrafts = [...mergedMap.values()].sort((a, b) => (a.kind + ":" + a.id).localeCompare(b.kind + ":" + b.id));
    }
  });

  stats.changed = stats.inserted > 0 || stats.updated > 0 || stats.draftsChanged;
  return stats;
}

/** 仅用于切换账号且旧账号已安全本地备份之后，清空同步范围内的学习记录表，避免串号 */
export function clearLearningData(db) {
  runTx(db, () => {
    for (const table of SYNC_TABLES) {
      if (!hasTable(db, table)) continue;
      if (table === "kv") {
        const rows = db.prepare("SELECT k FROM kv").all();
        const del = db.prepare("DELETE FROM kv WHERE k=?");
        for (const r of rows) {
          if (!isPrivateKvKey(r.k)) del.run(r.k);
        }
      } else {
        db.exec(`DELETE FROM ${ident(table)}`);
      }
    }
  });
}
