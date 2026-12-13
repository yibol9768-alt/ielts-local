// 30-switch-timing 可控延迟/门控回环测试驱动进程
// 复用真实 candidate 桌面后台（LocalBackend / CloudSync / AccountApi）与 webapi/sync.mjs，
// 仅增加可控远端请求门控、延迟、失败注入与状态只读观测，绝不修改产品源码或既有夹具，无外网、无生产数据。
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";

const ROOT = resolve(new URL("../../..", import.meta.url).pathname);
const MAIN_DIR = join(ROOT, "localapp/app/dist-electron/main");
const WEBAPI_DIR = join(ROOT, "webapi");

const [
  { initLearningDb },
  { initVocabDb },
  { initStudyDb },
  { initAiLearningDb },
  { initSpeakingDb },
  { AccountApi, AccountError },
  { AccountStore },
  { bankSource },
  { localAccessHeaders },
  { startLocalBackend },
  { applySync, syncHead }
] = await Promise.all([
  import(join(MAIN_DIR, "learningCore.js")),
  import(join(MAIN_DIR, "vocabStore.js")),
  import(join(MAIN_DIR, "studyStore.js")),
  import(join(MAIN_DIR, "ai/store.js")),
  import(join(MAIN_DIR, "speakingStore.js")),
  import(join(MAIN_DIR, "account/api.js")),
  import(join(MAIN_DIR, "account/store.js")),
  import(join(MAIN_DIR, "ai/bank-config.js")),
  import(join(MAIN_DIR, "localAccess.js")),
  import(join(MAIN_DIR, "localBackend.js")),
  import(join(WEBAPI_DIR, "sync.mjs"))
]);

const BANK_ORIGIN = "https://127.0.0.1:49996";
const SYNC_BASE = `${BANK_ORIGIN}/web/api`;
const USERS = {
  A: { id: 701, phone: "19900009701", password: "SynthPasswordA1", role: "user", activeSessions: 1, legacyCodeBound: false },
  B: { id: 802, phone: "19900009802", password: "SynthPasswordB2", role: "user", activeSessions: 1, legacyCodeBound: false }
};

function openLocalSqlite(file) {
  if (file !== ":memory:") mkdirSync(join(file, ".."), { recursive: true });
  const db = new DatabaseSync(file);
  if (file !== ":memory:") db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;");
  db.exec("BEGIN");
  try {
    initLearningDb(db);
    initSpeakingDb(db);
    initVocabDb(db);
    initStudyDb(db);
    initAiLearningDb(db);
    db.exec("COMMIT");
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch {}
    throw e;
  }
  db.transaction = (fn) => {
    const run = (...args) => {
      if (db.isTransaction) return fn(...args);
      db.exec("BEGIN IMMEDIATE");
      try { const r = fn(...args); db.exec("COMMIT"); return r; }
      catch (e) { db.exec("ROLLBACK"); throw e; }
    };
    run.immediate = run;
    return run;
  };
  return db;
}

