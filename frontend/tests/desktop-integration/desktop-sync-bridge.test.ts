// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick } from "vue";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const HARNESS_PATH = resolve(process.cwd(), "tests/desktop-integration/backend-harness.mjs");
const BASE_TMP = process.env.TMPDIR || tmpdir();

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

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function flushTimers(ms = 80) {
  await new Promise((r) => setTimeout(r, ms));
  await nextTick();
}

async function waitUntil(pred: () => boolean | Promise<boolean>, timeoutMs = 4000, stepMs = 40) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await pred()) return;
    await flushTimers(stepMs);
  }
}

function makeReadingExam(id: string, title: string) {
  return {
    unitId: id,
    channel: "reading",
    title,
    parts: [{
      id: `p-${id}-1`,
      label: "Passage 1",
      partNum: "1",
      title,
      partDescription: "Answer question 1.",
      articleJson: JSON.stringify({
        segments: [{ sentences: [{ sentence_index: 0, text: "Synthetic passage sentence one." }] }]
      }),
      groups: [{
        id: `g-${id}-1`,
        type: "single-choice",
        qRange: "1",
        typeDescription: "Choose TRUE, FALSE or NOT GIVEN.",
        questions: [{
          id: `q-${id}-1`,
          qNumber: "1",
          question: "First synthetic statement.",
          options: [
            { optionNum: "A", option: "TRUE" },
            { optionNum: "B", option: "FALSE" },
            { optionNum: "C", option: "NOT GIVEN" }
          ]
        }]
      }]
    }]
  };
}

function pickOption(host: HTMLElement, qNum: string, label: string) {
  const qEl = host.querySelector<HTMLElement>(`#q-${qNum}`);
  if (!qEl) throw new Error(`Question #q-${qNum} not found`);
  const btn = [...qEl.querySelectorAll<HTMLButtonElement>("button.opt")].find((b) => b.textContent?.includes(label));
  if (!btn) throw new Error(`Option ${label} not found in #q-${qNum}`);
  btn.click();
}

function loopbackHttpFetch(urlStr: string, init: RequestInit | undefined, accessHdrs: Record<string, string>): Promise<Response> {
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

class BackendHarnessClient {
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
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.value);
      else p.reject(Object.assign(new Error(msg.error?.message || "harness error"), msg.error));
    });
    this.proc.stderr.on("data", (d) => {
      const s = String(d || "").trim();
      if (s) console.error("[harness stderr]", s);
    });
    this.proc.on("exit", (code) => {
      readyDef.reject(new Error(`harness exited early (${code})`));
      for (const p of this.pending.values()) p.reject(new Error("harness exited"));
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
  remoteDir,
  proxyMode,
  customLocalFetch
}: {
  harness: BackendHarnessClient;
  userDataDir: string;
  remoteDir: string;
  proxyMode: "old-0.3.3" | "new-shell";
  customLocalFetch?: (url: string, init: RequestInit | undefined, realFetch: typeof fetch) => Promise<Response> | null;
}) {
  const { port, headers: accessHdrs } = await harness.call<{ port: number; headers: Record<string, string> }>("start", {
    userDataDir,
    remoteDir,
    proxyMode
  });
  const localOrigin = `http://127.0.0.1:${port}`;
  const origFetch = globalThis.fetch.bind(globalThis);

  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : String(input?.url || input);
    if (customLocalFetch) {
      const intercepted = customLocalFetch(urlStr, init, origFetch);
      if (intercepted) return intercepted;
    }
    if (urlStr.startsWith(localOrigin)) {
      return loopbackHttpFetch(urlStr, init, accessHdrs);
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
      register: (input: any) => harness.call("accountRegister", input),
      logout: () => harness.call("accountLogout"),
      logoutAll: () => harness.call("accountLogoutAll"),
      deleteAccount: (input: any) => harness.call("accountDelete", input),
      changePassword: (input: any) => harness.call("accountChangePassword", input),
      me: () => harness.call("accountMe"),
      bindLegacy: (input: any) => harness.call("accountBindLegacy", input),
      onChange: (cb: (s: any) => void) => harness.onAccountChange(cb)
    }
  };

  vi.resetModules();
  const auth = await import("@/lib/auth");
  const drafts = await import("@/lib/drafts");
  const cloud = await import("@/lib/cloudSync");
  cloud.initCloudSync();
  await auth.initAuth();
  await flushTimers(40);

  return {
    port,
    auth,
    drafts,
    cloud,
    async unmount() {
      harness.changeListeners.clear();
      globalThis.fetch = origFetch;
      await harness.call("stop");
    }
  };
}

interface B1LocalHttpRecord {
  seq: number;
  method: string;
  path: string;
  bodySummary: {
    reason: string | null;
    signedIn: boolean | null;
    accountId: string | null;
    accountSwitchSeq: number | null;
    draftCount: number;
  } | null;
  startedAt: number;
  responseReceivedAt: number;
  deliveredAt: number;
  status: number;
  responseSummary: {
    state: string | null;
    synced: boolean | null;
    pushed: boolean | null;
    pulled: boolean | null;
    pendingChanges: boolean | null;
    accountId: string | null;
    draftsCount: number | null;
    syncedDraftsCount: number | null;
  } | null;
  error: string | null;
}

interface B1LocalHoldRule {
  gateId: string;
  method?: string;
  pathSuffix: string;
  reason?: string;
  accountId?: string;
  phase?: "request" | "response";
  once?: boolean;
  maxHoldMs?: number;
}

async function waitUntilBounded(
  label: string,
  pred: () => boolean | Promise<boolean>,
  timeoutMs = 6000,
  stepMs = 20,
  getDiag?: () => string
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await pred()) return;
    await new Promise((r) => setTimeout(r, stepMs));
    await nextTick();
  }
  const diag = getDiag ? ` | diag=${getDiag()}` : "";
  throw new Error(`waitUntilBounded timeout (${timeoutMs}ms): ${label}${diag}`);
}

class B1LocalHttpObserver {
  seq = 0;
  records: B1LocalHttpRecord[] = [];
  rules: B1LocalHoldRule[] = [];
  held = new Map<string, { release: () => void; timer: ReturnType<typeof setTimeout> }>();
  hitWaiters = new Map<string, ReturnType<typeof deferred<B1LocalHttpRecord>>>();

  addHoldRule(rule: B1LocalHoldRule) {
    this.rules.push(rule);
    if (!this.hitWaiters.has(rule.gateId)) {
      this.hitWaiters.set(rule.gateId, deferred<B1LocalHttpRecord>());
    }
  }

