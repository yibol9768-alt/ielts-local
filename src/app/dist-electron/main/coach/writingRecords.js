// 写作记录共享只读对账辅助（位于 coach/ 以兼容旧客户端 allowedFile 规则；无反向/循环依赖，零写库，避免批量加载作文正文与改写长文）

const HEAVY_WRITING_FIELDS = new Set([
  "answerText",
  "essay",
  "text",
  "payload",
  "webReview",
  "grade",
  "rewrite",
  "annotations"
]);

export const WRITING_ATTEMPT_META_SQL = `
  CASE WHEN kind='writing' AND json_valid(result) AND json_type(result, '$.deleted')='true' THEN 1 ELSE 0 END AS w_res_deleted,
  CASE WHEN kind='writing' AND json_valid(result) THEN json_extract(result, '$.deletedAt') END AS w_res_deleted_at,
  CASE WHEN kind='writing' AND json_valid(result) THEN json_extract(result, '$.state') END AS w_res_state,
  CASE WHEN kind='writing' AND json_valid(result) THEN json_extract(result, '$.status') END AS w_res_status,
  CASE WHEN kind='writing' AND json_valid(payload) AND json_type(payload, '$.deleted')='true' THEN 1 ELSE 0 END AS w_pay_deleted,
  CASE WHEN kind='writing' AND json_valid(payload) THEN json_extract(payload, '$.deletedAt') END AS w_pay_deleted_at,
  CASE WHEN kind='writing' AND json_valid(payload) THEN json_extract(payload, '$.state') END AS w_pay_state,
  CASE WHEN kind='writing' AND json_valid(payload) THEN json_extract(payload, '$.status') END AS w_pay_status
`;

function safeJson(s, fallback = null) {
  if (typeof s !== "string" || !s) return fallback;
  try { return JSON.parse(s); } catch { return fallback; }
}

export function firstNonEmptyStr(...vals) {
  for (const v of vals) {
    if (typeof v === "string" && v.trim() !== "") return v.trim();
  }
  return "";
}

