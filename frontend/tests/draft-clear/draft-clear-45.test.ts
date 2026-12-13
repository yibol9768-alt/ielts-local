// @vitest-environment jsdom
/**
 * 45-draft-clear 专属跨层实证与前后对照回归测试：
 * - 真实桌面回环（backend-harness.mjs / cloudSync.js / webapi/sync.mjs / syncMerge.js）+ 合成账号 A(701)/B(802) + 可控时间
 * - 覆盖听、读、写三科：
 *   T45-1: 正常时间推进负对照（零多余时间推高，清除与复练均按真实 Date.now() 收敛）
 *   T45-2: 听力同毫秒 v1 -> v2(done:true) -> 0ms 内交卷/清除 -> 同步 -> 换设备重开 -> 同毫秒立刻复练
 *   T45-3: 系统时钟回拨 1 分钟（听/读/写）-> 离线清除 -> 恢复联网同步 -> 换设备重开 -> 立刻复练 -> 再次清除（含重复删除去重）
 *   T45-4: 本地 clearDraft/clearWriteDraft 删除失败（抛错与静默残留）禁止发云端清空；桌面 PUT 删除失败后重连恢复；保存空间满兜底
 *   T45-5: 账号/题型/题号严格隔离、不误删另一设备未知更新、旧清除不覆盖新稿、重启+回拨恢复、旧删除回执拒收、全局严格 > 保留
 *   T45-6: 范围外问题合成复现（WriteExam.vue savedAt 回读缺口、外层组件忽略 clear 返回值、Web records.ts/learning.mjs 边界）
 */
import { createApp, defineComponent, h, nextTick } from "vue";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";

const nodeRequire = createRequire(import.meta.url);
const importNodeEsm = async (absPath: string) => nodeRequire(absPath);

const FRONTEND_ROOT = resolve(import.meta.dirname, "../..");
const CANDIDATE_ROOT = resolve(FRONTEND_ROOT, "..");
const HARNESS_PATH = resolve(FRONTEND_ROOT, "tests/desktop-integration/backend-harness.mjs");
const WEBAPI_LEARNING_PATH = resolve(CANDIDATE_ROOT, "webapi/learning.mjs");
const SYNC_MERGE_PATH = resolve(CANDIDATE_ROOT, "localapp/app/dist-electron/main/account/syncMerge.js");
const BASE_TMP = process.env.TMPDIR || tmpdir();
const OBS_FILE = process.env.DRAFT45_OBSERVATIONS_FILE || "";

const USERS = {
  A: { id: 701, phone: "19900009701", password: "SynthPasswordA1" },
  B: { id: 802, phone: "19900009802", password: "SynthPasswordB2" }
};

const observations: Record<string, any> = {};

if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })
  });
}
if (typeof Element !== "undefined" && typeof Element.prototype.scrollTo !== "function") {
  Element.prototype.scrollTo = () => {};
}

function makeTmpDir(prefix: string) {
  mkdirSync(BASE_TMP, { recursive: true });
  return mkdtempSync(join(BASE_TMP, prefix));
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function loopbackHttpFetch(
  urlStr: string,
  init: RequestInit | undefined,
  accessHdrs: Record<string, string>
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const headers: Record<string, string> = {};
    if (init?.headers) {
      if (init.headers instanceof Headers) {
        init.headers.forEach((v, k) => { headers[k] = v; });
      } else if (Array.isArray(init.headers)) {
        for (const [k, v] of init.headers) headers[k] = v;
      } else {
        for (const [k, v] of Object.entries(init.headers)) if (v !== undefined) headers[k] = String(v);
      }
    }
    for (const [k, v] of Object.entries(accessHdrs)) headers[k] = String(v);
    const bodyStr = init?.body != null ? String(init.body) : undefined;
    if (bodyStr !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === "content-length")) {
      headers["Content-Length"] = String(Buffer.byteLength(bodyStr, "utf8"));
    }
    const req = http.request({
      hostname: u.hostname,
      port: Number(u.port),
      path: u.pathname + u.search,
      method: init?.method || "GET",
      headers
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        const status = res.statusCode || 200;
        resolve({
          ok: status >= 200 && status < 300,
          status,
          headers: new Headers(Object.entries(res.headers).filter(([, v]) => typeof v === "string") as [string, string][]),
          text: async () => text,
          json: async () => JSON.parse(text)
        } as unknown as Response);
      });
    });
    req.on("error", reject);
    if (bodyStr !== undefined) req.write(bodyStr);
    req.end();
  });
}

class HarnessClient {
  proc: ChildProcessWithoutNullStreams;
  nextId = 0;
  pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
  changeListeners = new Set<(state: any) => void>();
  readyPromise: Promise<void>;

  constructor() {
    this.proc = spawn(process.execPath, [HARNESS_PATH], { stdio: ["pipe", "pipe", "pipe"] });
    const readyDef = deferred<void>();
    this.readyPromise = readyDef.promise;
    const rl = createInterface({ input: this.proc.stdout, crlfDelay: Infinity });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      let msg: any;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.event === "ready") { readyDef.resolve(); return; }
      if (msg.event === "account-on-change") {
        for (const cb of this.changeListeners) cb(JSON.parse(JSON.stringify(msg.state)));
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.ok) p.resolve(msg.value);
        else p.reject(new Error(typeof msg.error === "string" ? msg.error : JSON.stringify(msg.error || "harness error")));
      }
    });
  }

  async rpc(method: string, params: Record<string, any> = {}) {
    await this.readyPromise;
    const id = ++this.nextId;
    const d = deferred<any>();
    this.pending.set(id, d);
    this.proc.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    return d.promise;
  }

  async close() {
    try { await this.rpc("shutdown"); } catch {}
    try { this.proc.kill(); } catch {}
  }
}

async function waitUntil(pred: () => boolean | Promise<boolean>, timeoutMs = 8000, stepMs = 20) {
  const start = process.hrtime.bigint();
  while (Number(process.hrtime.bigint() - start) / 1e6 < timeoutMs) {
    if (await pred()) return true;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return false;
}

function makeListeningDraft(unitId: string, savedAt: number, answers: Record<string, string>, done?: boolean) {
  return {
    v: 1 as const,
    unitId,
    channel: "listening",
    title: `Listening ${unitId}`,
    answers,
    bookmarks: {},
    annotations: [],
    partIdx: done ? 3 : 0,
    currentQ: done ? "13" : "1",
    timer: {
      mode: "auto_audio" as const,
      durationMin: 30,
      startedAt: savedAt - 30_000,
      pausedMs: 0,
      pausedAt: null,
      pauseCount: 0,
      overtime: false
    },
    savedAt,
    media: {
      idx: done ? 4 : 0,
      time: done ? 3 : 1.2,
      kind: (done ? "outro" : "main") as "outro" | "main",
      partId: done ? "p45-4" : "p45-1",
      partNum: done ? 4 : 1,
      ...(done ? { done: true } : {})
    }
  };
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
    timer: {
      mode: "timed" as const,
      durationMin: 20,
      startedAt: savedAt - 10_000,
      pausedMs: 0,
      pausedAt: null,
      pauseCount: 0,
      overtime: false
    },
    savedAt
  };
}

function openWebRecordDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE web_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    CREATE TABLE web_records (
      kind TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL, data TEXT,
      PRIMARY KEY(kind, id)
    ) STRICT;
    CREATE TABLE web_conflicts (
      id TEXT PRIMARY KEY, source_id TEXT NOT NULL, category TEXT NOT NULL, record_key TEXT NOT NULL,
      created_at TEXT NOT NULL, incoming TEXT NOT NULL, existing TEXT
    ) STRICT;
    INSERT INTO web_meta(key, value) VALUES('source_id', 'synth-web-45');
  `);
  return db;
}

function jsonResponse(obj: unknown, status = 200): Response {
  const text = JSON.stringify(obj);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    text: async () => text,
    json: async () => JSON.parse(text),
    clone: () => jsonResponse(obj, status)
  } as unknown as Response;
}

interface DesktopSession {
  apiBase: string;
  headers: Record<string, string>;
  putLog: Array<{ url: string; body: any; status: number }>;
  auth: typeof import("@/lib/auth");
  drafts: typeof import("@/lib/drafts");
  cloud: typeof import("@/lib/cloudSync");
  setPutInterceptor: (fn: ((body: any) => Response | Promise<Response> | null) | null) => void;
}

async function bootDesktopFrontend(
  harness: HarnessClient,
  userDataDir: string,
  opts: { clearLocalStorage?: boolean; loginUser?: typeof USERS.A | null; initSync?: boolean } = {}
): Promise<DesktopSession> {
  if (opts.clearLocalStorage !== false) localStorage.clear();
  vi.resetModules();
  const info = await harness.rpc("start", { userDataDir, proxyMode: "new-shell" });
  const apiBase = `http://127.0.0.1:${info.port}/api`;
  const putLog: Array<{ url: string; body: any; status: number }> = [];
  let putInterceptor: ((body: any) => Response | Promise<Response> | null) | null = null;

  vi.stubGlobal("fetch", async (input: any, init?: RequestInit) => {
    const urlStr = String(input);
    const method = (init?.method || "GET").toUpperCase();
    if (method === "PUT" && urlStr.includes("/local/sync/drafts")) {
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : null;
      if (putInterceptor) {
        const custom = await putInterceptor(parsedBody);
        if (custom) {
          putLog.push({ url: urlStr, body: parsedBody, status: custom.status });
          return custom;
        }
      }
      const res = await loopbackHttpFetch(urlStr, init, info.headers);
      putLog.push({ url: urlStr, body: parsedBody, status: res.status });
      return res;
    }
    return loopbackHttpFetch(urlStr, init, info.headers);
  });

  (window as any).trainer = {
    apiBase,
    account: {
      state: () => harness.rpc("accountState"),
      getState: () => harness.rpc("accountState"),
      login: (p: any) => harness.rpc("accountLogin", p),
      logout: () => harness.rpc("accountLogout"),
      me: () => harness.rpc("accountMe"),
      onChange: (cb: (s: any) => void) => {
        harness.changeListeners.add(cb);
        return () => harness.changeListeners.delete(cb);
      }
    }
  };

  const auth = await import("@/lib/auth");
  const drafts = await import("@/lib/drafts");
  const cloud = await import("@/lib/cloudSync");

  await auth.initAuth();
  if (opts.initSync) {
    cloud.initCloudSync();
  }

  if (opts.loginUser) {
    const loginRes = await auth.login(opts.loginUser.phone, opts.loginUser.password, true);
    if (!loginRes.ok) throw new Error(`login failed: ${JSON.stringify(loginRes)}`);
    await harness.rpc("flushAuthPush");
    await waitUntil(() => auth.authState.status === "signedIn" && String(auth.authState.user?.id) === String(opts.loginUser!.id), 4000, 15);
    drafts.reconcileDraftOwner({ web: false });
    await cloud.triggerSync("login");
  } else {
    await harness.rpc("flushAuthPush");
    drafts.reconcileDraftOwner({ web: false });
  }

  return {
    apiBase,
    headers: info.headers,
    putLog,
    auth,
    drafts,
    cloud,
    setPutInterceptor: (fn) => { putInterceptor = fn; }
  };
}

