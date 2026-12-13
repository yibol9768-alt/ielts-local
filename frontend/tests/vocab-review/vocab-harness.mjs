// 真实桌面 localBackend + 真实 webapi 双路径回环驱动进程（仅使用本地合成小词书、临时 SQLite 与合成账号）。
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { installDesktopSynthVocabPack, buildWebapiSynthVocabPack, SYNTH_BOOK_ID } from "./synth-vocab-book.mjs";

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
  { applySync, syncHead },
  { startWebApi }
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
  import(join(WEBAPI_DIR, "sync.mjs")),
  import(join(WEBAPI_DIR, "server.mjs"))
]);

const BANK_ORIGIN = "https://127.0.0.1:49946";
const SYNC_BASE = `${BANK_ORIGIN}/web/api`;
const DESKTOP_USERS = {
  A: { id: 7461, phone: "19900007461", password: "SynthVocabA46", role: "user", activeSessions: 1, legacyCodeBound: false },
  B: { id: 8462, phone: "19900008462", password: "SynthVocabB46", role: "user", activeSessions: 1, legacyCodeBound: false }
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

function openRemoteSqlite() {
  const db = openLocalSqlite(":memory:");
  db.exec(`
    CREATE TABLE IF NOT EXISTS web_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS web_records (
      kind TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL, data TEXT,
      PRIMARY KEY(kind, id)
    ) STRICT;
  `);
  return db;
}

function dumpVocabDb(db) {
  const cards = db.prepare("SELECT id, data, due, updated_at FROM vocab_cards ORDER BY id").all().map((r) => ({
    id: r.id,
    due: r.due,
    updatedAt: r.updated_at,
    card: JSON.parse(r.data)
  }));
  const logs = db.prepare("SELECT seq, entry_id, book, at, kind, mode, rating, correct, ms FROM vocab_log ORDER BY seq").all().map((r) => ({
    seq: Number(r.seq),
    id: r.entry_id,
    book: r.book,
    at: r.at,
    kind: r.kind,
    mode: r.mode,
    rating: r.rating,
    correct: r.correct == null ? null : Boolean(r.correct),
    ms: r.ms
  }));
  const kv = {};
  for (const k of ["vocab:settings", "vocab:checkins", "vocab:stars"]) {
    const row = db.prepare("SELECT v FROM kv WHERE k=?").get(k);
    kv[k.slice("vocab:".length)] = row ? JSON.parse(row.v) : null;
  }
  return { cards, logs, kv };
}

function pickStagingPort() {
  return new Promise((resolvePort, rejectPort) => {
    const tryPort = (attempt) => {
      if (attempt > 40) return rejectPort(new Error("Could not allocate free port in 39100-39899"));
      const port = 39100 + Math.floor(Math.random() * 790);
      const srv = net.createServer();
      srv.once("error", () => tryPort(attempt + 1));
      srv.listen(port, "127.0.0.1", () => {
        srv.close(() => resolvePort(port));
      });
    };
    tryPort(0);
  });
}

// ------------------------------------------------------------ Desktop harness
let desk = null;
let deskAccountApi = null;
let deskOffAuth = null;
let deskRoot = null;
let remoteDbs = {};
let nowMs = Date.now();
let tokenSeq = 0;
const activeTokens = new Map();
const refreshTokens = new Map();
const pendingAuthPush = [];

function resetRemote() {
  for (const db of Object.values(remoteDbs)) db.close();
  remoteDbs = {
    [String(DESKTOP_USERS.A.id)]: openRemoteSqlite(),
    [String(DESKTOP_USERS.B.id)]: openRemoteSqlite()
  };
  activeTokens.clear();
  refreshTokens.clear();
}

function issueTokens(user) {
  const seq = ++tokenSeq;
  const accessToken = `at46_${user.id}_${seq}`;
  const refreshToken = `rt46_${user.id}_${seq}`;
  activeTokens.set(accessToken, { accountId: String(user.id), user, refreshToken });
  refreshTokens.set(refreshToken, { accountId: String(user.id), user });
  return {
    accessToken,
    refreshToken,
    accessExpiresAt: new Date(nowMs + 3_600_000).toISOString(),
    expiresIn: 3600
  };
}

async function remoteFetch(url, init = {}) {
  const u = new URL(String(url));
  const route = u.pathname;
  const tok = String(init.headers?.Authorization || init.headers?.authorization || "").replace(/^Bearer /, "");
  const info = activeTokens.get(tok);
  if (route.endsWith("/v1/auth/login")) {
    const body = JSON.parse(String(init.body || "{}"));
    const user = Object.values(DESKTOP_USERS).find((x) => x.phone === body.phone);
    if (!user) return Response.json({ error: "INVALID_CREDENTIALS" }, { status: 401 });
    return Response.json({ user: { ...user }, ...issueTokens(user) });
  }
  if (route.endsWith("/v1/auth/me")) {
    if (!info) return Response.json({ error: "TOKEN_INVALID" }, { status: 401 });
    return Response.json({ user: { ...info.user }, quota: { resetAt: new Date(nowMs + 86_400_000).toISOString(), features: {} } });
  }
  if (route.endsWith("/v1/auth/logout")) {
    activeTokens.delete(tok);
    return Response.json({ ok: true });
  }
  if (route.endsWith("/v1/learning/sync/head") || route.endsWith("/v1/learning/sync")) {
    if (!info) return Response.json({ error: "TOKEN_INVALID" }, { status: 401 });
    const db = remoteDbs[info.accountId];
    const isHead = route.endsWith("/v1/learning/sync/head");
    const bodyJson = isHead ? null : JSON.parse(Buffer.from(init.body).toString("utf8"));
    const data = isHead
      ? syncHead(db, info.accountId, u.searchParams.get("sinceRevision"))
      : applySync(db, info.accountId, null, bodyJson, new Date(nowMs).toISOString());
    return Response.json({ code: "200", data, msg: "OK" });
  }
  throw new Error(`Unexpected remote URL: ${url}`);
}

async function stopDesktop() {
  deskOffAuth?.();
  deskOffAuth = null;
  if (desk) {
    desk.server.closeAllConnections?.();
    await new Promise((r) => desk.server.close(r));
    desk.backend.db.close();
    desk = null;
  }
  if (deskAccountApi) {
    clearTimeout(deskAccountApi.timer);
    deskAccountApi = null;
  }
  if (deskRoot) {
    rmSync(deskRoot, { recursive: true, force: true });
    deskRoot = null;
  }
}

async function startDesktop({ resetCloud = true } = {}) {
  await stopDesktop();
  if (resetCloud || !remoteDbs[String(DESKTOP_USERS.A.id)]) resetRemote();
  nowMs = Date.now();
  deskRoot = mkdtempSync(join(tmpdir(), "v46-desk-"));
  const userDataDir = join(deskRoot, "userData");
  mkdirSync(join(userDataDir, "packs"), { recursive: true });
  installDesktopSynthVocabPack(join(userDataDir, "packs"));

  const bankConfig = () => ({ sourceUrl: BANK_ORIGIN, accessCode: "" });
  const store = new AccountStore({ file: join(userDataDir, "trainer-account.json") });
  deskAccountApi = new AccountApi({ store, getBankConfig: bankConfig, fetchImpl: remoteFetch, clock: () => nowMs });
  deskAccountApi.configure();

  const sessions = new WeakMap();
  let nextSession = 0;
  const handle = (s) => (!s ? null : (sessions.has(s) ? sessions.get(s) : (sessions.set(s, ++nextSession), nextSession)));
  const getSession = (id) => (id != null && handle(deskAccountApi.session) === id ? deskAccountApi.session : null);
  const wrapError = async (fn) => {
    try { return await fn(); }
    catch (e) { throw new AccountError(e.code, e.message, e); }
  };
  const proxy = {
    aiCredentials: () => wrapError(async () => {
      const { sourceUrl, accessCode } = bankConfig();
      const { session, ...creds } = await deskAccountApi.aiCredentials({ source: bankSource(sourceUrl), accessCode });
      return { ...creds, session: handle(session), accountId: session?.user?.id != null ? String(session.user.id) : null };
    }),
    retryAccess: (id, token) => wrapError(async () => {
      const session = getSession(id);
      if (!session) throw Object.assign(new Error("expired"), { code: "TOKEN_EXPIRED" });
      return deskAccountApi.retryAccess(session, token);
    }),
    observeAi: () => Promise.resolve(),
    currentSession: async () => {
      const session = deskAccountApi.session;
      return { session: handle(session), accountId: session?.user?.id != null ? String(session.user.id) : null };
    }
  };

  desk = await startLocalBackend({
    app: { getPath: () => userDataDir, isPackaged: false },
    account: proxy,
    getBankConfig: bankConfig,
    openDb: openLocalSqlite,
    isolated: true,
    preferredPort: 0,
    syncOptions: { syncBaseUrl: SYNC_BASE, fetchImpl: remoteFetch, clock: () => nowMs, debounceMs: 60_000, pollMs: 0 }
  });
  if (!desk.ok) throw desk.error;

  let lastKey = "";
  deskOffAuth = deskAccountApi.onChange((st) => {
    const session = deskAccountApi.session;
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

  return {
    port: desk.port,
    headers: localAccessHeaders(),
    bookId: SYNTH_BOOK_ID,
    users: DESKTOP_USERS
  };
}

// ------------------------------------------------------------ WebAPI harness
let webApp = null;
let webRoot = null;
let webStateDir = null;

async function stopWeb() {
  if (webApp) {
    await webApp.close();
    webApp = null;
  }
  if (webRoot) {
    rmSync(webRoot, { recursive: true, force: true });
    webRoot = null;
    webStateDir = null;
  }
}

async function startWeb() {
  await stopWeb();
  webRoot = mkdtempSync(join(tmpdir(), "v46-web-"));
  webStateDir = join(webRoot, "state");
  const packBuildDir = join(webRoot, "pack-build");
  const { mediaRoot, refs } = await buildWebapiSynthVocabPack(packBuildDir);
  const port = await pickStagingPort();
  const origin = `https://127.0.0.1:${port}`;
  webApp = await startWebApi({
    stateDir: webStateDir,
    mediaRoot,
    packs: refs,
    port,
    origin,
    basePath: "/web"
  });
  return {
    port,
    origin,
    apiBase: `http://127.0.0.1:${port}/web/api`,
    bookId: SYNTH_BOOK_ID
  };
}

function readWebUserDb(userId) {
  const file = join(webStateDir, "learn", `${String(userId)}.sqlite`);
  if (!existsSync(file)) return { exists: false, cards: [], logs: [], kv: { settings: null, checkins: null, stars: null }, idempotencyCount: 0 };
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const dumped = dumpVocabDb(db);
    let idempotencyCount = 0;
    try {
      idempotencyCount = Number(db.prepare("SELECT COUNT(*) AS c FROM web_idempotency").get()?.c || 0);
    } catch {}
    return { exists: true, ...dumped, idempotencyCount };
  } finally {
    db.close();
  }
}

// ------------------------------------------------------------ RPC handlers
const handlers = {
  startDesktop: (p) => startDesktop(p),
  stopDesktop: async () => { await stopDesktop(); return true; },
  seedDesktop: ({ cards = [], logs = [], kv = {} }) => {
    const db = desk.backend.db;
    const now = new Date().toISOString();
    const putCard = db.prepare(`
      INSERT INTO vocab_cards(id,data,due,updated_at) VALUES(?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET data=excluded.data, due=excluded.due, updated_at=excluded.updated_at
    `);
    const putLog = db.prepare("INSERT INTO vocab_log(entry_id,book,at,kind,mode,rating,correct,ms) VALUES(?,?,?,?,?,?,?,?)");
    db.transaction(() => {
      for (const c of cards) putCard.run(c.id, JSON.stringify(c), c.due ?? null, now);
      for (const e of logs) putLog.run(e.id, e.book ?? SYNTH_BOOK_ID, e.at ?? now, e.kind ?? "review", e.mode ?? null, e.rating ?? null, e.correct == null ? null : e.correct ? 1 : 0, e.ms ?? null);
      for (const [k, v] of Object.entries(kv)) desk.backend.kvSet(`vocab:${k}`, v);
    })();
    return true;
  },
  clearDesktopVocab: () => {
    const db = desk.backend.db;
    db.transaction(() => {
      db.exec("DELETE FROM vocab_cards; DELETE FROM vocab_log; DELETE FROM kv WHERE k LIKE 'vocab:%';");
    })();
    return true;
  },
  readDesktopDb: () => dumpVocabDb(desk.backend.db),
  readDesktopSyncMeta: () => ({
    boundAccountId: desk.backend.sync.persisted?.boundAccountId ?? null,
    stashedAccountId: desk.backend.sync.persisted?.stashedAccountId ?? null,
    accountSwitchSeq: desk.backend.sync.accountSwitchSeq
  }),
  deskLogin: async ({ who }) => {
    const u = DESKTOP_USERS[who];
    const r = await deskAccountApi.login({ phone: u.phone, password: u.password, remember: true });
    await Promise.all(pendingAuthPush.splice(0));
    await desk.backend.sync.trigger("login");
    return r;
  },
  deskLogout: async () => {
    const r = await deskAccountApi.logout();
    await Promise.all(pendingAuthPush.splice(0));
    await desk.backend.sync.trigger("logout");
    return r;
  },
  deskSyncNow: () => desk.backend.sync.syncNow({ reason: "manual", force: true }),
  readRemoteDb: ({ accountId }) => dumpVocabDb(remoteDbs[String(accountId)]),

  startWeb: () => startWeb(),
  stopWeb: async () => { await stopWeb(); return true; },
  readWebUserDb: ({ userId }) => readWebUserDb(userId),
  clearWebUserVocab: ({ userId }) => {
    const file = join(webStateDir, "learn", `${String(userId)}.sqlite`);
    if (!existsSync(file)) return true;
    const db = new DatabaseSync(file);
    try {
      db.exec("BEGIN IMMEDIATE; DELETE FROM vocab_cards; DELETE FROM vocab_log; DELETE FROM kv WHERE k LIKE 'vocab:%'; DELETE FROM web_idempotency; COMMIT;");
    } finally {
      db.close();
    }
    return true;
  },

  shutdown: async () => {
    await stopDesktop();
    await stopWeb();
    for (const db of Object.values(remoteDbs)) db.close();
    remoteDbs = {};
    setImmediate(() => process.exit(0));
    return true;
  }
};

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  let req;
  try { req = JSON.parse(line); } catch { return; }
  try {
    const value = await handlers[req.method](req.params || {});
    send({ id: req.id, ok: true, value });
  } catch (err) {
    send({ id: req.id, ok: false, error: { message: String(err?.stack || err?.message || err), code: err?.code } });
  }
});
send({ event: "ready" });