export function finiteNonNegInt(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

/** 可用的写作 AI 评分（严格要求有限正数且 <= 9；未评分、null、0、字符串均不视为有效分数） */
export function usableWritingBand(v) {
  return typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 9 ? v : null;
}

export function isWritingTombstone(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  if (item.deleted === true) return true;
  if (typeof item.deletedAt === "string" && item.deletedAt.trim() !== "") return true;
  if (item.state === "deleted" || item.status === "deleted") return true;
  return false;
}

export function isWritingDraft(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  return item.status === "draft" || item.state === "draft";
}

export function isLightWritingRowDeleted(row) {
  if (!row) return false;
  if (row.w_res_deleted === 1 || row.w_pay_deleted === 1) return true;
  if (typeof row.w_res_deleted_at === "string" && row.w_res_deleted_at.trim() !== "") return true;
  if (typeof row.w_pay_deleted_at === "string" && row.w_pay_deleted_at.trim() !== "") return true;
  if (row.w_res_state === "deleted" || row.w_res_status === "deleted") return true;
  if (row.w_pay_state === "deleted" || row.w_pay_status === "deleted") return true;
  return false;
}

export function isLightWritingRowDraft(row) {
  if (!row) return false;
  return row.w_res_status === "draft" || row.w_pay_status === "draft" ||
    row.w_res_state === "draft" || row.w_pay_state === "draft";
}

export function countWritingWords(t) {
  return (String(t || "").match(/[£$€¥]?[\p{L}\p{M}\p{N}]+(?:(?:[’'-]|(?<=\p{N})[.,](?=\p{N}))[\p{L}\p{M}\p{N}]+)*/gu) || []).length;
}

function writingAtMs(at) {
  const t = typeof at === "string" ? Date.parse(at) : NaN;
  return Number.isFinite(t) ? t : 0;
}

function writingTaskKind(...hints) {
  for (const h of hints) {
    if (!h) continue;
    const s = String(h).trim();
    if (!s) continue;
    if (/^task1/i.test(s) || /Part\s*1/i.test(s)) return "task1";
    if (/^task2/i.test(s) || /Part\s*2/i.test(s)) return "task2";
  }
  return "task2";
}

function stripHeavyWritingFields(item) {
  const out = {};
  for (const [k, v] of Object.entries(item)) {
    if (HEAVY_WRITING_FIELDS.has(k)) continue;
    out[k] = v;
  }
  return out;
}

function safeUnitMeta(B, unitId) {
  if (!unitId) return null;
  try {
    if (typeof B.content?.albumUnitRows !== "function") return null;
    return B.unitMeta(unitId);
  } catch {
    return null;
  }
}

function safeWritingUnit(B, unitId, cache) {
  if (!unitId) return null;
  if (cache.has(unitId)) return cache.get(unitId);
  let doc = null;
  try {
    if (typeof B.replayData === "function") {
      doc = B.replayData("GET", `/practice/v1/units/writing/${unitId}`, {}) ?? null;
    }
  } catch {
    doc = null;
  }
  cache.set(unitId, doc);
  return doc;
}

export function readRawWritingKv(B) {
  const rawKv = B.kvGet("ui:writing-history", []);
  return Array.isArray(rawKv) ? rawKv.filter((x) => x && typeof x === "object" && !Array.isArray(x)) : [];
}

export function collectDeletedWritingIds(B, kvList = readRawWritingKv(B)) {
  const deleted = new Set();
  const rawDeleted = B.kvGet("ui:writing-history-deleted", null);
  if (Array.isArray(rawDeleted)) {
    for (const item of rawDeleted) {
      if (typeof item === "string" && item.trim()) deleted.add(item.trim());
      else if (item && typeof item === "object") {
        const id = firstNonEmptyStr(item.attemptId, item.id);
        if (id) deleted.add(id);
      }
    }
  } else if (rawDeleted && typeof rawDeleted === "object") {
    for (const [id, flag] of Object.entries(rawDeleted)) {
      if (flag && id.trim()) deleted.add(id.trim());
    }
  }
  for (const item of kvList) {
    if (!isWritingTombstone(item)) continue;
    const id = firstNonEmptyStr(item.attemptId, item.id);
    if (id) deleted.add(id);
  }
  return deleted;
}

/** 轻量读取 ui:writing-grade:*（仅提取 overallBand 与可选 scores，不加载 rewrite/feedback 等大段文本） */
export function readWritingGrades(B, { includeScores = false } = {}) {
  const grades = new Map();
  let rows = [];
  try {
    const sql = includeScores
      ? `SELECT k,
           CASE WHEN json_valid(v) AND json_type(v, '$.overallBand') IN ('integer', 'real')
             THEN json_extract(v, '$.overallBand') ELSE NULL END AS overall_band,
           CASE WHEN json_valid(v) THEN json_extract(v, '$.scores') ELSE NULL END AS scores_json
         FROM kv WHERE k GLOB 'ui:writing-grade:*'`
      : `SELECT k,
           CASE WHEN json_valid(v) AND json_type(v, '$.overallBand') IN ('integer', 'real')
             THEN json_extract(v, '$.overallBand') ELSE NULL END AS overall_band
         FROM kv WHERE k GLOB 'ui:writing-grade:*'`;
    rows = B.db.prepare(sql).all();
  } catch {
    return grades;
  }
  for (const row of rows) {
    const id = String(row.k || "").slice("ui:writing-grade:".length).trim();
    if (!id) continue;
    const band = usableWritingBand(row.overall_band);
    const scores = includeScores && typeof row.scores_json === "string" ? safeJson(row.scores_json, null) : null;
    if (band != null || (scores && typeof scores === "object")) {
      grades.set(id, { band, scores: scores && typeof scores === "object" ? scores : null });
    }
  }
  return grades;
}

function queryLightWritingAttempts(B) {
  try {
    return B.db.prepare(`
      SELECT id, unit_id, created_at, elapsed_seconds, ${WRITING_ATTEMPT_META_SQL}
      FROM attempts
      WHERE kind='writing'
      ORDER BY created_at DESC, id DESC
    `).all();
  } catch {
    return [];
  }
}

function legacyKey(item, resolvedBand) {
  return `leg:${JSON.stringify([
    item.unitId ?? "",
    item.at ?? "",
    item.task ?? "",
    item.title ?? "",
    finiteNonNegInt(item.words) ?? "",
    finiteNonNegInt(item.elapsed) ?? "",
    resolvedBand ?? ""
  ])}`;
}

/**
 * 轻量只读对账（供 coach/progress、coach/analysis、coach/scoreHistory、coach/diagnostic 等内部统计使用，不加载作文正文、不写库）。
 * 若调用方已单次扫描过 attempts，可通过 attemptRows 传入（含 WRITING_ATTEMPT_META_SQL 字段）以避免重复扫描。
 */
export function reconcileWritingRecords(B, { cutoff = null, attemptRows = null, includeScores = false, includeGrades = true } = {}) {
  const kvList = readRawWritingKv(B);
  const deletedIds = collectDeletedWritingIds(B, kvList);
  const grades = includeGrades ? readWritingGrades(B, { includeScores }) : new Map();
  const rows = Array.isArray(attemptRows) ? attemptRows : queryLightWritingAttempts(B);

  const draftIds = new Set();
  for (const row of rows) {
    const id = firstNonEmptyStr(row.id);
    if (!id) continue;
    if (isLightWritingRowDeleted(row)) deletedIds.add(id);
    if (isLightWritingRowDraft(row)) draftIds.add(id);
  }

  const cutoffMs = cutoff != null ? Date.parse(cutoff) : null;
  const byKey = new Map();
  let kvSeq = 0;

  for (const item of kvList) {
    if (isWritingTombstone(item) || isWritingDraft(item)) continue;
    const attemptId = firstNonEmptyStr(item.attemptId);
    if (attemptId && (deletedIds.has(attemptId) || draftIds.has(attemptId))) continue;
    const grade = attemptId ? grades.get(attemptId) : null;
    const band = grade?.band ?? usableWritingBand(item.band) ?? null;
    const key = attemptId ? `att:${attemptId}` : legacyKey(item, band);
    const prev = byKey.get(key);
    if (prev) {
      if (prev.record.band == null && band != null) prev.record.band = band;
      if (!prev.record.scores && grade?.scores) prev.record.scores = grade.scores;
      continue;
    }
    const at = firstNonEmptyStr(item.at);
    byKey.set(key, {
      key,
      kvIndex: kvSeq++,
      record: {
        key,
        attemptId,
        unitId: firstNonEmptyStr(item.unitId),
        at,
        atMs: writingAtMs(at),
        band,
        scores: includeScores ? (grade?.scores ?? null) : null,
        hasAttempt: false
      }
    });
  }

  for (const row of rows) {
    const id = firstNonEmptyStr(row.id);
    if (!id || deletedIds.has(id) || draftIds.has(id) || isLightWritingRowDraft(row)) continue;
    const key = `att:${id}`;
    const existing = byKey.get(key);
    const grade = grades.get(id);
    const unitId = firstNonEmptyStr(existing?.record?.unitId, row.unit_id);
    const at = firstNonEmptyStr(existing?.record?.at, row.created_at);
    const band = grade?.band ?? existing?.record?.band ?? null;
    byKey.set(key, {
      key,
      kvIndex: existing ? existing.kvIndex : Number.POSITIVE_INFINITY,
      record: {
        key,
        attemptId: id,
        unitId,
        at,
        atMs: writingAtMs(at),
        band,
        scores: includeScores ? (grade?.scores ?? existing?.record?.scores ?? null) : null,
        hasAttempt: true
      }
    });
  }

  const records = [...byKey.values()]
    .filter(({ record }) => {
      if (cutoffMs == null || !Number.isFinite(cutoffMs)) return true;
      const t = record.at ? Date.parse(record.at) : NaN;
      return Number.isFinite(t) && t <= cutoffMs;
    })
    .sort((a, b) => {
      const dt = b.record.atMs - a.record.atMs;
      if (dt !== 0) return dt;
      if (a.kvIndex !== b.kvIndex) return a.kvIndex - b.kvIndex;
      if (b.record.attemptId !== a.record.attemptId) return b.record.attemptId < a.record.attemptId ? -1 : 1;
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    })
    .map((entry) => entry.record);

  return { records, deletedIds };
}

/** 读时按归属对账补齐写作历史列表（供 GET /practice/v1/units/writing/attempts 使用：只读、懒查正文、不返回正文、不复活已删项） */
export function reconcileWritingHistory(B) {
  const kvList = readRawWritingKv(B);
  const deletedIds = collectDeletedWritingIds(B, kvList);
  const grades = readWritingGrades(B, { includeScores: false });
  const attemptRows = queryLightWritingAttempts(B);

  const draftIds = new Set();
  for (const row of attemptRows) {
    const id = firstNonEmptyStr(row.id);
    if (!id) continue;
    if (isLightWritingRowDeleted(row)) deletedIds.add(id);
    if (isLightWritingRowDraft(row)) draftIds.add(id);
  }

  const byKey = new Map();
  let kvSeq = 0;
  for (const item of kvList) {
    if (isWritingTombstone(item) || isWritingDraft(item)) continue;
    const attemptId = firstNonEmptyStr(item.attemptId);
    if (attemptId && (deletedIds.has(attemptId) || draftIds.has(attemptId))) continue;
    const grade = attemptId ? grades.get(attemptId) : null;
    const band = grade?.band ?? usableWritingBand(item.band) ?? null;
    const key = attemptId ? `att:${attemptId}` : legacyKey(item, band);
    if (byKey.has(key)) {
      const prev = byKey.get(key);
      if (prev.record.band == null && band != null) prev.record.band = band;
      continue;
    }
    const clean = stripHeavyWritingFields(item);
    if (attemptId) clean.attemptId = attemptId;
    if (band != null) clean.band = band;
    else delete clean.band;
    byKey.set(key, { key, kvIndex: kvSeq++, record: clean });
  }

  const unitCache = new Map();
  let getDetailStmt = null;
  const loadAttemptDetail = (id) => {
    if (!getDetailStmt) {
      getDetailStmt = B.db.prepare("SELECT payload, result FROM attempts WHERE id=?");
    }
    const detail = getDetailStmt.get(id);
    return {
      payload: safeJson(detail?.payload, {}) || {},
      result: safeJson(detail?.result, {}) || {}
    };
  };

  for (const row of attemptRows) {
    const id = firstNonEmptyStr(row.id);
    if (!id || deletedIds.has(id) || draftIds.has(id) || isLightWritingRowDraft(row)) continue;
    const key = `att:${id}`;
    const existing = byKey.get(key);

    const existingUnitId = firstNonEmptyStr(existing?.record?.unitId, row.unit_id);
    const existingTitle = firstNonEmptyStr(existing?.record?.title);
    const existingTask = existing?.record?.task === "task1" || existing?.record?.task === "task2" ? existing.record.task : "";
    const existingWords = finiteNonNegInt(existing?.record?.words);
    const existingElapsed = finiteNonNegInt(existing?.record?.elapsed) ?? finiteNonNegInt(row.elapsed_seconds);

    // 仅在 KV 缺少字数、标题、题型、unitId 或 elapsed 时才按 id 懒读单条 payload/result，避免整表加载正文
    const needsDetail = existingWords == null || !existingUnitId || !existingTitle || !existingTask || existingElapsed == null;
    const detail = needsDetail ? loadAttemptDetail(id) : null;
    const payload = detail?.payload || {};
    const result = detail?.result || {};
    const webReview = result.webReview && typeof result.webReview === "object" ? result.webReview : null;

    const unitId = firstNonEmptyStr(existingUnitId, payload.unitId, webReview?.attempt?.unitId, webReview?.unit?.id);
    const meta = unitId ? safeUnitMeta(B, unitId) : null;

    let title = existingTitle || firstNonEmptyStr(meta?.titleZh, meta?.title, webReview?.unit?.titleZh, webReview?.unit?.title);
    const partId = firstNonEmptyStr(payload.partId, payload.part?.id, payload.part?.partId, webReview?.attempt?.partId);
    const findPart = (parts) => (Array.isArray(parts) ? (parts.find((p) => String(p?.id ?? "") === partId) || parts[0] || null) : null);
    let part = findPart(webReview?.parts);
    let unitDoc = null;
    if (!title || (!existingTask && !meta?.writingTaskType && !part?.writingTaskType && !part?.partNum && !payload.task && !payload.writingTaskType)) {
      unitDoc = safeWritingUnit(B, unitId, unitCache);
      if (!title) title = firstNonEmptyStr(unitDoc?.unit?.titleZh, unitDoc?.unit?.title);
      if (!part) part = findPart(unitDoc?.parts);
    }
    if (!title) title = firstNonEmptyStr(payload.titleZh, payload.title, unitId ? `写作题 ${unitId}` : "未命名作文");

    const task = existingTask || writingTaskKind(
      meta?.writingTaskType,
      part?.writingTaskType,
      part?.partNum,
      payload.task,
      payload.writingTaskType,
      payload.part?.writingTaskType,
      payload.part?.partNum
    );

    let words = existingWords;
    if (words == null) {
      if (typeof payload.answerText === "string") words = countWritingWords(payload.answerText);
      else if (typeof webReview?.answerText === "string") words = countWritingWords(webReview.answerText);
      else words = finiteNonNegInt(webReview?.wordCount) ?? 0;
    }

    const elapsed = existingElapsed ?? finiteNonNegInt(webReview?.attempt?.elapsedSeconds) ?? 0;
    const at = firstNonEmptyStr(existing?.record?.at, row.created_at, webReview?.attempt?.submittedAt);
    const band = grades.get(id)?.band ?? usableWritingBand(existing?.record?.band) ?? null;

    const merged = existing
      ? { ...existing.record, attemptId: id, unitId, title, task, words, at, elapsed }
      : { attemptId: id, unitId, title, task, words, at, elapsed };
    if (band != null) merged.band = band;
    else delete merged.band;
    byKey.set(key, { key, kvIndex: existing ? existing.kvIndex : Number.POSITIVE_INFINITY, record: merged });
  }

  const sorted = [...byKey.values()]
    .sort((a, b) => {
      const dt = writingAtMs(b.record.at) - writingAtMs(a.record.at);
      if (dt !== 0) return dt;
      if (a.kvIndex !== b.kvIndex) return a.kvIndex - b.kvIndex;
      const aId = String(a.record.attemptId || "");
      const bId = String(b.record.attemptId || "");
      if (bId !== aId) return bId < aId ? -1 : 1;
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    })
    .map((entry) => entry.record);

  const cap = Math.max(500, kvList.length);
  return sorted.slice(0, cap);
}

/** 供 coach/analysis.js:analysisStamp 使用的轻量写作变更指纹（不加载正文） */
export function writingAnalysisStampSummary(B, cutoff) {
  try {
    return B.db.prepare(`
      SELECT
        COUNT(*) AS count,
        SUM(CASE WHEN (json_valid(result) AND (json_type(result, '$.deleted')='true' OR json_extract(result, '$.deletedAt') IS NOT NULL OR json_extract(result, '$.state') IN ('deleted','draft') OR json_extract(result, '$.status') IN ('deleted','draft')))
                   OR (json_valid(payload) AND (json_type(payload, '$.deleted')='true' OR json_extract(payload, '$.deletedAt') IS NOT NULL OR json_extract(payload, '$.state') IN ('deleted','draft') OR json_extract(payload, '$.status') IN ('deleted','draft')))
                 THEN 1 ELSE 0 END) AS excluded
      FROM attempts
      WHERE kind='writing' AND created_at <= ?
    `).get(cutoff);
  } catch {
    return null;
  }
}
