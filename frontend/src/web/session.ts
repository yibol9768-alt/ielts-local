// 网页版：同源 API 地址、会话 Cookie 刷新、请求 ID（docs/WEB-API.md「会话、响应与重试」）。
// 访问令牌放在 HttpOnly Cookie，脚本拿不到；过期（或 Cookie 到期被浏览器删掉）时调 /v1/auth/refresh 轮换。
import { invalidateSeeds, seeded } from "./prefetch";
export const IS_WEB = import.meta.env.VITE_WEB === "1";
/** 例：https://ielts.deepresearcharena.com/web/api */
export const WEB_API = typeof location !== "undefined" ? location.origin + String(import.meta.env.BASE_URL || "/").replace(/\/$/, "") + "/api" : "";

/** 写入请求的幂等键：UUID；请求前生成，超时重试时复用同一个 */
export function requestId(): string {
  try { if (crypto?.randomUUID) return crypto.randomUUID(); } catch { /* 旧 Safari */ }
  const b = new Uint8Array(16); crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("").replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}

export function deviceId(): string {
  const k = "trainer.web.deviceId";
  try {
    let v = localStorage.getItem(k);
    if (!v || !/^[A-Za-z0-9._:-]{8,128}$/.test(v)) { v = "web-" + requestId(); localStorage.setItem(k, v); }
    return v;
  } catch { return "web-" + requestId(); }
}
export function deviceName(): string {
  const ua = navigator.userAgent || "";
  const dev = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : "浏览器";
  const br = /CriOS|Chrome/.test(ua) ? "Chrome" : /Firefox|FxiOS/.test(ua) ? "Firefox" : /Safari/.test(ua) ? "Safari" : "网页";
  return `${dev} ${br}`;
}

export const EXPECTED_ACCOUNT_HEADER = "X-Expected-Account-Id";
export const ACCOUNT_MISMATCH_EVENT = "trainer-web-account-mismatch";
export const AUTH_EXPIRED_EVENT = "trainer-web-auth";

let expectedAccountProvider: (() => string | null) | null = null;
/** 由 drafts.ts 注册当前标签页内存绑定的账号 ID（严禁直接读可被其他标签页改写的 localStorage） */
export function setExpectedAccountProvider(fn: (() => string | null) | null) {
  expectedAccountProvider = fn;
}
export function getExpectedAccountId(): string | null {
  try {
    const v = expectedAccountProvider?.();
    return v && String(v).trim() ? String(v).trim() : null;
  } catch {
    return null;
  }
}

function shouldAttachExpectedAccount(path: string): boolean {
  if (!path) return false;
  if (path === "/healthz" || path === "/v1/catalog") return false;
  if (path.startsWith("/v1/media/") || path.startsWith("/v1/content/")) return false;
  if (path.startsWith("/v1/auth/")) {
    return path === "/v1/auth/password" || path === "/v1/auth/delete" || path === "/v1/auth/logout-all";
  }
  return true;
}

function mergeHeaders(base: HeadersInit | undefined, extra: Record<string, string>): HeadersInit | undefined {
  const keys = Object.keys(extra);
  if (!keys.length) return base;
  if (base instanceof Headers) {
    const out = new Headers(base);
    for (const k of keys) if (!out.has(k)) out.set(k, extra[k]);
    return out;
  }
  if (Array.isArray(base)) {
    const lower = new Set(base.map(([k]) => k.toLowerCase()));
    const out: [string, string][] = [...base];
    for (const k of keys) if (!lower.has(k.toLowerCase())) out.push([k, extra[k]]);
    return out;
  }
  const out: Record<string, string> = { ...(base || {}) };
  const lower = new Set(Object.keys(out).map((k) => k.toLowerCase()));
  for (const k of keys) if (!lower.has(k.toLowerCase())) out[k] = extra[k];
  return out;
}

function dispatchBrowserEvent(name: string) {
  try {
    if (typeof window !== "undefined" && typeof CustomEvent !== "undefined") {
      window.dispatchEvent(new CustomEvent(name));
    }
  } catch { /* 非浏览器环境忽略 */ }
}