describe("45-draft-clear: 听读写草稿清除、时钟回拨、离线重连、换设备复练与本地删除失败实证回归", () => {
  const tmpDirs: string[] = [];
  const harnesses: HarnessClient[] = [];
  const mountedApps: Array<{ unmount: () => void; host: HTMLElement }> = [];

  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  });

  afterEach(async () => {
    for (const m of mountedApps.splice(0)) {
      try { m.unmount(); } catch {}
    }
    for (const hClient of harnesses.splice(0)) await hClient.close();
    for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    delete (window as any).trainer;
    if (OBS_FILE) {
      writeFileSync(OBS_FILE, JSON.stringify(observations, null, 2) + "\n", "utf8");
    }
  });

  it("T45-1 [正常时间负对照]: 听/读/写三科正常时间推进下清除与换设备复练均严格取当前 Date.now() 且零多余偏移", async () => {
    const tmp1 = makeTmpDir("d45-n1-");
    const tmp2 = makeTmpDir("d45-n2-");
    tmpDirs.push(tmp1, tmp2);
    const harness = new HarnessClient();
    harnesses.push(harness);

    let now = 1_765_560_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    await harness.rpc("setClock", { ms: now });

    const dev1 = await bootDesktopFrontend(harness, tmp1, { loginUser: USERS.A });

    // T0: 写听、读、写三科 v1 并同步上云
    dev1.drafts.writeDraft(makeListeningDraft("l-norm", now, { "1": "north" }, false), { desktopImmediate: true });
    dev1.drafts.writeDraft(makeReadingDraft("r-norm", now, { "1": "TRUE" }), { desktopImmediate: true });
    dev1.drafts.writeWriteDraft("w-norm", { text: "Normal essay v1", started: now - 5000, pausedMs: 0, minutes: 40, savedAt: now }, { desktopImmediate: true });
    expect(await dev1.cloud.syncNow()).toBe(true);

    // 正常时间前进 5 秒 -> 清除三科
    now += 5000;
    await harness.rpc("setClock", { ms: now });
    const clearTsExpected = now;
    dev1.putLog.length = 0;

    expect(dev1.drafts.clearDraft("l-norm")).toBe(true);
    expect(dev1.drafts.clearDraft("r-norm")).toBe(true);
    expect(dev1.drafts.clearWriteDraft("w-norm")).toBe(true);
    await waitUntil(() => dev1.putLog.filter((p) => p.body?.data === null).length >= 3);
    expect(await dev1.cloud.syncNow()).toBe(true);

    const nullPuts = dev1.putLog.filter((p) => p.body?.data === null);
    const nullTimestampsExactNow = nullPuts.every((p) => Date.parse(p.body.updatedAt) === clearTsExpected);

    const remoteAfterClear: any[] = await harness.rpc("readRemoteDrafts", { accountId: String(USERS.A.id) });
    const remoteAllCleared = ["l-norm", "r-norm", "w-norm"].every(
      (id) => remoteAfterClear.find((r) => r.id === id)?.data === null
    );

    // 换设备 Device 2（正常时间再前进 5 秒）重开并复练
    now += 5000;
    await harness.rpc("setClock", { ms: now });
    const dev2 = await bootDesktopFrontend(harness, tmp2, { loginUser: USERS.A });
    await dev2.drafts.pullDraft("l-norm");
    await dev2.drafts.pullDraft("r-norm");
    await dev2.drafts.pullWriteDraft("w-norm");

    const resurrected = {
      l: dev2.drafts.readDraft("l-norm"),
      r: dev2.drafts.readDraft("r-norm"),
      w: dev2.drafts.readWriteDraft("w-norm").draft
    };

    const repracticeNow = now;
    dev2.drafts.writeDraft(makeListeningDraft("l-norm", repracticeNow, { "1": "fresh-l" }, false), { desktopImmediate: true });
    dev2.drafts.writeDraft(makeReadingDraft("r-norm", repracticeNow, { "1": "FALSE" }), { desktopImmediate: true });
    dev2.drafts.writeWriteDraft("w-norm", { text: "Fresh normal essay", started: repracticeNow, pausedMs: 0, minutes: 40, savedAt: repracticeNow }, { desktopImmediate: true });
    expect(await dev2.cloud.syncNow()).toBe(true);

    const freshExactNow =
      dev2.drafts.readDraft("l-norm")?.savedAt === repracticeNow &&
      dev2.drafts.readDraft("r-norm")?.savedAt === repracticeNow &&
      dev2.drafts.readWriteDraft("w-norm").draft?.savedAt === repracticeNow;

    const remoteAfterFresh: any[] = await harness.rpc("readRemoteDrafts", { accountId: String(USERS.A.id) });
    const remoteFreshOk =
      remoteAfterFresh.find((r) => r.id === "l-norm")?.data?.answers?.["1"] === "fresh-l" &&
      remoteAfterFresh.find((r) => r.id === "r-norm")?.data?.answers?.["1"] === "FALSE" &&
      remoteAfterFresh.find((r) => r.id === "w-norm")?.data?.text === "Fresh normal essay";

    observations.T45_1_normal_time_control = {
      nullTimestampsExactNow,
      remoteAllCleared,
      noResurrection: resurrected.l === null && resurrected.r === null && resurrected.w === null,
      freshExactNow,
      remoteFreshOk
    };

    expect(nullTimestampsExactNow).toBe(true);
    expect(remoteAllCleared).toBe(true);
    expect(resurrected).toEqual({ l: null, r: null, w: null });
    expect(freshExactNow).toBe(true);
    expect(remoteFreshOk).toBe(true);
  });

  it("T45-2 [听力同毫秒 v1->v2(done:true)->0ms 清除->同步->换设备重开->同毫秒复练]: 旧稿不复活且新稿不被删除标记吞掉", async () => {
    const tmp1 = makeTmpDir("d45-l1-");
    const tmp2 = makeTmpDir("d45-l2-");
    tmpDirs.push(tmp1, tmp2);
    const harness = new HarnessClient();
    harnesses.push(harness);

    const T0 = 1_765_561_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => T0);
    await harness.rpc("setClock", { ms: T0 });

    const dev1 = await bootDesktopFrontend(harness, tmp1, { loginUser: USERS.A });
    const unitId = "l-samems-45";

    // 同毫秒 T0: 写 v1 (savedAt=T0) -> 播完形成 v2 (done:true, savedAt=T0+1) -> 同步上云
    dev1.drafts.writeDraft(makeListeningDraft(unitId, T0, { "1": "old-v1" }, false), { desktopImmediate: true });
    const v1 = dev1.drafts.readDraft(unitId)!;
    dev1.drafts.writeDraft(makeListeningDraft(unitId, T0, { "1": "old-v2" }, true), { desktopImmediate: true });
    const v2 = dev1.drafts.readDraft(unitId)!;
    expect(v2.savedAt).toBe(v1.savedAt + 1);
    expect(await dev1.cloud.syncNow()).toBe(true);

    // 仍在同一毫秒 T0：用户交卷/确认清除
    dev1.putLog.length = 0;
    const clearOk = dev1.drafts.clearDraft(unitId);
    await waitUntil(() => dev1.putLog.some((p) => p.body?.id === unitId && p.body?.data === null));
    const tombstonePut = dev1.putLog.find((p) => p.body?.id === unitId && p.body?.data === null);
    const tombstoneTs = tombstonePut ? Date.parse(tombstonePut.body.updatedAt) : 0;

    expect(await dev1.cloud.syncNow()).toBe(true);
    const localBackendAfterClear: any[] = await harness.rpc("readLocalDrafts", { kind: "exam-draft", id: unitId });
    const remoteAfterClear: any[] = await harness.rpc("readRemoteDrafts", { accountId: String(USERS.A.id) });
    const remoteRowAfterClear = remoteAfterClear.find((r) => r.kind === "exam-draft" && r.id === unitId);

    // 换设备 Device 2（同样冻结在 T0）登录同步并拉取
    const dev2 = await bootDesktopFrontend(harness, tmp2, { loginUser: USERS.A });
    await dev2.drafts.pullDraft(unitId);
    const dev2BeforeRepractice = dev2.drafts.readDraft(unitId);

    // 立刻在 Device 2 同一毫秒 T0 重新练习并同步
    const freshTimer = { mode: "auto_audio" as const, durationMin: 30, startedAt: T0, pausedMs: 0, pausedAt: null, pauseCount: 0, overtime: false };
    dev2.drafts.writeDraft({
      ...makeListeningDraft(unitId, T0, { "1": "new-repractice" }, false),
      timer: freshTimer
    }, { desktopImmediate: true });
    const freshDraft = dev2.drafts.readDraft(unitId);
    await waitUntil(() => dev2.putLog.some((p) => p.body?.id === unitId && p.body?.data?.answers?.["1"] === "new-repractice"));
    expect(await dev2.cloud.syncNow()).toBe(true);
    await dev2.drafts.pullDraft(unitId);

    const dev2AfterSync = dev2.drafts.readDraft(unitId);
    const remoteAfterRepractice: any[] = await harness.rpc("readRemoteDrafts", { accountId: String(USERS.A.id) });
    const remoteRowAfterRepractice = remoteAfterRepractice.find((r) => r.kind === "exam-draft" && r.id === unitId);

    observations.T45_2_listening_same_ms = {
      v1SavedAt: v1.savedAt,
      v2SavedAt: v2.savedAt,
      clearOk,
      tombstoneTs,
      tombstoneBeatsV2: tombstoneTs > v2.savedAt,
      localBackendCleared: localBackendAfterClear[0]?.data === null,
      remoteCleared: remoteRowAfterClear?.data === null,
      dev2ResurrectedOld: dev2BeforeRepractice !== null,
      freshSavedAt: freshDraft?.savedAt ?? 0,
      freshBeatsTombstone: (freshDraft?.savedAt ?? 0) > tombstoneTs,
      dev2FreshSurvivedSync: dev2AfterSync?.answers?.["1"] === "new-repractice" && !dev2AfterSync?.media?.done,
      remoteHasFresh: remoteRowAfterRepractice?.data?.answers?.["1"] === "new-repractice" && !remoteRowAfterRepractice?.data?.media?.done,
      freshTimerIntact: JSON.stringify(dev2AfterSync?.timer) === JSON.stringify(freshTimer)
    };

    expect(tombstoneTs).toBeGreaterThan(v2.savedAt);
    expect(localBackendAfterClear[0]?.data).toBeNull();
    expect(remoteRowAfterClear?.data).toBeNull();
    expect(dev2BeforeRepractice).toBeNull();
    expect(freshDraft?.savedAt).toBeGreaterThan(tombstoneTs);
    expect(dev2AfterSync?.answers?.["1"]).toBe("new-repractice");
    expect(dev2AfterSync?.media?.done).toBeUndefined();
    expect(dev2AfterSync?.timer).toEqual(freshTimer);
    expect(remoteRowAfterRepractice?.data?.answers?.["1"]).toBe("new-repractice");
  });

  it("T45-3 [时钟回拨 1 分钟 + 离线清除 + 重连 + 换设备重开 + 立刻复练 + 再次清除]: 听/读/写全链路不复活、不吞新稿、二次清除不被去重丢弃", async () => {
    const tmp1 = makeTmpDir("d45-rb1-");
    const tmp2 = makeTmpDir("d45-rb2-");
    tmpDirs.push(tmp1, tmp2);
    const harness = new HarnessClient();
    harnesses.push(harness);

    const T0 = 1_765_562_000_000;
    let now = T0;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    await harness.rpc("setClock", { ms: now });

    const dev1 = await bootDesktopFrontend(harness, tmp1, { loginUser: USERS.A });

    // T0: 写听、读、写三科 v1 并同步上云
    dev1.drafts.writeDraft(makeListeningDraft("l-rb45", T0, { "1": "old-l" }, true), { desktopImmediate: true });
    dev1.drafts.writeDraft(makeReadingDraft("r-rb45", T0, { "1": "OLD_R" }), { desktopImmediate: true });
    dev1.drafts.writeWriteDraft("w-rb45", { text: "Old writing essay v1", started: T0 - 20_000, pausedMs: 0, minutes: 40, savedAt: T0 }, { desktopImmediate: true });
    expect(await dev1.cloud.syncNow()).toBe(true);

    // 暂时离线 + 系统时钟回拨 1 分钟
    await harness.rpc("setRemoteState", { syncOffline: true });
    now = T0 - 60_000;
    await harness.rpc("setClock", { ms: now });

    // 离线期间交卷/确认清除三科
    dev1.putLog.length = 0;
    expect(dev1.drafts.clearDraft("l-rb45")).toBe(true);
    expect(dev1.drafts.clearDraft("r-rb45")).toBe(true);
    expect(dev1.drafts.clearWriteDraft("w-rb45")).toBe(true);
    await waitUntil(() => dev1.putLog.filter((p) => p.body?.data === null).length >= 3);

    // 离线同步失败，旧稿不得复活
    expect(await dev1.cloud.syncNow()).toBe(false);
    expect(dev1.drafts.readDraft("l-rb45")).toBeNull();
    expect(dev1.drafts.readDraft("r-rb45")).toBeNull();
    expect(dev1.drafts.readWriteDraft("w-rb45").draft).toBeNull();

    // 恢复联网并同步
    await harness.rpc("setRemoteState", { syncOffline: false });
    expect(await dev1.cloud.syncNow()).toBe(true);

    const remoteAfterReconnect: any[] = await harness.rpc("readRemoteDrafts", { accountId: String(USERS.A.id) });
    const remoteClearedAll = {
      l: remoteAfterReconnect.find((r) => r.kind === "exam-draft" && r.id === "l-rb45")?.data === null,
      r: remoteAfterReconnect.find((r) => r.kind === "exam-draft" && r.id === "r-rb45")?.data === null,
      w: remoteAfterReconnect.find((r) => r.kind === "writing-draft" && r.id === "w-rb45")?.data === null
    };

    // 换设备 Device 2（系统时间也落后 1 分钟为 T0 - 60_000）重开并拉取
    const dev2 = await bootDesktopFrontend(harness, tmp2, { loginUser: USERS.A });
    await dev2.drafts.pullDraft("l-rb45");
    await dev2.drafts.pullDraft("r-rb45");
    await dev2.drafts.pullWriteDraft("w-rb45");

    const dev2Resurrected = {
      l: dev2.drafts.readDraft("l-rb45") !== null,
      r: dev2.drafts.readDraft("r-rb45") !== null,
      w: dev2.drafts.readWriteDraft("w-rb45").draft !== null
    };

    // 立刻在 Device 2（时间仍停在 T0 - 60_000）重新练习三科
    dev2.drafts.writeDraft(makeListeningDraft("l-rb45", now, { "1": "repractice-l" }, false), { desktopImmediate: true });
    dev2.drafts.writeDraft(makeReadingDraft("r-rb45", now, { "1": "REPRACTICE_R" }), { desktopImmediate: true });
    dev2.drafts.writeWriteDraft("w-rb45", { text: "Repractice writing essay v2", started: now, pausedMs: 0, minutes: 40, savedAt: now }, { desktopImmediate: true });
    expect(await dev2.cloud.syncNow()).toBe(true);
    await dev2.drafts.pullDraft("l-rb45");
    await dev2.drafts.pullDraft("r-rb45");
    await dev2.drafts.pullWriteDraft("w-rb45");

    const dev2FreshAfterPull = {
      l: dev2.drafts.readDraft("l-rb45")?.answers?.["1"] ?? null,
      r: dev2.drafts.readDraft("r-rb45")?.answers?.["1"] ?? null,
      w: dev2.drafts.readWriteDraft("w-rb45").draft?.text ?? null
    };
    const remoteAfterRepractice: any[] = await harness.rpc("readRemoteDrafts", { accountId: String(USERS.A.id) });
    const remoteFreshAll = {
      l: remoteAfterRepractice.find((r) => r.kind === "exam-draft" && r.id === "l-rb45")?.data?.answers?.["1"] ?? null,
      r: remoteAfterRepractice.find((r) => r.kind === "exam-draft" && r.id === "r-rb45")?.data?.answers?.["1"] ?? null,
      w: remoteAfterRepractice.find((r) => r.kind === "writing-draft" && r.id === "w-rb45")?.data?.text ?? null
    };

    // 同一进程内第二次清除复练稿（复核 lastDispatchedDesktopDraft 不能把二次 data:null 误去重丢弃！）
    // 先在 Device 2 上模拟通过默认 2500ms 延迟写入新稿（未走 PUT，而是通过 syncNow 上云）后立即再次清除
    expect(dev2.drafts.clearDraft("r-rb45")).toBe(true);
    expect(await dev2.cloud.syncNow()).toBe(true);
    dev2.drafts.writeDraft(makeReadingDraft("r-rb45", now, { "1": "THIRD_CYCLE_R" }), { sync: false });
    expect(await dev2.cloud.syncNow()).toBe(true); // 通过 syncNow 同步上去，lastDispatched 仍停在上一次 deleted
    dev2.putLog.length = 0;
    expect(dev2.drafts.clearDraft("r-rb45")).toBe(true);
    await waitUntil(() => dev2.putLog.some((p) => p.body?.id === "r-rb45" && p.body?.data === null), 1500);
    const secondClearPutSent = dev2.putLog.some((p) => p.body?.id === "r-rb45" && p.body?.data === null);
    expect(await dev2.cloud.syncNow()).toBe(true);
    const remoteAfterSecondClear: any[] = await harness.rpc("readRemoteDrafts", { accountId: String(USERS.A.id) });
    const secondClearRemoteNull = remoteAfterSecondClear.find((r) => r.kind === "exam-draft" && r.id === "r-rb45")?.data === null;

    observations.T45_3_clock_rollback_offline_repractice = {
      remoteClearedAll,
      dev2Resurrected,
      dev2FreshAfterPull,
      remoteFreshAll,
      secondClearPutSent,
      secondClearRemoteNull
    };

    expect(remoteClearedAll).toEqual({ l: true, r: true, w: true });
    expect(dev2Resurrected).toEqual({ l: false, r: false, w: false });
    expect(dev2FreshAfterPull).toEqual({ l: "repractice-l", r: "REPRACTICE_R", w: "Repractice writing essay v2" });
    expect(remoteFreshAll).toEqual({ l: "repractice-l", r: "REPRACTICE_R", w: "Repractice writing essay v2" });
    expect(secondClearPutSent).toBe(true);
    expect(secondClearRemoteNull).toBe(true);
  });

  it("T45-4 [本地删除失败保护 + 桌面删除暂败重连恢复 + 保存空间满兜底]", async () => {
    const tmp1 = makeTmpDir("d45-fail-");
    tmpDirs.push(tmp1);
    const harness = new HarnessClient();
    harnesses.push(harness);

    const T0 = 1_765_563_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => T0);
    await harness.rpc("setClock", { ms: T0 });

    const dev1 = await bootDesktopFrontend(harness, tmp1, { loginUser: USERS.A });
    dev1.drafts.writeDraft(makeReadingDraft("r-fail", T0, { "1": "KEEP_ME" }), { desktopImmediate: true });
    dev1.drafts.writeWriteDraft("w-fail", { text: "Keep this essay", started: T0 - 1000, pausedMs: 0, minutes: 40, savedAt: T0 }, { desktopImmediate: true });
    expect(await dev1.cloud.syncNow()).toBe(true);

    const rBefore = dev1.drafts.readDraft("r-fail")!;
    const wBefore = dev1.drafts.readWriteDraft("w-fail").draft!;
    expect(dev1.drafts.hasDraftSyncedReceipt("exam-draft", "r-fail", rBefore.savedAt, "acct:701", rBefore)).toBe(true);
    expect(dev1.drafts.hasDraftSyncedReceipt("writing-draft", "w-fail", wBefore.savedAt, "acct:701", wBefore)).toBe(true);

    // 4a) removeItem 抛错：必须返回 false、不得清空回执、不得发送 data:null 到桌面/云端
    const origRemove = Storage.prototype.removeItem;
    const removeSpy = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (this: Storage, k: string) {
      if (k === "trainer.exam.v1:r-fail" || k === "trainer.write.v1:w-fail") {
        throw new Error("EIO removeItem failed");
      }
      return origRemove.call(this, k);
    });

    dev1.putLog.length = 0;
    const clearExamThrow = dev1.drafts.clearDraft("r-fail");
    const clearWriteThrow = dev1.drafts.clearWriteDraft("w-fail");
    await new Promise((r) => setTimeout(r, 80));

    const nullPutsOnThrow = dev1.putLog.filter((p) => p.body?.data === null).length;
    const receiptsIntactOnThrow =
      dev1.drafts.hasDraftSyncedReceipt("exam-draft", "r-fail", rBefore.savedAt, "acct:701", rBefore) &&
      dev1.drafts.hasDraftSyncedReceipt("writing-draft", "w-fail", wBefore.savedAt, "acct:701", wBefore);

    // 4b) removeItem 静默失败（不抛错但键仍在 localStorage）：同样必须返回 false 且不发清空
    removeSpy.mockImplementation(function (this: Storage, k: string) {
      if (k === "trainer.exam.v1:r-fail" || k === "trainer.write.v1:w-fail") return;
      return origRemove.call(this, k);
    });
    dev1.putLog.length = 0;
    const clearExamSilent = dev1.drafts.clearDraft("r-fail");
    const clearWriteSilent = dev1.drafts.clearWriteDraft("w-fail");
    await new Promise((r) => setTimeout(r, 80));
    const nullPutsOnSilent = dev1.putLog.filter((p) => p.body?.data === null).length;
    removeSpy.mockRestore();

    expect(await dev1.cloud.syncNow()).toBe(true);
    const remoteAfterFailedClear: any[] = await harness.rpc("readRemoteDrafts", { accountId: String(USERS.A.id) });
    const remotePreservedAfterFailedClear =
      remoteAfterFailedClear.find((r) => r.id === "r-fail")?.data?.answers?.["1"] === "KEEP_ME" &&
      remoteAfterFailedClear.find((r) => r.id === "w-fail")?.data?.text === "Keep this essay";

    // 4c) 本地删除成功但桌面 PUT /local/sync/drafts 暂时失败 -> 期间拉取不得复活旧稿，随后 syncNow 必须补传删除标记收敛云端
    dev1.setPutInterceptor((body) => {
      if (body?.id === "r-fail" && body?.data === null) {
        return jsonResponse({ code: "503", msg: "temp unavailable" }, 503);
      }
      return null;
    });
    expect(dev1.drafts.clearDraft("r-fail")).toBe(true);
    await waitUntil(() => dev1.putLog.some((p) => p.body?.id === "r-fail" && p.status === 503));
    await new Promise((r) => setTimeout(r, 40));

    // 在补传前拉取桌面草稿：旧稿 r-fail 不得复活
    await dev1.drafts.pullDraft("r-fail");
    const resurrectedDuringPutFailure = dev1.drafts.readDraft("r-fail") !== null;

    // 恢复本地 PUT 通道并 syncNow -> 云端必须收到删除标记收敛为 null
    dev1.setPutInterceptor(null);
    expect(await dev1.cloud.syncNow()).toBe(true);
    const remoteAfterRecovery: any[] = await harness.rpc("readRemoteDrafts", { accountId: String(USERS.A.id) });
    const recoveredClearOnRemote = remoteAfterRecovery.find((r) => r.id === "r-fail")?.data === null;

    // 4d) 保存空间满（QuotaExceededError）：仍返回明确失败并推桌面兜底，且时间仍压过刚执行的删除标记
    const origSet = Storage.prototype.setItem;
    const setSpy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
      if (k === "trainer.exam.v1:r-fail") {
        throw Object.assign(new Error("QuotaExceededError"), { name: "QuotaExceededError", code: 22 });
      }
      return origSet.call(this, k, v);
    });
    dev1.putLog.length = 0;
    const quotaWrite = dev1.drafts.writeDraft(makeReadingDraft("r-fail", T0, { "1": "QUOTA_FALLBACK" }), { desktopImmediate: true });
    setSpy.mockRestore();
    await waitUntil(() => dev1.putLog.some((p) => p.body?.id === "r-fail" && p.body?.data?.answers?.["1"] === "QUOTA_FALLBACK"));
    const quotaFallbackPut = dev1.putLog.find((p) => p.body?.id === "r-fail" && p.body?.data?.answers?.["1"] === "QUOTA_FALLBACK");
    const quotaFallbackBeatsClear = (quotaFallbackPut?.body?.data?.savedAt ?? 0) > T0 + 1;

    observations.T45_4_storage_failure_and_recovery = {
      clearExamThrow,
      clearWriteThrow,
      nullPutsOnThrow,
      receiptsIntactOnThrow,
      clearExamSilent,
      clearWriteSilent,
      nullPutsOnSilent,
      remotePreservedAfterFailedClear,
      resurrectedDuringPutFailure,
      recoveredClearOnRemote,
      quotaWriteReason: quotaWrite.reason,
      quotaFallbackBeatsClear
    };

    expect(clearExamThrow).toBe(false);
    expect(clearWriteThrow).toBe(false);
    expect(nullPutsOnThrow).toBe(0);
    expect(receiptsIntactOnThrow).toBe(true);
    expect(clearExamSilent).toBe(false);
    expect(clearWriteSilent).toBe(false);
    expect(nullPutsOnSilent).toBe(0);
    expect(remotePreservedAfterFailedClear).toBe(true);
    expect(resurrectedDuringPutFailure).toBe(false);
    expect(recoveredClearOnRemote).toBe(true);
    expect(quotaWrite.ok).toBe(false);
    expect(quotaWrite.reason).toBe("quota");
    expect(quotaFallbackBeatsClear).toBe(true);
  });

  it("T45-5 [隔离与不变量]: 跨账号/跨题型零时间戳污染、不误删他端未知更新、旧清除不覆盖新稿、重启+回拨、旧删除回执拒收、全局严格 > 保留", async () => {
    const tmp1 = makeTmpDir("d45-iso-");
    tmpDirs.push(tmp1);
    const harness = new HarnessClient();
    harnesses.push(harness);

    const T0 = 1_765_564_000_000;
    let now = T0;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    await harness.rpc("setClock", { ms: now });

    const devA = await bootDesktopFrontend(harness, tmp1, { loginUser: USERS.A });

    // 给 B 预埋云端草稿（时间 T0），随后 A 在更高时间 T0 + 50_000 清除同名题号 u-shared
    await harness.rpc("seedRemoteDraft", {
      accountId: String(USERS.B.id),
      draft: { kind: "exam-draft", id: "u-shared", updatedAt: new Date(T0).toISOString(), data: makeReadingDraft("u-shared", T0, { "1": "B_DRAFT" }) }
    });
    now = T0 + 50_000;
    await harness.rpc("setClock", { ms: now });
    devA.drafts.writeDraft(makeReadingDraft("u-shared", now, { "1": "A_DRAFT" }), { desktopImmediate: true });
    devA.drafts.writeWriteDraft("u-shared", { text: "A writing same unitId", started: T0, pausedMs: 0, minutes: 40, savedAt: T0 }, { desktopImmediate: true });
    expect(await devA.cloud.syncNow()).toBe(true);
    expect(devA.drafts.clearDraft("u-shared")).toBe(true); // 仅清 exam-draft:u-shared @ T0+50_000
    expect(await devA.cloud.syncNow()).toBe(true);

    // 跨题型检查：同账号 A 的 writing-draft:u-shared 不受 exam-draft:u-shared 清除时间影响
    now = T0;
    await harness.rpc("setClock", { ms: now });
    devA.drafts.writeWriteDraft("u-shared", { text: "A writing unaffected", started: T0, pausedMs: 0, minutes: 40, savedAt: T0 }, { desktopImmediate: true });
    const crossKindUnaffected = devA.drafts.readWriteDraft("u-shared").draft?.savedAt === T0;

    // 切号到 B（当前时间 T0 < A 的清除时间 T0+50_000）：B 的云端 u-shared 不得被 A 的时间戳阻挡或推高
    await devA.auth.logout();
    await harness.rpc("flushAuthPush");
    devA.drafts.reconcileDraftOwner({ web: false });
    await devA.cloud.triggerSync("logout");

    const loginB = await devA.auth.login(USERS.B.phone, USERS.B.password, true);
    expect(loginB.ok).toBe(true);
    await harness.rpc("flushAuthPush");
    devA.drafts.reconcileDraftOwner({ web: false });
    await devA.cloud.triggerSync("login");
    await devA.drafts.pullDraft("u-shared");
    const bPulledOwnDraft = devA.drafts.readDraft("u-shared")?.answers?.["1"] === "B_DRAFT";

    // B 清除并立刻在 T0 复练：时间戳必须是 B 自己的 T0+1 / T0+2，绝不能继承 A 的 T0+50_000！
    devA.drafts.clearDraft("u-shared");
    devA.drafts.writeDraft(makeReadingDraft("u-shared", T0, { "1": "B_FRESH" }), { desktopImmediate: true });
    const bFreshTs = devA.drafts.readDraft("u-shared")?.savedAt ?? 0;
    const crossAccountNoLeak = bFreshTs === T0 + 2 && bFreshTs < T0 + 50_000;

    // 5b) 不误删他端未知更新：Device 1 只有 v1(T0)，他端在云端写入未知更新 v2(T0+5000)，Device 1 回拨至 T0-60s 清除 v1 -> 云端必须保留 v2(T0+5000)
    devA.drafts.writeDraft(makeReadingDraft("u-otherdev", T0, { "1": "DEV1_V1" }), { desktopImmediate: true });
    expect(await devA.cloud.syncNow()).toBe(true);
    await harness.rpc("seedRemoteDraft", {
      accountId: String(USERS.B.id),
      draft: { kind: "exam-draft", id: "u-otherdev", updatedAt: new Date(T0 + 5000).toISOString(), data: makeReadingDraft("u-otherdev", T0 + 5000, { "1": "DEV2_UNKNOWN_NEWER" }) }
    });
    now = T0 - 60_000;
    await harness.rpc("setClock", { ms: now });
    expect(devA.drafts.clearDraft("u-otherdev")).toBe(true);
    expect(await devA.cloud.syncNow()).toBe(true);
    const remoteOtherDev: any[] = await harness.rpc("readRemoteDrafts", { accountId: String(USERS.B.id) });
    const otherDevPreservedOnServer = remoteOtherDev.find((r) => r.id === "u-otherdev")?.data?.answers?.["1"] === "DEV2_UNKNOWN_NEWER";
    const otherDevReceivedLocally = devA.drafts.readDraft("u-otherdev")?.answers?.["1"] === "DEV2_UNKNOWN_NEWER";

    // 5c) 旧清除不得覆盖新稿：新稿 savedAt=T0+200 已写入后，显式迟到旧清除 updatedAt=T0+100 必须被丢弃
    now = T0 + 200;
    await harness.rpc("setClock", { ms: now });
    devA.drafts.writeDraft(makeReadingDraft("u-stale-clear", now, { "1": "NEWER_DRAFT" }), { desktopImmediate: true });
    expect(await devA.cloud.syncNow()).toBe(true);
    devA.putLog.length = 0;
    (devA.cloud.pushDesktopDraft as any)("exam-draft", "u-stale-clear", null, 0, { updatedAt: T0 + 100 });
    await new Promise((r) => setTimeout(r, 60));
    const staleClearSent = devA.putLog.some((p) => p.body?.id === "u-stale-clear" && p.body?.data === null);
    expect(await devA.cloud.syncNow()).toBe(true);
    const newerDraftSurvivedStaleClear = devA.drafts.readDraft("u-stale-clear")?.answers?.["1"] === "NEWER_DRAFT";

    // 5d) 同进程重启（内存 Map 全空）+ 时钟回拨 1 分钟：清除仍能从 localStorage 读出 prevTs 并生效，再重启后 pullDraft 仍记下 tombstone 供复练
    const restartUnit = "u-restart-45";
    now = T0 + 1000;
    await harness.rpc("setClock", { ms: now });
    devA.drafts.writeDraft(makeReadingDraft(restartUnit, now, { "1": "BEFORE_RESTART" }), { desktopImmediate: true });
    expect(await devA.cloud.syncNow()).toBe(true);

    // 重启 1（保留 localStorage，重置所有前端模块内存 Map），时钟回拨 1 分钟后清除
    now = T0 - 60_000;
    await harness.rpc("setClock", { ms: now });
    const devRestart1 = await bootDesktopFrontend(harness, tmp1, { clearLocalStorage: false });
    expect(devRestart1.drafts.clearDraft(restartUnit)).toBe(true);
    expect(await devRestart1.cloud.syncNow()).toBe(true);
    const remoteAfterRestartClear: any[] = await harness.rpc("readRemoteDrafts", { accountId: String(USERS.B.id) });
    const restartClearSucceeded = remoteAfterRestartClear.find((r) => r.id === restartUnit)?.data === null;

    // 重启 2（localStorage 已空，内存 Map 全空，时钟仍在 T0 - 60_000），pullDraft 拉到后台 tombstone 后立刻复练
    const devRestart2 = await bootDesktopFrontend(harness, tmp1, { clearLocalStorage: false });
    await devRestart2.drafts.pullDraft(restartUnit);
    devRestart2.drafts.writeDraft(makeReadingDraft(restartUnit, now, { "1": "AFTER_RESTART_REPRACTICE" }), { desktopImmediate: true });
    expect(await devRestart2.cloud.syncNow()).toBe(true);
    await devRestart2.drafts.pullDraft(restartUnit);
    const restartRepracticeSurvived = devRestart2.drafts.readDraft(restartUnit)?.answers?.["1"] === "AFTER_RESTART_REPRACTICE";

    // 5e) 旧删除回执拒收：新稿 T0+1002 已确认回执后，迟到的删除回执 T0+1001 不得抹掉新稿回执
    const latestRestartDraft = devRestart2.drafts.readDraft(restartUnit)!;
    const latestReceiptBefore = devRestart2.drafts.hasDraftSyncedReceipt("exam-draft", restartUnit, latestRestartDraft.savedAt, "acct:802", latestRestartDraft);
    devRestart2.drafts.clearDraftSynced("exam-draft", restartUnit, "acct:802", { maxSavedAt: latestRestartDraft.savedAt - 1 } as any);
    const staleDeleteReceiptRejected = devRestart2.drafts.hasDraftSyncedReceipt("exam-draft", restartUnit, latestRestartDraft.savedAt, "acct:802", latestRestartDraft);

    // 5f) 全局 syncMerge.js 严格 > 冲突语义未放宽
    const { mergeSyncSnapshot } = await importNodeEsm(SYNC_MERGE_PATH);
    const dbConflict = openWebRecordDb();
    mergeSyncSnapshot(dbConflict, {
      drafts: [{ kind: "exam-draft", id: "c-45", updatedAt: new Date(T0).toISOString(), data: makeReadingDraft("c-45", T0, { "1": "DEV_A" }) }]
    }, { isServer: true });
    const conflictMerge = mergeSyncSnapshot(dbConflict, {
      drafts: [{ kind: "exam-draft", id: "c-45", updatedAt: new Date(T0).toISOString(), data: makeReadingDraft("c-45", T0, { "1": "DEV_B" }) }]
    }, { isServer: true });
    dbConflict.close();
    const globalStrictGtPreserved = conflictMerge.updated === 0 && conflictMerge.skipped === 1 && conflictMerge.serverHadRicherData === true;

    observations.T45_5_isolation_and_invariants = {
      crossKindUnaffected,
      bPulledOwnDraft,
      bFreshTs,
      crossAccountNoLeak,
      otherDevPreservedOnServer,
      otherDevReceivedLocally,
      staleClearSent,
      newerDraftSurvivedStaleClear,
      restartClearSucceeded,
      restartRepracticeSurvived,
      latestReceiptBefore,
      staleDeleteReceiptRejected,
      globalStrictGtPreserved
    };

    expect(crossKindUnaffected).toBe(true);
    expect(bPulledOwnDraft).toBe(true);
    expect(crossAccountNoLeak).toBe(true);
    expect(otherDevPreservedOnServer).toBe(true);
    expect(otherDevReceivedLocally).toBe(true);
    expect(staleClearSent).toBe(false);
    expect(newerDraftSurvivedStaleClear).toBe(true);
    expect(restartClearSucceeded).toBe(true);
    expect(restartRepracticeSurvived).toBe(true);
    expect(latestReceiptBefore).toBe(true);
    expect(staleDeleteReceiptRejected).toBe(true);
    expect(globalStrictGtPreserved).toBe(true);
  });

  it("T45-6 [范围外问题合成复现留证]: 记录 WriteExam.vue s.savedAt 回读缺口、外层组件忽略 clear 返回值、Web records/learning 边界", async () => {
    // 1) Web records.ts:237 409 冲突时 data:null 无条件重试覆盖他端更新；以及 learning.mjs:308 服务端墙钟导致回拨端离线复练被删
    vi.resetModules();
    vi.stubEnv("VITE_WEB", "1");
    const db = openWebRecordDb();
    const { recordRoute } = await importNodeEsm(WEBAPI_LEARNING_PATH);

    const T0 = 1_765_565_000_000;
    let clientNow = T0;
    vi.spyOn(Date, "now").mockImplementation(() => clientNow);

    // 模拟设备 2 已在服务端写入较新草稿（rev=1, savedAt=T0+5000）
    recordRoute(db, "PUT", "/v1/learning/records/exam-draft/web-conflict-45", {
      baseRevision: 0,
      data: makeReadingDraft("web-conflict-45", T0 + 5000, { "1": "DEV2_NEWER" })
    });

    vi.stubGlobal("fetch", async (input: any, init?: RequestInit) => {
      const u = new URL(String(input), "https://127.0.0.1");
      const route = u.pathname.replace(/^\/web\/api|^\/api/, "");
      const method = (init?.method || "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const out = recordRoute(db, method, route, body);
      return jsonResponse(out.body, out.status);
    });

    localStorage.setItem("trainer.web.signedIn", "1");
    localStorage.setItem("trainer.web.uid", String(USERS.A.id));
    localStorage.setItem("trainer.draft.owner.v1", `acct:${USERS.A.id}`);
    const auth = await import("@/lib/auth");
    auth.authState.status = "signedIn";
    auth.authState.user = { id: USERS.A.id, phone: USERS.A.phone, email: null, legacyCodeBound: false };
    const webRecords = await import("@/web/records");
    const webDrafts = await import("@/lib/drafts");
    webDrafts.reconcileDraftOwner({ web: true });

    // 设备 1 以过时 baseRevision=0 发送 data:null -> 409 冲突返回 DEV2_NEWER：必须拒绝覆盖并保留他端新稿、记录冲突状态
    webRecords.syncRecord("exam-draft", "web-conflict-45", "trainer.exam.v1:web-conflict-45", null, 0, `acct:${USERS.A.id}`);
    await webRecords.flushRecords();
    const rowAfterWeb409Null = db.prepare("SELECT revision, data FROM web_records WHERE kind='exam-draft' AND id='web-conflict-45'").get() as any;
    const parsedRowAfterWeb409Null = rowAfterWeb409Null?.data ? JSON.parse(rowAfterWeb409Null.data) : null;
    const web409Conflict = webRecords.getRecordConflict("exam-draft", "web-conflict-45", `acct:${USERS.A.id}`);
    const web409LocalRev = localStorage.getItem("trainer.web.rev:exam-draft:web-conflict-45");

    // 2) Web 服务端墙钟（真实系统时间）与时钟落后客户端的离线复练对比
    const realServerNow = Date.now();
    // 直接让服务端记录一条带真实墙钟（超前客户端回拨时间 60s）的删除标记
    db.prepare("INSERT INTO web_records(kind,id,revision,updated_at,data) VALUES(?,?,?,?,?)")
      .run("exam-draft", "web-skew-45", 1, new Date(T0 + 60_000).toISOString(), null);
    clientNow = T0;
    localStorage.setItem("trainer.exam.v1:web-skew-45", JSON.stringify(makeReadingDraft("web-skew-45", T0, { "1": "OFFLINE_FRESH" })));
    await webRecords.pullRecord("exam-draft", "web-skew-45", "trainer.exam.v1:web-skew-45", 4000, `acct:${USERS.A.id}`);
    const localAfterWebSkewRaw = localStorage.getItem("trainer.exam.v1:web-skew-45");
    const localAfterWebSkew = localAfterWebSkewRaw ? JSON.parse(localAfterWebSkewRaw) : null;
    const rowAfterWebSkew = db.prepare("SELECT revision, data FROM web_records WHERE kind='exam-draft' AND id='web-skew-45'").get() as any;
    const webSkewConflict = webRecords.getRecordConflict("exam-draft", "web-skew-45", `acct:${USERS.A.id}`);
    const webSkewHasSyncedReceipt = localAfterWebSkew
      ? webDrafts.hasDraftSyncedReceipt("exam-draft", "web-skew-45", localAfterWebSkew.savedAt, `acct:${USERS.A.id}`, localAfterWebSkew)
      : false;
    const webSkewOwner = localStorage.getItem("trainer.draft.owner.v1");
    const webSyncFailedAfterBoth = webRecords.syncState.failed;
    const webSyncConflictAfterBoth = webRecords.syncState.conflict;

    db.close();

    // 3) WriteExam.vue:290 范围外复现：s.savedAt 直接取 now，不回读 writeWriteDraft 单调推进后的 savedAt
    vi.resetModules();
    vi.unstubAllEnvs();
    localStorage.clear();
    let wNow = T0;
    vi.spyOn(Date, "now").mockImplementation(() => wNow);
    const fakeUnit = {
      unit: { id: "w-outer-45", title: "Writing Outer 45", titleZh: "写作范围外复现", task: "task2" },
      parts: [{ id: "wp-1", partNum: "1", title: "Task 2", prompt: "Discuss both views.", minWords: 250 }]
    };
    vi.stubGlobal("fetch", async (input: any) => {
      const urlStr = String(input);
      if (urlStr.includes("/practice/v1/units/w-outer-45")) return jsonResponse({ code: "200", data: fakeUnit });
      if (urlStr.includes("/local/sync/drafts")) return jsonResponse({ code: "200", data: { drafts: [], syncedDrafts: [], accountId: "701", receiptProtocol: 1 } });
      return jsonResponse({ code: "200", data: {} });
    });
    const authW = await import("@/lib/auth");
    const draftsW = await import("@/lib/drafts");
    authW.authState.status = "signedIn";
    authW.authState.user = { id: USERS.A.id, phone: USERS.A.phone, email: null, legacyCodeBound: false };
    draftsW.reconcileDraftOwner({ web: false });
    draftsW.writeWriteDraft("w-outer-45", { text: "v1 essay", started: T0 - 5000, pausedMs: 0, minutes: 40, savedAt: T0 }, { sync: false });
    draftsW.clearWriteDraft("w-outer-45"); // tombstone >= T0

    // 同毫秒打开 WriteExam.vue 输入新正文并触发保存（范围外：WriteExam.vue:290 记 s.savedAt = now）
    const WriteExam = (await import("@/views/WriteExam.vue")).default;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/write/:unitId", name: "write", component: WriteExam },
        { path: "/writing", name: "writing", component: defineComponent({ render: () => h("div", "writing") }) }
      ]
    });
    await router.push("/write/w-outer-45");
    await router.isReady();
    const app = createApp(defineComponent({ render: () => h(RouterView) }));
    app.use(router);
    app.mount(host);
    mountedApps.push({ unmount: () => { app.unmount(); host.remove(); }, host });
    await waitUntil(() => [...document.body.querySelectorAll("button")].some((b) => (b.textContent || "").includes("开始写作")), 3000, 15);
    await nextTick();
    const startBtn = [...document.body.querySelectorAll("button")].find((b) => (b.textContent || "").includes("开始写作"));
    if (startBtn) {
      startBtn.click();
      await nextTick();
    }
    const ta = host.querySelector<HTMLTextAreaElement>("textarea");
    if (ta) {
      ta.value = "Brand new essay right after clear";
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      window.dispatchEvent(new Event("pagehide"));
      await nextTick();
    }
    const persistedWrite = draftsW.readWriteDraft("w-outer-45").draft;
    const writePersistedSavedAt = persistedWrite?.savedAt ?? 0;

    observations.T45_6_out_of_scope_repros = {
      web409StaleClearProtection: {
        serverRevision: rowAfterWeb409Null?.revision ?? null,
        serverAnswerQ1: parsedRowAfterWeb409Null?.answers?.["1"] ?? null,
        serverSavedAt: parsedRowAfterWeb409Null?.savedAt ?? null,
        localRevUnchanged: web409LocalRev === null,
        conflictReason: web409Conflict?.reason ?? null,
        conflictOwner: web409Conflict?.owner ?? null,
        conflictRemoteRevision: web409Conflict?.remoteRevision ?? null
      },
      webClockSkewOfflineFreshProtection: {
        localPreserved: localAfterWebSkew !== null,
        localAnswerQ1: localAfterWebSkew?.answers?.["1"] ?? null,
        localSavedAt: localAfterWebSkew?.savedAt ?? null,
        localOwner: webSkewOwner,
        hasSyncedReceipt: webSkewHasSyncedReceipt,
        serverRevision: rowAfterWebSkew?.revision ?? null,
        serverStillNull: rowAfterWebSkew?.data === null,
        conflictReason: webSkewConflict?.reason ?? null,
        conflictOwner: webSkewConflict?.owner ?? null,
        conflictRemoteRevision: webSkewConflict?.remoteRevision ?? null,
        syncFailed: webSyncFailedAfterBoth,
        syncConflict: webSyncConflictAfterBoth
      },
      writeExamOuterPersistedSavedAt: writePersistedSavedAt,
      writeExamOuterExpectedNow: wNow,
      writeExamOuterSavedAtAdvancedPastNow: writePersistedSavedAt > wNow,
      note: "上述为范围外组件（web/records.ts、webapi/learning.mjs、WriteExam.vue、ExamView.vue）既有行为合成复现，留供下一轮专项处理。",
      realServerNowSample: realServerNow
    };

    // 48-web-clear 正向行为断言：
    // 1) 过时 baseRevision=0 的 data:null 遇 409 不得覆盖他端新稿 DEV2_NEWER（保留版本、内容、归属并暴露冲突状态）
    expect(observations.T45_6_out_of_scope_repros.web409StaleClearProtection).toEqual({
      serverRevision: 1,
      serverAnswerQ1: "DEV2_NEWER",
      serverSavedAt: T0 + 5000,
      localRevUnchanged: true,
      conflictReason: "stale-clear-remote-updated",
      conflictOwner: `acct:${USERS.A.id}`,
      conflictRemoteRevision: 1
    });
    // 2) 本机时钟落后服务端 60s 时，离线复练新稿 OFFLINE_FRESH 在 pullRecord 见远端旧删除标记后不得被删、不误报已同步、不静默覆写远端并明确冲突/待重试状态
    expect(observations.T45_6_out_of_scope_repros.webClockSkewOfflineFreshProtection).toEqual({
      localPreserved: true,
      localAnswerQ1: "OFFLINE_FRESH",
      localSavedAt: T0,
      localOwner: `acct:${USERS.A.id}`,
      hasSyncedReceipt: false,
      serverRevision: 1,
      serverStillNull: true,
      conflictReason: "remote-clear-vs-unsynced-local",
      conflictOwner: `acct:${USERS.A.id}`,
      conflictRemoteRevision: 1,
      syncFailed: true,
      syncConflict: true
    });
  });
});
