// localapp: 本地后端（127.0.0.1）的访问控制。
// 1) Host 只能是 127.0.0.1/localhost:<实际端口>，挡 DNS rebinding；
// 2) 带 Origin 的请求只放行本应用页面的来源（file:// 页面发 "null"、开发服务器来源），不再回显任意 Origin；
// 3) 每次启动随机生成令牌，主进程在 webRequest 里给“本应用页面”发出的请求（fetch、<audio>、<img> 都算）加请求头，
//    令牌本身不进渲染层 JS；没有令牌的请求一律 403（CORS 预检除外，预检不带数据）。
import crypto from "node:crypto";

export const LOCAL_TOKEN_HEADER = "X-IELTS-Local-Token";
const token = crypto.randomBytes(32).toString("base64url");
const tokenDigest = crypto.createHash("sha256").update(token).digest();
const allowedOrigins = new Set(["null"]);
let allowedPages = [];
let boundPort = null;
let registeredFilter = null;

/** 主进程自己（以及主进程里跑的集成测试）访问本地后端时用的请求头。不要把它交给渲染层。 */
export function localAccessHeaders() { return { [LOCAL_TOKEN_HEADER]: token }; }
export function setLocalPort(port) { boundPort = Number(port) || null; }

function pageKey(url) {
  const u = new URL(url);
  if (u.protocol === "file:") return { kind: "file", href: `file://${u.host}${u.pathname}` };
  return { kind: "origin", origin: u.origin };
}
function isAllowedPage(url) {
  if (!url) return false;
  let k;
  try { k = pageKey(url); } catch { return false; }
  return allowedPages.some((p) => p.kind === k.kind && (p.kind === "file" ? p.href === k.href : p.origin === k.origin));
}

/**
 * 只给本应用页面（rendererUrls：ui/index.html 的 file:// 地址、开发服务器地址）发往本地后端的请求加令牌。
 * Electron 每个 session 的 onBeforeSendHeaders 只能有一个监听，AI 路由也共用这里的令牌。
 */
export function registerRendererAccess(session, localOrigin, rendererUrls) {
  for (const url of rendererUrls.filter(Boolean)) {
    try {
      const k = pageKey(url);
      if (!allowedPages.some((p) => JSON.stringify(p) === JSON.stringify(k))) allowedPages.push(k);
      if (k.kind === "origin") allowedOrigins.add(k.origin);
    } catch {}
  }
  const filter = `${localOrigin}/*`;
  if (registeredFilter === filter) return;
  registeredFilter = filter;
  session.webRequest.onBeforeSendHeaders({ urls: [filter] }, (details, callback) => {
    const requestHeaders = { ...details.requestHeaders };
    for (const name of Object.keys(requestHeaders)) if (name.toLowerCase() === LOCAL_TOKEN_HEADER.toLowerCase()) delete requestHeaders[name];
    if (isAllowedPage(details.webContents?.getURL())) requestHeaders[LOCAL_TOKEN_HEADER] = token;
    callback({ requestHeaders });
  });
}

function hostAllowed(host) {
  if (typeof host !== "string" || !boundPort) return false;
  return host === `127.0.0.1:${boundPort}` || host === `localhost:${boundPort}`;
}
export function tokenValid(value) {
  if (typeof value !== "string" || value.length > 200) return false;
  const got = crypto.createHash("sha256").update(value).digest();
  return crypto.timingSafeEqual(got, tokenDigest);
}

/**
 * 判断一个到本地后端的请求能不能处理。
 * 返回 { ok, preflight, corsOrigin }：corsOrigin 是可以写进 Access-Control-Allow-Origin 的值（只会是允许的来源）。
 */
export function checkLocalRequest(req) {
  const origin = req.headers.origin;
  const originOk = origin === undefined || allowedOrigins.has(origin);
  const corsOrigin = origin !== undefined && originOk ? origin : null;
  if (!hostAllowed(req.headers.host) || !originOk) return { ok: false, corsOrigin: null };
  // 预检：浏览器不会带自定义头，也不会带令牌；只回 CORS 头，不碰数据。
  if (req.method === "OPTIONS" && origin !== undefined && req.headers["access-control-request-method"]) return { ok: true, preflight: true, corsOrigin };
  return { ok: tokenValid(req.headers[LOCAL_TOKEN_HEADER.toLowerCase()]), preflight: false, corsOrigin };
}

function requestedHeaders(req) {
  const asked = req?.headers?.["access-control-request-headers"];
  return typeof asked === "string" && asked.length <= 1000 && /^[A-Za-z0-9 ,_-]*$/.test(asked) && asked.trim()
    ? asked : "Content-Type, Accept, Range, Cache-Control, Pragma, token, X-XXGG-Client-Id";
}
export function corsHeadersFor(corsOrigin, req) {
  if (!corsOrigin) return { Vary: "Origin" };
  return {
    "Access-Control-Allow-Origin": corsOrigin,
    "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,PATCH,OPTIONS",
    "Access-Control-Allow-Headers": requestedHeaders(req),
    "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, Content-Type, Retry-After",
    "Access-Control-Max-Age": "600",
    Vary: "Origin"
  };
}
