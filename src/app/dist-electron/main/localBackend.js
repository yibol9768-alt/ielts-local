import { initSpeakingDb, readSpeakingAudio } from "./speakingStore.js";
import { parseByteRange, sendBytes } from "./httpRange.js"; // localapp: 媒体与口语录音的 Range（拖进度条要用）
// localapp: 本地后端只监听 127.0.0.1，内容接口读取已导入的数据，用户接口在本地实现。
// 由 index.js 在 app ready 时调用 startLocalBackend({ app })。
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Database from "better-sqlite3-multiple-ciphers";
import { AiRoutes, isAiPath } from "./ai/routes.js"; // localapp: AI 接口
import { createVocabContent } from "./vocabContent.js";
import { PackStore } from "./pack/store.js"; // localapp: 题包
import { LearningCore, buildRoutes, fail, initLearningDb, normPath, nowIso, ok, refreshExamGrades, reviewForAi, safeJson } from "./learningCore.js";
import { checkLocalRequest, corsHeadersFor, localAccessHeaders, setLocalPort } from "./localAccess.js"; // localapp: Host/Origin/令牌校验
import { DEFAULT_LOCAL_PORT, listenWithFallback, preferredLocalPort } from "./localPort.js"; // localapp: 端口被占用时自动换
import { examReviewRoutes } from "./coach/examReview.js";
import { isBlankExamPayload } from "./coach/examAttempts.js";
import { classifyQuestion, QUESTION_LABELS } from "./coach/questionTypes.js";
import { CloudSync, syncRoutes } from "./account/cloudSync.js";

export const LOCAL_HOST = "127.0.0.1";
// 实际端口在 startLocalBackend 绑定后才确定（首选端口被占用时换成空闲端口），所以是 let：
// ES 模块导出是活绑定，别的模块读到的始终是当前值。
export let LOCAL_PORT = preferredLocalPort();
export let LOCAL_ORIGIN = `http://${LOCAL_HOST}:${LOCAL_PORT}`;

// 内部本地库默认 owner 键（vocabStore.js 依赖 B.userId !== "local-user" 区分访客与登录账号，严禁作为接口用户档案返回）
const DESKTOP_OWNER_ID = "local-user";
const LOCAL_TOKEN = "localapp-token";

const GUEST_USER_INFO = Object.freeze({
  id: "guest",
  userId: "guest",
  nickname: "学员",
  nickName: "学员",
  name: "学员",
  email: "",
  phone: "",
  phoneMasked: "",
  avatar: "",
  avatarUrl: "",
  role: "guest",
  isVip: false,
  vip: false,
  plan: "free",
  planName: "免费体验版",
  planExpiresAt: null,
  graceUntil: null,
  entitlements: null,
  profile: null,
  mode: "offline"
});

function maskPhone(raw) {
  const digits = String(raw || "").trim();
  if (!digits) return "";
  if (digits.includes("*")) return digits;
  const only = digits.replace(/\D/g, "");
  if (only.length === 11) return `${only.slice(0, 3)}****${only.slice(7)}`;
  return only.length > 4 ? `${only.slice(0, 2)}****${only.slice(-2)}` : "****";
}

