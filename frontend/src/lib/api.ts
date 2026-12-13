// 本地后端 HTTP 客户端。端口由主进程决定（首选 28080，被占用时换成空闲端口），经 preload 的 window.trainer.apiBase 给出。信封 {code:"200", data, msg}。
import { IS_WEB, WEB_API, requestId, webFetch } from "../web/session";
export const API_BASE = window.trainer?.apiBase ?? (IS_WEB ? WEB_API : "http://127.0.0.1:28080/api");
export const MEDIA_ORIGIN = new URL(API_BASE).origin;

export class ApiError extends Error {
  constructor(message: string, public code?: string, public data?: unknown) { super(message); }
}

type Query = Record<string, string | number | boolean | undefined | null>;
async function request<T>(method: string, path: string, opts: { query?: Query; body?: unknown; timeout?: number } = {}): Promise<T> {
  if (IS_WEB) return webRequest<T>(method, path, opts);
  const url = new URL(API_BASE + path);
  for (const [k, v] of Object.entries(opts.query || {})) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), opts.timeout ?? 30000);
  let res: Response;
  try {
    res = await fetch(url, {
      method, signal: ctl.signal, cache: "no-store",
      headers: opts.body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
  } catch (e) {
    throw new ApiError(ctl.signal.aborted ? "本地服务响应超时" : "本地服务没有响应");
  } finally { clearTimeout(t); }
  const j = await res.json().catch(() => null);
  if (!j) throw new ApiError(`本地服务返回了无法识别的内容（${res.status}）`);
  if (String(j.code) !== "200") throw new ApiError(j.msg || "请求失败", String(j.code), j.data);
  return j.data as T;
}
// 网页版：同源 Cookie 会话；写入带 Idempotency-Key（断网/超时/5xx 用同一个键重试，服务端按键去重，不会重复交卷）
async function webRequest<T>(method: string, path: string, opts: { query?: Query; body?: unknown; timeout?: number }): Promise<T> {
  const url = new URL(API_BASE + path);
  for (const [k, v] of Object.entries(opts.query || {})) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  const rel = url.pathname.slice(new URL(API_BASE).pathname.length) + url.search;
  const write = method !== "GET" && method !== "HEAD";
  const key = write ? requestId() : "";
  let res: Response | null = null;
  for (let i = 0; i < (write ? 3 : 2); i++) {
    try {
      res = await webFetch(rel, {
        method,
        headers: { ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}), ...(write ? { "Idempotency-Key": key } : {}) },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
      }, { timeout: opts.timeout ?? 30000 });
      if (res.status >= 500 && res.status !== 501 && i < (write ? 2 : 1)) { await new Promise((r) => setTimeout(r, 500 * (i + 1))); continue; }
      break;
    } catch (e: any) {
      if (i === (write ? 2 : 1)) throw new ApiError(e?.code === "NETWORK" ? "连不上服务器，请检查网络后重试" : e?.message || "服务器响应超时", "NETWORK");
      await new Promise((r) => setTimeout(r, 600 * (i + 1)));
    }
  }
  const j = await res!.json().catch(() => null);
  if (res!.status === 401) window.dispatchEvent(new CustomEvent("trainer-web-auth"));
  if (!j) throw new ApiError(`服务器返回了无法识别的内容（${res!.status}）`);
  if (String(j.code) !== "200") throw new ApiError(j.msg || j.message || "请求失败", String(j.code || j.error || res!.status), j.data);
  return j.data as T;
}

export const api = {
  get: <T>(p: string, query?: Query) => request<T>("GET", p, { query }),
  post: <T>(p: string, body?: unknown, timeout?: number) => request<T>("POST", p, { body: body ?? {}, timeout }),
  put: <T>(p: string, body?: unknown) => request<T>("PUT", p, { body: body ?? {} }),
  del: <T>(p: string) => request<T>("DELETE", p)
};

/** 把 media: 引用或后端改写后的地址统一成可加载的 URL */
export function mediaUrl(u?: string | null): string | null {
  if (!u) return null;
  if (u.startsWith("media:")) return `${MEDIA_ORIGIN}/media/${u.slice(6)}`;
  // 旧记录里存的是当时端口的绝对地址（如 127.0.0.1:28080）：本地服务换过端口后改指当前服务
  const m = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(\/media\/.*)$/.exec(u);
  if (m) return `${MEDIA_ORIGIN}${m[1]}`;
  return u;
}
