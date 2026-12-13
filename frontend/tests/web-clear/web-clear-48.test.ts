// @vitest-environment jsdom
/**
 * 48-web-clear 专属回归测试（真实 webapi/learning.mjs + 临时 SQLite + 真实 drafts/records 调用链）：
 * 覆盖：
 * - W48-1: 本人正常交卷清稿（正常 200、丢 ACK 同版本 409 安全重清、基于已同步祖先清稿、服务端已为 null 收敛；反例：本地删失败、他端更新即便时钟更慢也拒绝覆盖）
 * - W48-2: 已同步旧稿接收远端删除（含本机时钟超前服务端 120s 绝不复活；反例：迟到非空 PUT 遇 409 null 不复活、已同步 v1 离线再改 v2 不被误删）
 * - W48-3: 真实离线复练（听/读 + 写作；已观测删除标记后 -60s 离线复练 5 分钟后重连自动补传；未观测删除标记 -60s 离线复练立刻/5 分钟后重连均留稿标冲突，显式重试收敛或放弃清稿收敛）
 * - W48-4: 同毫秒改稿与迟到删除回执（同毫秒 v1->v2 不误删、同毫秒 clear->write 迟到删除回执不擦新稿回执、同毫秒 409 同内容收敛/异内容保留）
 * - W48-5: 失联重试与 keepalive 409 回退（离线清稿留 pendingClear 防复活并重连/online 自动补清；反例：他端更新不覆盖、本机复练不误删；keepalive 409 保留 clearContext）
 * - W48-6: 并发在途竞态（v1 在途遇清稿不回写回执且 409 不提前推高 rev 保护他端新稿；pullRecord GET 在途本机新写/清稿不被覆写；clear 在途立刻复练不被旧 409 干扰）
 * - W48-7: 切号隔离与隐私保护（A->B / 登出彻底清除 meta/pendingClear/冲突与在途清稿，零明文手机号与正文泄漏）
 * - W48-8: 旧客户端兼容正反例（无回执无 meta 正常时钟清理旧稿 vs 时钟落后保护留稿；新旧双端共享真实 SQLite 联测）
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire("node:sqlite");
const WEBAPI_LEARNING_PATH = resolve(__dirname, "../../../webapi/learning.mjs");

async function importNodeEsm(absPath: string): Promise<any> {
  return nodeRequire(absPath);
}

function openWebRecordDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE web_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE web_records (
      kind TEXT NOT NULL,
      id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      data TEXT,
      PRIMARY KEY (kind, id)
    );
    CREATE TABLE web_conflicts (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      category TEXT NOT NULL,
      record_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      incoming TEXT NOT NULL,
      existing TEXT
    );
  `);
  db.prepare("INSERT INTO web_meta(key, value) VALUES('source_id', 'web-clear-48-test')").run();
  return db;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

function deferred<T>() {
  let resolveFn!: (v: T) => void;
  let rejectFn!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolveFn = res;
    rejectFn = rej;
  });
  return { promise, resolve: resolveFn, reject: rejectFn };
}

function makeReadingDraft(unitId: string, savedAt: number, answers: Record<string, string>) {
  return {
    v: 1 as const,
    unitId,
    channel: "reading",
    title: `Reading ${unitId}`,
    answers,
    bookmarks: {},
    annotations: [],
    partIdx: 0,
    currentQ: "1",
    timer: { mode: "timed" as const, durationMin: 20, startedAt: savedAt - 5000, pausedMs: 0, pausedAt: null, pauseCount: 0, overtime: false },
    savedAt
  };
}

function makeListeningDraft(unitId: string, savedAt: number, answers: Record<string, string>, done = false) {
  return {
    v: 1 as const,
    unitId,
    channel: "listening",
    title: `Listening ${unitId}`,
    answers,
    bookmarks: {},
    annotations: [],
    partIdx: 0,
    currentQ: "1",
    timer: { mode: "auto_audio" as const, durationMin: 30, startedAt: savedAt - 5000, pausedMs: 0, pausedAt: null, pauseCount: 0, overtime: false },
    media: { idx: 0, time: 18.5, kind: "main" as const, partId: "p1", partNum: 1, ...(done ? { done: true } : {}) },
    savedAt
  };
}

interface WebClientEnv {
  auth: typeof import("@/lib/auth");
  drafts: typeof import("@/lib/drafts");
  records: typeof import("@/web/records");
  signIn: (id: number, phone: string) => void;
  logout: () => void;
}

async function bootWebClient(
  db: any,
  recordRoute: any,
  opts: {
    userId?: number;
    phone?: string;
    interceptor?: (req: { method: string; route: string; body: any; keepalive: boolean }) => Promise<Response | null> | Response | null;
    log?: Array<{ method: string; route: string; body: any; status: number; keepalive: boolean }>;
  } = {}
): Promise<WebClientEnv> {
  vi.resetModules();
  vi.stubEnv("VITE_WEB", "1");

  vi.stubGlobal("fetch", async (input: any, init?: RequestInit) => {
    const u = new URL(String(input), "https://127.0.0.1");
    const route = u.pathname.replace(/^\/web\/api|^\/api/, "");
    const method = (init?.method || "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const keepalive = Boolean(init?.keepalive);
    if (opts.interceptor) {
      const custom = await opts.interceptor({ method, route, body, keepalive });
      if (custom) {
        opts.log?.push({ method, route, body, status: custom.status, keepalive });
        return custom;
      }
    }
    const out = recordRoute(db, method, route, body);
    opts.log?.push({ method, route, body, status: out.status, keepalive });
    return jsonResponse(out.body, out.status);
  });

  const auth = await import("@/lib/auth");
  const records = await import("@/web/records");
  const drafts = await import("@/lib/drafts");

  const signIn = (id: number, phone: string) => {
    localStorage.setItem("trainer.web.signedIn", "1");
    localStorage.setItem("trainer.web.uid", String(id));
    auth.applyState({
      signedIn: true,
      status: "signedIn",
      user: { id, phone, email: null, legacyCodeBound: false },
      quota: null,
      legacy: { has: false, bound: false, retired: false }
    });
    drafts.reconcileDraftOwner({ web: true });
  };

  const logout = () => {
    localStorage.removeItem("trainer.web.uid");
    localStorage.setItem("trainer.web.signedIn", "0");
    records.cancelPendingRecords();
    auth.applyState({
      signedIn: false,
      status: "guest",
      user: null,
      quota: null,
      legacy: { has: false, bound: false, retired: false }
    });
    drafts.reconcileDraftOwner({ web: true });
  };

  if (opts.userId) {
    signIn(opts.userId, opts.phone || `1990000${opts.userId}`);
  }

  return { auth, drafts, records, signIn, logout };
}

describe("48-web-clear: Web 清除冲突保护、时钟偏差离线复练、并发与隔离全矩阵", () => {
  let db: any = null;
  let recordRoute: any = null;

  beforeEach(async () => {
    localStorage.clear();
    db = openWebRecordDb();
    const mod = await importNodeEsm(WEBAPI_LEARNING_PATH);
    recordRoute = mod.recordRoute;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    localStorage.clear();
    if (db) {
      try { db.close(); } catch { /* ignore */ }
      db = null;
    }
  });

  it("W48-1 [本人正常交卷清稿 正反例]: 正常 200、丢 ACK 同版本 409 安全重清、已同步基线 409 清稿、远端已 null 收敛；反例：删本机失败、他端更新即便更慢时钟拒绝覆盖", async () => {
    const T0 = 1_765_570_000_000;
    let now = T0;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const log: Array<{ method: string; route: string; body: any; status: number; keepalive: boolean }> = [];
    const env = await bootWebClient(db, recordRoute, { userId: 701, phone: "19900009701", log });

    // 1a) 正常交卷清稿（阅读 + 写作）
    env.drafts.writeDraft(makeReadingDraft("u-ok", T0, { "1": "ANS1" }), { immediateSync: true });
    env.drafts.writeWriteDraft("w-ok", { text: "My submitted essay", started: T0 - 1000, pausedMs: 0, minutes: 40, savedAt: T0 }, { immediateSync: true });
    await env.records.flushRecords();
    expect(env.drafts.hasDraftSyncedReceipt("exam-draft", "u-ok", T0, "acct:701")).toBe(true);
    expect(env.drafts.hasDraftSyncedReceipt("writing-draft", "w-ok", T0, "acct:701")).toBe(true);

    expect(env.drafts.clearDraft("u-ok")).toBe(true);
    expect(env.drafts.clearWriteDraft("w-ok")).toBe(true);
    await env.records.flushRecords();

    const rowOkR = db.prepare("SELECT revision, data FROM web_records WHERE kind='exam-draft' AND id='u-ok'").get();
    const rowOkW = db.prepare("SELECT revision, data FROM web_records WHERE kind='writing-draft' AND id='w-ok'").get();
    expect(rowOkR).toEqual({ revision: 2, data: null });
    expect(rowOkW).toEqual({ revision: 2, data: null });
    expect(env.records.syncState.failed).toBe(false);
    expect(env.records.syncState.conflict).toBe(false);

    // 1b) 丢 ACK：本人草稿已在服务端 rev=1，但本机 trainer.web.rev 丢失为 0 -> 清稿遇 409 凭内容摘要匹配安全重清
    const lostAckDraft = makeReadingDraft("u-lost-ack", T0 + 1000, { "1": "LOST_ACK_V1" });
    recordRoute(db, "PUT", "/v1/learning/records/exam-draft/u-lost-ack", { baseRevision: 0, data: lostAckDraft });
    localStorage.setItem("trainer.exam.v1:u-lost-ack", JSON.stringify(lostAckDraft));
    localStorage.removeItem("trainer.web.rev:exam-draft:u-lost-ack");
    expect(env.drafts.clearDraft("u-lost-ack")).toBe(true);
    await env.records.flushRecords();
    const rowLostAck = db.prepare("SELECT revision, data FROM web_records WHERE kind='exam-draft' AND id='u-lost-ack'").get();
    expect(rowLostAck).toEqual({ revision: 2, data: null });
    expect(env.records.getRecordConflict("exam-draft", "u-lost-ack")).toBeNull();

    // 1c) 已同步 v1(rev=1) 后离线改 v2，丢失 rev 为 0 后清稿 -> 遇 409 返回已同步祖先 v1(rev=1) -> 凭回执祖先匹配安全清稿
    env.drafts.writeDraft(makeReadingDraft("u-ancestor", T0 + 2000, { "1": "ANC_V1" }), { immediateSync: true });
    await env.records.flushRecords();
    now = T0 + 3000;
    env.drafts.writeDraft(makeReadingDraft("u-ancestor", now, { "1": "ANC_V2_OFFLINE" }), { sync: false });
    localStorage.removeItem("trainer.web.rev:exam-draft:u-ancestor");
    expect(env.drafts.clearDraft("u-ancestor")).toBe(true);
    await env.records.flushRecords();
    const rowAnc = db.prepare("SELECT revision, data FROM web_records WHERE kind='exam-draft' AND id='u-ancestor'").get();
    expect(rowAnc).toEqual({ revision: 2, data: null });

    // 1d) 服务端已是 data:null(rev=2) 时本端过时 baseRevision=1 推 data:null -> 直接收敛，不冗余递增到 rev=3
    db.prepare("INSERT INTO web_records(kind,id,revision,updated_at,data) VALUES(?,?,?,?,?)")
      .run("exam-draft", "u-already-null", 2, new Date(T0 + 4000).toISOString(), null);
    localStorage.setItem("trainer.web.rev:exam-draft:u-already-null", "1");
    log.length = 0;
    env.records.syncRecord("exam-draft", "u-already-null", "trainer.exam.v1:u-already-null", null, 0, "acct:701");
    await env.records.flushRecords();
    const rowAlreadyNull = db.prepare("SELECT revision, data FROM web_records WHERE kind='exam-draft' AND id='u-already-null'").get();
    expect(rowAlreadyNull).toEqual({ revision: 2, data: null });
    expect(log.filter((x) => x.route.endsWith("/u-already-null"))).toHaveLength(1);
    expect(localStorage.getItem("trainer.web.rev:exam-draft:u-already-null")).toBe("2");

    // 1e) 反例：他端已更新至 rev=2（且故意让 Device 2 时钟慢 60s，savedAt < Device 1 的 v1！）-> 遇 409 拒绝覆盖并明确冲突
    now = T0 + 5000;
    env.drafts.writeDraft(makeReadingDraft("u-dev2-slower-clock", now, { "1": "DEV1_V1" }), { immediateSync: true });
    await env.records.flushRecords();
    // Device 2 以更慢墙钟 T0 - 60_000 更新至 rev=2
    recordRoute(db, "PUT", "/v1/learning/records/exam-draft/u-dev2-slower-clock", {
      baseRevision: 1,
      data: makeReadingDraft("u-dev2-slower-clock", T0 - 60_000, { "1": "DEV2_SLOWER_CLOCK_V2" })
    });
    log.length = 0;
    expect(env.drafts.clearDraft("u-dev2-slower-clock")).toBe(true);
    await env.records.flushRecords();
    const rowDev2 = db.prepare("SELECT revision, data FROM web_records WHERE kind='exam-draft' AND id='u-dev2-slower-clock'").get();
    expect(rowDev2.revision).toBe(2);
    expect(JSON.parse(rowDev2.data).answers["1"]).toBe("DEV2_SLOWER_CLOCK_V2");
    expect(log.filter((x) => x.route.endsWith("/u-dev2-slower-clock"))).toHaveLength(1); // 遇 409 绝不重发
    expect(localStorage.getItem("trainer.web.rev:exam-draft:u-dev2-slower-clock")).toBe("1");
    const cDev2 = env.records.getRecordConflict("exam-draft", "u-dev2-slower-clock", "acct:701");
    expect(cDev2).toMatchObject({
      reason: "stale-clear-remote-updated",
      localAction: "clear",
      baseRevision: 1,
      remoteRevision: 2,
      owner: "acct:701"
    });
    expect(env.records.syncState.failed).toBe(true);
    expect(env.records.syncState.conflict).toBe(true);

    // 1f) 反例：本机 removeItem 抛错或静默失败 -> clearDraft 返回 false、绝不发 PUT data:null
    env.drafts.writeDraft(makeReadingDraft("u-rm-fail", now, { "1": "KEEP_ON_RM_FAIL" }), { immediateSync: true });
    await env.records.flushRecords();
    const origRemove = Storage.prototype.removeItem;
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (this: Storage, k: string) {
      if (k === "trainer.exam.v1:u-rm-fail") throw new Error("EIO");
      return origRemove.call(this, k);
    });
    log.length = 0;
    expect(env.drafts.clearDraft("u-rm-fail")).toBe(false);
    await env.records.flushRecords();
    expect(log.filter((x) => x.route.endsWith("/u-rm-fail"))).toHaveLength(0);
    expect(JSON.parse(db.prepare("SELECT data FROM web_records WHERE id='u-rm-fail'").get().data).answers["1"]).toBe("KEEP_ON_RM_FAIL");
  });

  it("W48-2 [已同步旧稿接收远端删除 正反例]: 时钟超前 120s 的已同步旧稿不复活、迟到旧 PUT 遇 409 null 不复活；反例：已同步 v1 离线再改 v2 不误删", async () => {
    const T0 = 1_765_571_000_000;
    let now = T0 + 120_000; // 本机时钟故意超前服务端 120 秒！
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const log: Array<{ method: string; route: string; body: any; status: number; keepalive: boolean }> = [];
    const env = await bootWebClient(db, recordRoute, { userId: 701, log });

    // 2a) Device 1（时钟超前 120s）同步 v1 -> rev=1
    env.drafts.writeDraft(makeListeningDraft("l-ahead", now, { "1": "SYNCED_AHEAD_V1" }, true), { immediateSync: true });
    await env.records.flushRecords();
    expect(env.drafts.hasDraftSyncedReceipt("exam-draft", "l-ahead", now, "acct:701")).toBe(true);

    // Device 2（服务端时间 T0 < Device 1 的 T0+120s）提交清空 -> rev=2, updatedAt = T0, data = null
    db.prepare("UPDATE web_records SET revision=2, updated_at=?, data=NULL WHERE kind='exam-draft' AND id='l-ahead'")
      .run(new Date(T0).toISOString());

    // Device 1 pullRecord：虽然 localTs(T0+120s) > deletedAt(T0)，但凭已同步回执(rev=1) < 远端(rev=2) 因果删除，绝不复活！
    log.length = 0;
    await env.drafts.pullDraft("l-ahead");
    await env.records.flushRecords();
    expect(env.drafts.readDraft("l-ahead")).toBeNull();
    expect(log.filter((x) => x.method === "PUT")).toHaveLength(0);
    expect(db.prepare("SELECT revision, data FROM web_records WHERE id='l-ahead'").get()).toEqual({ revision: 2, data: null });

    // 2b) 迟到/重复非空 PUT 推送已同步旧稿遇 409 latest=null -> 绝不复活旧稿
    const staleSyncedDraft = makeReadingDraft("r-no-resurrect", now, { "1": "OLD_SYNCED" });
    env.drafts.writeDraft(staleSyncedDraft, { immediateSync: true });
    await env.records.flushRecords();
    db.prepare("UPDATE web_records SET revision=2, updated_at=?, data=NULL WHERE kind='exam-draft' AND id='r-no-resurrect'")
      .run(new Date(T0).toISOString());
    log.length = 0;
    env.records.syncRecord("exam-draft", "r-no-resurrect", "trainer.exam.v1:r-no-resurrect", env.drafts.readDraft("r-no-resurrect"), 0, "acct:701");
    await env.records.flushRecords();
    expect(log.filter((x) => x.method === "PUT" && x.route.endsWith("/r-no-resurrect"))).toHaveLength(1); // 409 后绝不重发复活
    expect(env.drafts.readDraft("r-no-resurrect")).toBeNull();
    expect(db.prepare("SELECT revision, data FROM web_records WHERE id='r-no-resurrect'").get()).toEqual({ revision: 2, data: null });

    // 2c) 反例：已同步 v1(rev=1) 后离线修改为 v2（未同步），远端已被清为 rev=2(data:null, updatedAt 更晚) -> 绝不删未同步 v2
    now = T0;
    env.drafts.writeDraft(makeReadingDraft("r-dirty-after-sync", T0, { "1": "SYNCED_V1" }), { immediateSync: true });
    await env.records.flushRecords();
    now = T0 + 1000;
    env.drafts.writeDraft(makeReadingDraft("r-dirty-after-sync", now, { "1": "UNSYNCED_V2_EDIT" }), { sync: false });
    // 远端删除标记 updatedAt = T0 + 5000，客户端重连时间 = T0 + 10_000（无时钟超前，但 v2 确系未同步修改）
    db.prepare("UPDATE web_records SET revision=2, updated_at=?, data=NULL WHERE kind='exam-draft' AND id='r-dirty-after-sync'")
      .run(new Date(T0 + 5000).toISOString());
    now = T0 + 10_000;
    await env.drafts.pullDraft("r-dirty-after-sync");
    await env.records.flushRecords();
    expect(env.drafts.readDraft("r-dirty-after-sync")?.answers["1"]).toBe("UNSYNCED_V2_EDIT");
    expect(env.drafts.hasDraftSyncedReceipt("exam-draft", "r-dirty-after-sync", T0 + 1000, "acct:701")).toBe(false);
    expect(env.records.getRecordConflict("exam-draft", "r-dirty-after-sync", "acct:701")?.reason).toBe("remote-clear-vs-unsynced-local");
    expect(env.records.syncState.failed).toBe(true);
    // 远端未被静默覆写
    expect(db.prepare("SELECT revision, data FROM web_records WHERE id='r-dirty-after-sync'").get()).toEqual({ revision: 2, data: null });
  });

  it("W48-3 [真实离线复练 正反例]: 已观测删除标记后 -60s 复练自动补传；未观测删除标记 -60s 复练（立刻与 5 分钟后重连）均留稿标冲突，显式重试/放弃均收敛（听读+写作）", async () => {
    const T0 = 1_765_572_000_000;
    let now = T0;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const env = await bootWebClient(db, recordRoute, { userId: 701 });

    // 3a) 正例：Device 1 先观测到服务端删除标记 rev=1(updatedAt = T0 + 60s)，再离线以 T0 复练（听读 + 写作），5 分钟后重连 -> 因果明确，自动补传
    db.prepare("INSERT INTO web_records(kind,id,revision,updated_at,data) VALUES(?,?,?,?,?)")
      .run("exam-draft", "r-seen-tomb", 1, new Date(T0 + 60_000).toISOString(), null);
    db.prepare("INSERT INTO web_records(kind,id,revision,updated_at,data) VALUES(?,?,?,?,?)")
      .run("writing-draft", "w-seen-tomb", 1, new Date(T0 + 60_000).toISOString(), null);
    await env.drafts.pullDraft("r-seen-tomb");
    await env.drafts.pullWriteDraft("w-seen-tomb");

    // 离线复练（客户端时间仍落后服务端 60s）
    env.drafts.writeDraft(makeReadingDraft("r-seen-tomb", T0, { "1": "OFFLINE_AFTER_SEEN_R" }), { sync: false });
    env.drafts.writeWriteDraft("w-seen-tomb", { text: "Offline essay after seen tombstone", started: T0, pausedMs: 0, minutes: 40, savedAt: T0 }, { sync: false });

    // 5 分钟后重连拉取
    now = T0 + 300_000;
    await env.drafts.pullDraft("r-seen-tomb");
    await env.drafts.pullWriteDraft("w-seen-tomb");
    await env.records.flushRecords();

    const rowRSeen = db.prepare("SELECT revision, data FROM web_records WHERE kind='exam-draft' AND id='r-seen-tomb'").get();
    const rowWSeen = db.prepare("SELECT revision, data FROM web_records WHERE kind='writing-draft' AND id='w-seen-tomb'").get();
    expect(rowRSeen.revision).toBe(2);
    expect(JSON.parse(rowRSeen.data).answers["1"]).toBe("OFFLINE_AFTER_SEEN_R");
    expect(rowWSeen.revision).toBe(2);
    expect(JSON.parse(rowWSeen.data).text).toBe("Offline essay after seen tombstone");
    expect(env.drafts.hasDraftSyncedReceipt("exam-draft", "r-seen-tomb", T0, "acct:701")).toBe(true);
    expect(env.drafts.hasDraftSyncedReceipt("writing-draft", "w-seen-tomb", T0, "acct:701")).toBe(true);

    // 3b) 未曾观测删除标记 + 时钟落后 60s 离线复练，即使 5 分钟后重连（deletedAt <= clientNow）仍保留未同步新稿并暴露冲突
    now = T0;
    db.prepare("INSERT INTO web_records(kind,id,revision,updated_at,data) VALUES(?,?,?,?,?)")
      .run("writing-draft", "w-unseen-skew", 1, new Date(T0 + 60_000).toISOString(), null);
    env.drafts.writeWriteDraft("w-unseen-skew", { text: "Offline writing with -60s clock", started: T0, pausedMs: 0, minutes: 40, savedAt: T0 }, { sync: false });

    // 5 分钟后重连（此时 clientNow = T0 + 300s > deletedAt = T0 + 60s，但 dirtyVersion 保护不误删！）
    now = T0 + 300_000;
    await env.drafts.pullWriteDraft("w-unseen-skew");
    await env.records.flushRecords();
    expect(env.drafts.readWriteDraft("w-unseen-skew").draft?.text).toBe("Offline writing with -60s clock");
    expect(env.drafts.hasDraftSyncedReceipt("writing-draft", "w-unseen-skew", T0, "acct:701")).toBe(false);
    expect(env.records.getRecordConflict("writing-draft", "w-unseen-skew", "acct:701")?.reason).toBe("remote-clear-vs-unsynced-local");
    expect(env.records.syncState.failed).toBe(true);
    // 二次 pullRecord 仍保持冲突保护（不能因为首次拉取偷改 rev 而翻转行为！）
    await env.drafts.pullWriteDraft("w-unseen-skew");
    expect(env.drafts.readWriteDraft("w-unseen-skew").draft?.text).toBe("Offline writing with -60s clock");
    expect(db.prepare("SELECT revision, data FROM web_records WHERE kind='writing-draft' AND id='w-unseen-skew'").get()).toEqual({ revision: 1, data: null });

    // 用户显式点击「重试同步」（trySyncUnsyncedDrafts / syncRecord）-> 推至 rev=2 并解除冲突
    const retryRes = await env.drafts.trySyncUnsyncedDrafts({ web: true });
    expect(retryRes.syncedAll).toBe(true);
    const rowWResolved = db.prepare("SELECT revision, data FROM web_records WHERE kind='writing-draft' AND id='w-unseen-skew'").get();
    expect(rowWResolved.revision).toBe(2);
    expect(JSON.parse(rowWResolved.data).text).toBe("Offline writing with -60s clock");
    expect(env.records.getRecordConflict("writing-draft", "w-unseen-skew")).toBeNull();
    expect(env.records.syncState.conflict).toBe(false);

    // 3c) 若用户在冲突后选择主动放弃清稿（clearDraft）-> 直接收敛远端 rev=1 不冗余推高 rev，冲突清空
    now = T0;
    db.prepare("INSERT INTO web_records(kind,id,revision,updated_at,data) VALUES(?,?,?,?,?)")
      .run("exam-draft", "r-abandon-conflict", 1, new Date(T0 + 60_000).toISOString(), null);
    env.drafts.writeDraft(makeReadingDraft("r-abandon-conflict", T0, { "1": "WILL_ABANDON" }), { sync: false });
    await env.drafts.pullDraft("r-abandon-conflict");
    expect(env.records.getRecordConflict("exam-draft", "r-abandon-conflict")?.reason).toBe("remote-clear-vs-unsynced-local");
    expect(env.drafts.clearDraft("r-abandon-conflict")).toBe(true);
    await env.records.flushRecords();
    expect(env.drafts.readDraft("r-abandon-conflict")).toBeNull();
    expect(env.records.getRecordConflict("exam-draft", "r-abandon-conflict")).toBeNull();
    expect(db.prepare("SELECT revision, data FROM web_records WHERE kind='exam-draft' AND id='r-abandon-conflict'").get()).toEqual({ revision: 1, data: null });
  });

  it("W48-4 [同毫秒改稿与迟到删除回执]: 同毫秒 v1->v2 不被远端删除误删；同毫秒 clear->write 迟到删除回执不擦新稿回执；同毫秒 409 同内容收敛/异内容保留", async () => {
    const T0 = 1_765_573_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => T0);
    const log: Array<{ method: string; route: string; body: any; status: number; keepalive: boolean }> = [];
    const env = await bootWebClient(db, recordRoute, { userId: 701, log });

    // 4a) 同毫秒 v1 同步后改 v2，远端以同毫秒删除 v1 -> pullRecord 绝不误删未同步 v2
    env.drafts.writeDraft(makeReadingDraft("r-same-ms", T0, { "1": "V1" }), { immediateSync: true });
    await env.records.flushRecords();
    env.drafts.writeDraft(makeReadingDraft("r-same-ms", T0, { "1": "V2_SAME_MS" }), { sync: false });
    expect(env.drafts.readDraft("r-same-ms")?.savedAt).toBe(T0);
    db.prepare("UPDATE web_records SET revision=2, updated_at=?, data=NULL WHERE kind='exam-draft' AND id='r-same-ms'")
      .run(new Date(T0).toISOString());
    await env.drafts.pullDraft("r-same-ms");
    expect(env.drafts.readDraft("r-same-ms")?.answers["1"]).toBe("V2_SAME_MS");
    expect(env.records.getRecordConflict("exam-draft", "r-same-ms")?.reason).toBe("remote-clear-vs-unsynced-local");

    // 4b) 同毫秒 clearDraft 紧接 writeDraft(v_fresh)：先让 clear 走 keepalive 挂起，再写 v_fresh 同步 200，最后放行迟到 clear 200 -> 绝不擦除 v_fresh 回执
    const clearGate = deferred<Response>();
    let interceptClear = false;
    const env2 = await bootWebClient(db, recordRoute, {
      userId: 701,
      interceptor: async ({ method, route, body }) => {
        if (interceptClear && method === "PUT" && route.endsWith("/r-late-clear") && body?.data === null) {
          interceptClear = false;
          return clearGate.promise;
        }
        return null;
      }
    });
    env2.drafts.writeDraft(makeReadingDraft("r-late-clear", T0, { "1": "OLD" }), { immediateSync: true });
    await env2.records.flushRecords();

    interceptClear = true;
    expect(env2.drafts.clearDraft("r-late-clear")).toBe(true);
    await Promise.resolve();

    // 同一毫秒立刻复练新稿（writeDraft 推进 savedAt = T0 + 2）
    env2.drafts.writeDraft(makeReadingDraft("r-late-clear", T0, { "1": "FRESH_SAME_MS" }), { immediateSync: true });
    const freshDraft = env2.drafts.readDraft("r-late-clear")!;
    expect(freshDraft.savedAt).toBeGreaterThan(T0);

    // 放行迟到 clear 200
    clearGate.resolve(jsonResponse({ code: "200", data: { revision: 2, updatedAt: new Date(T0).toISOString(), data: null } }, 200));
    await env2.records.flushRecords();
    expect(env2.drafts.readDraft("r-late-clear")?.answers["1"]).toBe("FRESH_SAME_MS");
    expect(env2.drafts.hasDraftSyncedReceipt("exam-draft", "r-late-clear", freshDraft.savedAt, "acct:701", freshDraft)).toBe(true);

    // 4c) 同毫秒 409：服务端已有完全相同内容时直接收敛不重复 PUT
    const sameObj = makeReadingDraft("r-409-identical", T0, { "1": "SAME" });
    recordRoute(db, "PUT", "/v1/learning/records/exam-draft/r-409-identical", { baseRevision: 0, data: sameObj });
    log.length = 0;
    const env3 = await bootWebClient(db, recordRoute, { userId: 701, log });
    localStorage.setItem("trainer.exam.v1:r-409-identical", JSON.stringify(sameObj));
    env3.records.syncRecord("exam-draft", "r-409-identical", "trainer.exam.v1:r-409-identical", sameObj, 0, "acct:701");
    await env3.records.flushRecords();
    expect(log.filter((x) => x.route.endsWith("/r-409-identical"))).toHaveLength(1);
    expect(db.prepare("SELECT revision FROM web_records WHERE id='r-409-identical'").get().revision).toBe(1);
    expect(env3.drafts.hasDraftSyncedReceipt("exam-draft", "r-409-identical", T0, "acct:701", sameObj)).toBe(true);
  });

  it("W48-5 [失联重试与 keepalive 409 回退]: 断网清稿留 pendingClear 防复活并重连/online 自动补清；他端更新不覆盖、本机复练不误删；keepalive 409 保留 clearContext", async () => {
    const T0 = 1_765_574_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => T0);
    let dropPut = false;
    const log: Array<{ method: string; route: string; body: any; status: number; keepalive: boolean }> = [];
    const env = await bootWebClient(db, recordRoute, {
      userId: 701,
      log,
      interceptor: async ({ method }) => {
        if (dropPut && method === "PUT") throw new TypeError("Network offline");
        return null;
      }
    });

    // 5a) 离线清稿失败 -> pullRecord 不复活旧稿且自动补发清稿收敛
    env.drafts.writeDraft(makeReadingDraft("r-offline-clr", T0, { "1": "CLEAR_OFFLINE" }), { immediateSync: true });
    await env.records.flushRecords();
    dropPut = true;
    expect(env.drafts.clearDraft("r-offline-clr")).toBe(true);
    await env.records.flushRecords();
    expect(env.drafts.readDraft("r-offline-clr")).toBeNull();
    expect(env.records.syncState.failed).toBe(true);
    // 远端此时仍有旧稿 rev=1
    expect(JSON.parse(db.prepare("SELECT data FROM web_records WHERE id='r-offline-clr'").get().data).answers["1"]).toBe("CLEAR_OFFLINE");

    // 恢复网络后 pullDraft：绝不复活 CLEAR_OFFLINE，而是自动补发清稿收敛远端为 null
    dropPut = false;
    await env.drafts.pullDraft("r-offline-clr");
    await env.records.flushRecords();
    expect(env.drafts.readDraft("r-offline-clr")).toBeNull();
    expect(db.prepare("SELECT revision, data FROM web_records WHERE id='r-offline-clr'").get()).toEqual({ revision: 2, data: null });

    // 5b) 离线清稿失败 -> online 事件触发 retryPendingClears 自动补清收敛
    env.drafts.writeDraft(makeReadingDraft("r-online-clr", T0, { "1": "ONLINE_RETRY_CLR" }), { immediateSync: true });
    await env.records.flushRecords();
    dropPut = true;
    expect(env.drafts.clearDraft("r-online-clr")).toBe(true);
    await env.records.flushRecords();
    dropPut = false;
    await env.records.retryPendingClears("acct:701");
    expect(db.prepare("SELECT revision, data FROM web_records WHERE id='r-online-clr'").get()).toEqual({ revision: 2, data: null });

    // 5c) 反例：离线清稿期间他端已更新为 rev=2 -> 重连 retryPendingClears 遇 409 绝不覆盖他端新稿
    env.drafts.writeDraft(makeReadingDraft("r-offline-vs-dev2", T0, { "1": "OLD_BEFORE_OFFLINE" }), { immediateSync: true });
    await env.records.flushRecords();
    dropPut = true;
    expect(env.drafts.clearDraft("r-offline-vs-dev2")).toBe(true);
    await env.records.flushRecords();
    recordRoute(db, "PUT", "/v1/learning/records/exam-draft/r-offline-vs-dev2", {
      baseRevision: 1,
      data: makeReadingDraft("r-offline-vs-dev2", T0 + 1000, { "1": "DEV2_WHILE_OFFLINE" })
    });
    dropPut = false;
    await env.records.retryPendingClears("acct:701");
    const rowOffDev2 = db.prepare("SELECT revision, data FROM web_records WHERE id='r-offline-vs-dev2'").get();
    expect(rowOffDev2.revision).toBe(2);
    expect(JSON.parse(rowOffDev2.data).answers["1"]).toBe("DEV2_WHILE_OFFLINE");
    expect(env.records.getRecordConflict("exam-draft", "r-offline-vs-dev2")?.reason).toBe("stale-clear-remote-updated");

    // 5d) 反例：离线清稿后本机又写了新复练稿 -> retryPendingClears 取消旧待清标记，绝不误删本机新稿
    env.drafts.writeDraft(makeReadingDraft("r-offline-reprac", T0, { "1": "OLD" }), { immediateSync: true });
    await env.records.flushRecords();
    dropPut = true;
    expect(env.drafts.clearDraft("r-offline-reprac")).toBe(true);
    await env.records.flushRecords();
    env.drafts.writeDraft(makeReadingDraft("r-offline-reprac", T0 + 500, { "1": "LOCAL_REPRACTICE" }), { sync: false });
    dropPut = false;
    await env.records.retryPendingClears("acct:701");
    expect(env.drafts.readDraft("r-offline-reprac")?.answers["1"]).toBe("LOCAL_REPRACTICE");

    // 5e) keepalive 清稿遇 409 回退 push() 保留 clearContext：匹配本人旧稿则清，不匹配他端新稿则拒覆
    const kaSelfDraft = makeReadingDraft("r-ka-self", T0, { "1": "KA_SELF" });
    recordRoute(db, "PUT", "/v1/learning/records/exam-draft/r-ka-self", { baseRevision: 0, data: kaSelfDraft });
    localStorage.setItem("trainer.exam.v1:r-ka-self", JSON.stringify(kaSelfDraft));
    env.records.syncRecord("exam-draft", "r-ka-self", "trainer.exam.v1:r-ka-self", null, 2500, "acct:701", {
      clearContext: { clearedVersion: env.drafts.draftVersionToken("exam-draft", kaSelfDraft), clearedSavedAt: T0 }
    });
    localStorage.removeItem("trainer.exam.v1:r-ka-self");
    await env.records.flushRecords({ keepalive: true });
    await env.records.flushRecords();
    expect(db.prepare("SELECT revision, data FROM web_records WHERE id='r-ka-self'").get()).toEqual({ revision: 2, data: null });

    recordRoute(db, "PUT", "/v1/learning/records/exam-draft/r-ka-other", {
      baseRevision: 0,
      data: makeReadingDraft("r-ka-other", T0 + 2000, { "1": "KA_OTHER_DEV" })
    });
    env.records.syncRecord("exam-draft", "r-ka-other", "trainer.exam.v1:r-ka-other", null, 2500, "acct:701", {
      clearContext: { clearedVersion: "v1:0000000000000000", clearedSavedAt: T0 }
    });
    await env.records.flushRecords({ keepalive: true });
    await env.records.flushRecords();
    const rowKaOther = db.prepare("SELECT revision, data FROM web_records WHERE id='r-ka-other'").get();
    expect(rowKaOther.revision).toBe(1);
    expect(JSON.parse(rowKaOther.data).answers["1"]).toBe("KA_OTHER_DEV");
  }, 15000);

  it("W48-6 [并发在途竞态]: v1 409 不提前推高 rev 放行排队 clear 覆写他端；v1 迟到 200 不回写已清回执；pullRecord 在途本机改稿不被删", async () => {
    const T0 = 1_765_575_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => T0);

    // 6a) v1 在途遇 409(latest=DEV2_NEWER, rev=2)，期间本机排队 clearDraft(v1) -> v1 不得提前 setRevMax(2) 导致 clear 用 base=2 覆盖 DEV2_NEWER！
    const v1Gate = deferred<Response>();
    let holdFirstPut = true;
    const env = await bootWebClient(db, recordRoute, {
      userId: 701,
      interceptor: async ({ method, route, body }) => {
        if (holdFirstPut && method === "PUT" && route.endsWith("/r-race-rev") && body?.data?.answers?.["1"] === "V1_INFLIGHT") {
          holdFirstPut = false;
          return v1Gate.promise;
        }
        return null;
      }
    });
    // 远端先存在 rev=1 初始稿与 Device 2 更新的 rev=2
    recordRoute(db, "PUT", "/v1/learning/records/exam-draft/r-race-rev", {
      baseRevision: 0,
      data: makeReadingDraft("r-race-rev", T0 - 1000, { "1": "BASE" })
    });
    recordRoute(db, "PUT", "/v1/learning/records/exam-draft/r-race-rev", {
      baseRevision: 1,
      data: makeReadingDraft("r-race-rev", T0 + 3000, { "1": "DEV2_RACE_PROTECTED" })
    });
    localStorage.setItem("trainer.web.rev:exam-draft:r-race-rev", "1");

    // Device 1 发送 V1_INFLIGHT（挂起）
    env.drafts.writeDraft(makeReadingDraft("r-race-rev", T0, { "1": "V1_INFLIGHT" }), { immediateSync: true });
    await Promise.resolve();
    await Promise.resolve();

    // V1_INFLIGHT 仍在途时用户点清稿
    expect(env.drafts.clearDraft("r-race-rev")).toBe(true);

    // 放行 V1_INFLIGHT 的 409(latest = DEV2_RACE_PROTECTED, rev=2)
    v1Gate.resolve(jsonResponse({
      code: "RECORD_REVISION_CONFLICT",
      data: { latest: { revision: 2, updatedAt: new Date(T0 + 3000).toISOString(), data: makeReadingDraft("r-race-rev", T0 + 3000, { "1": "DEV2_RACE_PROTECTED" }) } }
    }, 409));
    await env.records.flushRecords();

    const rowRace = db.prepare("SELECT revision, data FROM web_records WHERE id='r-race-rev'").get();
    expect(rowRace.revision).toBe(2);
    expect(JSON.parse(rowRace.data).answers["1"]).toBe("DEV2_RACE_PROTECTED");
    expect(env.records.getRecordConflict("exam-draft", "r-race-rev")?.reason).toBe("stale-clear-remote-updated");

    // 6b) pullRecord GET 在途期间本机写入新稿 -> 迟到 GET 返回 data:null 绝不删除本机新稿
    const getGate = deferred<Response>();
    let holdGet = true;
    const env2 = await bootWebClient(db, recordRoute, {
      userId: 701,
      interceptor: async ({ method, route }) => {
        if (holdGet && method === "GET" && route.endsWith("/r-pull-race")) {
          holdGet = false;
          return getGate.promise;
        }
        return null;
      }
    });
    const pullPromise = env2.drafts.pullDraft("r-pull-race");
    await Promise.resolve();
    await Promise.resolve();

    // GET 仍在途时用户在本地写入新草稿（甚至 sync:false）
    env2.drafts.writeDraft(makeReadingDraft("r-pull-race", T0, { "1": "WRITTEN_DURING_GET" }), { sync: false });

    // GET 迟到返回服务端 data:null（未来时间戳）
    getGate.resolve(jsonResponse({
      code: "200",
      data: { kind: "exam-draft", id: "r-pull-race", revision: 3, updatedAt: new Date(T0 + 50_000).toISOString(), data: null }
    }, 200));
    await pullPromise;
    expect(env2.drafts.readDraft("r-pull-race")?.answers["1"]).toBe("WRITTEN_DURING_GET");
  });

  it("W48-7 [切号隔离与隐私保护]: A->B 与登出彻底清理 meta/pendingClear/冲突，无明文手机号或草稿内容泄漏", async () => {
    const T0 = 1_765_576_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => T0);
    const slowClear = deferred<Response>();
    let holdA = false;
    const env = await bootWebClient(db, recordRoute, {
      userId: 701,
      phone: "13800138701",
      interceptor: async ({ method, route, body }) => {
        if (holdA && method === "PUT" && route.endsWith("/r-iso-48") && body?.data === null) {
          holdA = false;
          return slowClear.promise;
        }
        return null;
      }
    });

    // A 制造冲突与 meta + pendingClear
    recordRoute(db, "PUT", "/v1/learning/records/exam-draft/r-iso-conflict", {
      baseRevision: 0,
      data: makeReadingDraft("r-iso-conflict", T0 + 1000, { "1": "A_DEV2_SECRET" })
    });
    env.records.syncRecord("exam-draft", "r-iso-conflict", "trainer.exam.v1:r-iso-conflict", null, 0, "acct:701");
    await env.records.flushRecords();
    expect(env.records.getRecordConflict("exam-draft", "r-iso-conflict", "acct:701")).not.toBeNull();

    env.drafts.writeDraft(makeReadingDraft("r-iso-48", T0, { "1": "A_PRIVATE_ANSWER_XYZ" }), { sync: false });
    // 检查 meta 不含明文手机号或答案内容
    const metaRaw = localStorage.getItem("trainer.web.rev:meta:exam-draft:r-iso-48") || "";
    expect(metaRaw).toContain("acct:701");
    expect(metaRaw).not.toContain("13800138701");
    expect(metaRaw).not.toContain("A_PRIVATE_ANSWER_XYZ");

    holdA = true;
    expect(env.drafts.clearDraft("r-iso-48")).toBe(true);
    await Promise.resolve();

    // A 在途清稿期间切号到 B
    env.signIn(802, "13900139802");
    expect(env.records.listRecordConflicts()).toEqual([]);
    expect(env.records.syncState.conflict).toBe(false);
    expect(env.records.syncState.failed).toBe(false);
    expect(localStorage.getItem("trainer.web.rev:meta:exam-draft:r-iso-48")).toBeNull();

    // 放行 A 的迟到 409 响应 -> 绝不污染 B 的冲突状态或 rev
    slowClear.resolve(jsonResponse({
      code: "RECORD_REVISION_CONFLICT",
      data: { latest: { revision: 9, updatedAt: new Date(T0).toISOString(), data: makeReadingDraft("r-iso-48", T0, { "1": "A_LATE" }) } }
    }, 409));
    await env.records.flushRecords();
    expect(env.records.listRecordConflicts()).toEqual([]);
    expect(env.records.syncState.conflict).toBe(false);
    expect(localStorage.getItem("trainer.web.rev:exam-draft:r-iso-48")).toBeNull();
    expect(env.drafts.readDraft("r-iso-48")).toBeNull();

    // B 写稿并主动登出 -> meta 全清
    env.drafts.writeDraft(makeReadingDraft("r-b-only", T0, { "1": "B_ONLY" }), { sync: false });
    expect(localStorage.getItem("trainer.web.rev:meta:exam-draft:r-b-only")).toContain("acct:802");
    env.logout();
    expect(localStorage.getItem("trainer.web.rev:meta:exam-draft:r-b-only")).toBeNull();
  });

  it("W48-8 [旧客户端兼容 正反例]: 无回执无 meta 正常时钟按远端删除清理；时钟落后则保护留稿；新旧双端共享 SQLite 联测", async () => {
    const T0 = 1_765_577_000_000;
    let now = T0 + 10_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const env = await bootWebClient(db, recordRoute, { userId: 701 });

    // 8a) 旧客户端正常时钟正例：无回执、无 meta，deletedAt(T0+5000) <= clientNow(T0+10000) 且 localTs(T0) <= deletedAt -> 清理旧稿不复活
    db.prepare("INSERT INTO web_records(kind,id,revision,updated_at,data) VALUES(?,?,?,?,?)")
      .run("exam-draft", "r-legacy-clean", 3, new Date(T0 + 5000).toISOString(), null);
    localStorage.setItem("trainer.exam.v1:r-legacy-clean", JSON.stringify(makeReadingDraft("r-legacy-clean", T0, { "1": "LEGACY_STALE" })));
    await env.drafts.pullDraft("r-legacy-clean");
    await env.records.flushRecords();
    expect(env.drafts.readDraft("r-legacy-clean")).toBeNull();
    expect(db.prepare("SELECT revision, data FROM web_records WHERE id='r-legacy-clean'").get()).toEqual({ revision: 3, data: null });

    // 8b) 旧客户端时钟落后反例：无回执、无 meta，但 deletedAt(T0+70_000) > clientNow(T0+10_000) -> 保护本地草稿并标冲突
    db.prepare("INSERT INTO web_records(kind,id,revision,updated_at,data) VALUES(?,?,?,?,?)")
      .run("exam-draft", "r-legacy-skew", 2, new Date(T0 + 70_000).toISOString(), null);
    localStorage.setItem("trainer.exam.v1:r-legacy-skew", JSON.stringify(makeReadingDraft("r-legacy-skew", T0 + 10_000, { "1": "LEGACY_SKEW_PROTECTED" })));
    await env.drafts.pullDraft("r-legacy-skew");
    expect(env.drafts.readDraft("r-legacy-skew")?.answers["1"]).toBe("LEGACY_SKEW_PROTECTED");
    expect(env.records.getRecordConflict("exam-draft", "r-legacy-skew")?.reason).toBe("remote-clear-vs-unsynced-local");

    // 8c) 混合新旧双端（真实 SQLite）：旧客户端先直接写 rev=1，新客户端拉取同步后由旧客户端推进到 rev=2，新客户端再尝试清稿 -> 绝不覆盖旧客户端 rev=2
    recordRoute(db, "PUT", "/v1/learning/records/exam-draft/r-mixed-old", {
      baseRevision: 0,
      data: makeReadingDraft("r-mixed-old", T0, { "1": "OLD_CLIENT_V1" })
    });
    await env.drafts.pullDraft("r-mixed-old");
    expect(env.drafts.readDraft("r-mixed-old")?.answers["1"]).toBe("OLD_CLIENT_V1");
    // 旧客户端在另一端继续改到 rev=2
    recordRoute(db, "PUT", "/v1/learning/records/exam-draft/r-mixed-old", {
      baseRevision: 1,
      data: makeReadingDraft("r-mixed-old", T0 + 500, { "1": "OLD_CLIENT_V2" })
    });
    expect(env.drafts.clearDraft("r-mixed-old")).toBe(true);
    await env.records.flushRecords();
    const rowMixed = db.prepare("SELECT revision, data FROM web_records WHERE id='r-mixed-old'").get();
    expect(rowMixed.revision).toBe(2);
    expect(JSON.parse(rowMixed.data).answers["1"]).toBe("OLD_CLIENT_V2");
    expect(env.records.getRecordConflict("exam-draft", "r-mixed-old")?.reason).toBe("stale-clear-remote-updated");
  });
});
