// @vitest-environment jsdom
import { nextTick } from "vue";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";

const HARNESS_PATH = resolve(process.cwd(), "tests/switch-timing/timing-harness.mjs");
const BASE_TMP = process.env.TMPDIR || tmpdir();
const EVIDENCE_FILE = process.env.SWITCH_TIMING_EVIDENCE_FILE || "";

const USERS = {
  A: { id: 701, phone: "19900009701", password: "SynthPasswordA1" },
  B: { id: 802, phone: "19900009802", password: "SynthPasswordB2" }
};

if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })
  });
}

function makeTmpDir(prefix: string) {
  mkdirSync(BASE_TMP, { recursive: true });
  return mkdtempSync(join(BASE_TMP, prefix));
}

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function sleep(ms: number) {
  await new Promise((r) => setTimeout(r, ms));
  await nextTick();
}

async function waitUntil(
  label: string,
  pred: () => boolean | Promise<boolean>,
  timeoutMs = 5000,
  stepMs = 20
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await pred()) return;
    await sleep(stepMs);
  }
  throw new Error(`waitUntil timeout (${timeoutMs}ms): ${label}`);
}

interface LocalHttpRecord {
  seq: number;
  method: string;
  path: string;
  bodySummary: Record<string, any> | null;
  startedAt: number;
  responseReceivedAt: number;
  deliveredAt: number;
  status: number;
  responseSummary: Record<string, any> | null;
}

interface LocalResponseHoldRule {
  gateId: string;
  method?: string;
  pathSuffix: string;
  reason?: string;
  once?: boolean;
  maxHoldMs?: number;
}

class LocalHttpController {
  seq = 0;
  records: LocalHttpRecord[] = [];
  rules: LocalResponseHoldRule[] = [];
  held = new Map<string, { release: () => void; hit: ReturnType<typeof deferred<LocalHttpRecord>>; timer: ReturnType<typeof setTimeout> }>();
  hitWaiters = new Map<string, ReturnType<typeof deferred<LocalHttpRecord>>>();

  addResponseHold(rule: LocalResponseHoldRule) {
    this.rules.push(rule);
    if (!this.hitWaiters.has(rule.gateId)) {
      this.hitWaiters.set(rule.gateId, deferred<LocalHttpRecord>());
    }
  }

  async waitForHoldHit(gateId: string, timeoutMs = 5000): Promise<LocalHttpRecord> {
    let d = this.hitWaiters.get(gateId);
    if (!d) {
      d = deferred<LocalHttpRecord>();
      this.hitWaiters.set(gateId, d);
    }
    return await Promise.race([
      d.promise,
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`Local response hold timeout: ${gateId}`)), timeoutMs))
    ]);
  }

  releaseHold(gateId: string) {
    const h = this.held.get(gateId);
    if (!h) return false;
    clearTimeout(h.timer);
    this.held.delete(gateId);
    h.release();
    return true;
  }

  releaseAll() {
    for (const [id, h] of this.held.entries()) {
      clearTimeout(h.timer);
      h.release();
      this.held.delete(id);
    }
    this.rules.length = 0;
  }

  matchRule(method: string, path: string, bodySummary: Record<string, any> | null): LocalResponseHoldRule | null {
    for (let i = 0; i < this.rules.length; i++) {
      const r = this.rules[i];
      if (r.method && r.method.toUpperCase() !== method.toUpperCase()) continue;
      if (!path.endsWith(r.pathSuffix)) continue;
      if (r.reason && bodySummary?.reason !== r.reason) continue;
      if (r.once !== false) this.rules.splice(i, 1);
      return r;
    }
    return null;
  }

  async waitForDeliveredTrigger(
    label: string,
    afterSeq: number,
    filter: { reason?: string; accountId?: string | null; signedIn?: boolean },
    timeoutMs = 5000
  ): Promise<LocalHttpRecord> {
    let found: LocalHttpRecord | undefined;
    await waitUntil(label, () => {
      found = this.records.find((r) => {
        if (r.seq <= afterSeq || !r.path.endsWith("/local/sync/trigger") || r.deliveredAt <= 0) return false;
        if (filter.reason !== undefined && r.bodySummary?.reason !== filter.reason) return false;
        if (filter.accountId !== undefined && r.bodySummary?.accountId !== filter.accountId) return false;
        if (filter.signedIn !== undefined && r.bodySummary?.signedIn !== filter.signedIn) return false;
        return true;
      });
      return Boolean(found);
    }, timeoutMs);
    // 若同一登录触发了重复排队（cloudSync.ts:1181 watch 返回新数组），等待队列中全部 trigger 响应落定再采样
    await waitUntil(`${label} (queue drained)`, () =>
      !this.records.some((r) => r.seq > afterSeq && r.path.endsWith("/local/sync/trigger") && r.deliveredAt === 0),
      timeoutMs
    );
    await sleep(30);
    return found!;
  }

  fetch(urlStr: string, init: RequestInit | undefined, accessHdrs: Record<string, string>): Promise<Response> {
    const u = new URL(urlStr);
    // 隔离与云同步无关的 AiRoutes /ai/status（避免未启远端 49996 端口时 503 触发 observeAi 将 accountApi 置 offline）
    if (u.pathname.endsWith("/ai/status")) {
      const payload = JSON.stringify({ code: "200", data: { status: "ready", capabilities: [] }, msg: "OK" });
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: new Headers({ "Content-Type": "application/json" }),
        text: async () => payload,
        json: async () => JSON.parse(payload)
      } as unknown as Response);
    }
    const seq = ++this.seq;
    const method = (init?.method || "GET").toUpperCase();
    const bodyStr = init?.body != null ? String(init.body) : undefined;
    let bodySummary: Record<string, any> | null = null;
    if (bodyStr) {
      try {
        const parsed = JSON.parse(bodyStr);
        bodySummary = {
          reason: parsed?.reason ?? null,
          signedIn: parsed?.signedIn ?? null,
          accountId: parsed?.accountId ?? null,
          accountSwitchSeq: parsed?.accountSwitchSeq ?? null,
          draftCount: Array.isArray(parsed?.drafts) ? parsed.drafts.length : (parsed?.kind ? 1 : 0)
        };
      } catch { /* ignore */ }
    }
    const rec: LocalHttpRecord = {
      seq,
      method,
      path: u.pathname,
      bodySummary,
      startedAt: Date.now(),
      responseReceivedAt: 0,
      deliveredAt: 0,
      status: 0,
      responseSummary: null
    };
    this.records.push(rec);

    return new Promise((resolveFetch, rejectFetch) => {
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
      if (bodyStr !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === "content-length")) {
        headers["Content-Length"] = String(Buffer.byteLength(bodyStr, "utf8"));
      }
      const req = http.request({
        hostname: u.hostname,
        port: Number(u.port),
        path: u.pathname + u.search,
        method,
        headers
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on("end", async () => {
          const text = Buffer.concat(chunks).toString("utf8");
          const status = res.statusCode || 200;
          rec.status = status;
          rec.responseReceivedAt = Date.now();
          try {
            const parsed = JSON.parse(text);
            const d = parsed?.data;
            rec.responseSummary = d && typeof d === "object" ? {
              state: d.state ?? null,
              synced: d.synced ?? null,
              pushed: d.pushed ?? null,
              pulled: d.pulled ?? null,
              pendingChanges: d.pendingChanges ?? null,
              accountId: d.accountId ?? null,
              accountSwitchSeq: d.accountSwitchSeq ?? null,
              draftsCount: Array.isArray(d.drafts) ? d.drafts.length : null,
              syncedDraftsCount: Array.isArray(d.syncedDrafts) ? d.syncedDrafts.length : null
            } : null;
          } catch { /* ignore */ }

          const rule = this.matchRule(method, u.pathname, bodySummary);
          if (rule) {
            const gateDef = deferred<void>();
            const hitDef = this.hitWaiters.get(rule.gateId) || deferred<LocalHttpRecord>();
            this.hitWaiters.set(rule.gateId, hitDef);
            const timer = setTimeout(() => {
              this.held.delete(rule.gateId);
              gateDef.reject(new Error(`Local response hold expired: ${rule.gateId}`));
            }, rule.maxHoldMs || 8000);
            this.held.set(rule.gateId, { release: () => gateDef.resolve(), hit: hitDef, timer });
            hitDef.resolve(rec);
            try {
              await gateDef.promise;
            } catch (err) {
              rejectFetch(err);
              return;
            }
          }

          rec.deliveredAt = Date.now();
          resolveFetch({
            ok: status >= 200 && status < 300,
            status,
            headers: new Headers(Object.entries(res.headers).filter(([, v]) => typeof v === "string") as [string, string][]),
            text: async () => text,
            json: async () => JSON.parse(text)
          } as unknown as Response);
        });
      });
      req.on("error", rejectFetch);
      if (bodyStr !== undefined) req.write(bodyStr);
      req.end();
    });
  }
}