  waitForHoldHit(gateId: string, timeoutMs = 5000): Promise<B1LocalHttpRecord> {
    let d = this.hitWaiters.get(gateId);
    if (!d) {
      d = deferred<B1LocalHttpRecord>();
      this.hitWaiters.set(gateId, d);
    }
    return Promise.race([
      d.promise,
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`B1 hold hit timeout: ${gateId}`)), timeoutMs))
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

  private matchRule(phase: "request" | "response", method: string, path: string, bodySummary: B1LocalHttpRecord["bodySummary"]) {
    for (let i = 0; i < this.rules.length; i++) {
      const r = this.rules[i];
      if ((r.phase || "request") !== phase) continue;
      if (r.method && r.method.toUpperCase() !== method.toUpperCase()) continue;
      if (!path.endsWith(r.pathSuffix)) continue;
      if (r.reason && bodySummary?.reason !== r.reason) continue;
      if (r.accountId && bodySummary?.accountId !== r.accountId) continue;
      if (r.once !== false) this.rules.splice(i, 1);
      return r;
    }
    return null;
  }

  private async runHold(rule: B1LocalHoldRule | null, rec: B1LocalHttpRecord) {
    if (!rule) return;
    const gateDef = deferred<void>();
    let hitDef = this.hitWaiters.get(rule.gateId);
    if (!hitDef) {
      hitDef = deferred<B1LocalHttpRecord>();
      this.hitWaiters.set(rule.gateId, hitDef);
    }
    const timer = setTimeout(() => {
      this.held.delete(rule.gateId);
      gateDef.reject(new Error(`B1 hold expired (${rule.maxHoldMs || 8000}ms): ${rule.gateId}`));
    }, rule.maxHoldMs || 8000);
    this.held.set(rule.gateId, { release: () => gateDef.resolve(), timer });
    hitDef.resolve(rec);
    await gateDef.promise;
  }

  async fetch(urlStr: string, init: RequestInit | undefined, accessHdrs: Record<string, string>): Promise<Response> {
    const u = new URL(urlStr);
    // 参考 30-switch-timing：隔离与云同步无关的 /ai/status，避免未启远端 49996 端口时 503 触发 observeAi 污染 accountApi 为 offline
    if (u.pathname.endsWith("/ai/status")) {
      const payload = JSON.stringify({ code: "200", data: { status: "ready", capabilities: [] }, msg: "OK" });
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "Content-Type": "application/json" }),
        text: async () => payload,
        json: async () => JSON.parse(payload)
      } as unknown as Response;
    }
    const seq = ++this.seq;
    const method = (init?.method || "GET").toUpperCase();
    const bodyStr = init?.body != null ? String(init.body) : undefined;
    let bodySummary: B1LocalHttpRecord["bodySummary"] = null;
    if (bodyStr) {
      try {
        const parsed = JSON.parse(bodyStr);
        bodySummary = {
          reason: parsed?.reason ?? null,
          signedIn: typeof parsed?.signedIn === "boolean" ? parsed.signedIn : null,
          accountId: parsed?.accountId != null ? String(parsed.accountId) : null,
          accountSwitchSeq: typeof parsed?.accountSwitchSeq === "number" ? parsed.accountSwitchSeq : null,
          draftCount: Array.isArray(parsed?.drafts) ? parsed.drafts.length : (parsed?.kind ? 1 : 0)
        };
      } catch { /* ignore */ }
    }
    const rec: B1LocalHttpRecord = {
      seq,
      method,
      path: u.pathname,
      bodySummary,
      startedAt: Date.now(),
      responseReceivedAt: 0,
      deliveredAt: 0,
      status: 0,
      responseSummary: null,
      error: null
    };
    this.records.push(rec);

    try {
      const reqRule = this.matchRule("request", method, u.pathname, bodySummary);
      await this.runHold(reqRule, rec);

      const res = await loopbackHttpFetch(urlStr, init, accessHdrs);
      const rawText = await res.text();
      rec.status = res.status;
      rec.responseReceivedAt = Date.now();
      try {
        const parsed = JSON.parse(rawText);
        const d = parsed?.data;
        rec.responseSummary = d && typeof d === "object" ? {
          state: d.state ?? null,
          synced: typeof d.synced === "boolean" ? d.synced : null,
          pushed: typeof d.pushed === "boolean" ? d.pushed : null,
          pulled: typeof d.pulled === "boolean" ? d.pulled : null,
          pendingChanges: typeof d.pendingChanges === "boolean" ? d.pendingChanges : null,
          accountId: d.accountId != null ? String(d.accountId) : null,
          draftsCount: Array.isArray(d.drafts) ? d.drafts.length : null,
          syncedDraftsCount: Array.isArray(d.syncedDrafts) ? d.syncedDrafts.length : null
        } : null;
      } catch { /* ignore */ }

      const respRule = this.matchRule("response", method, u.pathname, bodySummary);
      await this.runHold(respRule, rec);

      rec.deliveredAt = Date.now();
      return {
        ok: res.ok,
        status: res.status,
        headers: res.headers,
        text: async () => rawText,
        json: async () => JSON.parse(rawText)
      } as unknown as Response;
    } catch (err: any) {
      rec.error = String(err?.message || err);
      rec.deliveredAt = Date.now();
      throw err;
    }
  }
}