function openRemoteSqlite(file) {
  const db = openLocalSqlite(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS web_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS web_records (
      kind TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL, data TEXT,
      PRIMARY KEY(kind, id)
    ) STRICT;
  `);
  return db;
}

function seedVocab(db, id, reps = 2, updatedAt = "2026-12-12T08:00:00.000Z") {
  db.prepare(`
    INSERT INTO vocab_cards(id,data,due,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET data=excluded.data, due=excluded.due, updated_at=excluded.updated_at
  `).run(
    id,
    JSON.stringify({ id, reps, due: "2026-12-20T00:00:00.000Z", last: updatedAt }),
    "2026-12-20T00:00:00.000Z",
    updatedAt
  );
}

function readVocabIds(db) {
  return db.prepare("SELECT id FROM vocab_cards ORDER BY id").all().map((r) => r.id);
}

function readVocabCount(db) {
  return Number(db.prepare("SELECT COUNT(*) AS c FROM vocab_cards").get()?.c || 0);
}

function readRemoteDrafts(db) {
  return db.prepare("SELECT kind, id, updated_at, data FROM web_records ORDER BY kind, id").all().map((r) => ({
    kind: r.kind, id: r.id, updatedAt: r.updated_at, data: r.data == null ? null : JSON.parse(r.data)
  }));
}

function readRemoteRevision(db) {
  const row = db.prepare("SELECT value FROM web_meta WHERE key='sync_revision'").get();
  return row ? Number(row.value) : 0;
}

function safeReadJson(file) {
  try {
    if (!existsSync(file)) return null;
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function sendMsg(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

function abortableSleep(ms, signal) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolveSleep, rejectSleep) => {
    if (signal?.aborted) {
      rejectSleep(Object.assign(new Error("ABORTED"), { name: "AbortError", code: "ABORTED" }));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolveSleep();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      rejectSleep(Object.assign(new Error("ABORTED"), { name: "AbortError", code: "ABORTED" }));
    };
    const cleanup = () => {
      signal?.removeEventListener?.("abort", onAbort);
    };
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

let remoteDbs = {};
let nowMs = Date.now();
let tokenSeq = 0;
let remoteCallSeq = 0;
const activeTokens = new Map();
const refreshTokens = new Map();
const remoteState = { offline: false, syncOffline: false, accessTtlMs: 3_600_000 };
const remoteLog = [];

// 可控远端门控/延迟/失败规则
const gateRules = [];
const heldGates = new Map(); // gateId -> { resolve, reject, timer, info }

function clearRemoteGates() {
  gateRules.length = 0;
  for (const [id, entry] of heldGates.entries()) {
    clearTimeout(entry.timer);
    entry.resolve({ action: "continue" });
    heldGates.delete(id);
  }
}

function matchGateRule(phase, ctx) {
  for (let i = 0; i < gateRules.length; i++) {
    const r = gateRules[i];
    if ((r.phase || "request") !== phase) continue;
    if (r.routeSuffix && !ctx.route.endsWith(r.routeSuffix)) continue;
    if (r.mode && r.mode !== ctx.mode) continue;
    if (r.accountId && String(r.accountId) !== String(ctx.accountId || "")) continue;
    if (r.once !== false) gateRules.splice(i, 1);
    return r;
  }
  return null;
}

async function runGateRule(rule, ctx, signal) {
  if (!rule) return;
  if (rule.delayMs > 0) {
    await abortableSleep(rule.delayMs, signal);
  }
  if (rule.failCode) {
    throw Object.assign(new Error(rule.failCode), { code: rule.failCode });
  }
  if (rule.hold) {
    const gateId = rule.gateId || `gate-${ctx.seq}`;
    const maxHoldMs = Number(rule.maxHoldMs) > 0 ? Number(rule.maxHoldMs) : 10_000;
    const outcome = await new Promise((resolveHold, rejectHold) => {
      if (signal?.aborted) {
        sendMsg({ event: "remote-gate-aborted", gateId, seq: ctx.seq, route: ctx.route, mode: ctx.mode, accountId: ctx.accountId, atMs: Date.now() });
        rejectHold(Object.assign(new Error("ABORTED"), { name: "AbortError", code: "ABORTED" }));
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        heldGates.delete(gateId);
        sendMsg({ event: "remote-gate-aborted", gateId, seq: ctx.seq, route: ctx.route, mode: ctx.mode, accountId: ctx.accountId, atMs: Date.now() });
        rejectHold(Object.assign(new Error("ABORTED"), { name: "AbortError", code: "ABORTED" }));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener?.("abort", onAbort);
        heldGates.delete(gateId);
        rejectHold(Object.assign(new Error(`GATE_TIMEOUT:${gateId}`), { code: "ETIMEDOUT" }));
      }, maxHoldMs);
      heldGates.set(gateId, {
        timer,
        info: { gateId, ...ctx },
        resolve: (val) => {
          clearTimeout(timer);
          signal?.removeEventListener?.("abort", onAbort);
          heldGates.delete(gateId);
          resolveHold(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          signal?.removeEventListener?.("abort", onAbort);
          heldGates.delete(gateId);
          rejectHold(err);
        }
      });
      signal?.addEventListener?.("abort", onAbort, { once: true });
      sendMsg({ event: "remote-gate-hit", gateId, seq: ctx.seq, route: ctx.route, mode: ctx.mode, accountId: ctx.accountId, phase: rule.phase || "request", atMs: Date.now() });
    });
    if (outcome?.action === "fail-network") {
      throw Object.assign(new Error("ECONNREFUSED"), { code: "ECONNREFUSED" });
    }
  }
}

function ensureRemote() {
  if (remoteDbs[String(USERS.A.id)]) return;
  remoteDbs = {
    [String(USERS.A.id)]: openRemoteSqlite(":memory:"),
    [String(USERS.B.id)]: openRemoteSqlite(":memory:")
  };
}

function issueTokens(user) {
  const seq = ++tokenSeq;
  const accessToken = `at_${user.id}_${seq}`;
  const refreshToken = `rt_${user.id}_${seq}`;
  activeTokens.set(accessToken, { accountId: String(user.id), user, refreshToken });
  refreshTokens.set(refreshToken, { accountId: String(user.id), user });
  return {
    accessToken,
    refreshToken,
    accessExpiresAt: new Date(nowMs + remoteState.accessTtlMs).toISOString(),
    expiresIn: Math.floor(remoteState.accessTtlMs / 1000)
  };
}

function resolveAuth(headers) {
  const raw = String(headers?.Authorization || headers?.authorization || "");
  const tok = raw.startsWith("Bearer ") ? raw.slice(7) : "";
  const info = activeTokens.get(tok);
  if (!info) return { ok: false, error: "TOKEN_INVALID" };
  return { ok: true, token: tok, ...info };
}

async function remoteFetch(url, init = {}) {
  const u = new URL(String(url));
  const route = u.pathname;
  const seq = ++remoteCallSeq;
  const startedAt = Date.now();
  const auth = resolveAuth(init.headers);
  let mode = null;
  let parsedBody = null;
  if (route.endsWith("/v1/learning/sync") && init.body) {
    parsedBody = JSON.parse(Buffer.from(init.body).toString("utf8"));
    mode = parsedBody?.mode || "merge";
  }
  const ctx = { seq, route, mode, accountId: auth.ok ? auth.accountId : null };
  const logEntry = { seq, route, mode, accountId: ctx.accountId, startedAt, finishedAt: 0, ok: false, status: 0, error: null, aborted: false };
  remoteLog.push(logEntry);

  try {
    const reqRule = matchGateRule("request", ctx);
    await runGateRule(reqRule, ctx, init.signal);

    let res;
    if (route.endsWith("/v1/auth/login")) {
      if (remoteState.offline) throw Object.assign(new Error("ECONNREFUSED"), { code: "ECONNREFUSED" });
      const body = JSON.parse(String(init.body || "{}"));
      const user = Object.values(USERS).find((x) => x.phone === body.phone);
      if (!user) res = Response.json({ error: "INVALID_CREDENTIALS" }, { status: 401 });
      else {
        logEntry.accountId = String(user.id);
        res = Response.json({ user: { ...user }, ...issueTokens(user) });
      }
    } else if (route.endsWith("/v1/auth/me")) {
      if (remoteState.offline) throw Object.assign(new Error("ECONNREFUSED"), { code: "ECONNREFUSED" });
      if (!auth.ok) res = Response.json({ error: auth.error }, { status: 401 });
      else res = Response.json({ user: { ...auth.user }, quota: { resetAt: new Date(nowMs + 86_400_000).toISOString(), features: {} } });
    } else if (route.endsWith("/v1/auth/refresh")) {
      if (remoteState.offline) throw Object.assign(new Error("ECONNREFUSED"), { code: "ECONNREFUSED" });
      const body = JSON.parse(String(init.body || "{}"));
      const info = refreshTokens.get(body.refreshToken);
      if (!info) res = Response.json({ error: "TOKEN_INVALID" }, { status: 401 });
      else {
        refreshTokens.delete(body.refreshToken);
        logEntry.accountId = info.accountId;
        res = Response.json(issueTokens(info.user));
      }
    } else if (route.endsWith("/v1/auth/logout")) {
      const raw = String(init.headers?.Authorization || "");
      const at = raw.startsWith("Bearer ") ? raw.slice(7) : "";
      activeTokens.delete(at);
      res = Response.json({ ok: true });
    } else if (route.endsWith("/v1/learning/sync/head") || route.endsWith("/v1/learning/sync")) {
      if (remoteState.offline || remoteState.syncOffline) throw Object.assign(new Error("ECONNREFUSED"), { code: "ECONNREFUSED" });
      const isHead = route.endsWith("/v1/learning/sync/head");
      if (!auth.ok) {
        res = Response.json({ error: auth.error }, { status: 401 });
      } else {
        const db = remoteDbs[auth.accountId];
        const data = isHead
          ? syncHead(db, auth.accountId, u.searchParams.get("sinceRevision"))
          : applySync(db, auth.accountId, null, parsedBody, new Date(nowMs).toISOString());
        res = Response.json({ code: "200", data, msg: "OK" });
      }
    } else {
      throw new Error(`Unexpected remote URL: ${url}`);
    }

    const respRule = matchGateRule("response", ctx);
    await runGateRule(respRule, ctx, init.signal);

    logEntry.ok = res.ok;
    logEntry.status = res.status;
    logEntry.finishedAt = Date.now();
    sendMsg({ event: "remote-call-done", ...logEntry });
    return res;
  } catch (err) {
    logEntry.ok = false;
    logEntry.error = String(err?.code || err?.message || err);
    logEntry.aborted = err?.name === "AbortError" || err?.code === "ABORTED";
    logEntry.finishedAt = Date.now();
    sendMsg({ event: "remote-call-done", ...logEntry });
    throw err;
  }
}

let desk = null;
let accountApi = null;
let currentUserDataDir = null;
let offAuthPush = null;
let offRendererChange = null;
const pendingAuthPush = [];

function createProxy(api, bankConfig, mode) {
  const sessions = new WeakMap();
  let nextSession = 0;
  const handle = (session) => {
    if (!session) return null;
    if (!sessions.has(session)) sessions.set(session, ++nextSession);
    return sessions.get(session);
  };
  const getSession = (id) => {
    const session = api.session;
    return id != null && handle(session) === id ? session : null;
  };
  const wrapError = async (fn) => {
    try { return await fn(); }
    catch (error) { throw new AccountError(error.code, error.message, error); }
  };
  const base = {
    aiCredentials: () => wrapError(async () => {
      const { sourceUrl, accessCode } = await bankConfig();
      const { session, ...credentials } = await api.aiCredentials({ source: bankSource(sourceUrl), accessCode });
      return {
        ...credentials,
        session: handle(session),
        ...(mode === "new-shell" ? { accountId: session?.user?.id != null ? String(session.user.id) : null } : {})
      };
    }),
    retryAccess: (id, token) => wrapError(async () => {
      const session = getSession(id);
      if (!session) throw Object.assign(new Error("登录已过期"), { code: "TOKEN_EXPIRED" });
      return api.retryAccess(session, token);
    }),
    observeAi: (credentials, info, code) => {
      if (!credentials || typeof credentials !== "object") return Promise.resolve();
      const session = getSession(credentials.session);
      if (credentials.session != null && !session) return Promise.resolve();
      api.observeAi({ ...credentials, session }, info, code);
      return Promise.resolve();
    }
  };
  if (mode === "new-shell") {
    base.currentSession = async () => {
      const session = api.session;
      return { session: handle(session), accountId: session?.user?.id != null ? String(session.user.id) : null };
    };
  }
  return base;
}

async function stopDesktop() {
  offAuthPush?.(); offAuthPush = null;
  offRendererChange?.(); offRendererChange = null;
  if (desk) {
    desk.server.closeAllConnections?.();
    await new Promise((r) => desk.server.close(r));
    desk.backend.db.close();
    desk = null;
  }
  if (accountApi) {
    clearTimeout(accountApi.timer);
    accountApi = null;
  }
}

async function startDesktop({ userDataDir, proxyMode, debounceMs = 50 }) {
  await stopDesktop();
  ensureRemote();
  currentUserDataDir = userDataDir;
  const bankConfig = () => ({ sourceUrl: BANK_ORIGIN, accessCode: "" });
  const store = new AccountStore({ file: join(userDataDir, "trainer-account.json") });
  accountApi = new AccountApi({ store, getBankConfig: bankConfig, fetchImpl: remoteFetch, clock: () => nowMs });
  accountApi.configure();
  const proxy = createProxy(accountApi, bankConfig, proxyMode);

  desk = await startLocalBackend({
    app: { getPath: () => userDataDir, isPackaged: false },
    account: proxy,
    getBankConfig: bankConfig,
    openDb: openLocalSqlite,
    isolated: true,
    preferredPort: 0,
    syncOptions: { syncBaseUrl: SYNC_BASE, fetchImpl: remoteFetch, clock: () => nowMs, debounceMs, pollMs: 0 }
  });
  if (!desk.ok) throw desk.error;

  offRendererChange = accountApi.onChange((st) => {
    sendMsg({ event: "account-on-change", state: st });
  });

  if (proxyMode === "new-shell") {
    let lastKey = "";
    offAuthPush = accountApi.onChange((st) => {
      const session = accountApi.session;
      const payload = {
        signedIn: Boolean(session),
        status: st?.status || (session ? "signedIn" : "guest"),
        accountId: session?.user?.id != null ? String(session.user.id) : null
      };
      const key = `${payload.signedIn}:${payload.status}:${payload.accountId ?? ""}`;
      if (key === lastKey) return;
      lastKey = key;
      pendingAuthPush.push(Promise.resolve().then(() => desk.backend.sync.onAuthStateChanged(payload)).catch(() => {}));
    });
  }
  return { port: desk.port, headers: localAccessHeaders() };
}

function inspectBackend() {
  ensureRemote();
  const stateJson = currentUserDataDir ? safeReadJson(join(currentUserDataDir, "cloud-sync-state.json")) : null;
  const draftsJson = currentUserDataDir ? safeReadJson(join(currentUserDataDir, "cloud-sync-drafts.json")) : null;
  const acctJson = currentUserDataDir ? safeReadJson(join(currentUserDataDir, "trainer-account.json")) : null;
  const stashDir = currentUserDataDir ? join(currentUserDataDir, "cloud-sync-accounts") : null;
  const stashFiles = [];
  if (stashDir && existsSync(stashDir)) {
    for (const name of readdirSync(stashDir).sort()) {
      if (!name.endsWith(".json")) continue;
      const parsed = safeReadJson(join(stashDir, name));
      stashFiles.push({
        name,
        accountId: parsed?.accountId ?? null,
        vocabIds: (parsed?.snapshot?.tables?.vocab_cards || []).map((r) => r.id).sort(),
        draftIds: (parsed?.snapshot?.drafts || []).map((d) => `${d.kind}:${d.id}`).sort()
      });
    }
  }
  const dbA = remoteDbs[String(USERS.A.id)];
  const dbB = remoteDbs[String(USERS.B.id)];
  return {
    atMs: Date.now(),
    accountSessionId: accountApi?.session?.user?.id != null ? String(accountApi.session.user.id) : null,
    accountFileSignedIn: Boolean(acctJson?.session?.user?.id),
    accountFileId: acctJson?.session?.user?.id != null ? String(acctJson.session.user.id) : null,
    syncStatus: desk ? desk.backend.sync.status() : null,
    persisted: stateJson ? {
      boundAccountId: stateJson.boundAccountId ?? null,
      stashedAccountId: stateJson.stashedAccountId ?? null,
      pendingClearAccountId: stateJson.pendingClearAccountId ?? null,
      pendingOfflineAccountId: stateJson.pendingOfflineAccountId ?? null,
      lastRevision: stateJson.lastRevision ?? 0,
      localDirty: Boolean(stateJson.localDirty),
      syncedDraftsAccountId: stateJson.syncedDrafts?.accountId ?? null,
      syncedDraftKeys: Object.keys(stateJson.syncedDrafts?.items || {}).sort()
    } : null,
    draftsFileIds: Array.isArray(draftsJson?.drafts) ? draftsJson.drafts.map((d) => `${d.kind}:${d.id}`).sort() : [],
    stashFiles,
    localVocabIds: desk ? readVocabIds(desk.backend.db) : [],
    localVocabCount: desk ? readVocabCount(desk.backend.db) : 0,
    localDrafts: desk ? desk.backend.sync.getDrafts() : [],
    remoteA: {
      vocabIds: readVocabIds(dbA),
      vocabCount: readVocabCount(dbA),
      drafts: readRemoteDrafts(dbA),
      revision: readRemoteRevision(dbA)
    },
    remoteB: {
      vocabIds: readVocabIds(dbB),
      vocabCount: readVocabCount(dbB),
      drafts: readRemoteDrafts(dbB),
      revision: readRemoteRevision(dbB)
    },
    heldGates: [...heldGates.keys()],
    remoteLogCount: remoteLog.length
  };
}

const handlers = {
  start: (p) => startDesktop(p),
  stop: async () => { await stopDesktop(); return true; },
  flushAuthPush: async () => { await Promise.all(pendingAuthPush.splice(0)); return true; },
  setRemoteState: (p) => { Object.assign(remoteState, p); return remoteState; },
  setClock: ({ ms }) => { nowMs = ms; return nowMs; },
  addRemoteGate: (rule) => { gateRules.push(rule); return { count: gateRules.length }; },
  releaseRemoteGate: ({ gateId, action = "continue" }) => {
    const entry = heldGates.get(gateId);
    if (!entry) return { released: false };
    entry.resolve({ action });
    return { released: true };
  },
  clearRemoteGates: () => { clearRemoteGates(); return true; },
  getRemoteLog: () => remoteLog,
  clearRemoteLog: () => { remoteLog.length = 0; return true; },
  inspectBackend: () => inspectBackend(),
  accountState: () => accountApi.state(),
  accountLogin: (input) => accountApi.login(input),
  accountLogout: () => accountApi.logout(),
  accountMe: () => accountApi.me(),
  seedLocalVocab: ({ id, reps = 2 }) => { seedVocab(desk.backend.db, id, reps); desk.backend.sync.notifyLocalChange(); return true; },
  readLocalVocab: () => readVocabIds(desk.backend.db),
  readLocalDrafts: ({ kind = null, id = null } = {}) => desk.backend.sync.getDrafts(kind, id),
  readRemoteVocab: ({ accountId }) => readVocabIds(remoteDbs[String(accountId)]),
  readRemoteDrafts: ({ accountId }) => readRemoteDrafts(remoteDbs[String(accountId)]),
  shutdown: async () => {
    clearRemoteGates();
    await stopDesktop();
    for (const db of Object.values(remoteDbs)) db.close();
    remoteDbs = {};
    setImmediate(() => process.exit(0));
    return true;
  }
};

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  let req;
  try { req = JSON.parse(line); } catch { return; }
  try {
    const value = await handlers[req.method](req.params || {});
    sendMsg({ id: req.id, ok: true, value });
  } catch (err) {
    sendMsg({ id: req.id, ok: false, error: { message: String(err?.message || err), code: err?.code } });
  }
});
sendMsg({ event: "ready" });