class TimingHarnessClient {
  proc: ChildProcessWithoutNullStreams;
  nextId = 0;
  pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
  changeListeners = new Set<(state: any) => void>();
  gateHitListeners = new Map<string, ReturnType<typeof deferred<any>>>();
  gateAbortedListeners = new Map<string, ReturnType<typeof deferred<any>>>();
  remoteDoneEvents: any[] = [];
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
      if (msg.event === "remote-gate-hit") {
        let d = this.gateHitListeners.get(msg.gateId);
        if (!d) { d = deferred<any>(); this.gateHitListeners.set(msg.gateId, d); }
        d.resolve(msg);
        return;
      }
      if (msg.event === "remote-gate-aborted") {
        let d = this.gateAbortedListeners.get(msg.gateId);
        if (!d) { d = deferred<any>(); this.gateAbortedListeners.set(msg.gateId, d); }
        d.resolve(msg);
        return;
      }
      if (msg.event === "remote-call-done") {
        this.remoteDoneEvents.push(msg);
        return;
      }
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.value);
      else p.reject(Object.assign(new Error(msg.error?.message || "harness error"), msg.error));
    });
    this.proc.stderr.on("data", (d) => {
      const s = String(d || "").trim();
      if (s) console.error("[timing-harness stderr]", s);
    });
    this.proc.on("exit", (code) => {
      readyDef.reject(new Error(`timing-harness exited early (${code})`));
      for (const p of this.pending.values()) p.reject(new Error("timing-harness exited"));
      this.pending.clear();
    });
  }

  async waitReady() { await this.readyPromise; }

  call<T = any>(method: string, params: Record<string, any> = {}): Promise<T> {
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  }

  waitForGateHit(gateId: string, timeoutMs = 5000): Promise<any> {
    let d = this.gateHitListeners.get(gateId);
    if (!d) { d = deferred<any>(); this.gateHitListeners.set(gateId, d); }
    return Promise.race([
      d.promise,
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`Remote gate hit timeout: ${gateId}`)), timeoutMs))
    ]);
  }

  waitForGateAborted(gateId: string, timeoutMs = 5000): Promise<any> {
    let d = this.gateAbortedListeners.get(gateId);
    if (!d) { d = deferred<any>(); this.gateAbortedListeners.set(gateId, d); }
    return Promise.race([
      d.promise,
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`Remote gate abort timeout: ${gateId}`)), timeoutMs))
    ]);
  }

  onAccountChange(cb: (s: any) => void) {
    this.changeListeners.add(cb);
    return () => { this.changeListeners.delete(cb); };
  }

  async shutdown() {
    try { await this.call("shutdown"); } catch { /* ignore */ }
    if (!this.proc.killed) this.proc.kill();
  }
}