function maskEmail(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";
  const at = text.indexOf("@");
  if (at <= 0) return "";
  const local = text.slice(0, at);
  const domain = text.slice(at + 1);
  if (!domain) return "";
  const prefix = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${prefix}***@${domain}`;
}

export async function resolveUserInfo(B) {
  let sess = null;
  try {
    if (typeof B?.account?.currentUserInfo === "function") sess = await B.account.currentUserInfo();
    else if (typeof B?.account?.currentSession === "function") sess = await B.account.currentSession();
  } catch {
    sess = null;
  }
  const rawId = sess?.user?.id ?? sess?.accountId ?? null;
  const accountId = rawId != null && String(rawId).trim() && String(rawId).trim() !== "guest" && String(rawId).trim() !== DESKTOP_OWNER_ID
    ? String(rawId).trim()
    : null;
  if (!accountId) return { ...GUEST_USER_INFO };

  const cached = B?.kvGet?.("local:account-profile", null);
  const cachedForAccount = cached && typeof cached === "object" && String(cached.accountId ?? "") === accountId ? cached : null;
  const user = sess?.user && typeof sess.user === "object" ? sess.user : {};
  const ent = sess?.entitlement && typeof sess.entitlement === "object"
    ? sess.entitlement
    : (cachedForAccount?.entitlement && typeof cachedForAccount.entitlement === "object" ? cachedForAccount.entitlement : null);
  const prof = sess?.profile && typeof sess.profile === "object"
    ? sess.profile
    : (cachedForAccount?.profile && typeof cachedForAccount.profile === "object" ? cachedForAccount.profile : null);

  const plan = String(ent?.plan || user.plan || "free");
  const tier = String(ent?.tier || plan);
  const isVip = typeof ent?.isVip === "boolean"
    ? ent.isVip
    : (typeof user.isVip === "boolean" ? user.isVip : tier !== "free");
  const nickname = String(prof?.nickname || user.nickname || "学员").trim() || "学员";
  const phoneMasked = maskPhone(user.phoneMasked || user.phone || cachedForAccount?.phoneMasked || "");
  const emailMasked = maskEmail(user.email || cachedForAccount?.email || "");
  const mode = sess?.status === "offline" ? "offline" : "online";
  const planName = String(ent?.planName || user.planName || (plan === "free" ? "免费体验版" : plan));

  return {
    id: accountId,
    userId: accountId,
    nickname,
    nickName: nickname,
    name: nickname,
    phone: phoneMasked,
    phoneMasked,
    email: emailMasked,
    avatar: String(prof?.avatar || user.avatar || ""),
    avatarUrl: String(prof?.avatarUrl || user.avatarUrl || ""),
    role: user.role === "admin" ? "admin" : "user",
    isVip,
    vip: isVip,
    plan,
    planName,
    planExpiresAt: ent?.planExpiresAt ?? user.planExpiresAt ?? null,
    graceUntil: ent?.graceUntil ?? user.graceUntil ?? null,
    entitlements: ent?.entitlements ?? user.entitlements ?? null,
    profile: prof ?? null,
    mode
  };
}

// ---------------------------------------------------------------- stats-summary 轻量聚合（单次 SQLite 查询）
function normExamChannel(c) {
  const s = String(c ?? "").trim().toLowerCase();
  return s === "2" || s === "reading" ? "reading" : s === "1" || s === "listening" ? "listening" : "";
}
function localDayKey(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function normAnswerTrim(s) {
  return String(s ?? "").trim().toLowerCase();
}
function levDist(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  if (Math.abs(a.length - b.length) > 2) return 3;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const curr = [i];
    for (let j = 1; j <= b.length; j++) {
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = curr;
  }
  return prev[b.length];
}
function alignMultiChoice(entries) {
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
function roundPct1(correct, total) {
  return total > 0 ? Math.round((correct / total) * 1000) / 10 : null;
}
function truncateTitle(text, max = 80) {
  const s = String(text ?? "").trim();
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

export function buildStatsSummary(B, now = new Date()) {
  const rows = B.db.prepare(
    "SELECT id, unit_id, channel, created_at, elapsed_seconds, correct, total, graded, payload, result FROM attempts WHERE kind='exam' ORDER BY created_at DESC, rowid DESC"
  ).all();

  const cutoffDate = new Date(now.getTime());
  cutoffDate.setHours(0, 0, 0, 0);
  cutoffDate.setDate(cutoffDate.getDate() - 125); // 近 18 周（126 天含今天）
  const cutoffDay = `${cutoffDate.getFullYear()}-${String(cutoffDate.getMonth() + 1).padStart(2, "0")}-${String(cutoffDate.getDate()).padStart(2, "0")}`;

  const examCache = new Map();
  const answersCache = new Map();
  const getCachedExam = (unitId) => {
    if (!examCache.has(unitId)) {
      const env = B.contentEnvelope("GET", `/practice/v1/units/${unitId}/exam`, {});
      const d = env && typeof env === "object" && "data" in env ? env.data : env;
      const exam = !d ? null : (d.parts ? d : d.data?.parts ? d.data : d.result?.parts ? d.result : d);
      examCache.set(unitId, exam);
    }
    return examCache.get(unitId);
  };
  const getCachedAnswers = (unitId, exam) => {
    if (!answersCache.has(unitId)) {
      const j = B.content?.answersJson?.(unitId);
      if (j) {
        answersCache.set(unitId, B.getAnswers(unitId));
      } else {
        const out = { available: false, byQuestionId: {}, byNumber: {} };
        for (const part of exam?.parts || []) {
          for (const g of part?.groups || []) {
            for (const q of g?.questions || []) {
              const ra = q.rightAnswer ?? q.correctAnswer;
              if (ra == null || ra === "") continue;
              const right = Array.isArray(ra) ? ra.join("|") : String(ra);
              const rec = { rightAnswer: right, alternatives: right.split("|").map(normAnswerTrim).filter(Boolean) };
              out.available = true;
              if (q.id != null && q.id !== "") out.byQuestionId[String(q.id)] = rec;
              if (q.qNumber != null && q.qNumber !== "") out.byNumber[String(q.qNumber)] = rec;
            }
          }
        }
        answersCache.set(unitId, out);
      }
    }
    return answersCache.get(unitId);
  };

  let totalAttempts = 0;
  let blankAttempts = 0;
  let totalQuestions = 0;
  let totalCorrect = 0;
  const chStats = {
    reading: { q: 0, c: 0, answered: 0 },
    listening: { q: 0, c: 0, answered: 0 }
  };
  const dayMap = new Map();
  const typeMap = new Map();
  const detailCauses = { blank: 0, spell: 0, form: 0, tfng: 0, choice: 0 };
  const recent = [];

  for (const row of rows) {
    const meta = B.unitMeta(row.unit_id) || {};
    const channel = normExamChannel(row.channel || meta.channel);
    if (!channel) continue;

    const payload = safeJson(row.payload, {});
    if (isBlankExamPayload(payload)) {
      blankAttempts += 1;
      continue;
    }

    totalAttempts += 1;
    const exam = getCachedExam(row.unit_id);
    const answers = getCachedAnswers(row.unit_id, exam);
    const result = safeJson(row.result, {});

    // 构建本次作答的逐题映射（零额外 SQL 查询）
    const userByNumber = Object.create(null);
    const userById = Object.create(null);
    for (const p of payload?.parts || []) {
      for (const g of p?.groups || []) {
        for (const q of g?.questions || []) {
          const val = Array.isArray(q?.userAnswer) ? q.userAnswer.join(",") : String(q?.userAnswer ?? "");
          if (q?.qNumber != null) userByNumber[String(q.qNumber)] = val;
          if (q?.id != null) userById[String(q.id)] = val;
        }
      }
    }

    let attemptQ = 0;
    let attemptC = 0;
    let attemptAnswered = 0;

    const sourceParts = exam?.parts?.length ? exam.parts : (result?.webReview?.parts?.length ? result.webReview.parts : null);
    if (sourceParts) {
      for (const part of sourceParts) {
        for (const group of part?.groups || []) {
          const qs = Array.isArray(group?.questions) ? group.questions : [];
          if (!qs.length) continue;
          const entries = qs.map((q) => {
            const ua = q?.qNumber != null && Object.hasOwn(userByNumber, String(q.qNumber))
              ? userByNumber[String(q.qNumber)]
              : (q?.id != null && Object.hasOwn(userById, String(q.id)) ? userById[String(q.id)] : String(q?.userAnswer ?? ""));
            const ans = answers?.available
              ? ((q?.id != null && answers.byQuestionId[String(q.id)]) || answers.byNumber[String(q?.qNumber)] || null)
              : (q?.rightAnswer != null && q.rightAnswer !== ""
                ? { rightAnswer: String(q.rightAnswer), alternatives: String(q.rightAnswer).split("|").map(normAnswerTrim).filter(Boolean) }
                : null);
            return { q, userAnswer: ua, normalized: normAnswerTrim(ua), answer: ans };
          });
          if (group.type === "multiple-choice" && entries.length > 1) alignMultiChoice(entries);

          for (const entry of entries) {
            let state = null;
            let rightRaw = "";
            if (entry.answer) {
              const matched = entry.answer.alternatives.includes(entry.normalized);
              state = matched ? "1" : entry.normalized ? "2" : "0";
              rightRaw = entry.answer.rightAnswer;
            } else if (entry.q?.state != null) {
              state = String(entry.q.state);
              rightRaw = String(entry.q.rightAnswer ?? "");
            }
            if (state == null) continue;

            attemptQ += 1;
            const isCorrect = state === "1";
            if (isCorrect) attemptC += 1;
            if (entry.normalized) attemptAnswered += 1;

            const qType = classifyQuestion(channel, group, entry.q);
            const typeKey = `${channel}:${qType}`;
            let tStat = typeMap.get(typeKey);
            if (!tStat) {
              tStat = { channel, type: qType, label: QUESTION_LABELS[qType] || qType, n: 0, correct: 0 };
              typeMap.set(typeKey, tStat);
            }
            tStat.n += 1;
            if (isCorrect) tStat.correct += 1;

            if (!isCorrect) {
              const u = entry.normalized;
              const alts = rightRaw.split("|").map(normAnswerTrim).filter(Boolean);
              if (!u) {
                detailCauses.blank += 1;
              } else if (group.type === "fill-in-the-blank" || qType.endsWith("_completion") || /_fill$/.test(qType) || qType === "short_answer") {
                if (alts.some((t) => t.replace(/s$/, "") === u.replace(/s$/, "") || t.replace(/^(?:the|a|an) /, "") === u.replace(/^(?:the|a|an) /, ""))) {
                  detailCauses.form += 1;
                } else if (alts.some((t) => levDist(t, u) <= 2)) {
                  detailCauses.spell += 1;
                } else {
                  detailCauses.choice += 1;
                }
              } else if (qType.startsWith("judgment_") || /judgment/i.test(String(group.questionSubtype || group.subtype || ""))) {
                detailCauses.tfng += 1;
              } else {
                detailCauses.choice += 1;
              }
            }
          }
        }
      }
    } else if (row.graded && Number(row.total) > 0) {
      attemptQ = Number(row.total);
      attemptC = Math.max(0, Math.min(attemptQ, Number(row.correct) || 0));
      attemptAnswered = attemptQ;
    }

    totalQuestions += attemptQ;
    totalCorrect += attemptC;
    chStats[channel].q += attemptQ;
    chStats[channel].c += attemptC;
    chStats[channel].answered += attemptAnswered;

    const day = localDayKey(row.created_at);
    if (day && day >= cutoffDay) {
      let d = dayMap.get(day);
      if (!d) {
        d = { day, n: 0, q: 0, c: 0, rQ: 0, rC: 0, lQ: 0, lC: 0 };
        dayMap.set(day, d);
      }
      d.n += 1;
      d.q += attemptQ;
      d.c += attemptC;
      if (channel === "reading") { d.rQ += attemptQ; d.rC += attemptC; }
      else { d.lQ += attemptQ; d.lC += attemptC; }
    }

    if (recent.length < 30) {
      const acc = attemptQ > 0 ? roundPct1(attemptC, attemptQ) : (row.graded && row.total ? roundPct1(Number(row.correct) || 0, Number(row.total)) : null);
      const titleEn = truncateTitle(meta.title || exam?.title || "", 64);
      const titleZh = truncateTitle(meta.titleZh || "", 40);
      recent.push({
        attemptId: row.id,
        unitId: row.unit_id,
        channel,
        titleEn,
        ...(titleZh ? { titleZh } : {}),
        accuracy: acc,
        correct: attemptC,
        total: attemptQ,
        ...(row.elapsed_seconds != null ? { elapsedSeconds: row.elapsed_seconds } : {}),
        completedAt: row.created_at
      });
    }
  }

  const byDay = [...dayMap.values()]
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
    .map((d) => ({
      day: d.day,
      n: d.n,
      acc: roundPct1(d.c, d.q),
      ...(d.rQ > 0 ? { rAcc: roundPct1(d.rC, d.rQ) } : {}),
      ...(d.lQ > 0 ? { lAcc: roundPct1(d.lC, d.lQ) } : {})
    }));

  const byType = [...typeMap.values()]
    .sort((a, b) => b.n - a.n || a.type.localeCompare(b.type))
    .slice(0, 16)
    .map((t) => ({
      channel: t.channel,
      type: t.type,
      label: t.label,
      n: t.n,
      correct: t.correct,
      acc: roundPct1(t.correct, t.n) ?? 0
    }));

  const errorCauses = {
    blank: detailCauses.blank,
    spelling: detailCauses.spell + detailCauses.form,
    judgment: detailCauses.tfng,
    comprehension: detailCauses.choice
  };

  return {
    totalAttempts,
    blankAttempts,
    totalQuestions,
    totalCorrect,
    readingAccuracy: roundPct1(chStats.reading.c, chStats.reading.q),
    listeningAccuracy: roundPct1(chStats.listening.c, chStats.listening.q),
    readingQuestions: chStats.reading.q,
    listeningQuestions: chStats.listening.q,
    readingAnswered: chStats.reading.answered,
    listeningAnswered: chStats.listening.answered,
    byDay,
    byType,
    errorCauses,
    errorCausesDetail: detailCauses,
    recent
  };
}

// ---------------------------------------------------------------- 工具
const MIME = {
  ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".wav": "audio/wav", ".ogg": "audio/ogg",
  ".mp4": "video/mp4", ".webm": "video/webm", ".m3u8": "application/vnd.apple.mpegurl", ".ts": "video/mp2t",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".html": "text/html; charset=utf-8",
  ".pdf": "application/pdf", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf"
};
function sha1(s) { return crypto.createHash("sha1").update(s).digest("hex"); }
// 与 exporter/lib/core.mjs 的 sortedQuery/responseKey 逐字一致（E 的 key 规则，samples.md 第 7 节）：
// key = sha1("GET " + pathname(带 /api 或 /api/listen 前缀) + ("?" + 排序 query，空值丢弃，URLSearchParams 编码))
function sortedQuery(query = {}) {
  const entries = Object.entries(query || {})
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => [k, String(v)])
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1));
  return new URLSearchParams(entries).toString();
}
export function responseKey(method, pathname, query) {
  const q = sortedQuery(query);
  return sha1(`${String(method).toUpperCase()} ${pathname}${q ? "?" + q : ""}`);
}
// ---------------------------------------------------------------- 回放数据
const FUZZY_IGNORABLE = new Set(["includeEntryModes", "locale", "knownHash", "limit", "_t", "t", "ts", "timestamp", "albumId", "historyMode", "variantCode"]);
class ReplayStore {
  constructor(dataDir, log) {
    this.dataDir = dataDir;
    this.log = log;
    this.byKey = new Map();
    this.byRoute = new Map(); // "GET /practice/v1/albums" -> [entry]
    this.load();
  }
  load() {
    this.byKey.clear();
    this.byRoute.clear();
    const respDir = path.join(this.dataDir, "responses");
    const indexFile = path.join(respDir, "index.jsonl");
    if (!fs.existsSync(indexFile)) {
      this.log(`replay: no index at ${indexFile}`);
      return;
    }
    const lines = fs.readFileSync(indexFile, "utf8").split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      const e = safeJson(line);
      if (!e || !e.method || !e.path) continue;
      if (e.ok === false || (e.status && Number(e.status) >= 400)) continue; // 401 等失败记录不回放
      const u = new URL(String(e.path), "http://x");
      const extra = typeof e.query === "string" ? Object.fromEntries(new URLSearchParams(e.query)) : (e.query || {});
      const query = { ...Object.fromEntries(u.searchParams), ...extra };
      const entry = {
        method: String(e.method).toUpperCase(),
        path: stripApiPrefix(normPath(u.pathname)).path,
        query,
        qs: sortedQuery(query),
        bodySha1: e.bodySha1 || e.bodyHash || null,
        file: e.file || (e.key ? `${e.key}.json` : null),
        key: e.key || null
      };
      if (!entry.file) continue;
      if (entry.key) this.byKey.set(entry.key, entry);
      const rk = `${entry.method} ${entry.path}`;
      if (!this.byRoute.has(rk)) this.byRoute.set(rk, []);
      this.byRoute.get(rk).push(entry);
    }
    this.log(`replay: loaded ${lines.length} index rows from ${indexFile}`);
  }
  readEntry(entry) {
    const f = path.join(this.dataDir, "responses", entry.file);
    if (!fs.existsSync(f)) return null;
    return safeJson(fs.readFileSync(f, "utf8"));
  }
  // 返回原始信封 {code,msg,data}，或 null
  lookup(method, apiPath, query, bodyText) {
    const m = String(method).toUpperCase();
    const p = normPath(apiPath);
    // 1) 精确 key（与导出工具同一函数）；index 里没有也直接找文件
    if (m === "GET") for (const variant of [`/api${p}`, `/api/listen${p}`]) {
      const k = responseKey(m, variant, query);
      const e = this.byKey.get(k);
      if (e) return this.readEntry(e);
      const f = path.join(this.dataDir, "responses", `${k}.json`);
      if (fs.existsSync(f)) return safeJson(fs.readFileSync(f, "utf8"));
    }
    // 2) 同一路由下 query 最接近的一条
    const list = this.byRoute.get(`${m} ${p}`) || [];
    if (!list.length) return null;
    const qs = sortedQuery(query);
    const bodySha = bodyText ? sha1(bodyText) : null;
    let hit = list.find((e) => e.qs === qs && (!e.bodySha1 || e.bodySha1 === bodySha));
    if (!hit) {
      // 退一步：query 参数尽量多地相同
      // 只允许“无关紧要”的参数不同（分页游标、unitIds 之类不同就不能拿别的记录顶替）
      let best = null, bestScore = -1;
      const q = Object.fromEntries(Object.entries(query || {}).filter(([, v]) => v !== undefined && v !== null && v !== ""));
      for (const e of list) {
        const keys = new Set([...Object.keys(q), ...Object.keys(e.query)]);
        if ([...keys].some((k) => !FUZZY_IGNORABLE.has(k) && String(q[k] ?? "") !== String(e.query[k] ?? ""))) continue;
        let score = 0;
        for (const [k, v] of Object.entries(query || {})) if (String(e.query[k]) === String(v)) score += 2;
        for (const k of Object.keys(e.query)) if (!(k in (query || {}))) score -= 1;
        if (score > bestScore) { best = e; bestScore = score; }
      }
      // 带 body 的 POST 只在 body 一致时回放
      if (best && (!best.bodySha1 || best.bodySha1 === bodySha)) hit = best;
    }
    return hit ? this.readEntry(hit) : null;
  }
  hasRoute(method, apiPath) { return this.byRoute.has(`${String(method).toUpperCase()} ${normPath(apiPath)}`); }
  // ---- 与 PackStore 相同的内容接口
  hasUnit(unitId) { return this.hasRoute("GET", `/practice/v1/units/${unitId}/exam`); }
  unitIds() { const out = []; for (const rk of this.byRoute.keys()) { const m = /^GET \/practice\/v1\/units\/([^/]+)\/exam$/.exec(rk); if (m) out.push(m[1]); } return out; }
  albumUnitRows() {
    const out = [];
    for (const [rk, list] of this.byRoute) {
      const m = /^GET \/practice\/v1\/(?:units\/writing\/)?albums\/([^/]+)\/units$/.exec(rk);
      if (!m) continue;
      for (const e of list) for (const row of this.readEntry(e)?.data?.list || []) out.push({ albumId: m[1], row });
    }
    return out;
  }
  vocabularyWords() {
    const out = new Map();
    for (const e of this.byRoute.get("GET /practice/v1/listening/vocabulary") || []) for (const w of this.readEntry(e)?.data?.words || []) if (w?.keyDigest || w?.key) out.set(String(w.keyDigest || w.key), w);
    return JSON.parse(rewriteUrls(JSON.stringify([...out.values()])));
  }
  answersJson(unitId) { const f = path.join(this.dataDir, "answers", `${unitId}.json`); return fs.existsSync(f) ? safeJson(fs.readFileSync(f, "utf8"), null) : null; }
  mediaFile(rel) {
    const base = path.resolve(this.dataDir, "media");
    const f = path.resolve(base, "." + path.posix.normalize("/" + rel));
    return f.startsWith(base + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile() ? f : null;
  }
}

function stripApiPrefix(p) {
  if (p.startsWith("/api/listen/")) return { path: p.slice("/api/listen".length), base: "listen" };
  if (p === "/api/listen") return { path: "/", base: "listen" };
  if (p.startsWith("/api/")) return { path: p.slice("/api".length), base: "api" };
  return { path: p, base: "" };
}

// 把响应里的外网 URL 改写成本地 /media/<host>/<path>，保证运行时不连外网。
function rewriteUrls(text, mediaDir) {
  return text.replace(/https?:\\?\/\\?\/([a-zA-Z0-9.-]+)(:\d+)?((?:\\?\/[^\s"'<>\\?#)]*)*)(\?[^\s"'<>\\#)]*)?(#[^\s"'<>\\)]*)?/g, (m, host, port, p) => {
    const h = host.toLowerCase();
    if (h === "localhost" || h === "127.0.0.1") {
      // 旧数据里写死的默认端口 28080 也指向本服务（端口换过之后仍能加载）
      if (port && port !== `:${LOCAL_PORT}` && port !== `:${DEFAULT_LOCAL_PORT}`) return m;
      return m.replace(/^https?:\\?\/\\?\/[^/\\]+/, LOCAL_ORIGIN);
    }
    const escaped = m.includes("\\/");
    const clean = (p || "").replace(/\\\//g, "/");
    const out = `${LOCAL_ORIGIN}/media/${h}${clean}`;
    return escaped ? out.replace(/\//g, "\\/") : out;
  });
}

// ---------------------------------------------------------------- 用户库
function openUserDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  initLearningDb(db);
  initSpeakingDb(db);
  return db;
}

// ---------------------------------------------------------------- 后端
class LocalBackend extends LearningCore {
  constructor({ dataDir, userDataDir, logDir, safeStorage, getBankConfig, account, openDb, syncOptions }) {
    super(DESKTOP_OWNER_ID);
    this.account = account || null;
    this.dataDir = dataDir;
    this.mediaDir = path.join(dataDir, "media");
    this.logDir = logDir;
    fs.mkdirSync(logDir, { recursive: true });
    this.logFile = path.join(logDir, "localapp-backend.log");
    this.unknownFile = path.join(logDir, "localapp-unknown-api.jsonl");
    this.replay = new ReplayStore(dataDir, (m) => this.log(m));
    // 题包：userData/packs/<packId>/。有启用的题包就只用题包；一个都没有时退回 data/responses 回放（兼容）
    this.packs = new PackStore(path.join(userDataDir, "packs"), { mediaPrefix: `${LOCAL_ORIGIN}/media/`, log: (m) => this.log(m) });
    this.vocabContent = createVocabContent(this.packs);
    this.db = (openDb ?? openUserDb)(path.join(userDataDir, "localapp-user.db"));
    this.ai = new AiRoutes({ db: this.db, safeStorage, getBankConfig, account, getReview: (id) => reviewForAi(this, id) }); // localapp: AI 使用同一本地用户库与题包
    this.sync = new CloudSync({
      db: this.db,
      userDataDir,
      getBankConfig,
      account,
      onDataChanged: () => this.resetIndexes(),
      log: (m) => this.log(m),
      ...(syncOptions || {})
    });
    this.routes = buildRoutes(this, desktopRoutes(this));
    refreshExamGrades(this); // localapp: 更新可重算的历史成绩。
  }
  kvSet(k, v) {
    super.kvSet(k, v);
    this.sync?.notifyLocalChange();
  }
  log(msg) {
    try { fs.appendFileSync(this.logFile, `${nowIso()} ${msg}\n`); } catch {}
  }
  get usingPacks() { return this.packs.hasEnabled; }
  // 导入题包（串行），校验通过才安装；返回注册表条目
  importPack(file) {
    const run = async () => { const r = await this.packs.import(file); this.resetIndexes(); this.log(`pack imported ${r.packId} from ${file}`); return r; };
    this.importChain = (this.importChain || Promise.resolve()).catch(() => {}).then(run);
    return this.importChain;
  }
  get content() { return this.usingPacks ? this.packs : this.replay; }
  // 不返回 dataDir：本地路径（含用户家目录）不经 HTTP 暴露。
  contentSource() { return this.usingPacks ? { kind: "packs", packs: this.packs.enabled.map((p) => p.packId) } : { kind: "replay" }; }
  // 内容查询，返回原始信封 {code,data,msg} 或 null
  contentEnvelope(method, p, query, body) {
    if (this.usingPacks) { const d = this.packs.lookup(method, normPath(p), query); return d === undefined ? null : { code: "200", data: d, msg: "OK" }; }
    return this.replay.lookup(method, p, query, body);
  }
  logUnknown(rec) {
    try { fs.appendFileSync(this.unknownFile, JSON.stringify({ at: nowIso(), ...rec }) + "\n"); } catch {}
  }
  adaptContent(env) { return JSON.parse(rewriteUrls(JSON.stringify(env), this.mediaDir)); }
  readContentMedia(url) {
    const file = localMediaFile(this, url);
    return file ? safeJson(fs.readFileSync(file, "utf8"), null) : undefined;
  }
}

function desktopRoutes(B) {
  return {
    auth(on) {
      const auth = async () => {
        const user = await resolveUserInfo(B);
        return ok({ token: LOCAL_TOKEN, accessToken: LOCAL_TOKEN, user, expiresIn: 365 * 86400 });
      };

      // ---- 登录 / 账号：根据当前账号登录态/权益缓存返回真实信息（离线未登录为免费访客）
      on("POST", "/user-auth/v1/email-code/send", () => ok({ sent: true, cooldownSeconds: 60 }));
      on("POST", "/user-auth/v1/email-code/login", auth);
      on("POST", "/user-auth/v1/session/renew", auth);
      on("GET", "/user/v1/user/info", async () => ok(await resolveUserInfo(B)));
      on("GET", "/user/v1/login/web/url", () => ok({ url: "" }));
      on("GET", "/user/v1/login/web", auth);
      on("POST", "/user/v1/login", auth);
      on("POST", "/user/v1/register", auth);
      on("GET", "/user/v1/dev/test-users", () => ok([]));
      on("POST", "/user/v1/dev/test-login", auth);
    },
    policy(on) {
      on("GET", "/electron/update-policy", () => ok(null));
      on("GET", "/practice/v1/packs/latest", () => ok({ list: [] }));
    },
    packs(on) {
      examReviewRoutes(B, on, ok, fail);
      syncRoutes(B, on, ok, fail);
      // ---- 练习记录轻量聚合（替代前端 60 份 Review 瀑布请求，单次响应 < 10 KB）
      on("GET", "/practice/v1/me/stats-summary", () => ok(buildStatsSummary(B)));
      // ---- 题包管理（本地版自有接口，不在原版 API 里）
      on("GET", "/local/packs", () => ok({ packs: B.packs.list(), active: B.contentSource() }));
      // 只接受主进程刚经系统文件对话框选出的路径（trainer:pick-pack-file 登记，一次有效、10 分钟过期）；
      // 下载中心和菜单导入在主进程里直接调用 importPack，不走这里。
      on("POST", "/local/packs/import", async (c) => {
        const file = consumePickedPack(c.body?.path);
        if (!file) return fail("400", "请通过“从文件导入”重新选择题包文件");
        try { const pack = await B.importPack(file); return ok({ pack, active: B.contentSource() }); }
        catch (e) { B.log(`pack import failed ${file}: ${e?.message || e}`); return fail("400", `导入失败：${e?.message || e}`); }
      });
      for (const m of ["PUT", "PATCH"]) on(m, "/local/packs/{id}", (c) => {
        if (typeof c.body?.enabled !== "boolean") return fail("400", "需要 {enabled:true|false}");
        const p = B.packs.setEnabled(c.params.id, c.body.enabled);
        B.resetIndexes();
        return p ? ok({ pack: p, active: B.contentSource() }) : fail("40404", "没有这个题包");
      });
      on("DELETE", "/local/packs/{id}", async (c) => {
        const done = await B.packs.remove(c.params.id);
        B.resetIndexes();
        return done ? ok({ removed: c.params.id, active: B.contentSource() }) : fail("40404", "没有这个题包");
      });
    },
  };
}

function localMediaFile(B, url) {
  const m = /^https?:\/\/[^/]+\/media\/(.+)$/.exec(String(url)) || /^https?:\/\/([^/?#]+)(\/[^?#]*)/.exec(String(url));
  if (!m) return null;
  const rel = m[2] ? `${m[1]}${m[2]}` : m[1];
  return B.content.mediaFile(decodeURIComponent(rel));
}
// ---------------------------------------------------------------- HTTP
// localapp: 只对本应用来源回 CORS 头（不再回显任意 Origin，也不再发 Allow-Private-Network）。
function corsHeaders(req) { return corsHeadersFor(checkLocalRequest(req).corsOrigin, req); }
// 经系统文件对话框选出的题包路径（realpath → 过期时间）。
const pickedPacks = new Map();
const PICK_TTL_MS = 10 * 60 * 1000;
export function rememberPickedPack(file) {
  try {
    const real = fs.realpathSync(String(file));
    if (!fs.statSync(real).isFile()) return;
    pickedPacks.set(real, Date.now() + PICK_TTL_MS);
  } catch {}
}
function consumePickedPack(file) {
  if (typeof file !== "string" || !file || file.length > 4096) return null;
  let real;
  try { real = fs.realpathSync(file); } catch { return null; }
  const until = pickedPacks.get(real);
  pickedPacks.delete(real);
  for (const [k, t] of pickedPacks) if (t < Date.now()) pickedPacks.delete(k);
  return until && until >= Date.now() && fs.statSync(real).isFile() ? real : null;
}
const DEV_ROUTES = process.env.TRAINER_LOCAL_DEV_ROUTES === "1"; // /__localapp/* 只在开发验收时打开
function sendJson(res, req, status, obj) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, { ...corsHeaders(req), "Content-Type": "application/json; charset=utf-8", "Content-Length": body.length, "Cache-Control": "no-store" });
  res.end(body);
}
function serveMedia(B, req, res, rel) {
  let decoded;
  try { decoded = decodeURIComponent(rel); } catch { decoded = rel; }
  const file = B.content.mediaFile(decoded);
  if (!file) {
    B.logUnknown({ kind: "media-miss", path: rel });
    res.writeHead(404, { ...corsHeaders(req), "Content-Type": "text/plain" });
    return res.end("not found");
  }
  const size = fs.statSync(file).size;
  const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
  const base = { ...corsHeaders(req), "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "public, max-age=31536000, immutable" };
  const r = parseByteRange(req.headers.range, size);
  if (r?.unsatisfiable) {
    res.writeHead(416, { ...base, "Content-Range": `bytes */${size}` });
    return res.end();
  }
  if (r) {
    const { start, end } = r;
    res.writeHead(206, { ...base, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": end - start + 1 });
    if (req.method === "HEAD") return res.end();
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...base, "Content-Length": size });
  if (req.method === "HEAD") return res.end();
  fs.createReadStream(file).pipe(res);
}

async function readBody(req) {
  const chunks = [];
  let n = 0;
  for await (const c of req) { n += c.length; if (n > 20 * 1024 * 1024) throw new Error("body too large"); chunks.push(c); }
  return Buffer.concat(chunks).toString("utf8");
}

async function handle(B, req, res) {
  const access = checkLocalRequest(req);
  if (!access.ok) {
    req.resume();
    const body = Buffer.from(JSON.stringify(fail("403", "本地服务只接受本应用的请求")));
    res.writeHead(403, { "Content-Type": "application/json; charset=utf-8", "Content-Length": body.length, "Cache-Control": "no-store", Vary: "Origin" });
    return res.end(body);
  }
  if (access.preflight) {
    res.writeHead(204, corsHeaders(req));
    return res.end();
  }
  const url = new URL(req.url, LOCAL_ORIGIN);
  const p = normPath(url.pathname);
  const { path: apiPath } = stripApiPrefix(p);
  // localapp: AI 独立处理响应与取消，请求正文不经过回放或通用日志。
  if (isAiPath(apiPath)) {
    const out = await B.ai.handle({
      req, res, url, path: apiPath, localOrigin: LOCAL_ORIGIN, headers: corsHeaders(req),
      json: (status, data) => sendJson(res, req, status, data)
    });
    if (req.method === "POST" && res.statusCode < 400) B.sync?.notifyLocalChange();
    return out;
  }
  if (req.method === "OPTIONS") {
    res.writeHead(204, corsHeaders(req));
    return res.end();
  }
  const speakingAudio = /^\/local\/speaking\/audio\/([a-f0-9-]+)$/i.exec(apiPath);
  if (speakingAudio && (req.method === "GET" || req.method === "HEAD")) {
    const audio = readSpeakingAudio(B, speakingAudio[1]);
    if (!audio) return sendJson(res, req, 404, fail("404", "找不到练习录音"));
    return sendBytes(req, res, { ...corsHeaders(req), "Content-Type": audio.mime, "Cache-Control": "no-store" }, audio.data);
  }
  if (p.startsWith("/media/")) return serveMedia(B, req, res, p.slice("/media/".length));
  if (req.method === "GET" && p === "/__localapp/backend-ready") return sendJson(res, req, 200, ok({ ready: B.db.prepare("SELECT 1 AS ready").get().ready === 1 }));
  if (DEV_ROUTES && p === "/__localapp/health") return sendJson(res, req, 200, ok({ replayRoutes: B.replay.byRoute.size, content: B.contentSource() }));
  if (DEV_ROUTES && p === "/__localapp/reload" && req.method === "POST") { B.replay.load(); B.packs.load(); B.resetIndexes(); return sendJson(res, req, 200, ok(true)); }

  // 兼容旧客户端走 /api/listen 的音频等静态文件
  const query = Object.fromEntries(url.searchParams);
  const bodyText = ["POST", "PUT", "PATCH", "DELETE"].includes(req.method) ? await readBody(req) : "";
  const body = bodyText ? safeJson(bodyText, {}) : {};
  const method = req.method === "HEAD" ? "GET" : req.method;

  const ctx = {
    method, path: apiPath, query, body, bodyText, params: {},
    // localapp: 旧 Vue 页面用已调整的 timer.startedAt，直接调用 HTTP 的客户端使用原始起点。
    legacyPause: process.env.XXGG_UI === "new" && (req.headers.origin === "null" ||
      (!!process.env.VITE_DEV_SERVER_URL && req.headers.origin && process.env.VITE_DEV_SERVER_URL.startsWith(req.headers.origin + "/"))),
    replayData: () => B.replayData(method, apiPath, query, bodyText),
    replayOr(fallback, transform) {
      const d = this.replayData();
      if (d === undefined) return fallback();
      return ok(transform ? transform(d) : d);
    }
  };
  for (const r of B.routes) {
    if (r.method !== method) continue;
    const m = r.re.exec(apiPath);
    if (!m) continue;
    r.keys.forEach((k, i) => { ctx.params[k] = decodeURIComponent(m[i + 1]); });
    const out = await r.fn(ctx);
    if (out === null || out === undefined) break; // 交给回放/未知处理
    if (["POST", "PUT", "PATCH", "DELETE"].includes(method) &&
      !apiPath.startsWith("/local/sync/") && !apiPath.startsWith("/local/packs") &&
      !apiPath.startsWith("/user-auth/") && !apiPath.startsWith("/user/") &&
      (String(out?.code) === "200" || (out?.noteStatus && out.noteStatus < 400))) {
      B.sync?.notifyLocalChange();
    }
    if (out.noteStatus) return sendJson(res, req, out.noteStatus, out.body); // localapp: 笔记冲突使用实际 HTTP 状态
    return sendJson(res, req, 200, out);
  }
  const replayed = B.replayEnvelope(method, apiPath, query, bodyText);
  if (replayed) {
    const buf = Buffer.from(JSON.stringify(replayed));
    res.writeHead(200, { ...corsHeaders(req), "Content-Type": "application/json; charset=utf-8", "Content-Length": buf.length, "Cache-Control": "no-store" });
    return res.end(buf);
  }
  B.logUnknown({ method, path: apiPath, query, body: bodyText ? bodyText.slice(0, 2000) : undefined });
  return sendJson(res, req, 200, { code: "200", data: null, msg: "OK" });
}

// 数据目录优先级：① 随包 Resources/local-data（打包进 .app）② XXGG_LOCAL_DATA_DIR ③ userData/local-data
export function resolveDataDir(userDataDir) {
  const hasData = (d) => { try { return !!d && fs.existsSync(path.join(d, "responses", "index.jsonl")); } catch { return false; } };
  const bundled = process.resourcesPath ? path.join(process.resourcesPath, "local-data") : null;
  if (hasData(bundled)) return bundled;
  if (process.env.XXGG_LOCAL_DATA_DIR) return process.env.XXGG_LOCAL_DATA_DIR;
  return path.join(userDataDir, "local-data");
}
let started = null;
let backendInstance = null;
export function getLocalBackend() { return backendInstance; }
// 给主进程菜单“文件 → 导入题包…”用
export async function importPackFromMenu(file) {
  if (!backendInstance) throw new Error("本地后端还没有启动");
  return backendInstance.importPack(file);
}
export function readSpeakingTopics() {
  if (!backendInstance) throw new Error("本地后端还没有启动");
  return backendInstance.packs.speakingTopics();
}
// 仅供未打包的开发/验收运行：TRAINER_LOCAL_TOKEN_FILE 指定时把本次令牌写进 0600 文件，供命名空间里的 Node 验收脚本带上。
function exportTokenForTests(app) {
  const file = process.env.TRAINER_LOCAL_TOKEN_FILE;
  if (!file || app?.isPackaged) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Object.values(localAccessHeaders())[0], { mode: 0o600 });
    fs.chmodSync(file, 0o600);
  } catch {}
}
export function startLocalBackend({ app, safeStorage, getBankConfig, account, openDb, syncOptions, isolated = false, preferredPort }) {
  if (!isolated && started) return started;
  const userDataDir = app.getPath("userData");
  const dataDir = resolveDataDir(userDataDir);
  fs.mkdirSync(dataDir, { recursive: true });
  // 先绑定端口再建后端：题包、单词的媒体地址前缀要用实际端口
  let B = null;
  const makeBackend = () => (B = new LocalBackend({ dataDir, userDataDir, logDir: path.join(userDataDir, "logs"), safeStorage, getBankConfig, account, openDb, syncOptions }));
  const server = http.createServer((req, res) => {
    if (!B) { res.writeHead(503); res.end(); return; }
    handle(B, req, res).catch((e) => {
      B.log(`error ${req.method} ${req.url}: ${e?.stack || e}`);
      try { sendJson(res, req, 200, fail("500", String(e?.message || e))); } catch {}
    });
  });
  server.once("close", () => { B?.sync?.dispose(); });
  server.keepAliveTimeout = 30000;
  const preferred = preferredPort ?? LOCAL_PORT;
  const notes = [];
  const promise = listenWithFallback(server, LOCAL_HOST, preferred, { log: (m) => notes.push(m) }).then((port) => {
    LOCAL_PORT = port;
    LOCAL_ORIGIN = `http://${LOCAL_HOST}:${port}`;
    setLocalPort(port);
    makeBackend();
    exportTokenForTests(app);
    for (const m of notes) B.log(m);
    B.log(`listening on ${LOCAL_ORIGIN}, dataDir=${dataDir}`);
    if (!isolated) backendInstance = B;
    return { ok: true, backend: B, server, port };
  }, (e) => {
    makeBackend();
    B.log(`listen failed: ${e?.message || e}`);
    return { ok: false, error: e, backend: B, server };
  });
  if (!isolated) started = promise;
  return promise;
}
