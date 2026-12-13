// Practice records and recordings belong to the selected local learning profile.
import { createHash } from "node:crypto";
import { speakingCatalog } from "./coach/catalog.js";
import { localDate } from "./coach/strategy.js";

const HISTORY = "ui:speaking-history";
const PRACTICED = "ui:speaking-practiced";
const ANSWER_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const AUDIO_LIMIT = 8 * 1024 * 1024;
const AUDIO_TYPES = new Set(["audio/webm", "audio/ogg", "audio/mp4", "audio/wav"]);
const FORBIDDEN_KV_AUDIO_FIELDS = new Set(["audio", "recording", "audioBase64", "blob", "bytes", "audioRef"]);
const FORBIDDEN_PROTO_FIELDS = new Set(["__proto__", "prototype", "constructor"]);
const list = (value) => Array.isArray(value) ? value.filter((item) => item && typeof item === "object") : [];
const map = (value) => value && typeof value === "object" && !Array.isArray(value) ? { ...value } : {};
const time = (at) => typeof at === "string" ? Date.parse(at) : NaN;
const bandOf = (value) => Number.isFinite(value) && value > 0 && value <= 9 ? value : null;
const byNewest = (a, b) => (time(b.at) || 0) - (time(a.at) || 0);

export function hasSpeakingAudioTable(db) {
  return Boolean(db?.prepare?.("SELECT 1 FROM sqlite_master WHERE type='table' AND name='speaking_audio'")?.get());
}

function stripForbiddenAudioDeep(value, depth = 0) {
  if (depth > 8 || !value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => stripForbiddenAudioDeep(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (FORBIDDEN_PROTO_FIELDS.has(k) || FORBIDDEN_KV_AUDIO_FIELDS.has(k)) continue;
    if (v === undefined) continue;
    out[k] = stripForbiddenAudioDeep(v, depth + 1);
  }
  return out;
}

function sanitizeLegacySpeakingItem(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  return stripForbiddenAudioDeep(item, 0);
}

function canonicalSpeakingJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonicalSpeakingJson(v))).join(",")}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalSpeakingJson(value[k])}`).join(",")}}`;
}

function pastedSpeakingKey(item) {
  return createHash("sha256").update(canonicalSpeakingJson([
    item?.at ?? "",
    item?.part ?? 0,
    item?.question ?? "",
    item?.transcript ?? "",
    item?.source ?? "",
    item?.band ?? null,
    item?.feedback ?? "",
    item?.scope ?? null
  ])).digest("hex");
}

