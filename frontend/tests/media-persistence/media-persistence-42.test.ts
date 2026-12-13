// @vitest-environment jsdom
/**
 * 42-media-persistence 专属实证与回归测试：
 * 1) 真实 ExamView → localStorage → 桌面后端（backend-harness/cloudSync.js）→ 合成回环远端（webapi/sync.mjs + syncMerge.js）
 *    → 另一端恢复链路：核实同毫秒先保存、随后 audio ended 将 done 置真并立即 pagehide/visibilitychange 的端到端行为；
 * 2) Web 路径（IS_WEB=1 + web/records.ts + 真实 webapi/learning.mjs SQLite）同毫秒播完 + 立即 pagehide 链路；
 * 3) 可控时间正反用例：时钟回拨、多设备同毫秒冲突（禁止放宽 > 为 >=）、幂等、同时间戳旧回执拒收、删除标记与复练、
 *    新旧客户端兼容、原始计时不被破坏、不凭空建草稿、不保存 URL/认证信息；
 * 4) 边界 2 区分真实用户路径与合成直接写入：核实无 timer 仅 media 草稿是否真实可达，以及旧记录与手动听力的退出保护和恢复入口。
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
const OBS_FILE = process.env.MEDIA42_OBSERVATIONS_FILE || "";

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

class FakeAudioEl extends EventTarget {
  preload = "metadata";
  src = "";
  paused = true;
  ended = false;
  readyState = 0;
  duration = 12;
  playbackRate = 1;
  defaultPlaybackRate = 1;
  error: any = null;
  private _t = 0;
  playCalls = 0;
  loadCalls = 0;
  hasAttribute(name: string) {
    return name === "src" ? Boolean(this.src) : false;
  }
  removeAttribute(name: string) {
    if (name === "src") this.src = "";
  }
  get currentTime() { return this._t; }
  set currentTime(v: number) { this._t = v; }
  load() {
    this.loadCalls += 1;
    this._t = 0;
    this.readyState = 0;
    this.dispatchEvent(new Event("timeupdate"));
  }
  play() {
    this.playCalls += 1;
    this.paused = false;
    this.dispatchEvent(new Event("play"));
    this.dispatchEvent(new Event("playing"));
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  }
  emitLoadedMetadata(dur = 12) {
    this.duration = dur;
    this.readyState = 4;
    this.dispatchEvent(new Event("loadedmetadata"));
  }
  emitTimeUpdate(t: number) {
    this._t = t;
    this.dispatchEvent(new Event("timeupdate"));
  }
  emitEnded() {
    this.paused = true;
    this.ended = true;
    this.dispatchEvent(new Event("ended"));
  }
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

async function waitUntil(pred: () => boolean | Promise<boolean>, timeoutMs = 8000, stepMs = 25) {
  const start = process.hrtime.bigint();
  while (Number(process.hrtime.bigint() - start) / 1e6 < timeoutMs) {
    if (await pred()) return true;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return false;
}

function make4PartListeningExam(unitId: string) {
  const parts = [1, 2, 3, 4].map((n) => {
    const q1 = String((n - 1) * 4 + 1);
    const q2 = String((n - 1) * 4 + 2);
    return {
      id: `p42-${n}`,
      partNum: String(n),
      label: `Part ${n}`,
      title: `Listening Part ${n}`,
      audioUrl: `media:listening/p${n}.wav`,
      partEndCheckAudioEnabled: false,
      partDescription: `Questions ${q1}-${q2}`,
      groups: [{
        id: `g42-${n}`,
        type: "fill-in-the-blank",
        qRange: `${q1}-${q2}`,
        questions: [
          { id: `qid-${q1}`, qNumber: q1, question: `Item ${q1}` },
          { id: `qid-${q2}`, qNumber: q2, question: `Item ${q2}` }
        ]
      }]
    };
  });
  return { unitId, channel: "listening", title: `Synthetic Listening ${unitId}`, parts };
}

function makeSingleListeningExam(unitId: string) {
  return {
    unitId,
    channel: "listening",
    title: `Single Listening ${unitId}`,
    parts: [{
      id: "p42-s1",
      partNum: "1",
      label: "Part 1",
      title: "Listening Part 1",
      audioUrl: "media:listening/single.wav",
      partDescription: "Questions 1-2",
      groups: [{
        id: "g42-s1",
        type: "fill-in-the-blank",
        qRange: "1-2",
        questions: [
          { id: "qs-1", qNumber: "1", question: "Single Q1" },
          { id: "qs-2", qNumber: "2", question: "Single Q2" }
        ]
      }]
    }]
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
    INSERT INTO web_meta(key, value) VALUES('source_id', 'synth-web-42');
  `);
  return db;
}

function findBtn(root: ParentNode, text: string): HTMLButtonElement {
  const btn = [...root.querySelectorAll("button")].find((b) => (b.textContent || "").includes(text));
  if (!btn) throw new Error(`Button containing "${text}" not found`);
  return btn as HTMLButtonElement;
}

async function flushMicrotasks(n = 8) {
  for (let i = 0; i < n; i++) {
    await Promise.resolve();
    await nextTick();
  }
}

function setFillInput(host: HTMLElement, qNum: string, value: string) {
  const el = host.querySelector<HTMLInputElement>(`#q-${qNum} input, input[data-q="${qNum}"]`);
  if (!el) throw new Error(`Input for Q${qNum} not found`);
  el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function jsonResponse(obj: unknown, status = 200): Response {
  const text = JSON.stringify(obj);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    text: async () => text,
    json: async () => JSON.parse(text)
  } as unknown as Response;
}

describe("42-media-persistence: 真实链路媒体持久化与边界实证回归", () => {
  const tmpDirs: string[] = [];
  const harnesses: HarnessClient[] = [];
  const mountedApps: Array<{ unmount: () => void; host: HTMLElement }> = [];
  let audioInstances: FakeAudioEl[] = [];

  function installFakeAudio() {
    audioInstances = [];
    vi.stubGlobal("Audio", class extends FakeAudioEl {
      constructor() {
        super();
        audioInstances.push(this);
      }
    });
  }

  async function mountExamView(ExamView: any, routePath: string) {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/exam/:unitId", name: "exam", component: ExamView },
        { path: "/library", name: "library", component: defineComponent({ render: () => h("div", "library") }) },
        { path: "/review/:resultId", name: "review", component: defineComponent({ render: () => h("div", "review") }) }
      ]
    });
    await router.push(routePath);
    await router.isReady();
    const app = createApp(defineComponent({ render: () => h(RouterView) }));
    app.use(router);
    app.mount(host);
    const handle = { unmount: () => { app.unmount(); host.remove(); }, host };
    mountedApps.push(handle);
    await waitUntil(() => !host.querySelector(".exam-loading"), 4000, 15);
    await flushMicrotasks(6);
    return { app, router, host, unmount: handle.unmount };
  }

  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    installFakeAudio();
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
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    if (OBS_FILE) {
      writeFileSync(OBS_FILE, JSON.stringify(observations, null, 2) + "\n", "utf8");
    }
  });

  it("T42-1: 真实 ExamView → 本机 → 桌面后端 → 合成回环远端 → 另一端恢复：同毫秒先保存后 audio ended 置 done:true 并立即 pagehide/visibilitychange", async () => {
    const tmp = makeTmpDir("m42-desk-");
    tmpDirs.push(tmp);
    const harness = new HarnessClient();
    harnesses.push(harness);
    const info = await harness.rpc("start", { userDataDir: tmp, proxyMode: "new-shell" });
    const apiBase = `http://127.0.0.1:${info.port}/api`;
    const unitId = "listen-samems-42";
    const examData = make4PartListeningExam(unitId);
    const guidanceData = {
      clips: [{ slotType: "unit_outro", audioUrl: "media:listening/outro.wav", enabled: true }]
    };

    let fixedNow = 1_765_550_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => fixedNow);

    const putRecords: Array<{ url: string; keepalive: boolean; body: any }> = [];

    vi.stubGlobal("fetch", (input: any, init?: RequestInit) => {
      const urlStr = String(input);
      if (urlStr.includes(`/practice/v1/units/${unitId}/exam`)) {
        return Promise.resolve(jsonResponse({ code: "200", data: examData, msg: "OK" }));
      }
      if (urlStr.includes("/practice/v1/listening/guidance-audios")) {
        return Promise.resolve(jsonResponse({ code: "200", data: guidanceData, msg: "OK" }));
      }
      if (urlStr.includes("/practice/v1/library") || urlStr.includes("/local/study/") || urlStr.includes("/ai/status")) {
        return Promise.resolve(jsonResponse({ code: "200", data: { enabled: false, albums: [], packs: [], sentences: [] }, msg: "OK" }));
      }
      if (urlStr.includes("/local/sync/drafts") && (init?.method || "GET").toUpperCase() === "PUT") {
        let parsedBody: any = null;
        try { parsedBody = init?.body ? JSON.parse(String(init.body)) : null; } catch {}
        putRecords.push({ url: urlStr, keepalive: Boolean(init?.keepalive), body: parsedBody });
      }
      return loopbackHttpFetch(urlStr, init, info.headers);
    });

    (window as any).trainer = {
      apiBase,
      account: {
        getState: () => harness.rpc("accountState"),
        login: (p: any) => harness.rpc("accountLogin", p),
        logout: () => harness.rpc("accountLogout"),
        onChange: (cb: any) => {
          harness.changeListeners.add(cb);
          return () => { harness.changeListeners.delete(cb); };
        }
      }
    };

    const auth = await import("@/lib/auth");
    const drafts = await import("@/lib/drafts");
    const cloudSyncMod = await import("@/lib/cloudSync");
    const ExamView = (await import("@/views/ExamView.vue")).default;

    await auth.initAuth();
    cloudSyncMod.initCloudSync();
    await auth.login(USERS.A.phone, USERS.A.password, true);
    expect(await waitUntil(() => auth.authState.status === "signedIn" && String(auth.authState.user?.id) === "701")).toBe(true);
    await cloudSyncMod.syncNow();

    // 1) 挂载真实 ExamView，选择自动播放并开始考试
    const view1 = await mountExamView(ExamView, `/exam/${unitId}`);
    findBtn(document.body, "自动播放").click();
    await flushMicrotasks(4);
    findBtn(document.body, "开始考试").click();
    await waitUntil(() => audioInstances.length > 0, 3000, 15);
    await flushMicrotasks(6);

    const a1 = audioInstances[audioInstances.length - 1];
    // 填写 Part 1 Q1="harbour"，推进到 Part 4 填写 Q13="clay"，再进入 outro（idx=4）
    setFillInput(view1.host, "1", "harbour");
    await flushMicrotasks(4);
    a1.emitEnded(); // p1 -> p2
    a1.emitEnded(); // p2 -> p3
    a1.emitEnded(); // p3 -> p4
    await flushMicrotasks(4);
    setFillInput(view1.host, "13", "clay");
    await flushMicrotasks(4);
    a1.emitEnded(); // p4 -> outro (idx=4, 最后一段)
    a1.emitLoadedMetadata(3);
    a1.emitTimeUpdate(1.5);
    await flushMicrotasks(4);

    // 2) 在受控毫秒 T0 先触发一次真实保存并同步上云（v1: done 尚未置真）
    fixedNow = 1_765_550_010_000;
    window.dispatchEvent(new Event("pagehide"));
    await waitUntil(async () => {
      const st = await harness.rpc("inspectSyncState");
      return Array.isArray(st.localDraftIds) && st.localDraftIds.includes(`exam-draft:${unitId}`);
    });
    const v1 = drafts.readDraft(unitId)!;
    const v1TimerSnapshot = JSON.parse(JSON.stringify(v1.timer));
    expect(v1.savedAt).toBe(fixedNow);
    expect(v1.answers["1"]).toBe("harbour");
    expect(v1.answers["13"]).toBe("clay");
    expect(v1.media?.done).toBeUndefined();

    const sync1Ok = await cloudSyncMod.syncNow();
    expect(sync1Ok).toBe(true);
    expect(drafts.hasDraftSyncedReceipt("exam-draft", unitId, v1.savedAt, "acct:701", v1)).toBe(true);
    const remoteAfterV1 = (await harness.rpc("readRemoteDrafts", { accountId: "701" }))
      .find((r: any) => r.kind === "exam-draft" && r.id === unitId);
    expect(remoteAfterV1?.data?.media?.done).toBeUndefined();

    // 3) 同一毫秒 T0（不推进 fixedNow！）：audio 派发 ended → onAllDone 置 done:true 并保存，
    //    紧接着同一毫秒立刻触发 pagehide + visibilitychange(hidden)
    putRecords.length = 0;
    a1.emitEnded();
    window.dispatchEvent(new Event("pagehide"));
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await flushMicrotasks(8);

    const v2 = drafts.readDraft(unitId)!;
    const v2Raw = localStorage.getItem(`trainer.exam.v1:${unitId}`) || "";

    // 等待桌面后端接收到 v2，再执行同步上云
    await waitUntil(() => putRecords.length >= 1, 3000, 15);
    await new Promise((r) => setTimeout(r, 80));

    const v2ReceiptBeforeSync = drafts.hasDraftSyncedReceipt("exam-draft", unitId, v2.savedAt, "acct:701", v2);
    const sync2Ok = await cloudSyncMod.syncNow();
    const remoteAfterV2 = (await harness.rpc("readRemoteDrafts", { accountId: "701" }))
      .find((r: any) => r.kind === "exam-draft" && r.id === unitId);
    const v2ReceiptAfterSync = drafts.hasDraftSyncedReceipt("exam-draft", unitId, v2.savedAt, "acct:701", v2);
    const unsyncedAfterV2 = drafts.inspectUnsyncedDrafts({ web: false }).totalCount;

    // 4) 卸载原 ExamView，模拟两类「另一端」恢复：
    //    (a) 另一端本机曾缓存过同一毫秒 T0 的旧草稿 v1，经 pullDesktopDraft 拉回远端
    //    (b) 另一端清空本机后拉回远端，重新打开 ExamView 验证禁重放 + 答案完整 + 原始计时不变
    view1.unmount();
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });

    // 4a: 另一端已有旧缓存 v1 (savedAt === T0)
    localStorage.setItem(`trainer.exam.v1:${unitId}`, JSON.stringify(v1));
    localStorage.removeItem("trainer.draft.synced.v1");
    await cloudSyncMod.pullDesktopDraft("exam-draft", unitId);
    const pulledOverV1 = drafts.readDraft(unitId);

    // 4b: 另一台全新设备从远端云库（remoteAfterV2）拉回并重开 ExamView（模拟跨端真实恢复）
    localStorage.removeItem(`trainer.exam.v1:${unitId}`);
    localStorage.removeItem("trainer.draft.synced.v1");
    if (remoteAfterV2?.data) {
      cloudSyncMod.applyRemoteDrafts([
        { kind: "exam-draft", id: unitId, updatedAt: remoteAfterV2.updatedAt, data: remoteAfterV2.data }
      ], false, "701");
    }
    const pulledFromRemote = drafts.readDraft(unitId);

    const view2 = await mountExamView(ExamView, `/exam/${unitId}`);
    const a2 = audioInstances[audioInstances.length - 1];
    const ppBtn = view2.host.querySelector<HTMLButtonElement>(".exam-bar .player .pp")!;
    const ppDisabledOnReopen = Boolean(ppBtn?.disabled);
    ppBtn?.click();
    await flushMicrotasks(4);
    // 再测暂停→继续：绝不能触发重播
    const pauseBtn = [...view2.host.querySelectorAll("button")].find((b) => (b.textContent || "").includes("暂停"));
    pauseBtn?.click();
    await flushMicrotasks(4);
    const resumeBtn = [...document.body.querySelectorAll("button")].find((b) => (b.textContent || "").includes("点击继续"));
    resumeBtn?.click();
    await flushMicrotasks(4);
    const replayCallsOnReopen = a2.playCalls;

    observations.T42_1_sameMsDesktopRoundTrip = {
      v1SavedAt: v1.savedAt,
      v2SavedAt: v2.savedAt,
      v2StrictlyNewerThanV1: v2.savedAt > v1.savedAt,
      onAllDonePutCount: putRecords.length,
      onAllDoneUsedKeepalive: putRecords.length > 0 && putRecords[0].keepalive === true,
      v2LocalDone: Boolean(v2.media?.done),
      v2ReceiptBeforeSync,
      sync2Ok,
      remoteHasDone: Boolean(remoteAfterV2?.data?.media?.done),
      remoteAnswers: remoteAfterV2?.data?.answers || null,
      v2ReceiptAfterSync,
      unsyncedAfterV2,
      pulledOverV1HasDone: Boolean(pulledOverV1?.media?.done),
      pulledFromRemoteHasDone: Boolean(pulledFromRemote?.media?.done),
      ppDisabledOnReopen,
      replayCallsOnReopen,
      timerStartedAtPreserved: pulledFromRemote?.timer?.startedAt === v1TimerSnapshot.startedAt && pulledFromRemote?.timer?.mode === "auto_audio",
      noSensitiveDataInDraft: !/https?:\/\/|\/media\/|token|cookie|authorization|SynthPassword|19900009701/i.test(v2Raw)
    };

    // 正向严格断言（修复前将按实暴露缺口，修复后必须全绿）
    expect(v2.media?.done).toBe(true);
    expect(v2.answers).toEqual({ "1": "harbour", "13": "clay" });
    expect(v2Raw).not.toMatch(/https?:\/\/|\/media\/|token|cookie|authorization|SynthPassword|19900009701/i);
    expect(putRecords.length).toBe(1);
    expect(putRecords[0].keepalive).toBe(true);
    expect(v2ReceiptBeforeSync).toBe(false);
    expect(sync2Ok).toBe(true);
    expect(remoteAfterV2?.data?.media?.done).toBe(true);
    expect(remoteAfterV2?.data?.answers).toEqual({ "1": "harbour", "13": "clay" });
    expect(v2ReceiptAfterSync).toBe(true);
    expect(unsyncedAfterV2).toBe(0);
    expect(pulledOverV1?.media?.done).toBe(true);
    expect(pulledFromRemote?.media?.done).toBe(true);
    expect(pulledFromRemote?.answers).toEqual({ "1": "harbour", "13": "clay" });
    expect(pulledFromRemote?.timer?.startedAt).toBe(v1TimerSnapshot.startedAt);
    expect(pulledFromRemote?.timer?.mode).toBe("auto_audio");
    expect(ppDisabledOnReopen).toBe(true);
    expect(replayCallsOnReopen).toBe(0);
  }, 25000);

  it("T42-2: 真实 Web 链路（IS_WEB=1 + web/records.ts + webapi/learning.mjs SQLite）：同毫秒先保存后 audio ended + 立即 pagehide/visibilitychange", async () => {
    vi.stubEnv("VITE_WEB", "1");
    const { recordRoute } = await importNodeEsm(WEBAPI_LEARNING_PATH);
    const db = openWebRecordDb();
    const unitId = "listen-web-samems-42";
    const examData = make4PartListeningExam(unitId);
    const guidanceData = {
      clips: [{ slotType: "unit_outro", audioUrl: "media:listening/outro.wav", enabled: true }]
    };

    let fixedNow = 1_765_550_200_000;
    vi.spyOn(Date, "now").mockImplementation(() => fixedNow);

    const webPutCalls: Array<{ keepalive: boolean; body: any }> = [];

    vi.stubGlobal("fetch", vi.fn(async (input: any, init?: RequestInit) => {
      const u = new URL(String(input), "http://127.0.0.1");
      const apiPath = u.pathname.replace(/^\/web\/api|^\/api/, "");
      if (apiPath === `/practice/v1/units/${unitId}/exam`) {
        return jsonResponse({ code: "200", data: examData, msg: "OK" });
      }
      if (apiPath === "/practice/v1/listening/guidance-audios") {
        return jsonResponse({ code: "200", data: guidanceData, msg: "OK" });
      }
      if (apiPath.startsWith("/v1/learning/records/")) {
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        if ((init?.method || "GET").toUpperCase() === "PUT") {
          webPutCalls.push({ keepalive: Boolean(init?.keepalive), body });
        }
        const pkt = recordRoute(db, init?.method || "GET", apiPath, body);
        return jsonResponse(pkt.body, pkt.status);
      }
      return jsonResponse({ code: "200", data: { enabled: false, albums: [], packs: [], sentences: [] }, msg: "OK" });
    }));

    const { authState } = await import("@/lib/auth");
    const drafts = await import("@/lib/drafts");
    const webRecords = await import("@/web/records");
    const ExamView = (await import("@/views/ExamView.vue")).default;

    localStorage.setItem("trainer.web.uid", "701");
    authState.status = "signedIn";
    authState.user = { id: 701, phone: "19900009701" } as any;
    drafts.reconcileDraftOwner({ web: true });

    const view1 = await mountExamView(ExamView, `/exam/${unitId}`);
    findBtn(document.body, "自动播放").click();
    await flushMicrotasks(4);
    findBtn(document.body, "开始考试").click();
    await waitUntil(() => audioInstances.length > 0, 3000, 15);
    await flushMicrotasks(6);

    const a1 = audioInstances[audioInstances.length - 1];
    setFillInput(view1.host, "1", "harbour");
    await flushMicrotasks(3);
    a1.emitEnded(); a1.emitEnded(); a1.emitEnded();
    await flushMicrotasks(3);
    setFillInput(view1.host, "13", "clay");
    await flushMicrotasks(3);
    a1.emitEnded(); // -> outro
    a1.emitLoadedMetadata(3);
    a1.emitTimeUpdate(1.5);
    await flushMicrotasks(3);

    // T0 保存 v1 并 flush 落库
    window.dispatchEvent(new Event("pagehide"));
    await webRecords.flushRecords();
    const v1 = drafts.readDraft(unitId)!;
    expect(drafts.hasDraftSyncedReceipt("exam-draft", unitId, v1.savedAt, "acct:701", v1)).toBe(true);

    // 同毫秒 T0 触发 audio ended + 立即 pagehide/visibilitychange
    webPutCalls.length = 0;
    a1.emitEnded();
    window.dispatchEvent(new Event("pagehide"));
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await webRecords.flushRecords();
    await flushMicrotasks(6);

    const v2 = drafts.readDraft(unitId)!;
    const row = db.prepare("SELECT revision, data FROM web_records WHERE kind='exam-draft' AND id=?").get(unitId) as any;
    const remoteV2 = row?.data ? JSON.parse(row.data) : null;

    // 另一端缓存着 v1 (savedAt === T0) 后执行 pullDraft
    view1.unmount();
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    localStorage.setItem(`trainer.exam.v1:${unitId}`, JSON.stringify(v1));
    localStorage.removeItem("trainer.draft.synced.v1");
    await drafts.pullDraft(unitId);
    await webRecords.flushRecords();
    const pulledOverV1 = drafts.readDraft(unitId);
    const rowAfterPull = db.prepare("SELECT data FROM web_records WHERE kind='exam-draft' AND id=?").get(unitId) as any;
    const remoteAfterPull = rowAfterPull?.data ? JSON.parse(rowAfterPull.data) : null;

    observations.T42_2_sameMsWebRoundTrip = {
      v1SavedAt: v1.savedAt,
      v2SavedAt: v2.savedAt,
      webPutCount: webPutCalls.length,
      onAllDoneUsedKeepalive: webPutCalls.length > 0 && webPutCalls[0].keepalive === true,
      remoteHasDone: Boolean(remoteV2?.media?.done),
      pulledOverV1HasDone: Boolean(pulledOverV1?.media?.done),
      remoteStillHasDoneAfterPullOverV1: Boolean(remoteAfterPull?.media?.done),
      v2ReceiptConfirmed: drafts.hasDraftSyncedReceipt("exam-draft", unitId, pulledOverV1!.savedAt, "acct:701", pulledOverV1)
    };

    expect(webPutCalls.length).toBeGreaterThanOrEqual(1);
    expect(webPutCalls[0].keepalive).toBe(true);
    expect(v2.savedAt).toBeGreaterThan(v1.savedAt);
    expect(remoteV2?.media?.done).toBe(true);
    expect(remoteV2?.answers).toEqual({ "1": "harbour", "13": "clay" });
    expect(pulledOverV1?.media?.done).toBe(true);
    expect(remoteAfterPull?.media?.done).toBe(true);
    expect(drafts.hasDraftSyncedReceipt("exam-draft", unitId, pulledOverV1!.savedAt, "acct:701", pulledOverV1)).toBe(true);

    db.close();
  }, 20000);

  it("T42-3: 可控时间正反用例（时钟回拨、多设备冲突禁止放宽 >=、幂等、同时间戳旧回执拒收、删除标记与复练、旧 0.3.3 兼容）", async () => {
    const { mergeSyncSnapshot } = await importNodeEsm(SYNC_MERGE_PATH);
    const { authState } = await import("@/lib/auth");
    const drafts = await import("@/lib/drafts");

    let fixedNow = 1_765_550_500_000;
    vi.spyOn(Date, "now").mockImplementation(() => fixedNow);

    authState.status = "signedIn";
    authState.user = { id: 701, phone: "19900009701" } as any;
    drafts.reconcileDraftOwner({ web: false });

    const baseTimer = {
      mode: "auto_audio" as const,
      durationMin: 30,
      startedAt: fixedNow - 120_000,
      pausedMs: 0,
      pausedAt: null,
      pauseCount: 0,
      overtime: false
    };

    // (a) 时钟回拨：T0 写入 v1，随后系统时钟回拨 60 秒至 T0 - 60_000 再写 done:true
    drafts.writeDraft({
      v: 1, unitId: "l-rollback", channel: "listening", title: "Rollback Test",
      answers: { "1": "harbour" }, bookmarks: {}, annotations: [], partIdx: 3, currentQ: "13",
      timer: baseTimer, savedAt: fixedNow,
      media: { idx: 4, time: 1.5, kind: "outro" }
    }, { sync: false });
    const rbV1 = drafts.readDraft("l-rollback")!;
    const rbTok1 = drafts.draftVersionToken("exam-draft", rbV1);
    drafts.markDraftSynced("exam-draft", "l-rollback", rbV1.savedAt, "acct:701", { version: rbTok1, revision: 1 });

    fixedNow -= 60_000; // 时钟回拨 60 秒！
    drafts.writeDraft({
      v: 1, unitId: "l-rollback", channel: "listening", title: "Rollback Test",
      answers: { "1": "harbour", "13": "clay" }, bookmarks: {}, annotations: [], partIdx: 3, currentQ: "13",
      timer: baseTimer, savedAt: fixedNow,
      media: { idx: 4, time: 1.5, kind: "outro", done: true }
    }, { sync: false });
    const rbV2 = drafts.readDraft("l-rollback")!;

    // 验证旧 0.3.3 / 现行 syncMerge 严格 tInc > tCur 仍能接受 rbV2，且原始 timer 未被改动
    const dbRollback = openWebRecordDb();
    mergeSyncSnapshot(dbRollback, {
      drafts: [{ kind: "exam-draft", id: "l-rollback", updatedAt: new Date(rbV1.savedAt).toISOString(), data: rbV1 }]
    }, { isServer: true });
    const mergeRb = mergeSyncSnapshot(dbRollback, {
      drafts: [{ kind: "exam-draft", id: "l-rollback", updatedAt: new Date(rbV2.savedAt).toISOString(), data: rbV2 }]
    }, { isServer: true });
    const storedRb = JSON.parse((dbRollback.prepare("SELECT data FROM web_records WHERE kind='exam-draft' AND id='l-rollback'").get() as any).data);

    // 幂等重放 rbV2 必须跳过（updated: 0, skipped: 1）
    const idempRb = mergeSyncSnapshot(dbRollback, {
      drafts: [{ kind: "exam-draft", id: "l-rollback", updatedAt: new Date(rbV2.savedAt).toISOString(), data: rbV2 }]
    }, { isServer: true });

    // 同内容重复写入（时钟未进）：不得无故继续推高 savedAt
    drafts.writeDraft({ ...rbV2 }, { sync: false });
    const rbV2Repeat = drafts.readDraft("l-rollback")!;

    // (b) 多设备同毫秒冲突（禁止整库放宽 > 为 >=）
    const dbConflict = openWebRecordDb();
    const conflictTs = 1_765_550_600_000;
    const devA = {
      v: 1, unitId: "l-conflict", channel: "listening", answers: { "1": "device-A" },
      bookmarks: {}, annotations: [], partIdx: 0, currentQ: "1", timer: baseTimer, savedAt: conflictTs,
      media: { idx: 1, time: 10.0, kind: "main" as const, partId: "p42-1", partNum: 1 }
    };
    const devB = {
      ...devA,
      answers: { "1": "device-B" },
      media: { idx: 1, time: 10.0, kind: "main" as const, partId: "p42-1", partNum: 1, done: true }
    };
    mergeSyncSnapshot(dbConflict, {
      drafts: [{ kind: "exam-draft", id: "l-conflict", updatedAt: new Date(conflictTs).toISOString(), data: devA }]
    }, { isServer: true });
    const conflictRes = mergeSyncSnapshot(dbConflict, {
      drafts: [{ kind: "exam-draft", id: "l-conflict", updatedAt: new Date(conflictTs).toISOString(), data: devB }]
    }, { isServer: true });
    const conflictStored = JSON.parse((dbConflict.prepare("SELECT data FROM web_records WHERE kind='exam-draft' AND id='l-conflict'").get() as any).data);

    // (c) 同时间戳旧回执拒收（含同毫秒内容变更）
    const sameTs = 1_765_550_700_000;
    const rV1 = { v: 1 as const, unitId: "r-receipt-42", channel: "reading", answers: { "1": "A" }, bookmarks: {}, annotations: [], partIdx: 0, currentQ: "1", timer: null, savedAt: sameTs };
    const rV2 = { ...rV1, answers: { "1": "B" } };
    localStorage.setItem("trainer.exam.v1:r-receipt-42", JSON.stringify(rV2));
    const tokRV1 = drafts.draftVersionToken("exam-draft", rV1);
    const tokRV2 = drafts.draftVersionToken("exam-draft", rV2);
    drafts.markDraftSynced("exam-draft", "r-receipt-42", sameTs, "acct:701", { version: tokRV2, revision: 2 });
    // 迟到的同毫秒 rV1 回执不得覆写已确认的 rV2 回执
    drafts.markDraftSynced("exam-draft", "r-receipt-42", sameTs, "acct:701", { version: tokRV1, revision: 1 });
    const receiptStillMatchesV2 = drafts.hasDraftSyncedReceipt("exam-draft", "r-receipt-42", sameTs, "acct:701", rV2);
    const receiptRejectsV1 = !drafts.hasDraftSyncedReceipt("exam-draft", "r-receipt-42", sameTs, "acct:701", rV1);

    // (d) 删除标记与复练：同毫秒 v1 -> v2(done:true) 后，稍后交卷/放弃/复练 clearDraft，再在同毫秒开始新复练
    fixedNow = 1_765_550_800_000;
    drafts.writeDraft({
      v: 1, unitId: "l-repractice", channel: "listening", answers: { "1": "old" },
      bookmarks: {}, annotations: [], partIdx: 3, currentQ: "13", timer: baseTimer, savedAt: fixedNow,
      media: { idx: 4, time: 1.5, kind: "outro" }
    }, { sync: false });
    const rpV1 = drafts.readDraft("l-repractice")!;
    drafts.writeDraft({
      ...rpV1,
      media: { idx: 4, time: 1.5, kind: "outro", done: true }
    }, { sync: false });
    const rpV2 = drafts.readDraft("l-repractice")!;

    const dbRp = openWebRecordDb();
    mergeSyncSnapshot(dbRp, {
      drafts: [{ kind: "exam-draft", id: "l-repractice", updatedAt: new Date(rpV1.savedAt).toISOString(), data: rpV1 }]
    }, { isServer: true });
    const rpDoneMerge = mergeSyncSnapshot(dbRp, {
      drafts: [{ kind: "exam-draft", id: "l-repractice", updatedAt: new Date(rpV2.savedAt).toISOString(), data: rpV2 }]
    }, { isServer: true });

    // 用户交卷或点重新开始（现实间隔 >= 10ms）触发 clearDraft 删除标记
    fixedNow = 1_765_550_800_050;
    drafts.clearDraft("l-repractice");
    const rpTombMerge = mergeSyncSnapshot(dbRp, {
      drafts: [{ kind: "exam-draft", id: "l-repractice", updatedAt: new Date(fixedNow).toISOString(), data: null }]
    }, { isServer: true });
    const rowAfterTomb = dbRp.prepare("SELECT data FROM web_records WHERE kind='exam-draft' AND id='l-repractice'").get() as any;

    // 同毫秒（fixedNow === tombstone ts）开始复练写入全新草稿，必须能压过删除标记
    drafts.writeDraft({
      v: 1, unitId: "l-repractice", channel: "listening", answers: { "1": "fresh" },
      bookmarks: {}, annotations: [], partIdx: 0, currentQ: "1",
      timer: { ...baseTimer, startedAt: fixedNow }, savedAt: fixedNow,
      media: { idx: 0, time: 0.5, kind: "main", partId: "p42-1", partNum: 1 }
    }, { sync: false });
    const rpFresh = drafts.readDraft("l-repractice")!;
    const rpFreshMerge = mergeSyncSnapshot(dbRp, {
      drafts: [{ kind: "exam-draft", id: "l-repractice", updatedAt: new Date(rpFresh.savedAt).toISOString(), data: rpFresh }]
    }, { isServer: true });
    const rowAfterFresh = JSON.parse((dbRp.prepare("SELECT data FROM web_records WHERE kind='exam-draft' AND id='l-repractice'").get() as any).data);

    observations.T42_3_invariants = {
      rollbackV1SavedAt: rbV1.savedAt,
      rollbackV2SavedAt: rbV2.savedAt,
      rollbackServerAccepted: mergeRb.updated === 1 && Boolean(storedRb?.media?.done),
      rollbackIdempotent: idempRb.updated === 0 && idempRb.skipped === 1 && !idempRb.changed,
      repeatIdenticalDidNotBump: rbV2Repeat.savedAt === rbV2.savedAt,
      multiDeviceConflictKeptExisting: conflictRes.updated === 0 && conflictRes.skipped === 1 && conflictRes.serverHadRicherData === true && conflictStored.answers["1"] === "device-A",
      sameMsStaleReceiptRejected: receiptStillMatchesV2 && receiptRejectsV1,
      repracticeDoneUpdated: rpDoneMerge.updated === 1,
      repracticeTombstoneAccepted: rpTombMerge.updated === 1 && rowAfterTomb.data === null,
      repracticeFreshBeatsSameMsTombstone: rpFresh.savedAt > fixedNow && rpFreshMerge.updated === 1 && rowAfterFresh.answers["1"] === "fresh" && !rowAfterFresh.media?.done
    };

    expect(rbV2.savedAt).toBeGreaterThan(rbV1.savedAt);
    expect(rbV2.timer).toEqual(baseTimer);
    expect(mergeRb.updated).toBe(1);
    expect(storedRb.media.done).toBe(true);
    expect(idempRb.updated).toBe(0);
    expect(idempRb.skipped).toBe(1);
    expect(rbV2Repeat.savedAt).toBe(rbV2.savedAt);
    expect(conflictRes.updated).toBe(0);
    expect(conflictRes.skipped).toBe(1);
    expect(conflictRes.serverHadRicherData).toBe(true);
    expect(conflictStored.answers["1"]).toBe("device-A");
    expect(conflictStored.media.done).toBeUndefined();
    expect(receiptStillMatchesV2).toBe(true);
    expect(receiptRejectsV1).toBe(true);
    expect(rpDoneMerge.updated).toBe(1);
    expect(rpTombMerge.updated).toBe(1);
    expect(rowAfterTomb.data).toBeNull();
    expect(rpFresh.savedAt).toBeGreaterThan(fixedNow);
    expect(rpFreshMerge.updated).toBe(1);
    expect(rowAfterFresh.answers["1"]).toBe("fresh");
    expect(rowAfterFresh.media?.done).toBeUndefined();

    dbRollback.close();
    dbConflict.close();
    dbRp.close();
  });

  it("T42-4: 边界 2 区分真实用户路径与合成直接写入：验证无 timer 纯 media 草稿是否可达、旧记录与手动听力的退出保护及恢复入口", async () => {
    const unitSingle = "listen-manual-42";
    const unitCancel = "listen-cancel-42";
    const unitLegacy = "listen-legacy-42";
    const singleExam = makeSingleListeningExam(unitSingle);
    const cancelExam = makeSingleListeningExam(unitCancel);
    const legacyExam = make4PartListeningExam(unitLegacy);

    vi.stubGlobal("fetch", vi.fn(async (input: any) => {
      const u = new URL(String(input), "http://127.0.0.1");
      if (u.pathname.includes(`/units/${unitSingle}/exam`)) return jsonResponse({ code: "200", data: singleExam, msg: "OK" });
      if (u.pathname.includes(`/units/${unitCancel}/exam`)) return jsonResponse({ code: "200", data: cancelExam, msg: "OK" });
      if (u.pathname.includes(`/units/${unitLegacy}/exam`)) return jsonResponse({ code: "200", data: legacyExam, msg: "OK" });
      if (u.pathname.includes("/guidance-audios")) return jsonResponse({ code: "200", data: { clips: [] }, msg: "OK" });
      return jsonResponse({ code: "200", data: { enabled: false, albums: [], packs: [], sentences: [] }, msg: "OK" });
    }));

    const { authState } = await import("@/lib/auth");
    const drafts = await import("@/lib/drafts");
    const ExamView = (await import("@/views/ExamView.vue")).default;

    authState.status = "signedIn";
    authState.user = { id: 701, phone: "19900009701" } as any;
    drafts.reconcileDraftOwner({ web: false });

    // 路径 A（真实用户）：打开听力页但在 TimerSetup 直接「返回题库」→ 不得凭空创建草稿
    const viewCancel = await mountExamView(ExamView, `/exam/${unitCancel}`);
    expect(audioInstances.length).toBe(0); // 未开始前播放器未创建
    findBtn(document.body, "返回题库").click();
    await flushMicrotasks(6);
    const draftAfterCancel = drafts.readDraft(unitCancel);
    const summaryAfterCancel = drafts.draftSummary(unitCancel);
    const unsyncedAfterCancel = drafts.inspectUnsyncedDrafts({ web: false }).totalCount;
    viewCancel.unmount();

    // 路径 B（真实用户）：手动听力（0 题作答、0 标注），仅播放至 18.4s 后退出/隐藏
    const viewManual = await mountExamView(ExamView, `/exam/${unitSingle}`);
    findBtn(document.body, "手动播放").click();
    await flushMicrotasks(3);
    findBtn(document.body, "开始考试").click();
    await waitUntil(() => audioInstances.length > 0, 3000, 15);
    await flushMicrotasks(4);

    const aManual = audioInstances[audioInstances.length - 1];
    aManual.emitLoadedMetadata(60);
    aManual.emitTimeUpdate(18.4);
    await flushMicrotasks(3);
    window.dispatchEvent(new Event("pagehide"));
    await flushMicrotasks(4);

    const manualDraft = drafts.readDraft(unitSingle)!;
    const manualSummary = drafts.draftSummary(unitSingle);
    const manualUnsynced = drafts.inspectUnsyncedDrafts({ web: false });
    const manualBackup = drafts.buildUnsyncedDraftsBackup(manualUnsynced);
    viewManual.unmount();

    // 路径 B 重开验证：手动听力可从草稿恢复位置且跳过 TimerSetup
    const viewManualReopen = await mountExamView(ExamView, `/exam/${unitSingle}`);
    const aManual2 = audioInstances[audioInstances.length - 1];
    aManual2.emitLoadedMetadata(60);
    await flushMicrotasks(4);
    const manualReopenTime = aManual2.currentTime;
    const manualReopenShowedSetup = Boolean(document.body.textContent?.includes("选择播放方式"));
    viewManualReopen.unmount();

    // 路径 C（旧记录兼容）：baseline 格式（有 timer，仅有旧版 { idx, time }，0 题作答）
    const legacyRecord = {
      v: 1 as const,
      unitId: unitLegacy,
      channel: "listening",
      title: "Legacy Baseline Listening",
      answers: {},
      bookmarks: {},
      annotations: [],
      partIdx: 1,
      currentQ: "5",
      timer: { mode: "manual" as const, durationMin: 30, startedAt: Date.now() - 60_000, pausedMs: 0, pausedAt: null, pauseCount: 0, overtime: false },
      savedAt: Date.now() - 10_000,
      media: { idx: 1, time: 9.5 }
    };
    localStorage.setItem(`trainer.exam.v1:${unitLegacy}`, JSON.stringify(legacyRecord));
    const legacySummary = drafts.draftSummary(unitLegacy);
    const legacyUnsynced = drafts.inspectUnsyncedDrafts({ web: false });
    const legacyInUnsynced = legacyUnsynced.items.some((x) => x.unitId === unitLegacy);
    const viewLegacyReopen = await mountExamView(ExamView, `/exam/${unitLegacy}`);
    const aLegacy = audioInstances[audioInstances.length - 1];
    aLegacy.emitLoadedMetadata(60);
    await flushMicrotasks(4);
    const legacyReopenSrc = aLegacy.src;
    const legacyReopenTime = aLegacy.currentTime;
    viewLegacyReopen.unmount();

    // 路径 D（合成直接写入，非真实 UI 路径）：无 timer、无答案、无标注、仅有 media
    const unitSynth = "listen-synth-notimer-42";
    const synthMediaOnly = {
      v: 1 as const,
      unitId: unitSynth,
      channel: "listening",
      title: "Synthetic Media Only No Timer",
      answers: {},
      bookmarks: {},
      annotations: [],
      partIdx: 1,
      currentQ: "5",
      timer: null,
      savedAt: Date.now(),
      media: { idx: 1, time: 42.5, kind: "main" as const, partId: "p42-2", partNum: 2 }
    };
    localStorage.setItem(`trainer.exam.v1:${unitSynth}`, JSON.stringify(synthMediaOnly));
    const synthSummary = drafts.draftSummary(unitSynth);
    const synthUnsynced = drafts.inspectUnsyncedDrafts({ web: false }).items.some((x) => x.unitId === unitSynth);

    observations.T42_4_boundary2Reachability = {
      realCancelCreatesNoPhantomDraft: draftAfterCancel === null && summaryAfterCancel === null && unsyncedAfterCancel === 0,
      realManualListeningHasTimer: manualDraft?.timer?.mode === "manual",
      realManualListeningMedia: manualDraft?.media,
      realManualHasExitProtection: manualUnsynced.items.some((x) => x.unitId === unitSingle),
      realManualBackupPreservesMedia: (manualBackup.exams.find((e) => e.unitId === unitSingle)?.draft as any)?.media?.time === 18.4,
      realManualHasResumeEntry: manualSummary !== null,
      realManualReopenRestoresTime: manualReopenTime === 18.4 && !manualReopenShowedSetup,
      legacyWithTimerHasExitProtection: legacyInUnsynced,
      legacyWithTimerHasResumeEntry: legacySummary !== null,
      legacyReopenRestoresClipAndTime: legacyReopenSrc.includes("p2.wav") && legacyReopenTime === 9.5,
      syntheticNoTimerMediaOnlyReachableInUI: false,
      syntheticNoTimerInDraftSummary: synthSummary !== null,
      syntheticNoTimerInInspectUnsynced: synthUnsynced
    };

    // 真实路径全部符合预期：无幽灵草稿；手动听力与旧记录均带 timer，且退出保护、备份、恢复入口与重开续播全部完好
    expect(draftAfterCancel).toBeNull();
    expect(summaryAfterCancel).toBeNull();
    expect(unsyncedAfterCancel).toBe(0);

    expect(manualDraft.timer?.mode).toBe("manual");
    expect(manualDraft.media).toEqual({ idx: 0, time: 18.4 });
    expect(manualUnsynced.items.some((x) => x.unitId === unitSingle)).toBe(true);
    expect((manualBackup.exams.find((e) => e.unitId === unitSingle)?.draft as any)?.media).toEqual({ idx: 0, time: 18.4 });
    expect(manualSummary).not.toBeNull();
    expect(manualReopenTime).toBe(18.4);
    expect(manualReopenShowedSetup).toBe(false);

    expect(legacyInUnsynced).toBe(true);
    expect(legacySummary).not.toBeNull();
    expect(legacyReopenSrc).toContain("p2.wav");
    expect(legacyReopenTime).toBe(9.5);

    // 合成直接写入无 timer 纯 media 草稿（真实 UI 不可达）
    expect(synthSummary).toBeNull();
    expect(synthUnsynced).toBe(false);
  }, 20000);
});