const AUTH_RETRY = new Set(["TOKEN_EXPIRED", "TOKEN_INVALID", "LOGIN_REQUIRED", "AI_LOGIN_REQUIRED"]);
let refreshing: Promise<boolean> | null = null;
/** 刷新会话：同一页面串行；多个标签页用 Web Locks 串行（Safari 15.4+），避免同一刷新令牌被并发轮换两次 */
export function refreshSession(): Promise<boolean> {
  if (refreshing) return refreshing;
  const run = async () => {
    try {
      const r = await fetch(WEB_API + "/v1/auth/refresh", { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json" }, body: "{}" });
      return r.ok;
    } catch { return false; }
  };
  const locks = (navigator as any).locks;
  refreshing = (locks?.request ? locks.request("ielts-web-refresh", run) : run()).finally(() => { refreshing = null; }) as Promise<boolean>;
  return refreshing;
}

export class WebHttpError extends Error {
  constructor(message: string, public status: number, public code: string, public body: any, public retryAfter?: number) { super(message); }
}

/** 同源请求：401（令牌过期/Cookie 已过期）时刷新一次再重试；网络错误抛 code=NETWORK */
export async function webFetch(
  path: string,
  init: RequestInit = {},
  opts: { timeout?: number; retryAuth?: boolean; guard?: () => boolean; expectedAccountId?: string | null } = {}
): Promise<Response> {
  const ensureAllowed = () => {
    if (opts.guard && !opts.guard()) throw new WebHttpError("已停止", 0, "ABORTED", null);
  };
  ensureAllowed();
  // 首屏：合包（prefetch.ts）里已经有这个 GET 的结果就直接用；有写入则让合包作废
  if ((init.method || "GET").toUpperCase() === "GET") { const s = await seeded(path); if (s) return s; }
  else invalidateSeeds(path);
  const expectedAccount = opts.expectedAccountId !== undefined
    ? (opts.expectedAccountId && String(opts.expectedAccountId).trim() ? String(opts.expectedAccountId).trim() : null)
    : (shouldAttachExpectedAccount(path) ? getExpectedAccountId() : null);
  const reqInit: RequestInit = expectedAccount
    ? { ...init, headers: mergeHeaders(init.headers, { [EXPECTED_ACCOUNT_HEADER]: expectedAccount }) }
    : init;
  const go = async () => {
    ensureAllowed();
    const ctl = new AbortController();
    const outer = reqInit.signal;
    if (outer) { if (outer.aborted) ctl.abort(); else outer.addEventListener("abort", () => ctl.abort(), { once: true }); }
    const t = setTimeout(() => ctl.abort(), opts.timeout ?? 30000);
    try { return await fetch(WEB_API + path, { cache: "no-store", credentials: "same-origin", ...reqInit, signal: ctl.signal }); }
    catch { throw new WebHttpError(outer?.aborted ? "已停止" : ctl.signal.aborted ? "服务器响应超时" : "连不上服务器", 0, outer?.aborted ? "ABORTED" : "NETWORK", null); }
    finally { clearTimeout(t); }
  };
  let res = await go();
  // AI（评分、转写、识图）偶发“服务暂时不可用”：用同一个 X-AI-Request-Id 自动再试一次。
  // bankserver 按请求 ID 预扣/去重：失败的那次不扣，成功只扣一次（reports/web-followup.md 第 2 项）
  if (await retryableAi(path, reqInit, res)) { await new Promise((r) => setTimeout(r, 1200)); ensureAllowed(); res = await go(); }
  if (res.status === 401 && opts.retryAuth !== false) {
    const j = await res.clone().json().catch(() => null);
    if (AUTH_RETRY.has(String(j?.error || j?.code || "")) && await refreshSession()) {
      ensureAllowed();
      res = await go();
    }
  }
  if (res.status === 409 || res.status === 403) {
    const j = await res.clone().json().catch(() => null);
    if (String(j?.error || j?.code || "") === "ACCOUNT_MISMATCH") {
      dispatchBrowserEvent(ACCOUNT_MISMATCH_EVENT);
    }
  } else if (res.status === 401 && !path.startsWith("/v1/auth/")) {
    dispatchBrowserEvent(AUTH_EXPIRED_EVENT);
  }
  return res;
}

const AI_RETRY = new Set(["AI_UNAVAILABLE", "AI_UPSTREAM_ERROR", "AI_INVALID_GRADE", "NETWORK"]);
async function retryableAi(path: string, init: RequestInit, res: Response): Promise<boolean> {
  if (!path.startsWith("/ai/") || (init.method || "GET").toUpperCase() !== "POST" || ![502, 503, 504].includes(res.status)) return false;
  const h = init.headers as Record<string, string> | undefined;
  if (!h?.["X-AI-Request-Id"] || (typeof ReadableStream !== "undefined" && init.body instanceof ReadableStream)) return false;
  const j = await res.clone().json().catch(() => null);
  return !j || AI_RETRY.has(String(j.code || j.error || ""));
}

/** 读 JSON；HTTP 出错时抛 WebHttpError（code 取 error / code 字段） */
export async function webJson<T = any>(
  path: string,
  init: RequestInit = {},
  opts: { timeout?: number; guard?: () => boolean; expectedAccountId?: string | null } = {}
): Promise<T> {
  const res = await webFetch(path, init, opts);
  const j = await res.json().catch(() => null);
  if (!res.ok) {
    const ra = Number(res.headers.get("retry-after")) || undefined;
    throw new WebHttpError(j?.message || j?.msg || `服务器返回 ${res.status}`, res.status, String(j?.error || j?.code || res.status), j, ra);
  }
  return j as T;
}

/** 带幂等键的 JSON 写入：网络错误或 5xx 时用同一个键重试（最多 3 次） */
export async function webWrite<T = any>(
  method: string,
  path: string,
  body: unknown,
  key = requestId(),
  opts: { signal?: AbortSignal; guard?: () => boolean; expectedAccountId?: string | null } = {}
): Promise<{ status: number; body: T }> {
  let last: any;
  for (let i = 0; i < 3; i++) {
    if (opts.signal?.aborted || (opts.guard && !opts.guard())) {
      throw new WebHttpError("已停止", 0, "ABORTED", null);
    }
    try {
      const fetchOpts: { guard?: () => boolean; expectedAccountId?: string | null } = {};
      if (opts.guard) fetchOpts.guard = opts.guard;
      if (opts.expectedAccountId !== undefined) fetchOpts.expectedAccountId = opts.expectedAccountId;
      const res = await webFetch(
        path,
        { method, headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(body ?? {}), ...(opts.signal ? { signal: opts.signal } : {}) },
        fetchOpts
      );
      if (opts.signal?.aborted || (opts.guard && !opts.guard())) {
        throw new WebHttpError("已停止", 0, "ABORTED", null);
      }
      if (res.status >= 500 && res.status !== 501 && i < 2) { last = res; await new Promise((r) => setTimeout(r, 400 * (i + 1))); continue; }
      return { status: res.status, body: await res.json().catch(() => null) };
    } catch (e: any) {
      last = e;
      if (e?.code === "ABORTED" || e?.code !== "NETWORK" || i === 2) throw e;
      await new Promise((r) => setTimeout(r, 600 * (i + 1)));
    }
  }
  throw last;
}