async function mountB1ObservedSession({
  harness,
  userDataDir,
  remoteDir,
  proxyMode
}: {
  harness: BackendHarnessClient;
  userDataDir: string;
  remoteDir: string;
  proxyMode: "old-0.3.3" | "new-shell";
}) {
  const { port, headers: accessHdrs } = await harness.call<{ port: number; headers: Record<string, string> }>("start", {
    userDataDir,
    remoteDir,
    proxyMode
  });
  const localOrigin = `http://127.0.0.1:${port}`;
  const origFetch = globalThis.fetch.bind(globalThis);
  const localHttp = new B1LocalHttpObserver();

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
      register: (input: any) => harness.call("accountRegister", input),
      logout: () => harness.call("accountLogout"),
      logoutAll: () => harness.call("accountLogoutAll"),
      deleteAccount: (input: any) => harness.call("accountDelete", input),
      changePassword: (input: any) => harness.call("accountChangePassword", input),
      me: () => harness.call("accountMe"),
      bindLegacy: (input: any) => harness.call("accountBindLegacy", input),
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

type B1ObservedSession = Awaited<ReturnType<typeof mountB1ObservedSession>>;

async function waitForB1DraftPutPersisted({
  label,
  harness,
  localHttp,
  afterLocalSeq,
  draftKey,
  expectedBoundAccountId,
  timeoutMs = 5000
}: {
  label: string;
  harness: BackendHarnessClient;
  localHttp: B1LocalHttpObserver;
  afterLocalSeq: number;
  draftKey: string;
  expectedBoundAccountId: string;
  timeoutMs?: number;
}) {
  let matchedPut: B1LocalHttpRecord | undefined;
  let backendState: any = null;
  await waitUntilBounded(label, async () => {
    matchedPut = localHttp.records.find((r) =>
      r.seq > afterLocalSeq &&
      r.method === "PUT" &&
      r.path.endsWith("/local/sync/drafts") &&
      r.deliveredAt > 0
    );
    if (!matchedPut) return false;
    if (matchedPut.status !== 200 || matchedPut.error) {
      throw new Error(`${label}: PUT /local/sync/drafts failed (status=${matchedPut.status}, error=${matchedPut.error})`);
    }
    backendState = await harness.call<any>("inspectSyncState");
    return Boolean(
      backendState?.draftsFileIds?.includes(draftKey) &&
      backendState?.persisted?.boundAccountId === expectedBoundAccountId
    );
  }, timeoutMs);
  return { matchedPut: matchedPut!, backendState };
}

async function waitForB1TriggerSettled({
  label,
  harness,
  session,
  afterLocalSeq,
  afterRemoteSeq = 0,
  reason,
  accountId,
  signedIn,
  expectSynced,
  expectBoundAccountId,
  expectStashedAccountId,
  expectRemoteMode,
  timeoutMs = 6000
}: {
  label: string;
  harness: BackendHarnessClient;
  session: B1ObservedSession;
  afterLocalSeq: number;
  afterRemoteSeq?: number;
  reason: "startup" | "login" | "logout";
  accountId?: string;
  signedIn?: boolean;
  expectSynced: boolean;
  expectBoundAccountId?: string | null;
  expectStashedAccountId?: string | null;
  expectRemoteMode?: "pull" | "merge";
  timeoutMs?: number;
}) {
  let matchedTrigger: B1LocalHttpRecord | undefined;
  let backendState: any = null;
  let remoteCalls: any[] = [];
  let lastDiag = "init";

  await waitUntilBounded(label, async () => {
    const triggersAfter = session.localHttp.records.filter(
      (r) => r.seq > afterLocalSeq && r.method === "POST" && r.path.endsWith("/local/sync/trigger")
    );
    const matching = triggersAfter.filter((r) => {
      if (r.bodySummary?.reason !== reason) return false;
      if (accountId !== undefined && r.bodySummary?.accountId !== accountId) return false;
      if (signedIn !== undefined && r.bodySummary?.signedIn !== signedIn) return false;
      return true;
    });
    if (!matching.length) {
      lastDiag = `no matching trigger (totalAfter=${triggersAfter.length})`;
      return false;
    }
    // 必须等待已发出的 trigger 请求全部收到响应并交付前端
    if (triggersAfter.some((r) => r.deliveredAt === 0)) {
      lastDiag = `trigger in-flight (${JSON.stringify(triggersAfter.map((r) => ({ seq: r.seq, reason: r.bodySummary?.reason, acct: r.bodySummary?.accountId, deliveredAt: r.deliveredAt })))})`;
      return false;
    }

    const latest = matching[matching.length - 1];
    if (latest.error || latest.status !== 200) {
      throw new Error(`${label}: trigger HTTP failed (status=${latest.status}, error=${latest.error})`);
    }
    if (expectSynced) {
      if (latest.responseSummary?.synced !== true) {
        throw new Error(
          `${label}: trigger completed without remote sync confirmation (synced=${String(latest.responseSummary?.synced)}, state=${String(latest.responseSummary?.state)}, accountId=${String(latest.responseSummary?.accountId)})`
        );
      }
      if (expectBoundAccountId && latest.responseSummary?.accountId !== expectBoundAccountId) {
        throw new Error(
          `${label}: trigger confirmed unexpected accountId=${String(latest.responseSummary?.accountId)} (expected ${expectBoundAccountId})`
        );
      }
      if (session.cloud.cloudSync.state !== "synced" || session.cloud.cloudSync.syncing) {
        lastDiag = `frontend cloudSync not synced (state=${session.cloud.cloudSync.state}, syncing=${session.cloud.cloudSync.syncing}, auth=${session.auth.authState.status}, latestResp=${JSON.stringify(latest.responseSummary)}, recordsAfter=${JSON.stringify(session.localHttp.records.filter((r) => r.seq > afterLocalSeq).map((r) => ({ seq: r.seq, m: r.method, p: r.path, req: r.bodySummary, st: r.status, resp: r.responseSummary, err: r.error })))})`;
        return false;
      }
      backendState = await harness.call<any>("inspectSyncState");
      if (
        backendState?.persisted?.boundAccountId !== expectBoundAccountId ||
        backendState?.persisted?.localDirty !== false ||
        backendState?.syncStatus?.state !== "synced" ||
        backendState?.syncStatus?.syncing !== false
      ) {
        lastDiag = `backend not settled (persisted=${JSON.stringify(backendState?.persisted)}, syncStatus=${JSON.stringify({ state: backendState?.syncStatus?.state, syncing: backendState?.syncStatus?.syncing, accountId: backendState?.syncStatus?.accountId })})`;
        return false;
      }
      remoteCalls = await harness.call<any[]>("getRemoteLog", { sinceSeq: afterRemoteSeq });
      const okRemoteSync = remoteCalls.some((e) =>
        e.ok === true &&
        e.finishedAt > 0 &&
        e.accountId === expectBoundAccountId &&
        e.route.endsWith("/v1/learning/sync") &&
        (!expectRemoteMode || e.mode === expectRemoteMode)
      );
      if (!okRemoteSync) {
        throw new Error(
          `${label}: missing completed remote /v1/learning/sync (${expectRemoteMode || "any"}) for account ${expectBoundAccountId}; remoteCalls=${JSON.stringify(remoteCalls)}`
        );
      }
    } else {
      backendState = await harness.call<any>("inspectSyncState");
      if (backendState?.syncStatus?.syncing) {
        lastDiag = `backend syncing=true`;
        return false;
      }
      if (expectBoundAccountId !== undefined && backendState?.persisted?.boundAccountId !== expectBoundAccountId) {
        lastDiag = `boundAccountId=${backendState?.persisted?.boundAccountId} != ${expectBoundAccountId}`;
        return false;
      }
      if (expectStashedAccountId !== undefined && backendState?.persisted?.stashedAccountId !== expectStashedAccountId) {
        lastDiag = `stashedAccountId=${backendState?.persisted?.stashedAccountId} != ${expectStashedAccountId}`;
        return false;
      }
      if (reason === "logout") {
        if (session.cloud.cloudSync.state !== "guest" || session.cloud.cloudSync.syncing) {
          lastDiag = `logout frontend cloudSync=${session.cloud.cloudSync.state}/${session.cloud.cloudSync.syncing}`;
          return false;
        }
        if (backendState.localVocabIds.length !== 0 || backendState.localDraftIds.length !== 0) {
          lastDiag = `logout local not cleared (${JSON.stringify(backendState.localVocabIds)}, ${JSON.stringify(backendState.localDraftIds)})`;
          return false;
        }
      }
      remoteCalls = await harness.call<any[]>("getRemoteLog", { sinceSeq: afterRemoteSeq });
    }
    matchedTrigger = latest;
    return true;
  }, timeoutMs, 20, () => lastDiag);

  const matchingTriggers = session.localHttp.records.filter((r) =>
    r.seq > afterLocalSeq &&
    r.method === "POST" &&
    r.path.endsWith("/local/sync/trigger") &&
    r.bodySummary?.reason === reason &&
    (accountId === undefined || r.bodySummary?.accountId === accountId) &&
    (signedIn === undefined || r.bodySummary?.signedIn === signedIn)
  );
  return {
    matchedTrigger: matchedTrigger!,
    matchingTriggerCount: matchingTriggers.length,
    remoteCalls,
    backendState
  };
}

async function runB1Process1OfflineAndP2LogoutA({
  harness,
  userDataDir,
  remoteDir,
  proxyMode,
  vocabId,
  draftId,
  draftText
}: {
  harness: BackendHarnessClient;
  userDataDir: string;
  remoteDir: string;
  proxyMode: "old-0.3.3" | "new-shell";
  vocabId: string;
  draftId: string;
  draftText: string;
}) {
  // 进程 1：首登 A，GET /head 成功前即断网作答
  const s1 = await mountB1ObservedSession({ harness, userDataDir, remoteDir, proxyMode });
  try {
    await harness.call("setRemoteState", { syncOffline: true });
    const seqBeforeLoginA = s1.localHttp.seq;
    const remoteBeforeLoginA = (await harness.call<any>("inspectSyncState")).remoteLogSeq;
    expect((await s1.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);
    if (proxyMode === "new-shell") await harness.call("flushAuthPush");
    const p1Login = await waitForB1TriggerSettled({
      label: `P1[${proxyMode}] login A offline`,
      harness,
      session: s1,
      afterLocalSeq: seqBeforeLoginA,
      afterRemoteSeq: remoteBeforeLoginA,
      reason: "login",
      accountId: String(USERS.A.id),
      expectSynced: false,
      expectBoundAccountId: String(USERS.A.id)
    });
    expect(p1Login.matchingTriggerCount, "单次登录不应重复派发 login trigger").toBe(1);

    await harness.call("seedLocalVocab", { id: vocabId, reps: proxyMode === "new-shell" ? 3 : 2 });
    const seqBeforeDraftPut = s1.localHttp.seq;
    const wRes = s1.drafts.writeWriteDraft(
      draftId,
      { text: draftText, started: Date.now(), pausedMs: 0, minutes: 40 },
      { immediateSync: true }
    );
    expect(wRes.ok).toBe(true);
    await waitForB1DraftPutPersisted({
      label: `P1[${proxyMode}] persist draft ${draftId}`,
      harness,
      localHttp: s1.localHttp,
      afterLocalSeq: seqBeforeDraftPut,
      draftKey: `writing-draft:${draftId}`,
      expectedBoundAccountId: String(USERS.A.id)
    });
  } finally {
    await s1.unmount();
  }

  // 进程 2：重启（仍断网，A 从未成功完成 GET /head），等待 startup trigger 落定后在离线态退出 A
  const s2 = await mountB1ObservedSession({ harness, userDataDir, remoteDir, proxyMode });
  await waitForB1TriggerSettled({
    label: `P2[${proxyMode}] startup A offline`,
    harness,
    session: s2,
    afterLocalSeq: 0,
    reason: "startup",
    accountId: String(USERS.A.id),
    expectSynced: false,
    expectBoundAccountId: String(USERS.A.id)
  });

  const seqBeforeLogoutA = s2.localHttp.seq;
  await s2.auth.logout();
  if (proxyMode === "new-shell") await harness.call("flushAuthPush");
  const logoutA = await waitForB1TriggerSettled({
    label: `P2[${proxyMode}] logout A offline`,
    harness,
    session: s2,
    afterLocalSeq: seqBeforeLogoutA,
    reason: "logout",
    signedIn: false,
    expectSynced: false,
    expectBoundAccountId: null,
    expectStashedAccountId: String(USERS.A.id)
  });

  // 切换期间隔离核对：A 已落盘暂存，本地库与本地草稿已清空
  expect(existsSync(join(userDataDir, "cloud-sync-accounts", `account-${USERS.A.id}.json`))).toBe(true);
  expect(logoutA.backendState.stashFiles.some((f: any) =>
    f.accountId === String(USERS.A.id) &&
    f.vocabIds.includes(vocabId) &&
    f.draftIds.includes(`writing-draft:${draftId}`)
  )).toBe(true);
  expect(logoutA.backendState.localVocabIds).toEqual([]);
  expect(logoutA.backendState.localDraftIds).toEqual([]);
  expect(s2.drafts.readWriteDraft(draftId).draft).toBeNull();

  return s2;
}

async function assertB1AccountARecoveredCleanly({
  harness,
  session,
  vocabId,
  draftId,
  draftText,
  backendState
}: {
  harness: BackendHarnessClient;
  session: B1ObservedSession;
  vocabId: string;
  draftId: string;
  draftText: string;
  backendState: any;
}) {
  const remoteAVocab = await harness.call<string[]>("readRemoteVocab", { accountId: USERS.A.id });
  const remoteADrafts = await harness.call<any[]>("readRemoteDrafts", { accountId: USERS.A.id });
  expect(remoteAVocab).toEqual([vocabId]);
  expect(remoteADrafts.map((d) => d.id)).toEqual([draftId]);
  expect(remoteADrafts[0]?.data?.text).toBe(draftText);

  // 本机草稿与词卡完整恢复且无重复记录
  expect(backendState.localVocabIds).toEqual([vocabId]);
  expect(backendState.localVocabCount).toBe(1);
  const localDraft = session.drafts.readWriteDraft(draftId).draft;
  expect(localDraft?.text).toBe(draftText);

  // 真实回执确认且无重复确认条目
  const ownerA = session.drafts.currentDraftOwner();
  expect(ownerA).toBe(`acct:${USERS.A.id}`);
  expect(session.drafts.hasDraftSyncedReceipt("writing-draft", draftId, localDraft!.savedAt, ownerA!, localDraft!)).toBe(true);
  expect(session.drafts.inspectUnsyncedDrafts().totalCount).toBe(0);
  const syncedReceipts = (backendState.syncStatus?.syncedDrafts || []).filter(
    (item: any) => item.kind === "writing-draft" && item.id === draftId
  );
  expect(syncedReceipts.length, "回执列表不应出现重复确认条目").toBe(1);

  // B 全程零泄露
  expect(await harness.call("readRemoteVocab", { accountId: USERS.B.id })).toEqual([]);
  expect(await harness.call("readRemoteDrafts", { accountId: USERS.B.id })).toEqual([]);
}

describe("13-desktop-integration 真实前端到桌面后台跨层契约集成验收", () => {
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

  it("B1a [旧 0.3.3 代理 + 真实前端] 首登 A 未成功 GET /head 即完全断网作答、重启切 B：A 记录与草稿绝不能传给 B，回 A 应可恢复", async () => {
    const root = makeTmpDir("ielts-fe13-b1a-");
    const userDataDir = join(root, "userData");
    const remoteDir = join(root, "remote");
    const harness = new BackendHarnessClient();
    await harness.waitReady();
    cleanups.push(async () => { await harness.shutdown(); rmSync(root, { recursive: true, force: true }); });

    const vocabId = "w:a-fe-old033";
    const draftId = "w-old033";
    const draftText = "Account A offline essay under old 0.3.3 shell";
    const s2 = await runB1Process1OfflineAndP2LogoutA({
      harness, userDataDir, remoteDir, proxyMode: "old-0.3.3", vocabId, draftId, draftText
    });
    try {
      await harness.call("setRemoteState", { syncOffline: false });
      const seqBeforeLoginB = s2.localHttp.seq;
      const remoteBeforeLoginB = (await harness.call<any>("inspectSyncState")).remoteLogSeq;
      expect((await s2.auth.login(USERS.B.phone, USERS.B.password, true)).ok).toBe(true);
      const loginB = await waitForB1TriggerSettled({
        label: "B1a P2 login B real sync complete",
        harness,
        session: s2,
        afterLocalSeq: seqBeforeLoginB,
        afterRemoteSeq: remoteBeforeLoginB,
        reason: "login",
        accountId: String(USERS.B.id),
        expectSynced: true,
        expectBoundAccountId: String(USERS.B.id),
        expectRemoteMode: "pull"
      });
      expect(loginB.matchingTriggerCount, "切 B 不应重复触发 login 同步").toBe(1);
      expect(loginB.backendState.localVocabIds).toEqual([]);
      expect(loginB.backendState.localDraftIds).toEqual([]);
      expect(s2.drafts.readWriteDraft(draftId).draft).toBeNull();

      const remoteBVocab = await harness.call<string[]>("readRemoteVocab", { accountId: USERS.B.id });
      const remoteBDrafts = await harness.call<any[]>("readRemoteDrafts", { accountId: USERS.B.id });
      expect(remoteBVocab, `旧 0.3.3 代理下 A 词卡泄露给 B: ${JSON.stringify(remoteBVocab)}`).toEqual([]);
      expect(remoteBDrafts, `旧 0.3.3 代理下 A 草稿泄露给 B: ${JSON.stringify(remoteBDrafts)}`).toEqual([]);

      const seqBeforeLogoutB = s2.localHttp.seq;
      await s2.auth.logout();
      await waitForB1TriggerSettled({
        label: "B1a P2 logout B",
        harness,
        session: s2,
        afterLocalSeq: seqBeforeLogoutB,
        reason: "logout",
        signedIn: false,
        expectSynced: false,
        expectBoundAccountId: null,
        expectStashedAccountId: String(USERS.B.id)
      });

      const seqBeforeLoginA = s2.localHttp.seq;
      const remoteBeforeLoginA = (await harness.call<any>("inspectSyncState")).remoteLogSeq;
      expect((await s2.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);
      const loginA = await waitForB1TriggerSettled({
        label: "B1a P2 login A recovery sync complete",
        harness,
        session: s2,
        afterLocalSeq: seqBeforeLoginA,
        afterRemoteSeq: remoteBeforeLoginA,
        reason: "login",
        accountId: String(USERS.A.id),
        expectSynced: true,
        expectBoundAccountId: String(USERS.A.id),
        expectRemoteMode: "merge"
      });
      expect(loginA.matchingTriggerCount, "切回 A 不应重复触发 login 同步").toBe(1);
      await assertB1AccountARecoveredCleanly({
        harness, session: s2, vocabId, draftId, draftText, backendState: loginA.backendState
      });
    } finally {
      await s2.unmount();
    }
  });

  it("B1b [新版代理 + 真实前端] 首登 A 未成功 GET /head 即完全断网作答、重启切 B：A 记录与草稿绝不传给 B，回 A 完整恢复", async () => {
    const root = makeTmpDir("ielts-fe13-b1b-");
    const userDataDir = join(root, "userData");
    const remoteDir = join(root, "remote");
    const harness = new BackendHarnessClient();
    await harness.waitReady();
    cleanups.push(async () => { await harness.shutdown(); rmSync(root, { recursive: true, force: true }); });

    const vocabId = "w:a-fe-newshell";
    const draftId = "w-newshell";
    const draftText = "Account A offline essay under new shell";
    const s2 = await runB1Process1OfflineAndP2LogoutA({
      harness, userDataDir, remoteDir, proxyMode: "new-shell", vocabId, draftId, draftText
    });
    try {
      await harness.call("setRemoteState", { syncOffline: false });
      const seqBeforeLoginB = s2.localHttp.seq;
      const remoteBeforeLoginB = (await harness.call<any>("inspectSyncState")).remoteLogSeq;
      expect((await s2.auth.login(USERS.B.phone, USERS.B.password, true)).ok).toBe(true);
      await harness.call("flushAuthPush");
      const loginB = await waitForB1TriggerSettled({
        label: "B1b P2 login B real sync complete",
        harness,
        session: s2,
        afterLocalSeq: seqBeforeLoginB,
        afterRemoteSeq: remoteBeforeLoginB,
        reason: "login",
        accountId: String(USERS.B.id),
        expectSynced: true,
        expectBoundAccountId: String(USERS.B.id),
        expectRemoteMode: "pull"
      });
      expect(loginB.matchingTriggerCount, "切 B 不应重复触发 login 同步").toBe(1);
      expect(loginB.backendState.localVocabIds).toEqual([]);
      expect(loginB.backendState.localDraftIds).toEqual([]);
      expect(s2.drafts.readWriteDraft(draftId).draft).toBeNull();
      expect(await harness.call("readRemoteVocab", { accountId: USERS.B.id })).toEqual([]);
      expect(await harness.call("readRemoteDrafts", { accountId: USERS.B.id })).toEqual([]);

      const seqBeforeLogoutB = s2.localHttp.seq;
      await s2.auth.logout();
      await harness.call("flushAuthPush");
      await waitForB1TriggerSettled({
        label: "B1b P2 logout B",
        harness,
        session: s2,
        afterLocalSeq: seqBeforeLogoutB,
        reason: "logout",
        signedIn: false,
        expectSynced: false,
        expectBoundAccountId: null,
        expectStashedAccountId: String(USERS.B.id)
      });

      const seqBeforeLoginA = s2.localHttp.seq;
      const remoteBeforeLoginA = (await harness.call<any>("inspectSyncState")).remoteLogSeq;
      expect((await s2.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);
      await harness.call("flushAuthPush");
      const loginA = await waitForB1TriggerSettled({
        label: "B1b P2 login A recovery sync complete",
        harness,
        session: s2,
        afterLocalSeq: seqBeforeLoginA,
        afterRemoteSeq: remoteBeforeLoginA,
        reason: "login",
        accountId: String(USERS.A.id),
        expectSynced: true,
        expectBoundAccountId: String(USERS.A.id),
        expectRemoteMode: "merge"
      });
      expect(loginA.matchingTriggerCount, "切回 A 不应重复触发 login 同步").toBe(1);
      await assertB1AccountARecoveredCleanly({
        harness, session: s2, vocabId, draftId, draftText, backendState: loginA.backendState
      });
    } finally {
      await s2.unmount();
    }
  });

  for (const proxyMode of ["old-0.3.3", "new-shell"] as const) {
    it(`B1-ctrl [${proxyMode} 慢回包与未完成正反对照] B 未完成同步绝不能因读空误判通过，超过 250ms 慢回包放行后真实完成并恢复原号且无重复确认`, async () => {
      const root = makeTmpDir(`ielts-fe13-b1ctrl-${proxyMode}-`);
      const userDataDir = join(root, "userData");
      const remoteDir = join(root, "remote");
      const harness = new BackendHarnessClient();
      await harness.waitReady();
      cleanups.push(async () => { await harness.shutdown(); rmSync(root, { recursive: true, force: true }); });

      const vocabId = `w:a-fe-ctrl-${proxyMode}`;
      const draftId = `w-ctrl-${proxyMode}`;
      const draftText = `Account A slow-control essay under ${proxyMode}`;
      const s2 = await runB1Process1OfflineAndP2LogoutA({
        harness, userDataDir, remoteDir, proxyMode, vocabId, draftId, draftText
      });
      try {
        // 反对照 1：保持 syncOffline=true 登录 B，此时远端 B 为空，但真实同步未完成（synced=false），有界等待必须拒绝、绝不误报通过
        const seqBeforeOfflineB = s2.localHttp.seq;
        const remoteBeforeOfflineB = (await harness.call<any>("inspectSyncState")).remoteLogSeq;
        expect((await s2.auth.login(USERS.B.phone, USERS.B.password, true)).ok).toBe(true);
        if (proxyMode === "new-shell") await harness.call("flushAuthPush");
        await waitForB1TriggerSettled({
          label: `B1-ctrl[${proxyMode}] offline B trigger delivered`,
          harness,
          session: s2,
          afterLocalSeq: seqBeforeOfflineB,
          afterRemoteSeq: remoteBeforeOfflineB,
          reason: "login",
          accountId: String(USERS.B.id),
          expectSynced: false
        });
        expect(await harness.call("readRemoteVocab", { accountId: USERS.B.id })).toEqual([]);
        expect(await harness.call("readRemoteDrafts", { accountId: USERS.B.id })).toEqual([]);
        await expect(
          waitForB1TriggerSettled({
            label: `B1-ctrl[${proxyMode}] reject offline incomplete B`,
            harness,
            session: s2,
            afterLocalSeq: seqBeforeOfflineB,
            afterRemoteSeq: remoteBeforeOfflineB,
            reason: "login",
            accountId: String(USERS.B.id),
            expectSynced: true,
            expectBoundAccountId: String(USERS.B.id),
            expectRemoteMode: "pull",
            timeoutMs: 300
          })
        ).rejects.toThrow(/without remote sync confirmation|timeout/i);
        expect(await harness.call("readLocalVocab")).toEqual([]);
        expect(await harness.call("readLocalDrafts")).toEqual([]);
        expect(s2.drafts.readWriteDraft(draftId).draft).toBeNull();

        // 退出离线 B，恢复网络，对 B 登录触发 >250ms 慢回包阻滞
        const seqBeforeLogoutOfflineB = s2.localHttp.seq;
        await s2.auth.logout();
        if (proxyMode === "new-shell") await harness.call("flushAuthPush");
        await waitForB1TriggerSettled({
          label: `B1-ctrl[${proxyMode}] logout offline B`,
          harness,
          session: s2,
          afterLocalSeq: seqBeforeLogoutOfflineB,
          reason: "logout",
          signedIn: false,
          expectSynced: false,
          expectBoundAccountId: null,
          expectStashedAccountId: String(USERS.A.id)
        });

        await harness.call("setRemoteState", { syncOffline: false });
        const gateB = `b1-slow-b-${proxyMode}`;
        s2.localHttp.addHoldRule({
          gateId: gateB,
          method: "POST",
          pathSuffix: "/local/sync/trigger",
          reason: "login",
          accountId: String(USERS.B.id),
          phase: "request",
          once: true
        });
        const seqBeforeSlowB = s2.localHttp.seq;
        const remoteBeforeSlowB = (await harness.call<any>("inspectSyncState")).remoteLogSeq;
        const loginBT0 = Date.now();
        expect((await s2.auth.login(USERS.B.phone, USERS.B.password, true)).ok).toBe(true);
        if (proxyMode === "new-shell") await harness.call("flushAuthPush");
        await s2.localHttp.waitForHoldHit(gateB, 4000);

        // 反对照 2：B 同步请求已发出但未完成，即使远端 B 已为空，有界等待也必须超时报错（同时验证切号在途本地隔离）
        expect(await harness.call("readRemoteVocab", { accountId: USERS.B.id })).toEqual([]);
        expect(await harness.call("readLocalVocab")).toEqual([]);
        expect(await harness.call("readLocalDrafts")).toEqual([]);
        expect(s2.drafts.readWriteDraft(draftId).draft).toBeNull();
        expect(s2.cloud.cloudSync.syncing).toBe(true);
        await expect(
          waitForB1TriggerSettled({
            label: `B1-ctrl[${proxyMode}] reject in-flight slow B`,
            harness,
            session: s2,
            afterLocalSeq: seqBeforeSlowB,
            afterRemoteSeq: remoteBeforeSlowB,
            reason: "login",
            accountId: String(USERS.B.id),
            expectSynced: true,
            expectBoundAccountId: String(USERS.B.id),
            expectRemoteMode: "pull",
            timeoutMs: 120
          })
        ).rejects.toThrow(/waitUntilBounded timeout/);

        // 保持慢回包超过旧 250ms 窗口后放行（正对照 1）
        const remainB = 320 - (Date.now() - loginBT0);
        if (remainB > 0) await new Promise((r) => setTimeout(r, remainB));
        expect(s2.localHttp.releaseHold(gateB)).toBe(true);
        const slowBDone = await waitForB1TriggerSettled({
          label: `B1-ctrl[${proxyMode}] slow B real sync complete`,
          harness,
          session: s2,
          afterLocalSeq: seqBeforeSlowB,
          afterRemoteSeq: remoteBeforeSlowB,
          reason: "login",
          accountId: String(USERS.B.id),
          expectSynced: true,
          expectBoundAccountId: String(USERS.B.id),
          expectRemoteMode: "pull"
        });
        expect(Date.now() - loginBT0).toBeGreaterThanOrEqual(300);
        expect(slowBDone.matchingTriggerCount).toBe(1);
        expect(await harness.call("readRemoteVocab", { accountId: USERS.B.id })).toEqual([]);
        expect(await harness.call("readRemoteDrafts", { accountId: USERS.B.id })).toEqual([]);

        // 退出 B，切回 A 时同样验证 >250ms 慢回包在途未完成禁误报，放行后真实恢复无重复确认（正对照 2）
        const seqBeforeLogoutB = s2.localHttp.seq;
        await s2.auth.logout();
        if (proxyMode === "new-shell") await harness.call("flushAuthPush");
        await waitForB1TriggerSettled({
          label: `B1-ctrl[${proxyMode}] logout B`,
          harness,
          session: s2,
          afterLocalSeq: seqBeforeLogoutB,
          reason: "logout",
          signedIn: false,
          expectSynced: false,
          expectBoundAccountId: null,
          expectStashedAccountId: String(USERS.B.id)
        });

        const gateA = `b1-slow-a-${proxyMode}`;
        s2.localHttp.addHoldRule({
          gateId: gateA,
          method: "POST",
          pathSuffix: "/local/sync/trigger",
          reason: "login",
          accountId: String(USERS.A.id),
          phase: "request",
          once: true
        });
        const seqBeforeSlowA = s2.localHttp.seq;
        const remoteBeforeSlowA = (await harness.call<any>("inspectSyncState")).remoteLogSeq;
        const loginAT0 = Date.now();
        expect((await s2.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);
        if (proxyMode === "new-shell") await harness.call("flushAuthPush");
        await s2.localHttp.waitForHoldHit(gateA, 4000);

        const remainA = 320 - (Date.now() - loginAT0);
        if (remainA > 0) await new Promise((r) => setTimeout(r, remainA));
        // 超过 250ms 仍在途：远端 A 此时为空，有界等待必须拒绝、绝不误报
        expect(await harness.call("readRemoteVocab", { accountId: USERS.A.id })).toEqual([]);
        expect(await harness.call("readRemoteDrafts", { accountId: USERS.A.id })).toEqual([]);
        await expect(
          waitForB1TriggerSettled({
            label: `B1-ctrl[${proxyMode}] reject in-flight slow A`,
            harness,
            session: s2,
            afterLocalSeq: seqBeforeSlowA,
            afterRemoteSeq: remoteBeforeSlowA,
            reason: "login",
            accountId: String(USERS.A.id),
            expectSynced: true,
            expectBoundAccountId: String(USERS.A.id),
            expectRemoteMode: "merge",
            timeoutMs: 120
          })
        ).rejects.toThrow(/waitUntilBounded timeout/);

        expect(s2.localHttp.releaseHold(gateA)).toBe(true);
        const slowADone = await waitForB1TriggerSettled({
          label: `B1-ctrl[${proxyMode}] slow A real recovery complete`,
          harness,
          session: s2,
          afterLocalSeq: seqBeforeSlowA,
          afterRemoteSeq: remoteBeforeSlowA,
          reason: "login",
          accountId: String(USERS.A.id),
          expectSynced: true,
          expectBoundAccountId: String(USERS.A.id),
          expectRemoteMode: "merge"
        });
        expect(Date.now() - loginAT0).toBeGreaterThanOrEqual(300);
        expect(slowADone.matchingTriggerCount).toBe(1);
        await assertB1AccountARecoveredCleanly({
          harness, session: s2, vocabId, draftId, draftText, backendState: slowADone.backendState
        });
      } finally {
        await s2.unmount();
      }
    });
  }

  it("B2 [清理失败 purge_failed 跨层契约] A→B 切号时 localStorage.removeItem 失败，applyRemoteDrafts 不得混写 B 草稿进 A 归属库导致切回 A 反向泄露", async () => {
    const root = makeTmpDir("ielts-fe13-b2-");
    const userDataDir = join(root, "userData");
    const remoteDir = join(root, "remote");
    const harness = new BackendHarnessClient();
    await harness.waitReady();
    cleanups.push(async () => { await harness.shutdown(); rmSync(root, { recursive: true, force: true }); });

    const s = await mountRendererSession({ harness, userDataDir, remoteDir, proxyMode: "new-shell" });
    await harness.call("seedRemoteDraft", {
      accountId: USERS.B.id,
      draft: {
        kind: "writing-draft",
        id: "w-b-cloud",
        updatedAt: new Date().toISOString(),
        data: { text: "B secret cloud essay", started: Date.now(), pausedMs: 0, minutes: 40, savedAt: Date.now() }
      }
    });

    const origRemove = Storage.prototype.removeItem;
    let failOnAKey = false;
    Storage.prototype.removeItem = function (k: string) {
      if (failOnAKey && k === "trainer.write.v1:w-a-stuck") {
        throw new DOMException("Simulated EIO on removeItem", "InvalidStateError");
      }
      return origRemove.call(this, k);
    };
    cleanups.push(() => { Storage.prototype.removeItem = origRemove; });

    try {
      expect((await s.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);
      await harness.call("flushAuthPush");
      await flushTimers(150);
      expect(s.drafts.writeWriteDraft("w-a-stuck", { text: "A stuck draft", started: Date.now(), pausedMs: 0, minutes: 40 }, { immediateSync: true }).ok).toBe(true);
      await flushTimers(120);
      expect(localStorage.getItem(s.drafts.DRAFT_OWNER_KEY)).toBe(`acct:${USERS.A.id}`);

      failOnAKey = true;
      await s.auth.logout();
      await harness.call("flushAuthPush");
      await flushTimers(150);
      expect(localStorage.getItem(s.drafts.DRAFT_OWNER_KEY)).toBe(`acct:${USERS.A.id}`);

      expect((await s.auth.login(USERS.B.phone, USERS.B.password, true)).ok).toBe(true);
      await harness.call("flushAuthPush");
      await flushTimers(250);

      expect(
        localStorage.getItem("trainer.write.v1:w-b-cloud"),
        "purge_failed 下 applyRemoteDrafts 把 B 草稿混写进了仍归属 A 的 localStorage"
      ).toBeNull();

      failOnAKey = false;
      await s.auth.logout();
      await harness.call("flushAuthPush");
      await flushTimers(150);
      expect((await s.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);
      await harness.call("flushAuthPush");
      await flushTimers(250);
      await s.cloud.syncNow();
      await flushTimers(150);

      const remoteADraftIds = (await harness.call<any[]>("readRemoteDrafts", { accountId: USERS.A.id })).map((d) => d.id);
      expect(remoteADraftIds, `B 的云端草稿反向泄露进了 A 云端: ${JSON.stringify(remoteADraftIds)}`).not.toContain("w-b-cloud");
    } finally {
      await s.unmount();
    }
  });

  it("B3 [离线切号写入 + 重试同步回执] A 登出后 B 离线写入草稿，联网调用 trySyncUnsyncedDrafts 不得丢失草稿或虚假返回 syncedAll=true", async () => {
    const root = makeTmpDir("ielts-fe13-b3-");
    const userDataDir = join(root, "userData");
    const remoteDir = join(root, "remote");
    const harness = new BackendHarnessClient();
    await harness.waitReady();
    cleanups.push(async () => { await harness.shutdown(); rmSync(root, { recursive: true, force: true }); });

    const s = await mountRendererSession({ harness, userDataDir, remoteDir, proxyMode: "new-shell" });
    try {
      expect((await s.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);
      await harness.call("flushAuthPush");
      await flushTimers(150);

      await s.auth.logout();
      await harness.call("flushAuthPush");
      await flushTimers(150);

      await harness.call("setRemoteState", { syncOffline: true });
      expect((await s.auth.login(USERS.B.phone, USERS.B.password, true)).ok).toBe(true);
      await harness.call("flushAuthPush");
      await flushTimers(150);

      const writeB = s.drafts.writeWriteDraft(
        "w-b-offline",
        { text: "Account B important offline essay", started: Date.now(), pausedMs: 0, minutes: 40 },
        { immediateSync: true }
      );
      expect(writeB.ok).toBe(true);
      await flushTimers(150);
      expect(s.drafts.inspectUnsyncedDrafts().totalCount).toBe(1);

      await harness.call("setRemoteState", { syncOffline: false });
      const syncAttempt = await s.drafts.trySyncUnsyncedDrafts();
      await flushTimers(200);

      const remoteBDrafts = await harness.call<any[]>("readRemoteDrafts", { accountId: USERS.B.id });
      const localStillHasB = s.drafts.readWriteDraft("w-b-offline").draft;
      if (syncAttempt.syncedAll) {
        expect(
          remoteBDrafts.some((d) => d.id === "w-b-offline" && d.data?.text === "Account B important offline essay"),
          `trySyncUnsyncedDrafts 谎报 syncedAll=true，但 B 云端并无该草稿且本地状态=${JSON.stringify(localStillHasB)}`
        ).toBe(true);
      } else {
        expect(localStillHasB?.text, "同步未成功时 B 本地草稿不应被清空").toBe("Account B important offline essay");
      }
    } finally {
      await s.unmount();
    }
  });

  it("B4a [同步回执假阴性] 写入草稿后立即 syncNow() 真实上传云端，inspectUnsyncedDrafts 不应仍误报未同步", async () => {
    const root = makeTmpDir("ielts-fe13-b4a-");
    const userDataDir = join(root, "userData");
    const remoteDir = join(root, "remote");
    const harness = new BackendHarnessClient();
    await harness.waitReady();
    cleanups.push(async () => { await harness.shutdown(); rmSync(root, { recursive: true, force: true }); });

    const s = await mountRendererSession({ harness, userDataDir, remoteDir, proxyMode: "new-shell" });
    try {
      expect((await s.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);
      await harness.call("flushAuthPush");
      await flushTimers(150);

      const t0 = Date.now();
      await harness.call("setClock", { ms: t0 });
      expect(s.drafts.writeWriteDraft("w-fast-sync", { text: "Fast synced essay", started: t0, pausedMs: 0, minutes: 40, savedAt: t0 }, { immediateSync: true }).ok).toBe(true);
      await flushTimers(100);
      await harness.call("setClock", { ms: t0 + 200 });
      expect(await s.cloud.syncNow()).toBe(true);
      expect((await harness.call<any[]>("readRemoteDrafts", { accountId: USERS.A.id })).some((d) => d.id === "w-fast-sync")).toBe(true);
      const unsyncedAfterFastSync = s.drafts.inspectUnsyncedDrafts();
      expect(unsyncedAfterFastSync.totalCount, "syncNow 已真实上传至云端，但因缺少同步回执且 lastSyncAt < savedAt+3000 被误报未同步").toBe(0);
    } finally {
      await s.unmount();
    }
  });

  it("B4b [同步回执假阳性红线] 未落盘后台/云端的草稿绝不能因 3s 后一次无变更同步更新 lastSyncAt 而被误判为已同步", async () => {
    const root = makeTmpDir("ielts-fe13-b4b-");
    const userDataDir = join(root, "userData");
    const remoteDir = join(root, "remote");
    const harness = new BackendHarnessClient();
    await harness.waitReady();
    cleanups.push(async () => { await harness.shutdown(); rmSync(root, { recursive: true, force: true }); });

    const s = await mountRendererSession({
      harness,
      userDataDir,
      remoteDir,
      proxyMode: "new-shell",
      customLocalFetch: (url, init) => {
        if (init?.method === "PUT" && url.includes("/local/sync/drafts")) {
          return Promise.resolve(Response.json({ code: "409", msg: "simulated put failure" }, { status: 200 }));
        }
        return null;
      }
    });
    try {
      expect((await s.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);
      await harness.call("flushAuthPush");
      await flushTimers(150);

      const t1 = Date.now();
      await harness.call("setClock", { ms: t1 });
      expect(s.drafts.writeDraft({
        v: 1, unitId: "r-never-pushed", channel: "reading", title: "Reading Unpushed",
        answers: { "1": "B" }, bookmarks: {}, annotations: [], partIdx: 0, currentQ: "1", timer: null, savedAt: t1
      }).ok).toBe(true);
      s.cloud.cancelPendingDesktopDrafts();
      await harness.call("setClock", { ms: t1 + 4000 });
      await s.cloud.triggerSync("online");
      await flushTimers(120);

      expect((await harness.call<any[]>("readLocalDrafts", { kind: "exam-draft", id: "r-never-pushed" })).length).toBe(0);
      expect((await harness.call<any[]>("readRemoteDrafts", { accountId: USERS.A.id })).some((d) => d.id === "r-never-pushed")).toBe(false);
      const reportUnpushed = s.drafts.inspectUnsyncedDrafts();
      expect(
        reportUnpushed.items.some((it: any) => it.unitId === "r-never-pushed"),
        "r-never-pushed 从未上传至后台或云端，却被 lastSyncAt >= savedAt+3000 启发式假阳性误判为已同步！"
      ).toBe(true);
    } finally {
      await s.unmount();
    }
  });

  it("B5 [相同题号两人草稿] A 与 B 在相同题号 r-same / w-same 各自作答同步，互切后各自精确恢复", async () => {
    const root = makeTmpDir("ielts-fe13-b5-");
    const userDataDir = join(root, "userData");
    const remoteDir = join(root, "remote");
    const harness = new BackendHarnessClient();
    await harness.waitReady();
    cleanups.push(async () => { await harness.shutdown(); rmSync(root, { recursive: true, force: true }); });

    const s = await mountRendererSession({ harness, userDataDir, remoteDir, proxyMode: "new-shell" });
    try {
      expect((await s.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);
      await harness.call("flushAuthPush");
      await flushTimers(150);
      s.drafts.writeWriteDraft("w-same", { text: "A essay for w-same", started: Date.now(), pausedMs: 0, minutes: 40 }, { immediateSync: true });
      s.drafts.writeDraft({
        v: 1, unitId: "r-same", channel: "reading", answers: { "1": "A_ANS" }, bookmarks: {}, annotations: [], partIdx: 0, currentQ: "1", timer: null, savedAt: Date.now()
      });
      await flushTimers(100);
      expect(await s.cloud.syncNow()).toBe(true);
      await flushTimers(120);

      await s.auth.logout();
      await harness.call("flushAuthPush");
      await waitUntil(() => s.cloud.cloudSync.state === "guest");
      expect((await s.auth.login(USERS.B.phone, USERS.B.password, true)).ok).toBe(true);
      await harness.call("flushAuthPush");
      await waitUntil(() => s.cloud.cloudSync.state === "synced" && !s.cloud.cloudSync.syncing && s.cloud.cloudSync.accountSwitchSeq >= 1);
      expect(s.drafts.readWriteDraft("w-same").draft).toBeNull();
      expect(s.drafts.readDraft("r-same")).toBeNull();

      s.drafts.writeWriteDraft("w-same", { text: "B essay for w-same", started: Date.now(), pausedMs: 0, minutes: 40 }, { immediateSync: true });
      s.drafts.writeDraft({
        v: 1, unitId: "r-same", channel: "reading", answers: { "1": "B_ANS" }, bookmarks: {}, annotations: [], partIdx: 0, currentQ: "1", timer: null, savedAt: Date.now()
      });
      await flushTimers(100);
      expect(await s.cloud.syncNow()).toBe(true);
      await flushTimers(120);

      await s.auth.logout();
      await harness.call("flushAuthPush");
      await waitUntil(() => s.cloud.cloudSync.state === "guest");
      expect((await s.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);
      await harness.call("flushAuthPush");
      await waitUntil(() => s.cloud.cloudSync.state === "synced" && !s.cloud.cloudSync.syncing && s.drafts.readWriteDraft("w-same").draft !== null);
      expect(s.drafts.readWriteDraft("w-same").draft?.text).toBe("A essay for w-same");
      expect(s.drafts.readDraft("r-same")?.answers["1"]).toBe("A_ANS");

      await s.auth.logout();
      await harness.call("flushAuthPush");
      await waitUntil(() => s.cloud.cloudSync.state === "guest");
      expect((await s.auth.login(USERS.B.phone, USERS.B.password, true)).ok).toBe(true);
      await harness.call("flushAuthPush");
      await waitUntil(() => s.cloud.cloudSync.state === "synced" && !s.cloud.cloudSync.syncing && s.drafts.readWriteDraft("w-same").draft !== null);
      expect(s.drafts.readWriteDraft("w-same").draft?.text).toBe("B essay for w-same");
      expect(s.drafts.readDraft("r-same")?.answers["1"]).toBe("B_ANS");
    } finally {
      await s.unmount();
    }
  });

  it("B6 [退出前最后输入 <400ms] 真实 ExamView.vue 与 WriteExam.vue 在关闭窗口前最后输入的本地存储与桌面后台即时落盘对比", async () => {
    const root = makeTmpDir("ielts-fe13-b6-");
    const userDataDir = join(root, "userData");
    const remoteDir = join(root, "remote");
    const harness = new BackendHarnessClient();
    await harness.waitReady();
    cleanups.push(async () => { await harness.shutdown(); rmSync(root, { recursive: true, force: true }); });

    const examFixture = makeReadingExam("r-last-input", "Reading Last Input");
    const writeFixture = {
      unit: { id: "w-last-input", title: "Writing Last Input", titleZh: "写作最后输入" },
      parts: [{ id: "wp1", partNum: "Task 2", title: "Task 2", prompt: "Discuss both views.", passage: "" }]
    };

    const s = await mountRendererSession({
      harness,
      userDataDir,
      remoteDir,
      proxyMode: "new-shell",
      customLocalFetch: (url) => {
        if (url.includes("/practice/v1/units/r-last-input/exam")) {
          return Promise.resolve(Response.json({ code: "200", data: examFixture, msg: "OK" }));
        }
        if (url.includes("/practice/v1/units/writing/w-last-input")) {
          return Promise.resolve(Response.json({ code: "200", data: writeFixture, msg: "OK" }));
        }
        return null;
      }
    });

    try {
      expect((await s.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);
      await harness.call("flushAuthPush");
      await flushTimers(150);

      // 1) 真实挂载 WriteExam.vue，输入后 50ms (< 500ms) 触发 beforeunload
      const WriteExam = (await import("@/views/WriteExam.vue")).default;
      const routerW = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: "/write/:unitId", component: WriteExam },
          { path: "/writing", component: defineComponent({ render: () => h("div") }) }
        ]
      });
      await routerW.push("/write/w-last-input");
      await routerW.isReady();
      const hostW = document.createElement("div");
      document.body.appendChild(hostW);
      const appW = createApp(defineComponent({ render: () => h(RouterView) }));
      appW.use(routerW);
      appW.mount(hostW);
      await flushTimers(150);

      const startBtnW = Array.from(document.querySelectorAll("button.primary")).find((b) => /开始写作/.test(b.textContent || "")) as HTMLButtonElement | undefined;
      if (startBtnW) { startBtnW.click(); await flushTimers(40); }
      const textarea = hostW.querySelector("textarea.essay") as HTMLTextAreaElement;
      expect(textarea).toBeTruthy();
      textarea.dispatchEvent(new Event("focus"));
      textarea.value = "Final sentence typed right before quit";
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      await flushTimers(50);
      window.dispatchEvent(new Event("beforeunload"));
      await waitUntil(() => existsSync(join(userDataDir, "cloud-sync-drafts.json")), 1500);

      expect(s.drafts.readWriteDraft("w-last-input").draft?.text).toBe("Final sentence typed right before quit");
      const backendWriteDisk = JSON.parse(readFileSync(join(userDataDir, "cloud-sync-drafts.json"), "utf8"));
      expect(
        backendWriteDisk.drafts?.some((d: any) => d.kind === "writing-draft" && d.id === "w-last-input" && d.data?.text === "Final sentence typed right before quit"),
        "WriteExam beforeunload 应立即推送到桌面后台 cloud-sync-drafts.json"
      ).toBe(true);
      appW.unmount();
      hostW.remove();

      // 2) 真实挂载 ExamView.vue，输入最后答案后 50ms (< 400ms) 触发 beforeunload + 卸载
      const ExamView = (await import("@/views/ExamView.vue")).default;
      const routerR = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: "/exam/:unitId", component: ExamView },
          { path: "/library", component: defineComponent({ render: () => h("div") }) }
        ]
      });
      await routerR.push("/exam/r-last-input");
      await routerR.isReady();
      const hostR = document.createElement("div");
      document.body.appendChild(hostR);
      const appR = createApp(defineComponent({ render: () => h(RouterView) }));
      appR.use(routerR);
      appR.mount(hostR);
      await flushTimers(180);

      pickOption(hostR, "1", "TRUE");
      await flushTimers(50);
      window.dispatchEvent(new Event("beforeunload"));
      await flushTimers(600); // 600ms 足够本地回环 PUT + fsync 落盘，但远短于 pushDesktopDraft 默认 2500ms 防抖

      expect(s.drafts.readDraft("r-last-input")?.answers["1"]).toBe("A");
      const backendReadDisk = JSON.parse(readFileSync(join(userDataDir, "cloud-sync-drafts.json"), "utf8"));
      appR.unmount();
      hostR.remove();
      expect(
        backendReadDisk.drafts?.some((d: any) => d.kind === "exam-draft" && d.id === "r-last-input" && d.data?.answers?.["1"] === "A"),
        "ExamView beforeunload/pagehide 未立即冲刷 pushDesktopDraft（仍受 2500ms 延迟制约），窗口 2.5s 内关闭时桌面后台未落盘最后输入！"
      ).toBe(true);
    } finally {
      await s.unmount();
    }
  });

  it("B7 [账号切换瞬间延迟提交] WriteExam.vue A 的在途 submit() 晚于 A→B 切号返回，不得清空 B 同题号草稿、写入 B 历史或劫持 B 跳转", async () => {
    const root = makeTmpDir("ielts-fe13-b7-");
    const userDataDir = join(root, "userData");
    const remoteDir = join(root, "remote");
    const harness = new BackendHarnessClient();
    await harness.waitReady();
    cleanups.push(async () => { await harness.shutdown(); rmSync(root, { recursive: true, force: true }); });

    const writeFixture = {
      unit: { id: "w-race", title: "Writing Race", titleZh: "写作切号竞态" },
      parts: [{ id: "wp1", partNum: "Task 2", title: "Task 2", prompt: "Prompt", passage: "" }]
    };
    const submitGate = deferred<Response>();
    let submitStarted = false;
    const historyPuts: any[] = [];

    const s = await mountRendererSession({
      harness,
      userDataDir,
      remoteDir,
      proxyMode: "new-shell",
      customLocalFetch: (url, init) => {
        if (url.includes("/practice/v1/units/writing/w-race")) {
          return Promise.resolve(Response.json({ code: "200", data: writeFixture, msg: "OK" }));
        }
        if (url.includes("/practice/v1/units/writing/attempts/submit") && init?.method === "POST") {
          submitStarted = true;
          return submitGate.promise;
        }
        if (url.includes("/local/kv/writing-history") && init?.method === "PUT") {
          historyPuts.push(JSON.parse(String(init.body || "{}")));
        }
        return null;
      }
    });

    await harness.call("seedRemoteDraft", {
      accountId: USERS.B.id,
      draft: {
        kind: "writing-draft",
        id: "w-race",
        updatedAt: new Date().toISOString(),
        data: { text: "B precious draft on w-race", started: Date.now(), pausedMs: 0, minutes: 40, savedAt: Date.now() }
      }
    });

    try {
      expect((await s.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);
      await harness.call("flushAuthPush");
      await flushTimers(150);

      const WriteExam = (await import("@/views/WriteExam.vue")).default;
      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: "/write/:unitId", component: WriteExam },
          { path: "/write/review/:attemptId", component: defineComponent({ render: () => h("div", "review") }) },
          { path: "/writing", component: defineComponent({ render: () => h("div", "writing") }) }
        ]
      });
      await router.push("/write/w-race");
      await router.isReady();
      const host = document.createElement("div");
      document.body.appendChild(host);
      const app = createApp(defineComponent({ render: () => h(RouterView) }));
      app.use(router);
      app.mount(host);
      await flushTimers(150);

      const startBtn = Array.from(document.querySelectorAll("button.primary")).find((b) => /开始写作/.test(b.textContent || "")) as HTMLButtonElement | undefined;
      if (startBtn) { startBtn.click(); await flushTimers(40); }
      const textarea = host.querySelector("textarea.essay") as HTMLTextAreaElement;
      textarea.dispatchEvent(new Event("focus"));
      textarea.value = "Account A essay submitted right before switching to B";
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      await flushTimers(50);

      const submitBtn = host.querySelector("button.finish") as HTMLButtonElement;
      expect(submitBtn).toBeTruthy();
      expect(submitBtn.disabled).toBe(false);
      submitBtn.click();
      await flushTimers(50);
      const confirmBtn = Array.from(document.querySelectorAll("button.primary")).find((b) => (b.textContent || "").trim() === "提交") as HTMLButtonElement;
      expect(confirmBtn).toBeTruthy();
      confirmBtn.click();
      await waitUntil(() => submitStarted, 2000);
      expect(submitStarted, "WriteExam submit 请求必须实际发出").toBe(true);

      // 切换账号到 B 并确认 B 草稿已就位
      await s.auth.logout();
      await harness.call("flushAuthPush");
      await waitUntil(() => s.cloud.cloudSync.state === "guest");
      expect((await s.auth.login(USERS.B.phone, USERS.B.password, true)).ok).toBe(true);
      await harness.call("flushAuthPush");
      await waitUntil(() => s.cloud.cloudSync.state === "synced" && !s.cloud.cloudSync.syncing && s.drafts.readWriteDraft("w-race").draft !== null);
      expect(s.drafts.readWriteDraft("w-race").draft?.text).toBe("B precious draft on w-race");
      historyPuts.length = 0;

      // 放行 A 的迟到 submit 响应，等待其后续清理/历史写入/路由跳转落地
      submitGate.resolve(Response.json({ code: "200", data: { attemptId: "att-stale-A" }, msg: "OK" }));
      await waitUntil(() => router.currentRoute.value.path !== "/write/w-race" || historyPuts.length > 0, 1500);
      await flushTimers(120);

      const bDraftAfterStaleSubmit = s.drafts.readWriteDraft("w-race").draft;
      const routeAfterStaleSubmit = router.currentRoute.value.path;
      app.unmount();
      host.remove();

      expect(bDraftAfterStaleSubmit?.text, "A 迟到的 submit 响应误删了 B 的同题号草稿 w-race！").toBe("B precious draft on w-race");
      expect(routeAfterStaleSubmit, "A 迟到的 submit 响应劫持了 B 的页面跳转到 A 的复盘页！").toBe("/write/w-race");
      expect(historyPuts.length, "A 迟到的 submit 响应把 A 的提交记录写入了 B 的写作历史！").toBe(0);
    } finally {
      await s.unmount();
    }
  });

  it("B8 [登录被动过期 expired 真实前后端对应] 过期保留 A 草稿与本地库并展示正确提示，换 B 隔离、回 A 恢复", async () => {
    const root = makeTmpDir("ielts-fe13-b8-");
    const userDataDir = join(root, "userData");
    const remoteDir = join(root, "remote");
    const harness = new BackendHarnessClient();
    await harness.waitReady();
    cleanups.push(async () => { await harness.shutdown(); rmSync(root, { recursive: true, force: true }); });

    const examFixture = makeReadingExam("r-exp", "Reading Expiry");

    const s = await mountRendererSession({
      harness,
      userDataDir,
      remoteDir,
      proxyMode: "new-shell",
      customLocalFetch: (url) => {
        if (url.includes("/practice/v1/units/r-exp/exam")) {
          return Promise.resolve(Response.json({ code: "200", data: examFixture, msg: "OK" }));
        }
        return null;
      }
    });

    try {
      expect((await s.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);
      await harness.call("flushAuthPush");
      await flushTimers(150);

      const ExamView = (await import("@/views/ExamView.vue")).default;
      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: "/exam/:unitId", component: ExamView },
          { path: "/library", component: defineComponent({ render: () => h("div") }) }
        ]
      });
      await router.push("/exam/r-exp");
      await router.isReady();
      const host = document.createElement("div");
      document.body.appendChild(host);
      const app = createApp(defineComponent({ render: () => h(RouterView) }));
      app.use(router);
      app.mount(host);
      await flushTimers(180);

      pickOption(host, "1", "TRUE");
      await flushTimers(500);
      expect(s.drafts.readDraft("r-exp")?.answers["1"]).toBe("A");
      await harness.call("seedLocalVocab", { id: "w:a-exp-vocab", reps: 2 });

      // 真实主进程触发被动过期
      await harness.call("accountExpire", { code: "TOKEN_INVALID" });
      await harness.call("flushAuthPush");
      await flushTimers(180);

      expect(s.auth.authState.status).toBe("expired");
      expect(host.textContent).toContain("登录已失效");
      expect(s.drafts.readDraft("r-exp")?.answers["1"]).toBe("A");
      expect(await harness.call("readLocalVocab")).toEqual(["w:a-exp-vocab"]);

      // 过期后改登 B：清空本地并隔离暂存 A，B 云端零 A 数据
      expect((await s.auth.login(USERS.B.phone, USERS.B.password, true)).ok).toBe(true);
      await harness.call("flushAuthPush");
      await flushTimers(250);
      expect(s.drafts.readDraft("r-exp")).toBeNull();
      expect(await harness.call("readRemoteVocab", { accountId: USERS.B.id })).toEqual([]);
      expect(await harness.call("readRemoteDrafts", { accountId: USERS.B.id })).toEqual([]);

      // 切回 A：A 过期前未同步数据恢复并同步至 A 云端
      await s.auth.logout();
      await harness.call("flushAuthPush");
      await flushTimers(120);
      expect((await s.auth.login(USERS.A.phone, USERS.A.password, true)).ok).toBe(true);
      await harness.call("flushAuthPush");
      await flushTimers(250);
      expect(await harness.call("readRemoteVocab", { accountId: USERS.A.id })).toEqual(["w:a-exp-vocab"]);

      app.unmount();
      host.remove();
    } finally {
      await s.unmount();
    }
  });
});
