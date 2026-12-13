// 真实桌面后台 + 合成远端回环测试驱动进程（仅用于 13-desktop-integration 跨进程集成验收，不涉及任何外网或生产数据）。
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

function safeReadJson(file) {
  try {
    if (!existsSync(file)) return null;
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function readRemoteDrafts(db) {
  return db.prepare("SELECT kind, id, updated_at, data FROM web_records ORDER BY kind, id").all().map((r) => ({
    kind: r.kind, id: r.id, updatedAt: r.updated_at, data: r.data == null ? null : JSON.parse(r.data)
  }));
}

function sendMsg(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

// 远端合成云库（落盘到 remoteDir，支持桌面进程重启后继续连接同一合成云端）
let remoteDbs = {};
let nowMs = Date.now();
let tokenSeq = 0;
let remoteCallSeq = 0;
const activeTokens = new Map();
const refreshTokens = new Map();
const remoteState = { offline: false, syncOffline: false, accessTtlMs: 3_600_000 };
const remoteLog = [];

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
  const authForLog = resolveAuth(init.headers);
  let mode = null;
  let parsedSyncBody = null;
  if (route.endsWith("/v1/learning/sync") && init.body) {
    try {
      parsedSyncBody = JSON.parse(Buffer.from(init.body).toString("utf8"));
      mode = parsedSyncBody?.mode || "merge";
    } catch { /* ignore */ }
  }
  const logEntry = {
    seq,
    route,
    mode,
    accountId: authForLog.ok ? authForLog.accountId : null,
    startedAt,
    finishedAt: 0,
    ok: false,
    status: 0,
    error: null
  };
  remoteLog.push(logEntry);
  try {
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
      const auth = resolveAuth(init.headers);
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
      const auth = resolveAuth(init.headers);
      if (!auth.ok) {
        res = Response.json({ error: auth.error }, { status: 401 });
      } else {
        const bodyJson = isHead ? null : (parsedSyncBody ?? JSON.parse(Buffer.from(init.body).toString("utf8")));
        const db = remoteDbs[auth.accountId];
        const data = isHead
          ? syncHead(db, auth.accountId, u.searchParams.get("sinceRevision"))
          : applySync(db, auth.accountId, null, bodyJson, new Date(nowMs).toISOString());
        res = Response.json({ code: "200", data, msg: "OK" });
      }
    } else {
      throw new Error(`Unexpected remote URL: ${url}`);
    }
    logEntry.ok = res.ok;
    logEntry.status = res.status;
    logEntry.finishedAt = Date.now();
    return res;
  } catch (err) {
    logEntry.ok = false;
    logEntry.error = String(err?.code || err?.message || err);
    logEntry.finishedAt = Date.now();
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

async function startDesktop({ userDataDir, proxyMode }) {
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
    syncOptions: { syncBaseUrl: SYNC_BASE, fetchImpl: remoteFetch, clock: () => nowMs, debounceMs: 50, pollMs: 0 }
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

function inspectSyncState() {
  ensureRemote();
  const stateJson = currentUserDataDir ? safeReadJson(join(currentUserDataDir, "cloud-sync-state.json")) : null;
  const draftsJson = currentUserDataDir ? safeReadJson(join(currentUserDataDir, "cloud-sync-drafts.json")) : null;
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
  const localDrafts = desk ? desk.backend.sync.getDrafts() : [];
  return {
    atMs: Date.now(),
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
    localDraftIds: localDrafts.map((d) => `${d.kind}:${d.id}`).sort(),
    remoteLogSeq: remoteCallSeq
  };
}

const handlers = {
  start: (p) => startDesktop(p),
  stop: async () => { await stopDesktop(); return true; },
  flushAuthPush: async () => { await Promise.all(pendingAuthPush.splice(0)); return true; },
  setRemoteState: (p) => { Object.assign(remoteState, p); return remoteState; },
  setClock: ({ ms }) => { nowMs = ms; return nowMs; },
  inspectSyncState: () => inspectSyncState(),
  getRemoteLog: ({ sinceSeq = 0 } = {}) => remoteLog.filter((e) => e.seq > sinceSeq),
  accountState: () => accountApi.state(),
  accountLogin: (input) => accountApi.login(input),
  accountRegister: (input) => accountApi.register(input),
  accountLogout: () => accountApi.logout(),
  accountLogoutAll: () => accountApi.logoutAll(),
  accountDelete: (input) => accountApi.deleteAccount(input),
  accountChangePassword: (input) => accountApi.changePassword(input),
  accountMe: () => accountApi.me(),
  accountBindLegacy: (input) => accountApi.bindLegacy(input),
  accountExpire: ({ code = "TOKEN_INVALID" }) => { accountApi.expire(accountApi.session, code); return true; },
  seedLocalVocab: ({ id, reps = 2 }) => { seedVocab(desk.backend.db, id, reps); desk.backend.sync.notifyLocalChange(); return true; },
  readLocalVocab: () => readVocabIds(desk.backend.db),
  readLocalDrafts: ({ kind = null, id = null } = {}) => desk.backend.sync.getDrafts(kind, id),
  seedRemoteDraft: ({ accountId, draft }) => {
    const db = remoteDbs[String(accountId)];
    applySync(db, String(accountId), null, {
      protocolVersion: 1, deviceId: "seed-remote", sinceRevision: 0, mode: "merge",
      snapshot: { tables: {}, drafts: [draft] }
    }, new Date(nowMs).toISOString());
    return true;
  },
  readRemoteVocab: ({ accountId }) => readVocabIds(remoteDbs[String(accountId)]),
  readRemoteDrafts: ({ accountId }) => readRemoteDrafts(remoteDbs[String(accountId)]),
  shutdown: async () => {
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