async function mountRendererSession({
  harness,
  userDataDir,
  proxyMode
}: {
  harness: TimingHarnessClient;
  userDataDir: string;
  proxyMode: "old-0.3.3" | "new-shell";
}) {
  const { port, headers: accessHdrs } = await harness.call<{ port: number; headers: Record<string, string> }>("start", {
    userDataDir,
    proxyMode
  });
  const localOrigin = `http://127.0.0.1:${port}`;
  const origFetch = globalThis.fetch.bind(globalThis);
  const localHttp = new LocalHttpController();

  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : String(input?.url || input);
    if (urlStr.startsWith(localOrigin)) {
      return localHttp.fetch(urlStr, init, accessHdrs);
    }
    return origFetch(input, init);
  }) as typeof fetch;

  (window as any).trainer = {
    apiBase: `${localOrigin}/api`,
    info: async () => ({ platform: "linux", version: "0.3.3", shellVersion: "0.3.3", backendVersion: "0.3.3.0", uiVersion: "0.3.3.0" }),
    exportLearning: vi.fn(async () => ({ ok: true, file: join(userDataDir, "exported.json") })),
    bank: { getConfig: async () => ({ hasAccessCode: false }) },
    account: {
      state: () => harness.call("accountState"),
      login: (input: any) => harness.call("accountLogin", input),
      logout: () => harness.call("accountLogout"),
      me: () => harness.call("accountMe"),
      onChange: (cb: (s: any) => void) => harness.onAccountChange(cb)
    }
  };

  vi.resetModules();
  const auth = await import("@/lib/auth");
  const drafts = await import("@/lib/drafts");
  const cloud = await import("@/lib/cloudSync");
  cloud.initCloudSync();
  await auth.initAuth();
  await nextTick();

  return {
    port,
    auth,
    drafts,
    cloud,
    localHttp,
    async unmount() {
      localHttp.releaseAll();
      harness.changeListeners.clear();
      globalThis.fetch = origFetch;
      await harness.call("stop");
    }
  };
}

async function captureCheckpoint(
  label: string,
  harness: TimingHarnessClient,
  session: Awaited<ReturnType<typeof mountRendererSession>>,
  draftId?: string
) {
  const backend = await harness.call<any>("inspectBackend");
  const rawStorageDraft = draftId ? localStorage.getItem(session.drafts.writeKey(draftId)) : null;
  let parsedRawDraft: any = null;
  if (rawStorageDraft) {
    try { parsedRawDraft = JSON.parse(rawStorageDraft); } catch { /* ignore */ }
  }
  const localDraft = draftId ? session.drafts.readWriteDraft(draftId).draft : null;
  const owner = session.drafts.currentDraftOwner();
  const hasReceipt = Boolean(
    draftId && localDraft && owner &&
    session.drafts.hasDraftSyncedReceipt("writing-draft", draftId, localDraft.savedAt, owner, localDraft)
  );
  const desktopStage = draftId && localDraft && owner
    ? session.cloud.getDesktopDraftStage("writing-draft", draftId, localDraft.savedAt, owner, localDraft)
    : null;
  const unsynced = session.drafts.inspectUnsyncedDrafts();
  return {
    label,
    atMs: Date.now(),
    login: {
      status: session.auth.authState.status,
      userId: session.auth.authState.user?.id ?? null
    },
    backendConfirm: {
      accountSessionId: backend.accountSessionId,
      accountFileId: backend.accountFileId,
      boundAccountId: backend.persisted?.boundAccountId ?? null,
      stashedAccountId: backend.persisted?.stashedAccountId ?? null,
      statusAccountId: backend.syncStatus?.accountId ?? null,
      statusState: backend.syncStatus?.state ?? null,
      statusSyncing: backend.syncStatus?.syncing ?? null,
      localDirty: backend.persisted?.localDirty ?? null,
      accountSwitchSeq: backend.syncStatus?.accountSwitchSeq ?? null
    },
    stagingDisk: {
      stashFiles: backend.stashFiles,
      draftsFileIds: backend.draftsFileIds,
      localVocabIds: backend.localVocabIds,
      localVocabCount: backend.localVocabCount,
      localDraftIds: (backend.localDrafts || []).map((d: any) => d.id),
      localStorageOwner: localStorage.getItem(session.drafts.DRAFT_OWNER_KEY),
      localStorageSession: localStorage.getItem(session.drafts.DRAFT_SESSION_KEY),
      localStorageRawDraftText: parsedRawDraft?.text ?? null,
      localStorageDraftText: localDraft?.text ?? null
    },
    remoteUpload: {
      remoteAVocabIds: backend.remoteA.vocabIds,
      remoteAVocabCount: backend.remoteA.vocabCount,
      remoteADraftIds: (backend.remoteA.drafts || []).map((d: any) => d.id),
      remoteARevision: backend.remoteA.revision,
      remoteBVocabIds: backend.remoteB.vocabIds,
      remoteBDraftIds: (backend.remoteB.drafts || []).map((d: any) => d.id)
    },
    receipt: {
      backendSyncedDrafts: backend.syncStatus?.syncedDrafts || [],
      frontendHasReceipt: hasReceipt,
      frontendDesktopStage: desktopStage,
      unsyncedTotal: unsynced.totalCount
    },
    uiState: {
      cloudState: session.cloud.cloudSync.state,
      cloudSyncing: session.cloud.cloudSync.syncing,
      cloudPendingChanges: session.cloud.cloudSync.pendingChanges,
      syncText: session.cloud.currentSyncText()
    }
  };
}

