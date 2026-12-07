// 本地后端（127.0.0.1:28080）HTTP 客户端。信封 {code:"200", data, msg}。
export const API_BASE = window.trainer?.apiBase ?? "http://127.0.0.1:28080/api";
export const MEDIA_ORIGIN = new URL(API_BASE).origin;

export class ApiError extends Error {
  constructor(message: string, public code?: string, public data?: unknown) { super(message); }
}

type Query = Record<string, string | number | boolean | undefined | null>;
async function request<T>(method: string, path: string, opts: { query?: Query; body?: unknown; timeout?: number } = {}): Promise<T> {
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
  return u;
}