export function initSpeakingDb(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS speaking_audio (
    id TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL
  )`);
}

function remember(practiced, key, value, { preserveBand = false } = {}) {
  if (!key || !Number.isFinite(time(value?.at))) return;
  const previous = Object.hasOwn(practiced, key) ? practiced[key] : null;
  if (previous && time(previous.at) > time(value.at)) return;
  const next = preserveBand && value?.band == null && previous?.band != null
    ? { ...value, band: previous.band }
    : value;
  Object.defineProperty(practiced, key, { value: next, enumerable: true, configurable: true, writable: true });
}

// The old whole-value API is still used by the paste-back flow. A stale reading
// of either key must not erase an in-app attempt written in the meantime.
export function writeSpeakingKv(backend, key, value) {
  if (key === HISTORY && Array.isArray(value)) {
    const current = list(backend.kvGet(HISTORY, []));
    const native = current.filter((item) => ANSWER_ID.test(item.id ?? ""));
    const incomingLegacy = list(value)
      .filter((item) => !ANSWER_ID.test(item.id ?? ""))
      .map(sanitizeLegacySpeakingItem)
      .filter(Boolean);
    const existingLegacy = current.filter((item) => !ANSWER_ID.test(item.id ?? ""));
    const legacy = [...incomingLegacy, ...existingLegacy];
    const uniqueMap = new Map();
    for (const item of legacy) {
      const k = canonicalSpeakingJson(item);
      if (!uniqueMap.has(k)) uniqueMap.set(k, item);
    }
    const unique = [...uniqueMap.values()];
    backend.kvSet(key, [...native, ...unique].sort(byNewest));
  } else if (key === PRACTICED && value && typeof value === "object" && !Array.isArray(value)) {
    const practiced = map(backend.kvGet(PRACTICED, {}));
    for (const [id, item] of Object.entries(value)) remember(practiced, id, item, { preserveBand: true });
    backend.kvSet(key, practiced);
  } else {
    backend.kvSet(key, value);
  }
}

// Incremental paste-back append: atomically merges one sanitized pasted feedback
// record into ui:speaking-history (preserving all native/legacy/other-source rows
// without deleting history) and optionally marks practicedKeys preserving bands.
export function appendSpeakingFeedback(backend, rawRecord, { practicedKeys } = {}) {
  const sanitized = sanitizeLegacySpeakingItem(rawRecord);
  if (!sanitized || !Number.isFinite(time(sanitized.at))) return null;
  const keys = Array.isArray(practicedKeys)
    ? [...new Set(practicedKeys.filter((k) => typeof k === "string" && k.length > 0))]
    : [];
  const run = () => {
    const current = list(backend.kvGet(HISTORY, []));
    const incomingKey = pastedSpeakingKey(sanitized);
    let deduplicated = false;
    let matchedCount = 0;
    let firstMatched = null;
    let mergedRecord = sanitized;
    const next = [];
    for (const item of current) {
      const isNative = ANSWER_ID.test(item.id ?? "");
      const isPastedItem = !isNative && (item.part === 0 || (typeof item.source === "string" && item.source !== "app-ai"));
      if (isPastedItem && pastedSpeakingKey(item) === incomingKey) {
        deduplicated = true;
        matchedCount += 1;
        if (!firstMatched) firstMatched = item;
        const merged = { ...mergedRecord };
        if (merged.band == null && item.band != null) merged.band = item.band;
        if (merged.grade == null && item.grade != null) merged.grade = item.grade;
        if ((!merged.transcript || !String(merged.transcript).trim()) && typeof item.transcript === "string" && item.transcript.trim()) {
          merged.transcript = item.transcript;
        }
        if (merged.source == null && item.source != null) merged.source = item.source;
        if (merged.feedback == null && item.feedback != null) merged.feedback = item.feedback;
        if (merged.scope == null && item.scope != null) merged.scope = item.scope;
        mergedRecord = merged;
        continue;
      }
      next.push(item);
    }
    const unchanged = deduplicated && matchedCount === 1 && firstMatched &&
      canonicalSpeakingJson(firstMatched) === canonicalSpeakingJson(mergedRecord);
    if (!unchanged) {
      next.unshift(mergedRecord);
      next.sort(byNewest);
      backend.kvSet(HISTORY, next);
    }
    let practicedOut;
    if (keys.length) {
      const practiced = map(backend.kvGet(PRACTICED, {}));
      practicedOut = {};
      for (const k of keys) {
        remember(practiced, k, { at: mergedRecord.at, band: null }, { preserveBand: true });
        if (Object.hasOwn(practiced, k)) practicedOut[k] = practiced[k];
      }
      backend.kvSet(PRACTICED, practiced);
    }
    return {
      saved: true,
      deduplicated,
      at: mergedRecord.at,
      ...(practicedOut ? { practiced: practicedOut } : {})
    };
  };
  return typeof backend.db?.transaction === "function" ? backend.db.transaction(run)() : run();
}

function room(value, max) {
  return typeof value === "string" && value.length <= max;
}

export function saveSpeakingAnswer(backend, input, now = new Date()) {
  const { id, questionId, question, part, topicId, setId, transcript, audio, grade } = input ?? {};
  if (typeof id !== "string" || !ANSWER_ID.test(id) || !room(questionId, 4096) || !questionId.trim() ||
    !room(question, 4000) || !question.trim() || ![1, 2, 3].includes(part) ||
    (topicId != null && !room(topicId, 250)) || (setId != null && !room(setId, 250)) ||
    (transcript != null && !room(transcript, 160_000))) return null;
  let recording;
  if (audio != null) {
    if (!hasSpeakingAudioTable(backend.db)) return null;
    const mime = audio.mime?.split?.(";")[0];
    if (!AUDIO_TYPES.has(mime) || !room(audio.data, Math.ceil(AUDIO_LIMIT / 3) * 4) ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(audio.data)) return null;
    const data = Buffer.from(audio.data, "base64");
    if (!data.length || data.length > AUDIO_LIMIT) return null;
    recording = { mime, data };
  }
  if (grade != null && (!bandOf(grade.overallBand) || !transcript?.trim())) return null;
  return backend.db.transaction(() => {
    const current = list(backend.kvGet(HISTORY, []));
    const previous = current.find((item) => item.id === id);
    if (previous && (previous.questionId !== questionId || previous.part !== part)) return null;
    const answer = transcript ?? previous?.transcript ?? "";
    if (!answer.trim() && !recording && !previous?.audioRef) return null;
    const scored = grade ?? (previous?.transcript === answer ? previous.grade : null) ?? null;
    const record = {
      id, at: previous?.at ?? now.toISOString(), questionId, question, part, topicId, setId, transcript: answer,
      audioRef: recording || previous?.audioRef ? id : undefined, band: bandOf(scored?.overallBand), grade: scored
    };
    if (recording) {
      backend.db.prepare("INSERT OR IGNORE INTO speaking_audio (id, mime, data) VALUES (?, ?, ?)")
        .run(id, recording.mime, recording.data);
    }
    const practiced = map(backend.kvGet(PRACTICED, {}));
    remember(practiced, questionId, { at: record.at, band: record.band });
    backend.kvSet(HISTORY, [record, ...current.filter((item) => item.id !== id)].sort(byNewest));
    backend.kvSet(PRACTICED, practiced);
    return record;
  })();
}

function isAudioSyncStateSafe(sync) {
  if (!sync) return true;
  if (sync.disposed) return false;
  const p = sync.persisted || {};
  if (p.pendingClearAccountId || p.unattributedBlocked || sync.unattributedIsolationBlocked) return false;
  if (sync.unattributedAtStartup && !p.boundAccountId) return false;
  if (sync.inAccountSwitch) return false;
  const acc = sync.account;
  if (acc && Object.prototype.hasOwnProperty.call(acc, "session")) {
    const s = acc.session;
    const rawId = s && typeof s === "object" ? s.user?.id : null;
    const uid = (Number.isInteger(rawId) || (typeof rawId === "string" && rawId.trim() !== "")) ? String(rawId).trim() : null;
    if (p.boundAccountId && (!uid || uid !== p.boundAccountId)) return false;
    if (!p.boundAccountId && p.pendingOfflineAccountId && uid && uid !== p.pendingOfflineAccountId) return false;
  }
  return true;
}

export function readSpeakingAudio(backend, id) {
  if (typeof id !== "string" || !ANSWER_ID.test(id)) return null;
  if (!hasSpeakingAudioTable(backend.db)) return undefined;
  if (!isAudioSyncStateSafe(backend.sync)) return undefined;
  // 音频仅允许归属当前活跃库 ui:speaking-history 中显式匹配的本账号记录读取
  const owned = list(backend.kvGet(HISTORY, [])).some((item) => item.id === id && item.audioRef === id);
  if (!owned) return undefined;
  return backend.db.prepare("SELECT mime, data FROM speaking_audio WHERE id=?").get(id);
}

// Match old text-only grades only when the prompt identifies a single question.
// Three v8 prompts were edited in v9 while retaining their original IDs.
const OLD_PROMPTS = {
  "p1x-art-q4": "Should schools teach art?",
  "p1x-history-q4": "How do you think learning history helps people today?",
  "p1x-saving-energy-q4": "Would you say people in your area are becoming more aware of how much energy they use?"
};
const normalizePrompt = (value) => typeof value === "string"
  ? value.normalize("NFKC").toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim().replace(/[?.!]+$/, "") : "";

export function speakingQuestions(backend, plan) {
  const keyed = new Map();
  const aliases = new Map();
  const prompts = new Map();
  function add(question, scope = {}) {
    if (!question.key || keyed.has(question.key)) return;
    const q = { ...question, ...scope };
    keyed.set(q.key, q);
    for (const prompt of new Set([normalizePrompt(q.text), normalizePrompt(OLD_PROMPTS[q.key])])) {
      if (!prompt) continue;
      const matches = prompts.get(prompt) ?? [];
      matches.push(q);
      prompts.set(prompt, matches);
    }
  }
  for (const item of speakingCatalog(backend.packs)) {
    const scope = item.legacy ? { setId: item.id } : { topicId: item.id };
    for (const question of item.questions) add(question, scope);
  }
  // Old plans are the only remaining catalog for tasks whose packs are no longer installed.
  for (const { tasks } of plan?.days ?? []) for (const { kind, target } of tasks) {
    if (kind !== "speaking") continue;
    const scope = target?.speakingSetId ? { setId: target.speakingSetId } : { topicId: target?.speakingTopicId };
    for (const q of target?.speakingQuestions ?? []) {
      if (!q?.key) continue;
      const known = resolve(q.key, q.text, q.part, scope);
      if (known) aliases.set(q.key, known);
      else add(q, scope);
    }
  }
  const getQuestion = (key) => keyed.get(key) ?? aliases.get(key);
  function candidates(question, part, { topicId, setId } = {}) {
    return (prompts.get(normalizePrompt(question)) ?? []).filter((q) =>
      (!part || !q.part || q.part === part) && (!setId || q.setId === setId) && (!topicId || q.topicId === topicId));
  }
  function resolve(key, question, part, scope) {
    const known = keyed.get(key) ?? aliases.get(key);
    if (known) return known;
    const matches = candidates(question, part, scope);
    return matches.length === 1 ? matches[0] : undefined;
  }
  return { get: getQuestion, resolve, candidates };
}

function matchHistory(questions, item, practiced) {
  if (item.part === 0 || (!item.questionId && !item.transcript?.trim?.() && !bandOf(item.band))) return;
  const known = questions.resolve(item.questionId, item.question, item.part, item);
  if (known || item.questionId) return known;
  const day = localDate(new Date(item.at));
  const withMarker = questions.candidates(item.question, item.part, item)
    .filter(({ key }) => practiced[key]?.at && localDate(new Date(practiced[key].at)) === day);
  return withMarker.length === 1 ? withMarker[0] : undefined;
}

export function speakingHistory(backend) {
  return list(backend.kvGet(HISTORY, [])).filter((item) => Number.isFinite(time(item.at))).map((item) => {
    // Older feedback and scores have no ID. Derive it from the stored row so
    // reading, reordering, or re-saving history doesn't require a migration.
    if (typeof item.id === "string" && item.id) return item;
    return { ...item, id: `spk-legacy-${createHash("sha256").update(JSON.stringify(item)).digest("hex")}` };
  });
}

export function speakingState(backend, plan) {
  const questions = speakingQuestions(backend, plan);
  const storedPracticed = map(backend.kvGet(PRACTICED, {}));
  const practiced = {};
  const marks = [];
  for (const [key, value] of Object.entries(storedPracticed)) {
    if (!Number.isFinite(time(value?.at))) continue;
    const q = questions.get(key);
    const questionId = q?.key ?? key;
    marks.push({ ...value, questionId, question: q?.text ?? key, part: q?.part ?? 0,
      topicId: q?.topicId, setId: q?.setId, legacy: true });
    remember(practiced, questionId, value);
  }
  const history = speakingHistory(backend).map((item) => {
    const q = matchHistory(questions, item, practiced);
    return q ? { ...item, questionId: q.key, topicId: q.topicId ?? item.topicId, setId: q.setId ?? item.setId } : item;
  });
  for (const item of history) {
    if (item.questionId) remember(practiced, item.questionId, { at: item.at, band: item.band });
  }
  const perDay = (item) => `${item.questionId}:${localDate(new Date(item.at))}`;
  const covered = new Set(history.filter((item) => item.questionId).map(perDay));
  const remaining = new Map();
  for (const mark of marks.sort(byNewest)) {
    const key = perDay(mark);
    if (!covered.has(key) && !remaining.has(key)) remaining.set(key, mark);
  }
  return { questions, practiced, history, marks, visibleHistory: [...history, ...remaining.values()].sort(byNewest) };
}