/** 复用 B1a/B1b 前置过程：进程 1 首登 A 未完成 GET /head 即断网作答 -> 重启 -> 离线退出 A -> 联网登 B 验证隔离 -> 退出 B */
async function runB1SetupThroughLogoutB(
  harness: TimingHarnessClient,
  userDataDir: string,
  proxyMode: "old-0.3.3" | "new-shell",
  vocabId: string,
  draftId: string,
  draftText: string
) {
  const s1 = await mountRendererSession({ harness, userDataDir, proxyMode });
  let s1BeforeUnmount: any;
  try {
    await harness.call("setRemoteState", { syncOffline: true });
    const seqBeforeLoginA = s1.localHttp.seq;
    expect((await s1.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);
    if (proxyMode === "new-shell") await harness.call("flushAuthPush");
    await s1.localHttp.waitForDeliveredTrigger("P1 login A offline", seqBeforeLoginA, { reason: "login", accountId: String(USERS.A.id) });

    await harness.call("seedLocalVocab", { id: vocabId, reps: 2 });
    const wRes = s1.drafts.writeWriteDraft(
      draftId,
      { text: draftText, started: Date.now(), pausedMs: 0, minutes: 40 },
      { immediateSync: true }
    );
    expect(wRes.ok).toBe(true);

    await waitUntil("P1 PUT /local/sync/drafts persisted", async () => {
      const b = await harness.call<any>("inspectBackend");
      return b.draftsFileIds.includes(`writing-draft:${draftId}`) && b.persisted?.boundAccountId === String(USERS.A.id);
    });
    s1BeforeUnmount = await captureCheckpoint("p1-before-unmount", harness, s1, draftId);
  } finally {
    await s1.unmount();
  }

  const s2 = await mountRendererSession({ harness, userDataDir, proxyMode });
  await s2.localHttp.waitForDeliveredTrigger("P2 startup A offline", 0, { reason: "startup", accountId: String(USERS.A.id) });

  const seqBeforeLogoutA = s2.localHttp.seq;
  await s2.auth.logout();
  if (proxyMode === "new-shell") await harness.call("flushAuthPush");
  await s2.localHttp.waitForDeliveredTrigger("P2 logout A trigger", seqBeforeLogoutA, { reason: "logout", signedIn: false });
  await waitUntil("P2 logout A stashed and cleared", async () => {
    const b = await harness.call<any>("inspectBackend");
    return b.persisted?.boundAccountId === null &&
      b.persisted?.stashedAccountId === String(USERS.A.id) &&
      b.localVocabIds.length === 0 &&
      b.localDrafts.length === 0 &&
      b.stashFiles.some((f: any) => f.accountId === String(USERS.A.id) && f.vocabIds.includes(vocabId));
  });
  const afterLogoutA = await captureCheckpoint("p2-after-logout-A", harness, s2, draftId);

  await harness.call("setRemoteState", { syncOffline: false });
  const seqBeforeLoginB = s2.localHttp.seq;
  expect((await s2.auth.login(USERS.B.phone, USERS.B.password, true)).ok).toBe(true);
  if (proxyMode === "new-shell") await harness.call("flushAuthPush");
  await s2.localHttp.waitForDeliveredTrigger("P2 login B trigger", seqBeforeLoginB, { reason: "login", accountId: String(USERS.B.id) });
  const afterLoginB = await captureCheckpoint("p2-after-login-B", harness, s2, draftId);
  expect(afterLoginB.stagingDisk.localVocabIds).toEqual([]);
  expect(afterLoginB.stagingDisk.localDraftIds).toEqual([]);
  expect(afterLoginB.stagingDisk.localStorageDraftText).toBeNull();
  expect(afterLoginB.remoteUpload.remoteBVocabIds).toEqual([]);
  expect(afterLoginB.remoteUpload.remoteBDraftIds).toEqual([]);

  const seqBeforeLogoutB = s2.localHttp.seq;
  await s2.auth.logout();
  if (proxyMode === "new-shell") await harness.call("flushAuthPush");
  await s2.localHttp.waitForDeliveredTrigger("P2 logout B trigger", seqBeforeLogoutB, { reason: "logout", signedIn: false });
  await waitUntil("P2 logout B isolated", async () => {
    const b = await harness.call<any>("inspectBackend");
    return b.persisted?.boundAccountId === null && b.persisted?.stashedAccountId === String(USERS.B.id);
  });

  return { s2, checkpoints: { s1BeforeUnmount, afterLogoutA, afterLoginB } };
}

const allObservations: Record<string, any> = {};

describe("30-switch-timing B1a 首次失败因果调查与可控延迟回环验收", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(async () => {
    while (cleanups.length) {
      const fn = cleanups.pop()!;
      await fn();
    }
    delete (window as any).trainer;
    localStorage.clear();
  });

  afterAll(() => {
    if (EVIDENCE_FILE) {
      mkdirSync(dirname(EVIDENCE_FILE), { recursive: true });
      writeFileSync(EVIDENCE_FILE, JSON.stringify(allObservations, null, 2), "utf8");
    }
  });

  it("ST-1 [因果复现 · old-0.3.3] 门控阻滞回 A 恢复推送（POST /sync merge）：250ms 观察点精确复现远端词卡为空，放行后真实上传、回执与去重全部成立", async () => {
    const root = makeTmpDir("st30-st1-");
    const userDataDir = join(root, "userData");
    const harness = new TimingHarnessClient();
    await harness.waitReady();
    cleanups.push(async () => { await harness.shutdown(); rmSync(root, { recursive: true, force: true }); });

    const { s2, checkpoints } = await runB1SetupThroughLogoutB(
      harness, userDataDir, "old-0.3.3", "w:a-fe-old033", "w-old033", "Account A offline essay under old 0.3.3 shell"
    );
    cleanups.push(() => s2.unmount());

    await harness.call("addRemoteGate", {
      gateId: "st1-merge-a",
      routeSuffix: "/v1/learning/sync",
      mode: "merge",
      accountId: String(USERS.A.id),
      phase: "request",
      hold: true,
      once: true
    });

    const seqBeforeA = s2.localHttp.seq;
    const loginT0 = Date.now();
    expect((await s2.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);

    await harness.waitForGateHit("st1-merge-a", 5000);
    await sleep(Math.max(0, 250 - (Date.now() - loginT0)));
    const at250ms = await captureCheckpoint("st1-at-250ms-merge-held", harness, s2, "w-old033");

    await harness.call("releaseRemoteGate", { gateId: "st1-merge-a", action: "continue" });
    await s2.localHttp.waitForDeliveredTrigger("ST-1 A login trigger after merge release", seqBeforeA, { reason: "login", accountId: String(USERS.A.id) });
    const afterComplete = await captureCheckpoint("st1-after-real-complete", harness, s2, "w-old033");

    const resyncOk = await s2.cloud.syncNow();
    const afterResync = await captureCheckpoint("st1-after-resync-dedup", harness, s2, "w-old033");

    allObservations.ST1 = {
      ...checkpoints,
      at250ms,
      afterComplete,
      afterResync,
      localHttpTail: s2.localHttp.records.slice(-8),
      remoteLog: await harness.call("getRemoteLog")
    };

    // 250ms 因果核对：登录已完成、后台已确认账号并从 stash 恢复本地数据，但远端上传尚未完成
    expect(at250ms.login.status).toBe("signedIn");
    expect(at250ms.login.userId).toBe(USERS.A.id);
    expect(at250ms.backendConfirm.boundAccountId).toBe(String(USERS.A.id));
    expect(at250ms.backendConfirm.localDirty).toBe(true);
    expect(at250ms.stagingDisk.localVocabIds).toEqual(["w:a-fe-old033"]);
    expect(at250ms.stagingDisk.localDraftIds).toEqual(["w-old033"]);
    expect(at250ms.remoteUpload.remoteAVocabIds).toEqual([]);
    expect(at250ms.remoteUpload.remoteADraftIds).toEqual([]);
    expect(at250ms.receipt.backendSyncedDrafts).toEqual([]);
    expect(at250ms.receipt.frontendHasReceipt).toBe(false);

    // 放行后真实上传完成、回执、UI、本地恢复与去重
    expect(afterComplete.backendConfirm.boundAccountId).toBe(String(USERS.A.id));
    expect(afterComplete.backendConfirm.localDirty).toBe(false);
    expect(afterComplete.stagingDisk.localVocabIds).toEqual(["w:a-fe-old033"]);
    expect(afterComplete.stagingDisk.localVocabCount).toBe(1);
    expect(afterComplete.stagingDisk.localDraftIds).toEqual(["w-old033"]);
    expect(afterComplete.stagingDisk.localStorageDraftText).toBe("Account A offline essay under old 0.3.3 shell");
    expect(afterComplete.remoteUpload.remoteAVocabIds).toEqual(["w:a-fe-old033"]);
    expect(afterComplete.remoteUpload.remoteAVocabCount).toBe(1);
    expect(afterComplete.remoteUpload.remoteADraftIds).toEqual(["w-old033"]);
    expect(afterComplete.remoteUpload.remoteBVocabIds).toEqual([]);
    expect(afterComplete.remoteUpload.remoteBDraftIds).toEqual([]);
    expect(afterComplete.receipt.backendSyncedDrafts.map((x: any) => x.id)).toEqual(["w-old033"]);
    expect(afterComplete.receipt.frontendHasReceipt).toBe(true);
    expect(afterComplete.receipt.unsyncedTotal).toBe(0);
    expect(afterComplete.uiState.cloudState).toBe("synced");
    expect(afterComplete.uiState.cloudPendingChanges).toBe(false);
    expect(afterComplete.uiState.syncText).toContain("学习进度已自动同步");

    expect(resyncOk).toBe(true);
    expect(afterResync.stagingDisk.localVocabCount).toBe(1);
    expect(afterResync.remoteUpload.remoteAVocabCount).toBe(1);
    expect(afterResync.remoteUpload.remoteADraftIds).toEqual(["w-old033"]);
  }, 15000);

  it("ST-2 [旧/新代理对比 · 慢响应 GET /head] 门控阻滞回 A 首步 GET /head 超过 250ms：旧 0.3.3 与新代理均在 250ms 未确认归属/未上传，放行后均无损无重复恢复", async () => {
    const compare: Record<string, any> = {};

    for (const proxyMode of ["old-0.3.3", "new-shell"] as const) {
      const root = makeTmpDir(`st30-st2-${proxyMode}-`);
      const userDataDir = join(root, "userData");
      const harness = new TimingHarnessClient();
      await harness.waitReady();
      try {
        const vocabId = `w:a-st2-${proxyMode}`;
        const draftId = `w-st2-${proxyMode}`;
        const draftText = `Offline draft under ${proxyMode}`;
        const { s2 } = await runB1SetupThroughLogoutB(harness, userDataDir, proxyMode, vocabId, draftId, draftText);
        try {
          const gateId = `st2-head-${proxyMode}`;
          await harness.call("addRemoteGate", {
            gateId,
            routeSuffix: "/v1/learning/sync/head",
            accountId: String(USERS.A.id),
            phase: "request",
            hold: true,
            once: true
          });

          const seqBeforeA = s2.localHttp.seq;
          const t0 = Date.now();
          expect((await s2.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);
          if (proxyMode === "new-shell") await harness.call("flushAuthPush");

          await harness.waitForGateHit(gateId, 5000);
          await sleep(Math.max(0, 250 - (Date.now() - t0)));
          const at250ms = await captureCheckpoint(`st2-${proxyMode}-at-250ms`, harness, s2, draftId);

          await harness.call("releaseRemoteGate", { gateId, action: "continue" });
          await s2.localHttp.waitForDeliveredTrigger(`ST-2 ${proxyMode} A trigger`, seqBeforeA, { reason: "login", accountId: String(USERS.A.id) });
          const afterComplete = await captureCheckpoint(`st2-${proxyMode}-after-complete`, harness, s2, draftId);

          compare[proxyMode] = {
            at250ms,
            afterComplete,
            localHttpTail: s2.localHttp.records.slice(-10),
            remoteLog: await harness.call("getRemoteLog")
          };
        } finally {
          await s2.unmount();
        }
      } finally {
        await harness.shutdown();
        rmSync(root, { recursive: true, force: true });
      }
      localStorage.clear();
    }

    allObservations.ST2 = compare;

    for (const proxyMode of ["old-0.3.3", "new-shell"] as const) {
      const vocabId = `w:a-st2-${proxyMode}`;
      const draftId = `w-st2-${proxyMode}`;
      const draftText = `Offline draft under ${proxyMode}`;
      const { at250ms, afterComplete } = compare[proxyMode];

      expect(at250ms.login.userId).toBe(USERS.A.id);
      expect(at250ms.backendConfirm.boundAccountId).toBeNull();
      expect(at250ms.backendConfirm.stashedAccountId).toBe(String(USERS.B.id));
      expect(at250ms.stagingDisk.localVocabIds).toEqual([]);
      expect(at250ms.remoteUpload.remoteAVocabIds).toEqual([]);
      expect(at250ms.remoteUpload.remoteADraftIds).toEqual([]);
      expect(at250ms.receipt.frontendHasReceipt).toBe(false);

      expect(afterComplete.backendConfirm.boundAccountId).toBe(String(USERS.A.id));
      expect(afterComplete.stagingDisk.localVocabIds).toEqual([vocabId]);
      expect(afterComplete.stagingDisk.localVocabCount).toBe(1);
      expect(afterComplete.stagingDisk.localStorageDraftText).toBe(draftText);
      expect(afterComplete.remoteUpload.remoteAVocabIds).toEqual([vocabId]);
      expect(afterComplete.remoteUpload.remoteAVocabCount).toBe(1);
      expect(afterComplete.remoteUpload.remoteADraftIds).toEqual([draftId]);
      expect(afterComplete.remoteUpload.remoteBVocabIds).toEqual([]);
      expect(afterComplete.receipt.frontendHasReceipt).toBe(true);
      expect(afterComplete.receipt.unsyncedTotal).toBe(0);
      expect(afterComplete.uiState.cloudState).toBe("synced");
    }
  }, 20000);

  it("ST-3 [未成功同步负对照 + 断网后恢复] 回 A 推送阶段断网失败：远端为空、无假回执、UI 显离线；恢复联网后一次性补传成功且零重复", async () => {
    const root = makeTmpDir("st30-st3-");
    const userDataDir = join(root, "userData");
    const harness = new TimingHarnessClient();
    await harness.waitReady();
    cleanups.push(async () => { await harness.shutdown(); rmSync(root, { recursive: true, force: true }); });

    const { s2 } = await runB1SetupThroughLogoutB(
      harness, userDataDir, "old-0.3.3", "w:a-fe-neg", "w-neg", "Account A essay when restore merge fails offline"
    );
    cleanups.push(() => s2.unmount());

    // 持续阻断 A 的 merge 上传（once: false），直至显式恢复网络
    await harness.call("addRemoteGate", {
      gateId: "st3-fail-merge",
      routeSuffix: "/v1/learning/sync",
      mode: "merge",
      accountId: String(USERS.A.id),
      phase: "request",
      failCode: "ECONNREFUSED",
      once: false
    });

    const seqBeforeA = s2.localHttp.seq;
    expect((await s2.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);
    await s2.localHttp.waitForDeliveredTrigger("ST-3 A trigger offline merge", seqBeforeA, { reason: "login", accountId: String(USERS.A.id) });
    const negControl = await captureCheckpoint("st3-negative-control-upload-failed", harness, s2, "w-neg");

    // 恢复联网并触发 online 补传
    await harness.call("clearRemoteGates");
    const seqBeforeOnline = s2.localHttp.seq;
    await s2.cloud.triggerSync("online");
    await s2.localHttp.waitForDeliveredTrigger("ST-3 online recovery", seqBeforeOnline, { reason: "online", accountId: String(USERS.A.id) });
    const afterRecovery = await captureCheckpoint("st3-after-online-recovery", harness, s2, "w-neg");

    allObservations.ST3 = {
      negControl,
      afterRecovery,
      localHttpTail: s2.localHttp.records.slice(-8),
      remoteLog: await harness.call("getRemoteLog")
    };

    // 负对照断言：本地已恢复、远端为空、绝不伪造已同步回执或已同步 UI
    expect(negControl.backendConfirm.boundAccountId).toBe(String(USERS.A.id));
    expect(negControl.backendConfirm.localDirty).toBe(true);
    expect(negControl.stagingDisk.localVocabIds).toEqual(["w:a-fe-neg"]);
    expect(negControl.stagingDisk.localDraftIds).toEqual(["w-neg"]);
    expect(negControl.stagingDisk.localStorageDraftText).toBe("Account A essay when restore merge fails offline");
    expect(negControl.remoteUpload.remoteAVocabIds).toEqual([]);
    expect(negControl.remoteUpload.remoteADraftIds).toEqual([]);
    expect(negControl.receipt.backendSyncedDrafts).toEqual([]);
    expect(negControl.receipt.frontendHasReceipt).toBe(false);
    expect(negControl.receipt.frontendDesktopStage).toBe("desktop_queued");
    expect(negControl.receipt.unsyncedTotal).toBe(1);
    expect(negControl.uiState.cloudState).toBe("offline");
    expect(negControl.uiState.cloudPendingChanges).toBe(true);
    expect(negControl.uiState.syncText).toBe("网络恢复后自动同步");

    // 断网恢复后一次性补传成功且零重复
    expect(afterRecovery.backendConfirm.localDirty).toBe(false);
    expect(afterRecovery.stagingDisk.localVocabIds).toEqual(["w:a-fe-neg"]);
    expect(afterRecovery.stagingDisk.localVocabCount).toBe(1);
    expect(afterRecovery.remoteUpload.remoteAVocabIds).toEqual(["w:a-fe-neg"]);
    expect(afterRecovery.remoteUpload.remoteAVocabCount).toBe(1);
    expect(afterRecovery.remoteUpload.remoteADraftIds).toEqual(["w-neg"]);
    expect(afterRecovery.receipt.frontendHasReceipt).toBe(true);
    expect(afterRecovery.receipt.unsyncedTotal).toBe(0);
    expect(afterRecovery.uiState.cloudState).toBe("synced");
    expect(afterRecovery.uiState.cloudPendingChanges).toBe(false);
    expect(afterRecovery.uiState.syncText).toContain("学习进度已自动同步");
  }, 15000);

  it("ST-4 [跨账号迟到旧确认隔离] A 的已同步响应在本地 HTTP 层迟到、晚于切到离线 B 到达：不得覆盖 B 的离线状态或污染 B 数据", async () => {
    const root = makeTmpDir("st30-st4-");
    const userDataDir = join(root, "userData");
    const harness = new TimingHarnessClient();
    await harness.waitReady();
    cleanups.push(async () => { await harness.shutdown(); rmSync(root, { recursive: true, force: true }); });

    const s = await mountRendererSession({ harness, userDataDir, proxyMode: "new-shell" });
    cleanups.push(() => s.unmount());

    const seqBeforeA = s.localHttp.seq;
    expect((await s.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);
    await harness.call("flushAuthPush");
    await s.localHttp.waitForDeliveredTrigger("ST-4 A login", seqBeforeA, { reason: "login", accountId: String(USERS.A.id) });
    await harness.call("seedLocalVocab", { id: "w:a-st4", reps: 2 });
    expect(await s.cloud.syncNow()).toBe(true);

    // 截留 A 一次成功的 syncNow() 响应
    s.localHttp.addResponseHold({ gateId: "st4-late-a", method: "POST", pathSuffix: "/local/sync/now", once: true });
    const latePromise = s.cloud.syncNow();
    await s.localHttp.waitForHoldHit("st4-late-a", 5000);

    // 切号：退出 A -> 等待 logout trigger 完成 -> 断网登录 B（使 B 处于同步失败 offline 状态）
    const seqBeforeLogoutA = s.localHttp.seq;
    await s.auth.logout();
    await harness.call("flushAuthPush");
    await s.localHttp.waitForDeliveredTrigger("ST-4 logout A", seqBeforeLogoutA, { reason: "logout", signedIn: false });

    await harness.call("setRemoteState", { syncOffline: true });
    const seqBeforeLoginB = s.localHttp.seq;
    expect((await s.auth.login(USERS.B.phone, USERS.B.password, true)).ok).toBe(true);
    await harness.call("flushAuthPush");
    await s.localHttp.waitForDeliveredTrigger("ST-4 B offline login", seqBeforeLoginB, { reason: "login", accountId: String(USERS.B.id) });
    const bBeforeLate = await captureCheckpoint("st4-b-before-late-a", harness, s);

    // 放行 A 的迟到 synced 响应
    s.localHttp.releaseHold("st4-late-a");
    await latePromise;
    await sleep(30);
    const bAfterLate = await captureCheckpoint("st4-b-after-late-a", harness, s);

    allObservations.ST4 = { bBeforeLate, bAfterLate };

    expect(bBeforeLate.uiState.cloudState).toBe("offline");
    expect(bAfterLate.uiState.cloudState).toBe("offline");
    expect(bAfterLate.uiState.syncText).toBe("网络恢复后自动同步");
    expect(bAfterLate.stagingDisk.localVocabIds).toEqual([]);
    expect(bAfterLate.remoteUpload.remoteBVocabIds).toEqual([]);
  }, 15000);

  it("ST-5 [实证缺陷 1 · 登录后同步在途 UI 状态失真] logout 后登录 A 且 /local/sync/trigger 正在后台同步时，前端 UI 不应停留在 guest / 登录后自动同步", async () => {
    const root = makeTmpDir("st30-st5-");
    const userDataDir = join(root, "userData");
    const harness = new TimingHarnessClient();
    await harness.waitReady();
    cleanups.push(async () => { await harness.shutdown(); rmSync(root, { recursive: true, force: true }); });

    const { s2 } = await runB1SetupThroughLogoutB(
      harness, userDataDir, "old-0.3.3", "w:a-st5", "w-st5", "Account A essay for UI state check"
    );
    cleanups.push(() => s2.unmount());

    await harness.call("addRemoteGate", {
      gateId: "st5-merge-hold",
      routeSuffix: "/v1/learning/sync",
      mode: "merge",
      accountId: String(USERS.A.id),
      phase: "request",
      hold: true,
      once: true
    });

    expect((await s2.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);
    await harness.waitForGateHit("st5-merge-hold", 5000);
    const duringInFlight = await captureCheckpoint("st5-during-inflight-login-sync", harness, s2, "w-st5");

    await harness.call("releaseRemoteGate", { gateId: "st5-merge-hold", action: "continue" });
    await waitUntil("ST-5 cleanup merge finished", async () => {
      const b = await harness.call<any>("inspectBackend");
      return b.remoteA.vocabIds.includes("w:a-st5");
    });

    allObservations.ST5 = { duringInFlight };

    expect(duringInFlight.login.status).toBe("signedIn");
    expect(duringInFlight.backendConfirm.statusState).toBe("syncing");
    expect(
      duringInFlight.uiState.cloudState,
      `登录后 triggerSync("login") 在途时前端 cloudSync.state 不得仍为 guest（实际=${duringInFlight.uiState.cloudState}, 文案=${duringInFlight.uiState.syncText}）`
    ).toBe("syncing");
    expect(duringInFlight.uiState.syncText).toBe("正在同步学习进度…");
  }, 15000);

  it("ST-6 [实证缺陷 2 · 旧代理慢 startup 阻塞切号且 pullDesktopDraft 漏检 accountId 导致 B 读取 A 本地数据] 对比新代理即刻隔离 vs 旧代理阻塞窗口", async () => {
    const compare: Record<string, any> = {};

    for (const proxyMode of ["new-shell", "old-0.3.3"] as const) {
      const root = makeTmpDir(`st30-st6-${proxyMode}-`);
      const userDataDir = join(root, "userData");
      const harness = new TimingHarnessClient();
      await harness.waitReady();
      try {
        const vocabId = `w:a-st6-${proxyMode}`;
        const draftId = `w-st6-shared`;
        const draftText = `Secret A essay under ${proxyMode}`;

        const s1 = await mountRendererSession({ harness, userDataDir, proxyMode });
        try {
          await harness.call("setRemoteState", { syncOffline: true });
          const seqBeforeA = s1.localHttp.seq;
          expect((await s1.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);
          if (proxyMode === "new-shell") await harness.call("flushAuthPush");
          await s1.localHttp.waitForDeliveredTrigger(`ST-6 ${proxyMode} P1 login`, seqBeforeA, { reason: "login", accountId: String(USERS.A.id) });
          await harness.call("seedLocalVocab", { id: vocabId, reps: 2 });
          expect(s1.drafts.writeWriteDraft(draftId, { text: draftText, started: Date.now(), pausedMs: 0, minutes: 40 }, { immediateSync: true }).ok).toBe(true);
          await waitUntil(`ST-6 ${proxyMode} P1 draft persisted`, async () => {
            const b = await harness.call<any>("inspectBackend");
            return b.draftsFileIds.includes(`writing-draft:${draftId}`);
          });
        } finally {
          await s1.unmount();
        }

        await harness.call("setRemoteState", { syncOffline: false });
        const gateId = `st6-startup-${proxyMode}`;
        await harness.call("addRemoteGate", {
          gateId,
          routeSuffix: "/v1/learning/sync/head",
          accountId: String(USERS.A.id),
          phase: "request",
          hold: true,
          once: true
        });
        const s2 = await mountRendererSession({ harness, userDataDir, proxyMode });
        try {
          await harness.waitForGateHit(gateId, 5000);
          await s2.auth.logout();
          if (proxyMode === "new-shell") {
            await harness.call("flushAuthPush");
            await harness.waitForGateAborted(gateId, 5000);
          }
          expect((await s2.auth.login(USERS.B.phone, USERS.B.password, true)).ok).toBe(true);
          if (proxyMode === "new-shell") await harness.call("flushAuthPush");
          await sleep(120);

          await s2.cloud.pullDesktopDraft("writing-draft", draftId);
          const duringWindow = await captureCheckpoint(`st6-${proxyMode}-b-during-window`, harness, s2, draftId);

          await harness.call("releaseRemoteGate", { gateId, action: "continue" });
          await waitUntil(`ST-6 ${proxyMode} B settled`, async () => {
            const b = await harness.call<any>("inspectBackend");
            return b.persisted?.boundAccountId === String(USERS.B.id);
          });
          await sleep(30);
          const afterSettled = await captureCheckpoint(`st6-${proxyMode}-b-after-settled`, harness, s2, draftId);
          compare[proxyMode] = { duringWindow, afterSettled };
        } finally {
          await s2.unmount();
        }
      } finally {
        await harness.shutdown();
        rmSync(root, { recursive: true, force: true });
      }
      localStorage.clear();
    }

    allObservations.ST6 = compare;

    expect(compare["new-shell"].duringWindow.stagingDisk.localVocabIds).toEqual([]);
    expect(compare["new-shell"].duringWindow.stagingDisk.localStorageDraftText).toBeNull();
    expect(compare["new-shell"].afterSettled.remoteUpload.remoteBVocabIds).toEqual([]);
    expect(compare["new-shell"].afterSettled.remoteUpload.remoteBDraftIds).toEqual([]);

    expect(
      compare["old-0.3.3"].duringWindow.stagingDisk.localVocabIds,
      `旧代理 A startup 在途切到 B 后，本地 SQLite 仍残留 A 词卡`
    ).toEqual([]);
    expect(
      compare["old-0.3.3"].duringWindow.stagingDisk.localStorageDraftText,
      `旧代理窗口期内 B 调用 pullDesktopDraft 竟将 A 的草稿写入了 B 的 localStorage`
    ).toBeNull();
  }, 20000);

  it("ST-7 [实证缺陷 3 · 同账号迟到旧确认掩盖新失败] 较早 triggerSync/syncNow 的已同步响应晚于后续离线失败返回时，不得将 cloudSync.state 从 offline 覆盖为 synced", async () => {
    const root = makeTmpDir("st30-st7-");
    const userDataDir = join(root, "userData");
    const harness = new TimingHarnessClient();
    await harness.waitReady();
    cleanups.push(async () => { await harness.shutdown(); rmSync(root, { recursive: true, force: true }); });

    const s = await mountRendererSession({ harness, userDataDir, proxyMode: "old-0.3.3" });
    cleanups.push(() => s.unmount());

    const seqBeforeLogin = s.localHttp.seq;
    expect((await s.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);
    await s.localHttp.waitForDeliveredTrigger("ST-7 initial login", seqBeforeLogin, { reason: "login", accountId: String(USERS.A.id) });

    // 先同步 v1 词卡（无草稿，排除 syncNow 草稿自动补传掩护）与 v1 草稿（测试两类路径）
    await harness.call("seedLocalVocab", { id: "w:a-st7-v1", reps: 2 });
    expect(await s.cloud.syncNow()).toBe(true);
    const afterV1 = await captureCheckpoint("st7-after-v1-synced", harness, s);

    // 发起请求 #1（triggerSync("online") -> POST /local/sync/trigger 返回 state:"synced", pendingChanges:false），但截留其本地 HTTP 响应
    s.localHttp.addResponseHold({ gateId: "st7-old-trigger-synced", method: "POST", pathSuffix: "/local/sync/trigger", reason: "online", once: true });
    const req1Promise = s.cloud.triggerSync("online");
    await s.localHttp.waitForHoldHit("st7-old-trigger-synced", 5000);

    // 断网并写入新词卡 w:a-st7-v2 + 新草稿 w-st7-v2，发起请求 #2（syncNow 真实离线失败）
    await harness.call("setRemoteState", { syncOffline: true });
    await harness.call("seedLocalVocab", { id: "w:a-st7-v2", reps: 3 });
    expect(s.drafts.writeWriteDraft("w-st7-v2", { text: "Offline essay after req1 started", started: Date.now(), pausedMs: 0, minutes: 40 }, { immediateSync: true }).ok).toBe(true);
    await waitUntil("ST-7 v2 draft persisted locally", async () => {
      const b = await harness.call<any>("inspectBackend");
      return b.draftsFileIds.includes("writing-draft:w-st7-v2");
    });
    const req2Ok = await s.cloud.syncNow();
    expect(req2Ok).toBe(false);
    const afterReq2Failed = await captureCheckpoint("st7-after-req2-failed", harness, s, "w-st7-v2");

    // 释放较早 triggerSync("online") 的迟到旧确认响应
    s.localHttp.releaseHold("st7-old-trigger-synced");
    await req1Promise;
    await sleep(30);
    const afterLateOldConfirm = await captureCheckpoint("st7-after-late-old-confirm", harness, s, "w-st7-v2");

    allObservations.ST7 = { afterV1, afterReq2Failed, afterLateOldConfirm };

    // 前置离线失败已成立
    expect(afterReq2Failed.uiState.cloudState).toBe("offline");
    expect(afterReq2Failed.uiState.cloudPendingChanges).toBe(true);
    expect(afterReq2Failed.receipt.frontendHasReceipt).toBe(false);
    expect(afterReq2Failed.receipt.unsyncedTotal).toBe(1);
    expect(afterReq2Failed.remoteUpload.remoteAVocabIds).toEqual(["w:a-st7-v1"]);

    // 1) 草稿级回执不得被旧确认误标
    expect(afterLateOldConfirm.receipt.frontendHasReceipt).toBe(false);
    expect(afterLateOldConfirm.receipt.unsyncedTotal).toBe(1);
    // 2) 顶层同步状态与文案不得被迟到旧确认从 offline 覆盖为 synced（实证缺陷 3）
    expect(
      afterLateOldConfirm.uiState.cloudState,
      `迟到旧 triggerSync 确认响应将 cloudSync.state 从 offline 覆盖为了 ${afterLateOldConfirm.uiState.cloudState}（文案：${afterLateOldConfirm.uiState.syncText}）`
    ).toBe("offline");
    expect(afterLateOldConfirm.uiState.syncText).toBe("网络恢复后自动同步");
  }, 15000);
});
