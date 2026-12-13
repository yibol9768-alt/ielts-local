import crypto from "node:crypto";
import { guardDesktopProtectedRead, vocabRoutes } from "./vocabStore.js";
import { collectDeletedWritingIds, isLightWritingRowDeleted, isLightWritingRowDraft, reconcileWritingHistory, WRITING_ATTEMPT_META_SQL } from "./coach/writingRecords.js";

const EXAM_GRADING_VERSION = 1;

export function nowIso() { return new Date().toISOString(); }
function newId(prefix) { return `${prefix}${Date.now().toString(36)}${crypto.randomBytes(4).toString("hex")}`; }
export function normPath(p) {
  let s = String(p || "/").replace(/\/{2,}/g, "/");
  if (s.length > 1) s = s.replace(/\/+$/, "");
  return s;
}
export function safeJson(s, fallback = null) { try { return JSON.parse(s); } catch { return fallback; } }
export function ok(data) { return { code: "200", data, msg: "OK" }; } // 与线上信封一致（code 是字符串）
export function fail(code, msg, data = null) { return { code, msg, data }; }
function normAnswer(s) {
  return String(s ?? "").normalize("NFKC").toLowerCase().replace(/[‘’`]/g, "'").replace(/[\s ]+/g, " ").replace(/^[\s.,;:!?"']+|[\s.,;:!?"']+$/g, "").trim();
}
// localapp: 阅读、听力交卷只忽略首尾空白和大小写，保留词间空白、标点和字符宽度。
function normalizeExamAnswer(s) { return String(s ?? "").trim().toLowerCase(); }
function answerAlternatives(right) {
  if (Array.isArray(right)) return right.flatMap(answerAlternatives);
  return String(right ?? "").split("|").map(normalizeExamAnswer).filter(Boolean);
}
const TFNG = { t: "true", f: "false", ng: "not given", y: "yes", n: "no" };
function canonical(s) { const n = normAnswer(s); return TFNG[n] || n; }

export function initLearningDb(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS attempts (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, unit_id TEXT, channel TEXT,
      created_at TEXT NOT NULL, elapsed_seconds INTEGER, correct INTEGER, total INTEGER, graded INTEGER,
      payload TEXT, result TEXT);
    CREATE INDEX IF NOT EXISTS attempts_unit ON attempts(unit_id, created_at);
    CREATE TABLE IF NOT EXISTS question_notes (
      scope TEXT NOT NULL, question_id TEXT NOT NULL, content TEXT, revision INTEGER, updated_at TEXT,
      unit_id TEXT, PRIMARY KEY(scope, question_id));
    CREATE TABLE IF NOT EXISTS tags (
      id TEXT PRIMARY KEY, mode TEXT, display_name TEXT, visible INTEGER DEFAULT 1, created_at TEXT, sort_no INTEGER);
    CREATE TABLE IF NOT EXISTS tag_questions (
      tag_id TEXT NOT NULL, question_id TEXT NOT NULL, created_at TEXT, PRIMARY KEY(tag_id, question_id));
    CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT, updated_at TEXT);
  `);
}

export class LearningCore {
  constructor(userId) { this.userId = userId; }
  resetIndexes() { this.qIndex = null; this.metaIndex = null; this.vocabCache = null; }
  kvGet(k, d = null) { const r = this.db.prepare("SELECT v FROM kv WHERE k=?").get(k); return r ? safeJson(r.v, d) : d; }
  kvSet(k, v) { this.db.prepare("INSERT INTO kv(k,v,updated_at) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, updated_at=excluded.updated_at").run(k, JSON.stringify(v), nowIso()); }

  replayData(method, p, query = {}, body) {
    const env = this.contentEnvelope(method, p, query, body);
    if (!env) return undefined;
    const parsed = this.overlayProgress(this.adaptContent(env));
    return parsed && typeof parsed === "object" && "code" in parsed && "data" in parsed ? parsed.data : parsed;
  }
  // 回放的原始信封（URL 已改写、已叠加本地做题进度）
  replayEnvelope(method, p, query = {}, body) {
    const env = this.contentEnvelope(method, p, query, body);
    return env ? this.overlayProgress(this.adaptContent(env)) : null;
  }
  // 线上目录里的“我的进度”字段是按账号算的，匿名导出时为空；用本地做题记录补上
  progressMap() {
    const rows = this.db.prepare(`
      SELECT id, kind, unit_id, channel, created_at, elapsed_seconds, correct, total, graded, ${WRITING_ATTEMPT_META_SQL}
      FROM attempts WHERE kind IN ('exam','writing') ORDER BY created_at ASC
    `).all();
    const deletedWritingIds = collectDeletedWritingIds(this);
    const m = new Map();
    for (const r of rows) {
      if (r.kind === "writing" && (deletedWritingIds.has(String(r.id || "").trim()) || isLightWritingRowDeleted(r) || isLightWritingRowDraft(r))) {
        continue;
      }
      m.set(r.unit_id, r); // 后写覆盖 → 最新一次
    }
    return m;
  }
  overlayProgress(obj) {
    const prog = this.progressMap();
    const albumDone = this.albumCompletion(prog);
    const walk = (o) => {
      if (Array.isArray(o)) { o.forEach(walk); return; }
      if (!o || typeof o !== "object") return;
      // 匿名导出的数据带 viewer:"anonymous"，前端会据此当成未登录（词表/听写页显示“去登录”）
      if (o.viewer === "anonymous") o.viewer = "authenticated";
      if ("progressStatus" in o) {
        const r = prog.get(String(o.unitId ?? o.id ?? ""));
        if (r) Object.assign(o, unitProgressFields(r));
      }
      if ("completedUnitCount" in o && "unitCount" in o && albumDone.has(String(o.id))) {
        o.completedUnitCount = albumDone.get(String(o.id));
        if ("progressPercent" in o && o.unitCount) o.progressPercent = Math.round((o.completedUnitCount / o.unitCount) * 100);
      }
      for (const v of Object.values(o)) if (v && typeof v === "object") walk(v);
    };
    walk(obj);
    return obj;
  }
  // 单元元数据（标题、平均正确率、所属专辑）：扫描回放的 albums/{id}/units
  unitMeta(unitId) {
    if (!this.metaIndex) {
      this.metaIndex = new Map();
      for (const { albumId, row } of this.content.albumUnitRows()) {
        const id = String(row.id ?? row.unitId ?? "");
        if (id && !this.metaIndex.has(id)) this.metaIndex.set(id, { ...row, albumId: row.albumId ?? albumId });
      }
    }
    return this.metaIndex.get(String(unitId)) || null;
  }
  albumCompletion(prog) {
    const out = new Map();
    for (const unitId of prog.keys()) {
      const meta = this.unitMeta(unitId);
      if (meta?.albumId) out.set(String(meta.albumId), (out.get(String(meta.albumId)) || 0) + 1);
    }
    return out;
  }

  // ---------- 标准答案：data/answers/<unitId>.json
  // E 的格式（exporter/answers.mjs，来源=线上 review）：{unitId, source:"review", questions:{<questionId>:{qNumber,partId,groupId,type,rightAnswer}}}
  // 兼容旧测试格式：items[] / byQuestionNumber / byQuestionId；都没有时看卷面自带的 rightAnswer（线上卷面为 null）。
  getAnswers(unitId) {
    const out = { unitId: String(unitId), available: false, byQuestionId: {}, byNumber: {}, source: null };
    const j = this.content.answersJson(unitId);
    if (j) {
      out.resultId = j.resultId; // localapp: 可从导出的 review 读取该单元的 Part 元数据。
      for (const [qid, v] of Object.entries(j.questions || {})) addAnswer(out, { questionId: qid, ...(v && typeof v === "object" ? v : { rightAnswer: v }) });
      const items = Array.isArray(j.items) ? j.items : Array.isArray(j) ? j : [];
      for (const it of items) addAnswer(out, it);
      for (const [num, v] of Object.entries(j.byQuestionNumber || j.byNumber || {})) addAnswer(out, { qNumber: num, ...(typeof v === "object" ? v : { rightAnswer: v }) });
      for (const [qid, v] of Object.entries(j.byQuestionId || {})) addAnswer(out, { questionId: qid, ...(typeof v === "object" ? v : { rightAnswer: v }) });
      out.source = j.source || "answers-file";
    } else {
      const exam = this.getExam(unitId);
      for (const part of exam?.parts || []) for (const g of part.groups || []) for (const q of g.questions || []) {
        const ra = q.rightAnswer ?? q.correctAnswer;
        if (ra != null && ra !== "") addAnswer(out, { questionId: q.id, qNumber: q.qNumber, rightAnswer: ra });
      }
      if (out.available) out.source = "exam-payload";
    }
    return out;
  }
  // questionId -> 所在卷面题目（懒加载，扫描回放索引里的 /units/{id}/exam）
  findQuestion(qid) {
    if (!this.qIndex) {
      this.qIndex = new Map();
      for (const unitId of this.content.unitIds()) {
        const exam = this.getExam(unitId);
        for (const part of exam?.parts || []) for (const g of part.groups || []) for (const q of g.questions || [])
          if (q.id != null) this.qIndex.set(String(q.id), { unitId, partId: part.id, groupId: g.id, question: q, audioUrl: part.audioUrl });
      }
    }
    return this.qIndex.get(String(qid)) || null;
  }
  getExam(unitId) {
    const d = this.replayData("GET", `/practice/v1/units/${unitId}/exam`, {});
    if (!d) return null;
    return d.parts ? d : d.data?.parts ? d.data : d.result?.parts ? d.result : d;
  }
}
function addAnswer(out, it) {
  if (!it) return;
  const ra = it.rightAnswer ?? it.correctAnswer ?? it.answer;
  if (ra == null || ra === "") return;
  const right = Array.isArray(ra) ? ra.join("|") : String(ra);
  const rec = { rightAnswer: right, alternatives: answerAlternatives(it.accept ?? right), sentenceIndex: it.sentenceIndex }; // localapp: AI 回退使用答案文件的定位句
  out.available = true;
  if (it.questionId != null && it.questionId !== "") out.byQuestionId[String(it.questionId)] = rec;
  if (it.qNumber != null && it.qNumber !== "") out.byNumber[String(it.qNumber)] = rec;
}
function lookupAnswer(answers, q) {
  if (!answers?.available) return null;
  return (q.id != null && answers.byQuestionId[String(q.id)]) || answers.byNumber[String(q.qNumber)] || null;
}

// localapp: 多选正确选项按标准答案归位。同一个选项重复填写时，只能填满一个对应位置。
function alignMultipleChoice(entries) {
  for (const entry of entries) {
    if (!entry.answer) continue;
    while (entry.normalized && !entry.answer.alternatives.includes(entry.normalized)) {
      const target = entries.find((other) => other.answer?.alternatives.includes(entry.normalized) &&
        !other.answer.alternatives.includes(other.normalized));
      if (!target) break;
      [entry.userAnswer, target.userAnswer] = [target.userAnswer, entry.userAnswer];
      [entry.normalized, target.normalized] = [target.normalized, entry.normalized];
    }
  }
}

// localapp: 线上 review 的 state 为 "1"（对）、"2"（错）或 "0"（留空），只有答对得 1 分。
// 没有标准答案时，state、rightAnswer 和 score 都用 null，供前端显示“未判分”。
function gradeExam(exam, submit, answers, attemptId, unitId) {
  const userByNumber = {}, bookmarked = {};
  for (const p of submit?.parts || []) for (const g of p.groups || []) for (const q of g.questions || []) {
    userByNumber[String(q.qNumber)] = q.userAnswer ?? "";
    bookmarked[String(q.qNumber)] = !!q.bookmarked;
  }
  let correct = 0, total = 0, n = 0;
  const details = [];
  const parts = (exam?.parts || []).map((part) => ({
    ...part,
    groups: (part.groups || []).map((g) => {
      const qs = Array.isArray(g.questions) ? g.questions : [];
      const entries = qs.map((q) => {
        const userAnswer = String(userByNumber[String(q.qNumber)] ?? "");
        return { userAnswer, normalized: normalizeExamAnswer(userAnswer), answer: lookupAnswer(answers, q) };
      });
      if (g.type === "multiple-choice" && entries.length > 1) alignMultipleChoice(entries);
      return {
        ...g,
        questions: qs.map((q, i) => {
          const { userAnswer, normalized, answer } = entries[i];
          let state = null;
          let score = null;
          if (answer) {
            const matched = answer.alternatives.includes(normalized);
            state = matched ? "1" : normalized ? "2" : "0";
            score = matched ? 1 : 0;
            total += 1;
            correct += score;
          }
          n += 1;
          const row = { ...q, bookmarked: !!bookmarked[String(q.qNumber)], rightAnswer: answer?.rightAnswer ?? null, state, userAnswer };
          details.push({
            attemptId, bookmarked: row.bookmarked, id: `${attemptId}-${n}`, partId: part.id, qNumber: q.qNumber, questionGroupId: q.questionGroupId ?? g.id,
            questionId: q.id, rightAnswer: row.rightAnswer, score, state, type: q.type ?? g.type, unitId, userAnswer
          });
          return row;
        })
      };
    })
  }));
  return { parts, details, correct, total, questionCount: n, graded: total > 0 };
}

export function buildRoutes(B, desktop) {
  const R = [];
  const on = (method, pattern, fn) => {
    const keys = [];
    const re = new RegExp("^" + pattern.replace(/\{(\w+)\}/g, (_, k) => { keys.push(k); return "([^/]+)"; }) + "$");
    R.push({ method, re, keys, fn, pattern });
  };
  desktop?.auth(on);

  // ---- 运行模式 / 维护 / 权限 / 更新
  on("GET", "/practice/v1/runtime-mode", () => ok({ mode: "online", effectiveMode: "online", packReady: false, reason: "localapp", packReadiness: {}, updatedAt: "", updatedBy: "localapp" }));
  on("GET", "/practice/v1/maintenance/status", () => ({ code: 200, msg: "ok", schemaVersion: 1, environment: "local", active: false, accessAllowedDuringMaintenance: true, revision: 0, data: { active: false, accessAllowedDuringMaintenance: true } }));
  on("GET", "/practice/v1/me/feature-entitlements", () => ok({
    entitlements: { mixed_practice: true, high_frequency_more_rows: true, share_access: true },
    features: ["mixed_practice", "high_frequency_more_rows", "share_access"].map((featureCode) => ({ featureCode, enabled: true }))
  }));
  on("GET", "/practice/v1/me/entitlement-proof-submissions/current", () => ok({ status: "approved", entitled: true, submission: null }));
  for (const p of ["/practice/v1/me/entitlement-proof-upload-intents", "/practice/v1/me/entitlement-proof-submissions", "/practice/v1/me/entitlement-proof-upload-sessions/cancel"])
    on("POST", p, () => fail("401", "ENTITLEMENT_PROOF_ALREADY_ENTITLED", { error: "ENTITLEMENT_PROOF_ALREADY_ENTITLED" }));
  desktop?.policy(on);
  on("GET", "/practice/v1/client-info-banners", (c) => c.replayOr(() => ok({ list: [] })));

  // ---- 交卷 / 判分 / 解析
  on("POST", "/practice/v1/attempts", (c) => ok(submitExamAttempt(B, c.body, c.legacyPause))); // localapp: 暂停扣时
  on("GET", "/practice/v1/results/{id}/review", (c) => {
    const r = buildReview(B, c.params.id);
    return r ? ok(r) : fail("40404", "result not found");
  });
  on("GET", "/practice/v1/results/{id}", (c) => {
    const a = getAttempt(B, c.params.id);
    return a ? ok(attemptSummary(a)) : fail("40404", "result not found");
  });
  on("GET", "/practice/v1/me/part-attempts", (c) => ok(listPartAttempts(B, c.query)));
  on("GET", "/practice/v1/unit-status", (c) => {
    const d = c.replayData();
    if (d !== undefined) return ok(d); // 已叠加本地进度
    return ok({ list: unitStatus(B, c.query) });
  });
  on("GET", "/practice/v1/question-analysis", (c) => c.replayOr(() => ok(questionAnalysis(B, c.query))));
  on("GET", "/practice/v1/parts/{partId}/sentence-translations", (c) => c.replayOr(() => ok({ hasTranslations: false, translations: [] })));
  on("POST", "/practice/v1/dictionary/lookup", (c) => c.replayOr(() => ok({ found: false, query: c.body?.query ?? "", entries: [] })));
  on("POST", "/practice/v1/dictionary/match", (c) => c.replayOr(() => ok({ matches: [] })));
  on("GET", "/practice/v1/highlights", (c) => ok(B.kvGet(`highlights:${c.query.unitId || ""}`, [])));
  on("POST", "/practice/v1/highlights", (c) => { B.kvSet(`highlights:${c.body?.unitId || ""}`, c.body); return ok(true); });

  desktop?.packs(on);

  vocabRoutes(B, on, ok, fail); // localapp: 背单词：词书读取、学习记录、真题例句

  // ---- 组卷
  on("POST", "/practice/v1/mixed-practice/compose", (c) => composeMixed(B, c.body));
  on("POST", "/practice/v1/mixed-practice/manual-compositions", (c) => composeManual(B, c.body));
  on("GET", "/practice/v1/mixed-practice/compositions/history", () => ok({ list: B.db.prepare("SELECT * FROM attempts WHERE kind='mixed' ORDER BY created_at DESC").all().map((r) => ({ compositionId: r.unit_id, attemptId: r.id, channel: r.channel, submittedAt: fmtTime(r.created_at) })) }));
  on("GET", "/practice/v1/mixed-practice/compositions/{id}/exam", (c) => { const e = compositionExam(B, c.params.id); return e ? ok(e) : fail("40404", "MIXED_PRACTICE_COMPOSITION_NOT_FOUND"); });
  on("POST", "/practice/v1/mixed-practice/compositions/{id}/attempts", (c) => submitMixed(B, c.params.id, c.body, c.legacyPause)); // localapp: 暂停扣时
  on("GET", "/practice/v1/mixed-practice/compositions/{id}/review", (c) => { const r = mixedReview(B, c.params.id, c.query?.attemptId); return r ? ok(r) : fail("40404", "MIXED_PRACTICE_REVIEW_NOT_READY"); });

  // ---- 生词批注 / 收藏（解析页）
  on("GET", "/practice/v1/review-dictionary/state", (c) => {
    const st = B.kvGet("review-dictionary", { annotations: [], favorites: [] });
    const f = (x) => (!c.query.attemptId || String(x.attemptId ?? "") === String(c.query.attemptId)) && (!c.query.partId || String(x.partId ?? "") === String(c.query.partId));
    return ok({ annotations: st.annotations.filter(f), favorites: st.favorites });
  });
  on("PUT", "/practice/v1/review-dictionary/annotations", (c) => {
    const st = B.kvGet("review-dictionary", { annotations: [], favorites: [] });
    const a = { id: c.body?.id || newId("ann"), createdAt: nowIso(), ...c.body };
    st.annotations = st.annotations.filter((x) => x.id !== a.id).concat(a);
    B.kvSet("review-dictionary", st); return ok(a);
  });
  on("POST", "/practice/v1/review-dictionary/annotations/remove", (c) => {
    const st = B.kvGet("review-dictionary", { annotations: [], favorites: [] });
    const ids = new Set((c.body?.ids || []).map(String));
    st.annotations = st.annotations.filter((x) => !ids.has(String(x.id)));
    B.kvSet("review-dictionary", st); return ok({ removed: ids.size });
  });
  on("PUT", "/practice/v1/review-dictionary/favorites", (c) => {
    const st = B.kvGet("review-dictionary", { annotations: [], favorites: [] });
    const key = String(c.body?.headword ?? c.body?.word ?? c.body?.query ?? "");
    st.favorites = st.favorites.filter((x) => String(x.headword ?? x.word ?? x.query ?? "") !== key);
    if (c.body?.favorite !== false) st.favorites.push({ ...c.body, createdAt: nowIso() });
    B.kvSet("review-dictionary", st); return ok({ favorite: c.body?.favorite !== false });
  });
  on("GET", "/practice/v1/review-dictionary/wordlist", () => {
    const st = B.kvGet("review-dictionary", { annotations: [], favorites: [] });
    const hidden = new Set(B.kvGet("review-dictionary:hidden", []));
    return ok({ list: st.annotations.map((a) => ({ ...a, hidden: hidden.has(String(a.id)) })), nextCursor: null, hasMore: false });
  });
  on("PUT", "/practice/v1/review-dictionary/wordlist/hidden", (c) => {
    const hidden = new Set(B.kvGet("review-dictionary:hidden", []));
    for (const id of c.body?.ids || [c.body?.id]) if (id != null) (c.body?.hidden === false ? hidden.delete(String(id)) : hidden.add(String(id)));
    B.kvSet("review-dictionary:hidden", [...hidden]); return ok(true);
  });

  // ---- 写作
  on("GET", "/practice/v1/units/writing/attempts", (c) =>
    guardDesktopProtectedRead(B, c.query, () => ({ list: listWritingHistory(B), reconciled: true }), ok, fail)
  );
  on("GET", "/practice/v1/units/writing/attempts/latest", (c) => ok(latestWriting(B, c.query.unitId)));
  on("POST", "/practice/v1/units/writing/attempts/draft", (c) => { B.kvSet(`writing-draft:${c.body?.unitId}`, c.body); return ok({ saved: true, savedAt: nowIso() }); });
  on("POST", "/practice/v1/units/writing/attempts/submit", (c) => ok(submitWriting(B, c.body, c.legacyPause))); // localapp: 暂停扣时
  on("GET", "/practice/v1/units/writing/attempts/{id}/review", (c) => {
    const r = writingReview(B, c.params.id);
    return r ? ok(r) : fail("40404", "attempt not found");
  });
  on("GET", "/practice/v1/units/writing/{unitId}", (c) => {
    if (["albums", "attempts"].includes(c.params.unitId)) return c.replayOr(() => null);
    const d = c.replayData();
    if (d === undefined) return null;
    return ok(d); // 草稿由前端存在 localStorage；不在这里叠加 attempt，避免改变线上返回的语义
  });

  // ---- 拼写（机经词）
  on("POST", "/practice/v1/spelling-recall/units/{id}/attempts", (c) => spellingStart(B, c.params.id, c.body));
  on("GET", "/practice/v1/spelling-recall/attempts/{id}", (c) => withAttempt(B, c.params.id, (a) => ok(spellingAttemptView(B, a))));
  on("POST", "/practice/v1/spelling-recall/attempts/{id}/answers", (c) => withAttempt(B, c.params.id, (a) => spellingAnswer(B, a, c.body)));
  on("POST", "/practice/v1/spelling-recall/attempts/{id}/finish", (c) => withAttempt(B, c.params.id, (a) => spellingFinish(B, a)));
  on("GET", "/practice/v1/spelling-recall/attempts/{id}/review", (c) => withAttempt(B, c.params.id, (a) => spellingReview(B, a)));
  on("GET", "/practice/v1/spelling-recall/wrong-words", () => ok({ list: Object.entries(B.kvGet("spelling-wrong", {})).map(([questionId, h]) => ({ questionId, ...h[h.length - 1], wrongCount: h.length })) }));
  on("POST", "/practice/v1/spelling-recall/entry-availability", (c) => c.replayOr(() => ok({ list: (c.body?.sources || []).map((s) => ({ ...s, available: true })) })));

  // ---- 听力生词本 / 听写
  on("GET", "/practice/v1/listening/vocabulary/availability", (c) => c.replayOr(() => {
    const v = B.replayData("GET", "/practice/v1/listening/vocabulary", { limit: 1000 }) ?? B.replayData("GET", "/practice/v1/listening/vocabulary", {});
    return ok({ available: !!v, version: v?.snapshotVersion ?? "", snapshotVersion: v?.snapshotVersion ?? "", viewer: "authenticated", counts: v?.counts ?? null });
  }));
  on("GET", "/practice/v1/part-keyword-search/package", (c) => c.replayOr(() => {
    // 没录到 package 接口时，用 manifest 里 packageUrl 指向的本地媒体文件顶替
    const m = B.replayData("GET", "/practice/v1/part-keyword-search/manifest", {});
    const media = m?.packageUrl && B.readContentMedia(m.packageUrl);
    if (media === false || media === undefined) return fail("40404", "PART_KEYWORD_SEARCH_PACKAGE_MISSING");
    const j = media;
    return ok(j && typeof j === "object" && "data" in j && "code" in j ? j.data : j);
  }));
  on("GET", "/practice/v1/listening/vocabulary", (c) => c.replayOr(() => ok({ list: [], nextCursor: null, hasMore: false }), (d) => overlayVocabulary(B, d)));
  for (const flag of ["hidden", "favorite", "wrong-exclusion"])
    on("PUT", `/practice/v1/listening/vocabulary/entries/{id}/${flag}`, (c) => {
      const flags = B.kvGet("vocab-flags", {});
      const f = flags[c.params.id] || (flags[c.params.id] = {});
      const v = c.body?.[flag === "wrong-exclusion" ? "excluded" : flag] ?? c.body?.value ?? c.body?.enabled ?? true;
      f[flag] = v; B.kvSet("vocab-flags", flags); return ok({ id: c.params.id, [flag]: v });
    });
  on("GET", "/practice/v1/listening/vocabulary/entries/{id}/wrong-history", (c) => ok({ list: (B.kvGet("dictation-wrong", {})[c.params.id] || []) }));
  on("PUT", "/practice/v1/listening/vocabulary/assessment-favorites", (c) => {
    const favs = B.kvGet("assessment-favorites", {});
    const key = [c.body?.source, c.body?.questionId, c.body?.roundId, c.body?.itemId, c.body?.keyDigest].join("|");
    if (c.body?.favorite) favs[key] = { ...c.body, at: nowIso() }; else delete favs[key];
    B.kvSet("assessment-favorites", favs); return ok({ favorite: !!c.body?.favorite });
  });
  on("POST", "/practice/v1/listening/vocabulary/assessment-favorites/lookup", (c) => {
    const favs = Object.values(B.kvGet("assessment-favorites", {}));
    return ok({ list: favs });
  });
  on("POST", "/practice/v1/listening/vocabulary-dictation/rounds", (c) => dictationStart(B, c.body));
  on("GET", "/practice/v1/listening/vocabulary-dictation/rounds/{id}", (c) => withAttempt(B, c.params.id, (a) => ok(dictationRoundView(a))));
  on("POST", "/practice/v1/listening/vocabulary-dictation/rounds/{id}/answers", (c) => withAttempt(B, c.params.id, (a) => dictationAnswer(B, a, c.body)));
  on("POST", "/practice/v1/listening/vocabulary-dictation/rounds/{id}/prompted-answers", (c) => withAttempt(B, c.params.id, (a) => dictationAnswer(B, a, c.body)));
  on("POST", "/practice/v1/listening/vocabulary-dictation/wrong-rounds", (c) => ok(startGenericAttempt(B, "dictation-wrong", "", c.body, c)));
  on("GET", "/practice/v1/listening/vocabulary-dictation/wrong-rounds/{id}", (c) => withAttempt(B, c.params.id, (a) => ok(genericAttemptView(a))));
  on("GET", "/practice/v1/listening/vocabulary-dictation/wrong-groups", () => ok({ list: [] }));
  on("PUT", "/practice/v1/listening/vocabulary-dictation/items/{item}/exclusion", (c) => {
    const ex = B.kvGet("dictation-exclusions", {}); ex[c.params.item] = c.body; B.kvSet("dictation-exclusions", ex); return ok(true);
  });

  // ---- 题目笔记
  on("GET", "/practice/v1/question-notes", (c) => ok({ notes: listNotes(B, "global", c.query.questionIds) }));
  on("PUT", "/practice/v1/question-notes", (c) => saveNote(B, "global", c.body)); // localapp: 笔记 HTTP 409 响应
  on("GET", "/practice/v1/question-notes/catalog-summary", (c) => ok({ list: noteSummary(B, c.query.unitIds) }));
  on("GET", "/practice/v1/question-notes/attempt-summary", (c) => ok({ list: noteSummary(B, c.query.unitIds) }));
  on("GET", "/practice/v1/results/{id}/question-notes", (c) => ok({ notes: listNotes(B, `attempt:${c.params.id}`, c.query.questionIds) }));
  on("PUT", "/practice/v1/results/{id}/question-notes", (c) => saveNote(B, `attempt:${c.params.id}`, c.body)); // localapp: 笔记 HTTP 409 响应

  // ---- 标签（错题 / 收藏）
  on("GET", "/practice/v1/question-tags", (c) => ok({ tags: listTags(B, c.query.mode) }));
  on("POST", "/practice/v1/question-tags", (c) => ok(createTag(B, c.body)));
  on("GET", "/practice/v1/question-tags/selections", (c) => ok({ selections: tagSelections(B, c.query.questionIds) }));
  on("PUT", "/practice/v1/question-tags/{tag}", (c) => { B.db.prepare("UPDATE tags SET display_name=? WHERE id=?").run(String(c.body?.displayName ?? ""), c.params.tag); return ok(tagRow(B, c.params.tag)); });
  on("DELETE", "/practice/v1/question-tags/{tag}", (c) => { B.db.prepare("DELETE FROM tag_questions WHERE tag_id=?").run(c.params.tag); B.db.prepare("DELETE FROM tags WHERE id=?").run(c.params.tag); return ok({ deleted: true }); });
  on("PUT", "/practice/v1/question-tags/{tag}/visibility", (c) => { B.db.prepare("UPDATE tags SET visible=? WHERE id=?").run(c.body?.visible ? 1 : 0, c.params.tag); return ok(tagRow(B, c.params.tag)); });
  on("GET", "/practice/v1/question-tags/{tag}/delete-impact", (c) => ok({ tagId: c.params.tag, questionCount: B.db.prepare("SELECT COUNT(*) n FROM tag_questions WHERE tag_id=?").get(c.params.tag).n }));
  on("PUT", "/practice/v1/question-tags/{tag}/questions/{q}", (c) => { B.db.prepare("INSERT OR IGNORE INTO tag_questions(tag_id,question_id,created_at) VALUES(?,?,?)").run(c.params.tag, c.params.q, nowIso()); return ok({ tagId: c.params.tag, questionId: c.params.q, attached: true }); });
  on("DELETE", "/practice/v1/question-tags/{tag}/questions/{q}", (c) => { B.db.prepare("DELETE FROM tag_questions WHERE tag_id=? AND question_id=?").run(c.params.tag, c.params.q); return ok({ tagId: c.params.tag, questionId: c.params.q, attached: false }); });

  // ---- 做题记录 / 统计
  on("GET", "/practice/v1/me/practice-history/calendar", (c) => ok(historyCalendar(B, c.query)));
  on("GET", "/practice/v1/me/practice-history/calendar-window", (c) => ok(historyCalendar(B, c.query)));
  on("GET", "/practice/v1/me/practice-history/records", (c) => ok(historyRecords(B, c.query)));
  on("GET", "/practice/v1/me/practice-stats", (c) => ok(practiceStats(B, c.query)));

  // ---- 科普视频进度
  on("GET", "/practice/v1/kepu/videos/{id}/progress", (c) => ok(B.kvGet(`kepu:${c.params.id}`, { positionSeconds: 0, completed: false })));
  on("POST", "/practice/v1/kepu/videos/{id}/progress", (c) => { B.kvSet(`kepu:${c.params.id}`, { ...c.body, updatedAt: nowIso() }); return ok(true); });

  return R;
}

// ---------- 阅读/听力交卷
function toMs(v) { if (v == null || v === "") return null; const n = Number(v); const t = Number.isFinite(n) ? n : Date.parse(String(v)); return Number.isFinite(t) ? t : null; }
function fmtTime(iso) {
  const d = new Date(iso), p = (x) => String(x).padStart(2, "0");
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
// localapp: 仅重算仍有完整卷面和标准答案的旧交卷，保留原始作答及原来就没有答案的成绩。
export function refreshExamGrades(B) {
  const update = B.db.prepare("UPDATE attempts SET correct=?, total=?, graded=?, result=? WHERE id=?");
  B.db.transaction(() => {
    const rows = B.db.prepare("SELECT id, unit_id, payload, result FROM attempts WHERE kind='exam'").all();
    for (const row of rows) {
      const result = safeJson(row.result) ?? {};
      if (result.gradingVersion >= EXAM_GRADING_VERSION) continue;
      const exam = B.getExam(row.unit_id);
      const payload = safeJson(row.payload);
      if (!exam || !payload) continue;
      const grade = gradeExam(exam, payload, B.getAnswers(row.unit_id), row.id, row.unit_id);
      if (!grade.graded || grade.total !== grade.questionCount) continue;
      const updated = { ...result, correct: grade.correct, total: grade.total, questionCount: grade.questionCount, gradingVersion: EXAM_GRADING_VERSION };
      update.run(grade.correct, grade.total, 1, JSON.stringify(updated), row.id);
    }
  })();
}
// localapp: 新客户端提交原始起点。当前 Vue 版的嵌套时间已预先扣掉暂停。
function elapsedSeconds(body, legacyPause = false, submittedAt = Date.now()) {
  const timer = body?.timer;
  const startedAt = toMs(timer?.startedAt);
  if (startedAt == null) return null;
  const paused = body?.pausedSeconds ?? timer?.pausedSeconds;
  const adjusted = timer?.startedAtAdjusted ?? (legacyPause && body?.pausedSeconds == null);
  const deduction = adjusted || !Number.isFinite(paused) || paused < 0 ? 0 : paused;
  return Math.max(0, Math.round((submittedAt - startedAt) / 1000 - deduction));
}
function insertExamAttempt(B, unitId, body, extra = {}, elapsed = elapsedSeconds(body)) {
  const source = B.versionedExam?.(unitId, body?.contentRef);
  const exam = source ? source.exam : B.getExam(unitId);
  const answers = source ? source.answers : B.getAnswers(unitId);
  const id = newId("la");
  const g = gradeExam(exam, body, answers, id, unitId);

  // total 只算有标准答案的题；没答案的题不计入正确率
  B.db.prepare("INSERT INTO attempts(id,kind,unit_id,channel,created_at,elapsed_seconds,correct,total,graded,payload,result) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, "exam", unitId, normChannel(body?.channel ?? exam?.channel ?? ""), nowIso(), elapsed, g.correct, g.total, g.graded ? 1 : 0, JSON.stringify(body ?? {}),
      JSON.stringify({ correct: g.correct, total: g.total, questionCount: g.questionCount, ...extra, gradingVersion: EXAM_GRADING_VERSION }));
  if (source) B.captureReview(id, source.ref, buildReview(B, id, { exam, answers, grade: g }));
  return { id, graded: g };
}
function annotationSnapshotFor(B, a) {
  const ann = Array.isArray(a.payload?.annotationSnapshot?.annotations) ? a.payload.annotationSnapshot.annotations : [];
  return {
    annotations: ann, attemptId: a.id, highlightCount: ann.filter((x) => x?.type === "highlight").length, noteCount: ann.filter((x) => x?.type === "note").length,
    savedCount: ann.length, source: "attempt", status: "recorded", unitId: a.unit_id, userId: B.userId, version: 1
  };
}
function submitExamAttempt(B, body, legacyPause) {
  const unitId = String(body?.unitId ?? "");
  const { id } = insertExamAttempt(B, unitId, body, {}, elapsedSeconds(body, legacyPause));
  const a = getAttempt(B, id);
  // 线上返回 {annotationSnapshot, attemptId, resultId}
  const { source: _s, ...snap } = annotationSnapshotFor(B, a); // 交卷响应里线上没有 source 字段
  return { annotationSnapshot: snap, attemptId: id, resultId: id };
}
function getAttempt(B, id) {
  const r = B.db.prepare("SELECT * FROM attempts WHERE id=?").get(String(id));
  if (!r) return null;
  return { ...r, payload: safeJson(r.payload, {}), result: safeJson(r.result, {}) };
}
function attemptSummary(a) {
  const acc = accuracyPercent(a);
  return {
    id: a.id, resultId: a.id, attemptId: a.id, unitId: a.unit_id, channel: a.channel, kind: a.kind,
    correctCount: a.correct, totalCount: a.total, accuracy: acc, myAccuracy: acc,
    elapsedSeconds: a.elapsed_seconds, submittedAt: fmtTime(a.created_at), createdAt: fmtTime(a.created_at)
  };
}
const UNIT_PART_FIELDS = ["audioUrl", "channel", "description", "entryLabel", "entryMode", "entryUrl", "exAudioUrl", "id", "label", "memoryLinkOnly", "memoryLinkUrl", "partDescription", "partNum", "sortNo", "subtitle", "title"];
// 与线上 GET /practice/v1/results/{id}/review 同结构（字段对照见 reports/localapp.md §3.2）
function buildReview(B, id, source) {
  const a = getAttempt(B, id);
  if (!a || a.kind !== "exam") return null;
  if (!source && a.result.webReview) return B.restoreReview?.(a.result.webReview) ?? a.result.webReview;
  if (!source && B.unversionedReview) return B.unversionedReview(a);
  const exam = source?.exam ?? B.getExam(a.unit_id) ?? { parts: [] };
  const answers = source?.answers ?? B.getAnswers(a.unit_id);
  const g = source?.grade ?? gradeExam(exam, a.payload, answers, a.id, a.unit_id);
  const channel = normChannel(exam.channel ?? a.channel);
  const acc = g.total ? Math.round((g.correct / g.total) * 10000) / 100 : 0;
  // localapp: 卷面不带这三个 Part 字段，优先用已导出的同单元 review。
  const recordedParts = answers.resultId
    ? B.replayData("GET", `/practice/v1/results/${answers.resultId}/review`, {})?.unit?.parts : null;
  const { parts: _p, ...unitTop } = exam;
  const unit = {
    ...unitTop, titleZh: unitTop.titleZh ?? null,
    parts: (exam.parts || []).map((p, i) => {
      const recorded = recordedParts?.find((part) => String(part.id) === String(p.id));
      const o = recorded
        ? { displayOrder: recorded.displayOrder, partLabelOverride: recorded.partLabelOverride, partRole: recorded.partRole }
        : { displayOrder: i, partLabelOverride: null, partRole: "primary" };
      for (const k of UNIT_PART_FIELDS) if (k in p) o[k] = p[k];
      return o;
    })
  };
  const timer = a.payload?.timer || {};
  const attempt = {
    accuracy: acc, channel, correctCount: g.correct, correctness: acc, createdAt: fmtTime(a.created_at), details: g.details,
    elapsedSeconds: a.elapsed_seconds, id: a.id, parts: g.parts, result: { channel, unitId: a.unit_id }, status: "submitted",
    submittedAt: fmtTime(a.created_at), timerDurationMinutes: timer.durationMinutes ?? null, timerMode: timer.mode ?? null,
    timerStartedAt: toMs(timer.startedAt) != null ? fmtTime(toMs(timer.startedAt)) : null,
    // 线上 totalCount=题数（全部有答案）；本地只数有答案的题，没答案的题不进“错题”计数（组卷整套统计按它算）
    totalCount: g.total, unitId: a.unit_id, userId: B.userId
  };
  // noteQuestionIds：线上给的是本卷全部题目 id（笔记按作答范围存取）
  const noteQuestionIds = g.details.map((d) => String(d.questionId)).filter(Boolean);
  return {
    annotationSnapshot: annotationSnapshotFor(B, a), attempt, correctness: acc, details: g.details,
    noteQuestionIds, noteScope: "attempt", parts: g.parts, result: { channel, unitId: a.unit_id }, unit
  };
}

// ---------- 组卷（mixed-practice）
// 阅读 3 篇（P1–P3）、听力 4 段（P1–P4），每个槽位从本地有卷面数据的单元里挑一篇。
const MIX_SLOTS = { reading: ["P1", "P2", "P3"], listening: ["P1", "P2", "P3", "P4"] };
function mixCandidates(B, channel) {
  const out = [];
  B.unitMeta(""); // 建索引
  for (const [id, row] of B.metaIndex) {
    if (normChannel(row.channel) !== channel || row.mixedSelectable === false || row.lockedForOrdinaryUsers) continue;
    if (!B.content.hasUnit(id)) continue; // 只用本地有卷面的
    out.push({ ...row, unitId: id, slot: String(row.mixedSlot || row.partNo || "").replace(/^Part\s*/i, "P").toUpperCase() });
  }
  return out;
}
function slotRow(c) {
  return { slot: c.slot, partNo: c.slot.replace(/^P/, ""), partId: c.partId, unitId: c.unitId, albumId: c.albumId, titleEn: c.title, title: c.title, titleZh: c.titleZh ?? "", avgAccuracy: c.averageAccuracy ?? null };
}
function saveComposition(B, channel, picks, request, warningCode = null) {
  const id = newId("lc");
  const comp = { compositionId: id, channel, slots: picks.map(slotRow), warningCode, request, createdAt: nowIso() };
  if (B.contentRef) for (const slot of comp.slots) slot.contentRef = B.contentRef(slot.unitId);
  B.kvSet(`composition:${id}`, comp);
  return comp;
}
function composeMixed(B, body) {
  const channel = normChannel(body?.channel) || "reading";
  const slots = MIX_SLOTS[channel] || MIX_SLOTS.reading;
  const done = B.progressMap();
  const exclude = new Set(String(Array.isArray(body?.excludePartIds) ? body.excludePartIds.join("|") : body?.excludePartIds ?? "").split("|").filter(Boolean));
  let seed = Number(body?.seed) || Date.now();
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const all = mixCandidates(B, channel);
  const picks = [];
  let warningCode = null;
  for (const slot of slots) {
    let pool = all.filter((c) => c.slot === slot);
    if (body?.onlyUndone) { const undone = pool.filter((c) => !done.has(c.unitId)); if (undone.length) pool = undone; else if (pool.length) warningCode = "MIXED_PRACTICE_REPEAT_ALLOWED"; }
    const fresh = pool.filter((c) => !exclude.has(String(c.partId)));
    if (fresh.length) pool = fresh; else if (pool.length && exclude.size) warningCode = "MIXED_PRACTICE_REPEAT_ALLOWED";
    if (!pool.length) continue;
    const acc = (c) => Number(c.averageAccuracy ?? 50);
    const diff = String(body?.difficulty || "random");
    if (diff !== "random") {
      pool.sort((x, y) => acc(y) - acc(x)); // 正确率高 = 简单
      const third = Math.max(1, Math.ceil(pool.length / 3));
      pool = /easy|simple|低/.test(diff) ? pool.slice(0, third) : /hard|difficult|高/.test(diff) ? pool.slice(-third) : pool.slice(third, Math.max(third + 1, pool.length - third));
    }
    picks.push(pool[Math.floor(rand() * pool.length)]);
  }
  if (picks.length < slots.length) return fail("400", "MIXED_PRACTICE_NOT_ENOUGH_PARTS", { businessCode: "MIXED_PRACTICE_NOT_ENOUGH_PARTS", error: "MIXED_PRACTICE_NOT_ENOUGH_PARTS", availableSlots: picks.map((p) => p.slot) });
  return ok(saveComposition(B, channel, picks, body, warningCode));
}
function composeManual(B, body) {
  const channel = normChannel(body?.channel) || "reading";
  const picks = [];
  const invalid = [];
  for (const s of body?.selections || []) {
    const meta = B.unitMeta(s.unitId);
    if (!meta || !B.content.hasUnit(s.unitId)) { invalid.push(s); continue; }
    picks.push({ ...meta, unitId: String(s.unitId), albumId: s.albumId ?? meta.albumId, partId: s.partId ?? meta.partId, slot: String(meta.mixedSlot || "").toUpperCase() || `P${picks.length + 1}` });
  }
  if (invalid.length || !picks.length) return fail("400", "MIXED_PRACTICE_INVALID_SELECTIONS", { businessCode: "MIXED_PRACTICE_INVALID_SELECTIONS", invalidSelections: invalid });
  return ok(saveComposition(B, channel, picks, body));
}
function compositionExam(B, compId, reviewedParts) {
  const comp = B.kvGet(`composition:${compId}`, null);
  if (!comp) return null;
  const parts = [], originalParents = [];
  if (reviewedParts) {
    for (const { id: partId, originalUnitId, originalAlbumId, slot } of reviewedParts) {
      originalParents.push({ partId, originalUnitId, originalAlbumId, slot });
    }
  } else {
    for (const s of comp.slots) {
      const exam = B.versionedExam?.(s.unitId, s.contentRef)?.exam ?? B.getExam(s.unitId);
      if (!exam) continue;
      for (const p of exam.parts || []) {
        parts.push({ ...p, originalUnitId: s.unitId, originalAlbumId: s.albumId, slot: s.slot });
        originalParents.push({ partId: p.id, originalUnitId: s.unitId, originalAlbumId: s.albumId, slot: s.slot });
      }
    }
  }
  return { id: compId, compositionId: compId, sessionType: "mixed", channel: comp.channel, title: `组卷练习 · ${comp.channel === "listening" ? "Listening" : "Reading"}`, parts, originalParents, slots: comp.slots };
}
// 组卷交卷：按原单元拆成普通作答（这样目录进度、历史、单篇解析都能复用），另存一条组卷记录串起来
function submitMixed(B, compId, body, legacyPause) {
  const comp = B.kvGet(`composition:${compId}`, null);
  if (!comp) return fail("40404", "MIXED_PRACTICE_COMPOSITION_NOT_FOUND");
  return B.db.transaction(() => recordMixedAttempt(B, compId, comp, body, legacyPause))();
}
function recordMixedAttempt(B, compId, comp, body, legacyPause) {
  const children = [];
  const elapsed = elapsedSeconds(body, legacyPause); // localapp: 组卷各部分共用交卷时间
  for (const s of comp.slots) {
    const exam = B.versionedExam?.(s.unitId, s.contentRef)?.exam ?? B.getExam(s.unitId);
    const partIds = new Set((exam?.parts || []).map((p) => String(p.id)));
    const sub = { unitId: s.unitId, channel: comp.channel, timer: body?.timer ?? null, parts: (body?.parts || []).filter((p) => partIds.has(String(p.id))),
      annotationSnapshot: { annotations: (body?.annotationSnapshot?.annotations || []).filter((x) => partIds.has(String(x?.partId))) } };
    if (s.contentRef) sub.contentRef = s.contentRef;
    const { id } = insertExamAttempt(B, s.unitId, sub, { compositionId: compId }, elapsed);
    // 前端会逐个 child 核对 annotationSnapshot 与提交的批注一致（TextSelection Ln()），所以每个 child 都要带
    const { source: _s, ...snap } = annotationSnapshotFor(B, getAttempt(B, id));
    children.push({ slot: s.slot, partId: (exam?.parts?.[0]?.id ?? s.partId), originalUnitId: s.unitId, originalAlbumId: s.albumId, resultId: id, annotationSnapshot: snap });
  }
  const attemptId = newId("lm");
  B.db.prepare("INSERT INTO attempts(id,kind,unit_id,channel,created_at,elapsed_seconds,correct,total,graded,payload,result) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(attemptId, "mixed", compId, comp.channel, nowIso(), elapsed, 0, 0, 0, JSON.stringify(body ?? {}), JSON.stringify({ children }));
  comp.latestAttemptId = attemptId; comp.children = children;
  B.kvSet(`composition:${compId}`, comp);
  return ok({ compositionId: compId, status: "submitted", attemptId, resultId: attemptId, children }); // 前端要求 status==="submitted"
}
// localapp: 带 attemptId（整套作答 ID）时读这次作答当时的子卷和用时；不带时读该组卷最近一次作答。
function mixedReview(B, compId, attemptId) {
  const comp = B.kvGet(`composition:${compId}`, null);
  let pinned = null;
  if (attemptId) {
    const a = getAttempt(B, attemptId);
    if (a?.kind === "mixed" && String(a.unit_id) === String(compId) && a.result?.children?.length) pinned = a;
  }
  const kids = pinned ? pinned.result.children : comp?.children;
  if (!kids?.length) return null;
  const parts = [], details = [], children = [];
  let elapsed = null;
  for (const ch of kids) {
    const r = buildReview(B, ch.resultId);
    if (!r) continue;
    parts.push(...r.parts.map((p) => ({ ...p, originalUnitId: ch.originalUnitId, originalAlbumId: ch.originalAlbumId, slot: ch.slot })));
    details.push(...r.details);
    elapsed = r.attempt.elapsedSeconds ?? elapsed;
    children.push({ ...ch, partId: r.parts[0]?.id ?? ch.partId, accuracy: r.attempt.accuracy, lastAttemptAt: r.attempt.submittedAt, attempt: r.attempt,
      attemptResolution: "pinned", noteScope: r.noteScope, noteQuestionIds: r.noteQuestionIds, annotationSnapshot: r.annotationSnapshot });
  }
  const exam = compositionExam(B, compId, B.captureReview ? parts : undefined);
  if (pinned) elapsed = pinned.elapsed_seconds ?? elapsed;
  return { ...exam, parts, details, children, elapsedSeconds: elapsed, attemptId: pinned ? pinned.id : comp.latestAttemptId };
}
// localapp: 组卷历史按 attemptId 使用当时的子卷，compositionId 读取该组的最近作答。
export function reviewForAi(B, id) {
  const attempt = getAttempt(B, id);
  const single = buildReview(B, id);
  const reviews = single ? [single] : (attempt?.kind === "mixed" ? attempt.result.children
    : B.kvGet(`composition:${id}`, null)?.children)?.map((child) => buildReview(B, child.resultId)).filter(Boolean) ?? [];
  for (const review of reviews) {
    const answers = B.getAnswers(review.result.unitId);
    for (const part of review.parts) for (const group of part.groups) for (const q of group.questions) {
      q.sentenceIndex ??= lookupAnswer(answers, q)?.sentenceIndex ?? null;
    }
  }
  if (!reviews.length || !reviews.some((review) => review.parts.length)) return null;
  if (single) return single;
  return {
    parts: reviews.flatMap((review) => review.parts),
    details: reviews.flatMap((review) => review.details),
    result: { channel: reviews[0].result.channel }
  };
}
function listPartAttempts(B, q) {
  const partId = String(q.partId ?? "");
  const pageNo = Math.max(1, Number(q.pageNo) || 1), pageSize = Math.max(1, Number(q.pageSize) || 20);
  const rows = B.db.prepare("SELECT * FROM attempts WHERE kind='exam' ORDER BY created_at DESC").all()
    .map((r) => ({ ...r, payload: safeJson(r.payload, {}) }))
    .filter((r) => !partId || (r.payload.parts || []).some((p) => String(p.id) === partId));
  const list = rows.slice((pageNo - 1) * pageSize, pageNo * pageSize).map((r) => ({ ...attemptSummary(r), partId }));
  return { list, total: rows.length, pageNo, pageSize, hasMore: pageNo * pageSize < rows.length, selectedAttemptId: q.selectedAttemptId ?? null };
}
function accuracyPercent(r) { return r.graded && r.total ? Math.round((r.correct / r.total) * 10000) / 100 : null; }
function unitProgressFields(r) {
  return { progressStatus: "done", resultId: r.id, lastAttemptAt: r.created_at, myAccuracy: accuracyPercent(r) };
}
function unitStatus(B, q) {
  const ids = String(q.unitIds || "").split(",").map((s) => s.trim()).filter(Boolean);
  const prog = B.progressMap();
  return ids.map((unitId) => {
    const meta = B.unitMeta(unitId) || {};
    const base = { unitId, albumId: meta.albumId ?? null, channel: meta.channel ?? null, averageAccuracy: meta.averageAccuracy ?? null, lockedForOrdinaryUsers: false, parts: meta.parts ?? [], progressStatus: "todo", resultId: null, lastAttemptAt: null, myAccuracy: null };
    const r = prog.get(unitId);
    return r ? { ...base, ...unitProgressFields(r) } : base;
  });
}
// 解析：卷面里每题自带 analyses[] 和 sentenceIndex（samples.md §1），按 questionId 找到题目原样返回，再补上标准答案（如有）。
function questionAnalysis(B, q) {
  const qid = String(q.questionId ?? "");
  const hit = B.findQuestion(qid);
  if (!hit) return { question: { id: qid, sentenceIndex: null, analyses: [] } };
  const ans = B.getAnswers(hit.unitId);
  const a = ans.byQuestionId[qid] || ans.byNumber[String(hit.question.qNumber)];
  const question = { ...hit.question, partId: hit.partId, groupId: hit.groupId };
  // 前端解析面板读 analysisList（labelsOne/labelsTwo/level/content）
  if (!Array.isArray(question.analysisList)) {
    question.analysisList = (Array.isArray(question.analyses) ? question.analyses : [])
      .slice().sort((x, y) => (x.displayOrder ?? 0) - (y.displayOrder ?? 0))
      .map((x) => ({ labelsOne: x.labelsOne ?? "", labelsTwo: x.labelsTwo ?? "", level: x.level ?? 1, content: x.content ?? "" }));
  }
  if (a) { question.rightAnswer = a.rightAnswer; if (a.sentenceIndex != null && !question.sentenceIndex) question.sentenceIndex = a.sentenceIndex; }
  return { question, audioUrl: hit.audioUrl || question.audioUrl || null };
}

// ---------- 写作
/** 读时按归属对账补齐写作历史：委托共享只读模块 coach/writingRecords.js，不写库、不返回正文、不复活显式删除项 */
function listWritingHistory(B) {
  return reconcileWritingHistory(B);
}

function submitWriting(B, body, legacyPause) {
  const source = B.versionedWriting?.(String(body?.unitId ?? ""), body?.contentRef);
  const id = newId("lw");
  const elapsed = elapsedSeconds(body, legacyPause);
  B.db.prepare("INSERT INTO attempts(id,kind,unit_id,channel,created_at,elapsed_seconds,correct,total,graded,payload,result) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, "writing", String(body?.unitId ?? ""), "writing", nowIso(), elapsed, null, null, 0, JSON.stringify(body ?? {}), "{}");
  if (source) B.captureReview(id, source.ref, writingReview(B, id, source.unit));
  return { attemptId: id, id, resultId: id, unitId: body?.unitId, status: "submitted", submittedAt: nowIso() };
}
function latestWriting(B, unitId) {
  const r = B.db.prepare("SELECT * FROM attempts WHERE kind='writing' AND unit_id=? ORDER BY created_at DESC LIMIT 1").get(String(unitId ?? ""));
  const draft = B.kvGet(`writing-draft:${unitId}`, null);
  if (!r) return draft ? { status: "draft", ...draft } : null;
  const p = safeJson(r.payload, {});
  return { id: r.id, attemptId: r.id, unitId: r.unit_id, status: "submitted", answerText: p.answerText ?? "", partId: p.partId ?? null, submittedAt: r.created_at, elapsedSeconds: r.elapsed_seconds };
}
function writingReview(B, id, source) {
  const a = getAttempt(B, id);
  if (!a || a.kind !== "writing") return null;
  if (!source && a.result.webReview) return B.restoreReview?.(a.result.webReview) ?? a.result.webReview;
  const unit = source ?? B.replayData("GET", `/practice/v1/units/writing/${a.unit_id}`, {}) ?? B.replayData("GET", `/practice/v1/units/writing/${a.unit_id}`, { albumId: a.payload?.albumId }) ?? {};
  return {
    ...unit,
    attempt: { id: a.id, attemptId: a.id, unitId: a.unit_id, userId: B.userId, status: "submitted", answerText: a.payload?.answerText ?? "", partId: a.payload?.partId ?? null, timer: a.payload?.timer ?? null, submittedAt: a.created_at, elapsedSeconds: a.elapsed_seconds },
    answerText: a.payload?.answerText ?? "",
    answer: { answerText: a.payload?.answerText ?? "", partId: a.payload?.partId ?? "", groupId: a.payload?.groupId ?? "", questionId: a.payload?.questionId ?? "", qNumber: "1" },
    wordCount: String(a.payload?.answerText ?? "").trim().split(/\s+/).filter(Boolean).length
  };
}

// ---------- 机经词拼写（spelling-recall），字段按前端 I1/Ra()/C1() 读取的结构
// 题目来自回放的 spelling-recall/units/{id}；标准写法来自 units/{id}/view?mode=study 的 acceptedAnswers/answerWord（没有就不判分）。
function spellingUnit(B, unitId) {
  const unit = B.replayData("GET", `/practice/v1/spelling-recall/units/${unitId}`, {}) || null;
  const study = B.replayData("GET", `/practice/v1/spelling-recall/units/${unitId}/view`, { mode: "study" }) || null;
  const exam = B.replayData("GET", `/practice/v1/spelling-recall/units/${unitId}/view`, { mode: "exam" }) || null;
  const base = unit || study || exam;
  if (!base) return null;
  const byQ = new Map();
  for (const src of [unit, exam, study]) for (const it of src?.items || []) byQ.set(String(it.questionId), { ...(byQ.get(String(it.questionId)) || {}), ...it });
  const items = [...byQ.values()].sort((a, b) => Number(a.number) - Number(b.number));
  return {
    unitId: String(base.unitId || unitId), partId: String(base.partId || ""), partNo: String(base.partNo || ""),
    unitTitle: base.unitTitle || "", unitTitleZh: base.unitTitleZh || "", title: base.title || "", total: Number(base.total || items.length || 10), items
  };
}
function levenshtein(a, b) {
  const m = a.length, n = b.length, d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[m][n];
}
function spellingAttemptView(B, a) {
  const p = a.payload || {};
  const records = (p.records || []).slice().sort((x, y) => x.number - y.number);
  const answered = records.filter((r) => !r.skipped);
  const correct = records.filter((r) => r.correct).length;
  const graded = records.filter((r) => r.state !== "unassessed");
  const done = new Set(records.map((r) => String(r.questionId)));
  const next = (p.items || []).find((it) => !done.has(String(it.questionId)));
  return {
    attemptId: a.id, unitId: a.unit_id, partId: p.partId || "", status: p.status || "in_progress", total: p.total || (p.items || []).length || 10,
    recordedCount: records.length, answeredCount: answered.length, correctCount: correct,
    accuracy: graded.length ? Math.round((correct / graded.length) * 10000) / 100 : null,
    nextNumber: next ? Number(next.number) : null, resumed: !!p.resumed, submittedAt: p.submittedAt ? fmtTime(p.submittedAt) : null, records
  };
}
function saveSpelling(B, a) {
  const p = a.payload;
  const correct = (p.records || []).filter((r) => r.correct).length;
  const total = (p.records || []).filter((r) => r.state !== "unassessed").length;
  B.db.prepare("UPDATE attempts SET payload=?, correct=?, total=?, graded=? WHERE id=?").run(JSON.stringify(p), correct, total, total ? 1 : 0, a.id);
}
function spellingStart(B, unitId, body) {
  const u = spellingUnit(B, unitId);
  if (!u) return fail("40404", "SPELLING_RECALL_UNIT_INVALID", { businessCode: "40404" });
  if (!body?.restart) {
    const r = B.db.prepare("SELECT id FROM attempts WHERE kind='spelling' AND unit_id=? ORDER BY created_at DESC LIMIT 1").get(String(unitId));
    const prev = r && getAttempt(B, r.id);
    if (prev && prev.payload.status === "in_progress") { prev.payload.resumed = true; return ok(spellingAttemptView(B, prev)); }
  }
  const id = newId("ls");
  const payload = { status: "in_progress", unitId: u.unitId, partId: u.partId, total: u.total, items: u.items, records: [], request: body ?? {} };
  B.db.prepare("INSERT INTO attempts(id,kind,unit_id,channel,created_at,elapsed_seconds,correct,total,graded,payload,result) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, "spelling", u.unitId, "spelling", nowIso(), null, 0, 0, 0, JSON.stringify(payload), "{}");
  return ok(spellingAttemptView(B, getAttempt(B, id)));
}
function spellingAnswer(B, a, body) {
  const p = a.payload;
  if (p.status !== "in_progress") return fail("409", "SPELLING_RECALL_ATTEMPT_FINAL", { businessCode: "SPELLING_RECALL_ATTEMPT_FINAL" });
  const qid = String(body?.questionId ?? "");
  const it = (p.items || []).find((x) => String(x.questionId) === qid);
  if (!it) return fail("400", "SPELLING_RECALL_QUESTION_INVALID", { businessCode: "SPELLING_RECALL_QUESTION_INVALID" });
  const existing = (p.records || []).find((r) => String(r.questionId) === qid);
  if (existing) return ok({ duplicate: true, record: existing, attempt: spellingAttemptView(B, a) });
  const accepted = (Array.isArray(it.acceptedAnswers) && it.acceptedAnswers.length ? it.acceptedAnswers : it.answerWord ? [it.answerWord] : []).map(String);
  const ua = body?.skip ? "" : String(body?.userAnswer ?? "");
  const u = canonical(ua);
  const ok1 = !body?.skip && accepted.length > 0 && accepted.some((x) => canonical(x) === u);
  const near = !ok1 && !body?.skip && accepted.some((x) => canonical(x).length >= 4 && levenshtein(canonical(x), u) <= 1);
  const record = {
    detailId: `${a.id}-${it.number}`, questionId: qid, number: Number(it.number), promptPrefix: it.promptPrefix ?? "", promptSuffix: it.promptSuffix ?? "",
    userAnswer: ua, answerWord: it.answerWord ?? accepted[0] ?? "", acceptedAnswers: accepted,
    state: !accepted.length ? "unassessed" : body?.skip ? "skipped" : ok1 ? "correct" : "wrong", materialState: "",
    correct: ok1, skipped: !!body?.skip, near, translationZh: it.translationZh ?? "", answerGlossZh: it.answerGlossZh ?? "",
    sentenceAudioUrl: it.sentenceAudioUrl ?? "", answerAudioUrl: it.answerAudioUrl ?? "", recordedAt: fmtTime(nowIso())
  };
  p.records = [...(p.records || []), record];
  if (!ok1 && !body?.skip && accepted.length) {
    const wrong = B.kvGet("spelling-wrong", {});
    (wrong[qid] = wrong[qid] || []).push({ attemptId: a.id, unitId: a.unit_id, userAnswer: ua, answerWord: record.answerWord, at: nowIso() });
    B.kvSet("spelling-wrong", wrong);
  }
  saveSpelling(B, a);
  return ok({ duplicate: false, record, attempt: spellingAttemptView(B, a) });
}
function spellingFinish(B, a) {
  if (a.payload.status === "in_progress") { a.payload.status = "submitted"; a.payload.submittedAt = nowIso(); saveSpelling(B, a); }
  return ok(spellingAttemptView(B, a));
}
function spellingReview(B, a) {
  const v = spellingAttemptView(B, a);
  const done = new Set(v.records.map((r) => String(r.questionId)));
  const un = (a.payload.items || []).filter((it) => !done.has(String(it.questionId)));
  const u = spellingUnit(B, a.unit_id) || {};
  return ok({
    attempt: v, unitTitle: u.unitTitle || "", unitTitleZh: u.unitTitleZh || "", partTitle: u.title || "", partNo: u.partNo || "",
    unansweredNumbers: un.map((it) => Number(it.number)),
    unansweredItems: un.map((it) => ({ number: Number(it.number), questionId: String(it.questionId), promptPrefix: it.promptPrefix ?? "", promptSuffix: it.promptSuffix ?? "", translationZh: it.translationZh ?? "", sentenceAudioUrl: it.sentenceAudioUrl ?? "", answerAudioUrl: it.answerAudioUrl ?? "" }))
  });
}

// ---------- 听力词表听写（vocabulary-dictation），字段按前端 nu()/Pu() 读取的结构
// 词来自回放的 listening/vocabulary 各页（acceptedAnswers、answerAudioUrl、category、letter）；
// 分组键：regular:<首字母>，其他分组键就是 category（identifier_string/name_spelling/numeric_value）。
function vocabularyWords(B) {
  return (B.vocabCache ??= B.content.vocabularyWords());
}
function dictationGroupWords(B, groupKey) {
  const g = String(groupKey || "");
  const words = vocabularyWords(B).filter((w) => (g.startsWith("regular:") ? w.category === "regular" && String(w.letter || "").toUpperCase() === g.slice(8).toUpperCase() : w.category === g));
  return words.sort((a, b) => String(a.word).localeCompare(String(b.word)));
}
function dictationRoundView(a) {
  const p = a.payload || {};
  const records = (p.records || []).slice().sort((x, y) => x.position - y.position);
  const done = new Set(records.map((r) => r.position));
  const next = (p.items || []).find((it) => !done.has(it.position));
  return {
    roundId: a.id, groupKey: p.groupKey, versionId: p.versionId || "", roundNo: p.roundNo || 1, status: p.status || "in_progress",
    itemTotal: (p.items || []).length, nextPosition: next ? next.position : null, promptProtocol: 0,
    items: (p.items || []).map(({ itemId, position, audioUrl }) => ({ itemId, position, audioUrl, promptPrefix: "", promptSuffix: "", promptToken: "" })),
    records
  };
}
function dictationStart(B, body) {
  const groupKey = String(body?.groupKey || "");
  if (body?.intent !== "restart") {
    const r = B.db.prepare("SELECT id FROM attempts WHERE kind='dictation' AND unit_id=? ORDER BY created_at DESC LIMIT 1").get(groupKey);
    const prev = r && getAttempt(B, r.id);
    if (prev && prev.payload.status === "in_progress") return ok(dictationRoundView(prev));
  }
  const words = dictationGroupWords(B, groupKey);
  if (!words.length) return fail("400", "LISTENING_VOCABULARY_DICTATION_GROUP_UNAVAILABLE", { businessCode: "LISTENING_VOCABULARY_DICTATION_GROUP_UNAVAILABLE" });
  const groups = B.replayData("GET", "/practice/v1/listening/vocabulary-dictation/groups", {}) || {};
  const roundNo = B.db.prepare("SELECT COUNT(*) n FROM attempts WHERE kind='dictation' AND unit_id=?").get(groupKey).n + 1;
  const items = words.map((w, i) => ({ itemId: String(w.keyDigest || w.key), position: i + 1, audioUrl: w.answerAudioUrl || "", word: w.word, acceptedAnswers: w.acceptedAnswers || [w.word], glossZh: w.glossZh || "" }));
  const id = newId("ld");
  const payload = { status: "in_progress", groupKey, versionId: groups.activeVersionId || "", roundNo, items, records: [], request: body ?? {} };
  B.db.prepare("INSERT INTO attempts(id,kind,unit_id,channel,created_at,elapsed_seconds,correct,total,graded,payload,result) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, "dictation", groupKey, "dictation", nowIso(), null, 0, 0, 1, JSON.stringify(payload), "{}");
  return ok(dictationRoundView(getAttempt(B, id)));
}
function dictationAnswer(B, a, body) {
  const p = a.payload;
  if (p.status !== "in_progress") return fail("409", "LISTENING_VOCABULARY_DICTATION_ROUND_FINAL", { businessCode: "LISTENING_VOCABULARY_DICTATION_ROUND_FINAL" });
  const it = (p.items || []).find((x) => String(x.itemId) === String(body?.itemId) && (!body?.position || Number(body.position) === x.position));
  if (!it) return fail("400", "LISTENING_VOCABULARY_DICTATION_ITEM_INVALID", { businessCode: "LISTENING_VOCABULARY_DICTATION_ITEM_INVALID" });
  const existing = (p.records || []).find((r) => r.position === it.position);
  if (existing) return ok({ duplicate: true, record: existing, round: dictationRoundView(a) });
  const ua = String(body?.userAnswer ?? "");
  const u = canonical(ua);
  const unfilled = !u;
  const correct = !unfilled && it.acceptedAnswers.some((x) => canonical(x) === u);
  const near = !correct && !unfilled && it.acceptedAnswers.some((x) => canonical(x).length >= 4 && levenshtein(canonical(x), u) <= 1);
  const record = { itemId: it.itemId, position: it.position, userAnswer: ua, state: unfilled ? "0" : correct ? "1" : "2", correct, unfilled, near, displayWord: it.word, acceptedAnswers: it.acceptedAnswers, glossZh: it.glossZh, recordedAt: fmtTime(nowIso()) };
  p.records = [...(p.records || []), record];
  if (p.records.length >= p.items.length) p.status = "completed";
  if (!correct) { const wrong = B.kvGet("dictation-wrong", {}); (wrong[it.itemId] = wrong[it.itemId] || []).push({ roundId: a.id, userAnswer: ua, at: nowIso() }); B.kvSet("dictation-wrong", wrong); }
  const nCorrect = p.records.filter((r) => r.correct).length;
  B.db.prepare("UPDATE attempts SET payload=?, correct=?, total=? WHERE id=?").run(JSON.stringify(p), nCorrect, p.records.length, a.id);
  return ok({ duplicate: false, record, round: dictationRoundView(a) });
}

// ---------- 拼写/听写的通用作答流程（结构等真实样本再对齐）
function startGenericAttempt(B, kind, refId, body, c) {
  const id = newId(kind === "spelling" ? "ls" : "ld");
  const view = kind === "spelling"
    ? (B.replayData("GET", `/practice/v1/spelling-recall/units/${refId}/view`, { mode: body?.mode || "exam" }) ?? B.replayData("GET", `/practice/v1/spelling-recall/units/${refId}`, {}))
    : (c.replayData() ?? null);
  const items = extractItems(view);
  B.db.prepare("INSERT INTO attempts(id,kind,unit_id,channel,created_at,elapsed_seconds,correct,total,graded,payload,result) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, kind, String(refId ?? ""), kind, nowIso(), null, 0, items.length, 1, JSON.stringify({ request: body ?? {}, view, items, answers: {} }), "{}");
  return genericAttemptView(getAttempt(B, id));
}
function extractItems(view) {
  const arr = view?.items || view?.words || view?.list || view?.questions || view?.entries || [];
  return Array.isArray(arr) ? arr : [];
}
function withAttempt(B, id, fn) { const a = getAttempt(B, id); return a ? fn(a) : fail("40404", "attempt not found"); }
function genericAttemptView(a) {
  const p = a.payload || {};
  const answers = p.answers || {};
  const items = (p.items || []).map((it, i) => {
    const key = String(it.id ?? it.itemId ?? it.wordId ?? i);
    return { ...it, userAnswer: answers[key]?.answer ?? null, correct: answers[key]?.correct ?? null, answered: !!answers[key] };
  });
  return {
    ...(p.view && typeof p.view === "object" ? p.view : {}),
    id: a.id, attemptId: a.id, roundId: a.id, kind: a.kind, status: a.result?.finished ? "finished" : "in_progress",
    items, answeredCount: Object.keys(answers).length, correctCount: Object.values(answers).filter((x) => x.correct).length, totalCount: items.length,
    createdAt: a.created_at, finishedAt: a.result?.finishedAt ?? null
  };
}
function recordGenericAnswer(B, a, body) {
  const p = a.payload || {};
  p.answers = p.answers || {};
  const key = String(body?.itemId ?? body?.wordId ?? body?.id ?? body?.questionId ?? Object.keys(p.answers).length);
  const item = (p.items || []).find((it, i) => String(it.id ?? it.itemId ?? it.wordId ?? i) === key) || {};
  const right = item.answer ?? item.word ?? item.headword ?? item.spelling ?? item.rightAnswer ?? "";
  const answer = body?.answer ?? body?.userAnswer ?? body?.text ?? "";
  const correct = right ? canonical(answer) === canonical(right) : null;
  p.answers[key] = { answer, correct, at: nowIso() };
  if (correct === false) {
    const wrong = B.kvGet("dictation-wrong", {});
    (wrong[key] = wrong[key] || []).push({ attemptId: a.id, answer, rightAnswer: right, at: nowIso() });
    B.kvSet("dictation-wrong", wrong);
  }
  const correctN = Object.values(p.answers).filter((x) => x.correct).length;
  B.db.prepare("UPDATE attempts SET payload=?, correct=? WHERE id=?").run(JSON.stringify(p), correctN, a.id);
  return { itemId: key, correct, rightAnswer: right, userAnswer: answer, answeredCount: Object.keys(p.answers).length };
}
function finishGenericAttempt(B, a) {
  const result = { ...(a.result || {}), finished: true, finishedAt: nowIso() };
  B.db.prepare("UPDATE attempts SET result=? WHERE id=?").run(JSON.stringify(result), a.id);
  return genericAttemptView(getAttempt(B, a.id));
}
function wrongWords(B, kind) {
  return B.db.prepare("SELECT * FROM attempts WHERE kind=? ORDER BY created_at DESC").all(kind).flatMap((r) => {
    const p = safeJson(r.payload, {});
    return Object.entries(p.answers || {}).filter(([, v]) => v.correct === false).map(([k, v]) => ({ itemId: k, ...v, attemptId: r.id }));
  });
}
function overlayVocabulary(B, d) {
  const flags = B.kvGet("vocab-flags", {});
  if (!d || typeof d !== "object") return d;
  const f = (e) => ({ ...e, ...(flags[String(e.id ?? e.keyDigest ?? e.key)] || flags[String(e.keyDigest)] || {}) });
  const out = { ...d };
  if (Array.isArray(d.list)) out.list = d.list.map(f);
  if (Array.isArray(d.words)) out.words = d.words.map(f);
  return out;
}

// ---------- 笔记
function listNotes(B, scope, ids) {
  const list = String(ids || "").split(",").map((s) => s.trim()).filter(Boolean);
  const rows = list.length
    ? list.map((q) => B.db.prepare("SELECT * FROM question_notes WHERE scope=? AND question_id=?").get(scope, q)).filter(Boolean)
    : B.db.prepare("SELECT * FROM question_notes WHERE scope=?").all(scope);
  return rows.filter((r) => r.content || list.length).map(noteRow); // localapp: 指定题目时返回删除版本，便于重新创建
}
function noteRow(r) { return { questionId: r.question_id, content: r.content, revision: r.revision, state: r.content ? "active" : "deleted", updatedAt: r.updated_at, hasNote: !!r.content }; }
// localapp: 笔记保存以 SQLite 立即事务检查版本，防止两个窗口覆盖彼此的修改。
function saveNote(B, scope, body) {
  const qid = String(body?.questionId ?? "");
  const base = body?.baseRevision;
  if (!qid || (base !== undefined && (!Number.isSafeInteger(base) || base < 0))) {
    return { noteStatus: 400, body: fail("400", "questionId 或 baseRevision 无效") };
  }
  const get = B.db.prepare("SELECT * FROM question_notes WHERE scope=? AND question_id=?");
  return B.db.transaction(() => {
    const current = get.get(scope, qid);
    const revision = current?.revision ?? 0;
    // 旧客户端初次创建或重建时不发 baseRevision，更新时仍须提交当前版本。
    const expected = base ?? (current?.content ? 0 : revision);
    if (expected !== revision) {
      const latest = current ? noteRow(current) : { questionId: qid, content: "", revision: 0, state: "deleted", updatedAt: null, hasNote: false };
      return { noteStatus: 409, body: fail("QUESTION_NOTE_REVISION_CONFLICT", "笔记已更新，请读取最新内容", { latest }) };
    }
    B.db.prepare("INSERT INTO question_notes(scope,question_id,content,revision,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(scope,question_id) DO UPDATE SET content=excluded.content, revision=excluded.revision, updated_at=excluded.updated_at")
      .run(scope, qid, String(body?.content ?? ""), revision + 1, nowIso());
    return { noteStatus: 200, body: ok(noteRow(get.get(scope, qid))) };
  }).immediate();
}
function noteSummary(B, unitIds) {
  // 粗略：按单元统计有笔记的题数（questionId 与单元的对应关系来自卷面）
  const ids = String(unitIds || "").split(",").map((s) => s.trim()).filter(Boolean);
  const all = new Set(B.db.prepare("SELECT question_id FROM question_notes WHERE content<>''").all().map((r) => r.question_id));
  return ids.map((unitId) => {
    const exam = B.getExam(unitId);
    let n = 0;
    for (const p of exam?.parts || []) for (const g of p.groups || []) for (const q of g.questions || []) if (all.has(String(q.id))) n += 1;
    return { unitId, noteCount: n, hasNotes: n > 0 };
  });
}

// ---------- 标签
function tagRow(B, id) {
  const r = B.db.prepare("SELECT * FROM tags WHERE id=?").get(id);
  if (!r) return null;
  const n = B.db.prepare("SELECT COUNT(*) n FROM tag_questions WHERE tag_id=?").get(id).n;
  return { tagId: r.id, id: r.id, kind: "custom", retired: false, mode: r.mode, displayName: r.display_name, visible: !!r.visible, questionCount: n, createdAt: r.created_at };
}
function listTags(B, mode) {
  const rows = mode ? B.db.prepare("SELECT id FROM tags WHERE mode=? ORDER BY sort_no, created_at").all(String(mode)) : B.db.prepare("SELECT id FROM tags ORDER BY sort_no, created_at").all();
  return rows.map((r) => tagRow(B, r.id));
}
function createTag(B, body) {
  const id = newId("tag");
  B.db.prepare("INSERT INTO tags(id,mode,display_name,visible,created_at,sort_no) VALUES(?,?,?,?,?,?)").run(id, String(body?.mode ?? ""), String(body?.displayName ?? ""), 1, nowIso(), Date.now());
  return tagRow(B, id);
}
function tagSelections(B, ids) {
  const list = String(ids || "").split(",").map((s) => s.trim()).filter(Boolean);
  return list.map((q) => ({ questionId: q, tagIds: B.db.prepare("SELECT tag_id FROM tag_questions WHERE question_id=?").all(q).map((r) => r.tag_id) }));
}

// ---------- 记录 / 统计（形状按前端 G4()/K4()/WD() 读取的字段）
function dayOf(iso) { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
function normChannel(c) { const s = String(c ?? "").toLowerCase(); return s === "2" || s === "reading" ? "reading" : s === "1" || s === "listening" ? "listening" : s; }
function historyRows(B, mode) {
  const kinds = mode === "spelling_recall" ? ["spelling"] : ["exam"];
  return B.db.prepare(`SELECT * FROM attempts WHERE kind IN (${kinds.map(() => "?").join(",")}) ORDER BY created_at DESC`).all(...kinds);
}
function historyCalendar(B, q) {
  const rows = historyRows(B, q.historyMode);
  const byDay = new Map();
  for (const r of rows) { const d = dayOf(r.created_at); byDay.set(d, (byDay.get(d) || 0) + 1); }
  const days = [...byDay.entries()].map(([date, n]) => ({ date, hasRecords: true, workloadCount: n }));
  const byMonth = new Map();
  for (const d of days) { const m = d.date.slice(0, 7); if (!byMonth.has(m)) byMonth.set(m, []); byMonth.get(m).push(d); }
  if (q.month) return { month: q.month, days: byMonth.get(String(q.month)) || [], practiceDays: byDay.size };
  return { months: [...byMonth.entries()].map(([month, ds]) => ({ month, days: ds })), practiceDays: byDay.size };
}
function historyRecords(B, q) {
  const pageNo = Math.max(1, Number(q.pageNo) || 1), pageSize = Math.max(1, Number(q.pageSize) || 20);
  const rows = historyRows(B, q.historyMode).filter((r) => !q.date || dayOf(r.created_at) === q.date);
  const records = rows.slice((pageNo - 1) * pageSize, pageNo * pageSize).map((r) => {
    const meta = B.unitMeta(r.unit_id) || {};
    const exam = meta.title ? null : B.getExam(r.unit_id);
    if (r.kind === "spelling") {
      const p = safeJson(r.payload, {});
      return {
        recordId: r.id, recordType: "single_unit", channel: "listening", unitId: r.unit_id, titleEn: p.items?.[0] ? (spellingUnit(B, r.unit_id)?.unitTitle || "") : "", titleZh: spellingUnit(B, r.unit_id)?.unitTitleZh || "",
        accuracy: accuracyPercent(r), averageAccuracy: null, availabilityStatus: "available", canOpenReview: p.status === "submitted", canRedo: true,
        reviewTarget: { type: "spelling_recall_attempt", attemptId: r.id }, redoTarget: { type: "spelling_recall_unit", unitId: r.unit_id }, completedAt: r.created_at
      };
    }
    return {
      recordId: r.id, recordType: "single_unit", channel: normChannel(r.channel || meta.channel), unitId: r.unit_id,
      titleEn: meta.title || exam?.title || "", titleZh: meta.titleZh || "", displayTitle: meta.title || exam?.title || "",
      accuracy: accuracyPercent(r), averageAccuracy: meta.averageAccuracy ?? null, availabilityStatus: "available",
      canOpenReview: true, canRedo: true,
      reviewTarget: { type: "single_attempt", attemptId: r.id }, redoTarget: { type: "unit_exam", unitId: r.unit_id },
      completedAt: r.created_at
    };
  });
  const days = new Set(historyRows(B, q.historyMode).map((r) => dayOf(r.created_at)));
  return { records, total: rows.length, totalPages: Math.max(1, Math.ceil(rows.length / pageSize)), pageNo, pageSize, practiceDays: days.size };
}
function practiceStats(B) {
  const rows = B.db.prepare("SELECT * FROM attempts WHERE kind='exam' ORDER BY created_at ASC").all();
  const out = { trendModel: "active_day_v1" };
  for (const ch of ["reading", "listening"]) {
    const rs = rows.filter((r) => normChannel(r.channel) === ch);
    const graded = rs.filter((r) => r.graded && r.total);
    const c = graded.reduce((s, r) => s + r.correct, 0), t = graded.reduce((s, r) => s + r.total, 0);
    // “共做 N 题”按做过的题数算，不依赖有没有答案；正确率只用有答案的题
    const attempted = rs.reduce((s, r) => s + (safeJson(r.result, {}).questionCount ?? r.total ?? 0), 0);
    const byDay = new Map();
    for (const r of graded) { const d = dayOf(r.created_at); const x = byDay.get(d) || [0, 0]; x[0] += r.correct; x[1] += r.total; byDay.set(d, x); }
    const points = [...byDay.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-6).map(([day, [cc, tt]]) => ({ day, accuracy: Math.round((cc / tt) * 100) }));
    out[ch] = { total: t ? Math.round((c / t) * 1000) / 10 : null, avgTotal: null, attempted, parts: [], types: [], trend: { points } };
  }
  return out;
}

