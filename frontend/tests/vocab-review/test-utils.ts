import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { nextTick } from "vue";

export const HARNESS_PATH = resolve(process.cwd(), "tests/vocab-review/vocab-harness.mjs");
export const EVIDENCE_DIR = process.env.VOCAB_EVIDENCE_DIR || "";

export interface HarnessClient {
  call<T = any>(method: string, params?: Record<string, unknown>): Promise<T>;
  close(): Promise<void>;
}

export async function spawnHarness(): Promise<HarnessClient> {
  const child: ChildProcessWithoutNullStreams = spawn(process.execPath, [HARNESS_PATH], {
    env: { ...process.env },
    stdio: ["pipe", "pipe", "pipe"]
  });
  let seq = 0;
  const pending = new Map<number, { res: (v: any) => void; rej: (e: Error) => void }>();
  const stderrChunks: string[] = [];
  child.stderr.on("data", (d) => stderrChunks.push(String(d)));

  let readyResolve!: () => void;
  let readyReject!: (e: Error) => void;
  const ready = new Promise<void>((res, rej) => { readyResolve = res; readyReject = rej; });

  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let msg: any;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.event === "ready") { readyResolve(); return; }
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.ok) p.res(msg.value);
    else p.rej(new Error(msg.error?.message || "harness error"));
  });

  child.once("exit", (code) => {
    const err = new Error(`vocab-harness exited (${code}): ${stderrChunks.join("")}`);
    readyReject(err);
    for (const [, p] of pending) p.rej(err);
    pending.clear();
  });

  await ready;

  const call = <T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> =>
    new Promise<T>((res, rej) => {
      const id = ++seq;
      pending.set(id, { res, rej });
      child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });

  const close = async () => {
    try { await call("shutdown"); } catch {}
    await new Promise<void>((r) => {
      if (child.exitCode != null) return r();
      child.once("exit", () => r());
      setTimeout(() => { try { child.kill("SIGTERM"); } catch {} r(); }, 1500);
    });
    rl.close();
  };

  return { call, close };
}

export function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

export async function waitUntil(pred: () => boolean | Promise<boolean>, timeoutMs = 4000, stepMs = 20) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await pred()) return true;
    await new Promise((r) => setTimeout(r, stepMs));
    await nextTick();
  }
  return false;
}

export function normalizeHeaders(init?: RequestInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!init?.headers) return out;
  if (init.headers instanceof Headers) {
    init.headers.forEach((v, k) => { out[k] = v; });
  } else if (Array.isArray(init.headers)) {
    for (const [k, v] of init.headers) out[k] = v;
  } else {
    Object.assign(out, init.headers);
  }
  return out;
}

/** 真实 Node HTTP 回环客户端（支持桌面 local-token 头、webapi Cookie 罐与 Origin 头） */
export function nodeHttpFetch(
  urlStr: string,
  init: RequestInit | undefined,
  extraHeaders: Record<string, string> = {},
  cookieJar?: Map<string, string>
): Promise<Response> {
  return new Promise((resolveRes, rejectRes) => {
    const u = new URL(urlStr);
    const headers: Record<string, string> = { ...extraHeaders, ...normalizeHeaders(init) };
    if (cookieJar && cookieJar.size) {
      const pairs: string[] = [];
      for (const [k, v] of cookieJar) if (v) pairs.push(`${k}=${v}`);
      if (pairs.length) headers.Cookie = pairs.join("; ");
    }
    const bodyBuf = init?.body != null ? Buffer.from(typeof init.body === "string" ? init.body : String(init.body)) : null;
    if (bodyBuf && !headers["Content-Length"] && !headers["content-length"]) {
      headers["Content-Length"] = String(bodyBuf.length);
    }

    const req = http.request(
      {
        hostname: u.hostname,
        port: Number(u.port),
        path: u.pathname + u.search,
        method: (init?.method || "GET").toUpperCase(),
        headers
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on("end", () => {
          const setCookies = res.headers["set-cookie"];
          if (cookieJar && Array.isArray(setCookies)) {
            for (const raw of setCookies) {
              const first = raw.split(";")[0] || "";
              const eq = first.indexOf("=");
              if (eq <= 0) continue;
              const name = first.slice(0, eq).trim();
              const val = first.slice(eq + 1).trim();
              if (/Max-Age=0/i.test(raw) || !val) cookieJar.delete(name);
              else cookieJar.set(name, val);
            }
          }
          const respHeaders = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (v == null || k.toLowerCase() === "set-cookie") continue;
            respHeaders.set(k, Array.isArray(v) ? v.join(", ") : v);
          }
          const status = res.statusCode || 200;
          const body = Buffer.concat(chunks);
          resolveRes(new Response(status === 204 ? null : body, { status, headers: respHeaders }));
        });
      }
    );

    req.on("error", (err) => rejectRes(err));
    if (init?.signal) {
      if (init.signal.aborted) { req.destroy(new Error("Aborted")); return; }
      init.signal.addEventListener("abort", () => req.destroy(new Error("Aborted")), { once: true });
    }
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

export function writeEvidence(name: string, data: unknown) {
  if (!EVIDENCE_DIR) return;
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  writeFileSync(join(EVIDENCE_DIR, `${name}.json`), JSON.stringify(data, null, 2) + "\n");
}

export function makeDueCard(id: string, book: string, overrides: Record<string, unknown> = {}) {
  const past = new Date(Date.now() - 2 * 86400_000).toISOString();
  const due = new Date(Date.now() - 3600_000).toISOString();
  return {
    id,
    book,
    s: 3.173,
    d: 5.0,
    reps: 1,
    lapses: 0,
    state: 2 as const,
    due,
    last: past,
    wrong: 0,
    addedAt: past,
    learnedAt: past,
    ...overrides
  };
}
