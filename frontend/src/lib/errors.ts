// 全站统一中文友好错误翻译器（C15）
// 拦截裸英文技术栈与 HTTP/fetch/JSON 异常（Failed to fetch / NetworkError / AbortError / Unexpected token / HTTP 4xx·5xx），
// 向用户输出自然、克制的中文提示，绝不透出 undefined、英文报错栈或底层实现细节。

export type ErrorKind =
  | "abort"
  | "timeout"
  | "network"
  | "parse"
  | "auth"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "rate_limit"
  | "quota"
  | "server"
  | "other";

export interface FriendlyErrorResult {
  kind: ErrorKind;
  status: number | null;
  text: string;
}

const DEFAULT_FALLBACK = "操作没有成功，请稍后重试";

const CJK_RE = /[\u4e00-\u9fa5]/;
const TECH_NOISE_RE =
  /(?:^|\b)(?:TypeError|SyntaxError|ReferenceError|RangeError|URIError|EvalError|DOMException|AbortError|TimeoutError|NetworkError|Failed to fetch|Load failed|fetch failed|Unexpected token|Unexpected end of JSON|Unexpected character|JSON\.parse|ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|ERR_[A-Z0-9_]+|HTTP\s*[45]\d{2}|status\s*(?:code\s*)?[45]\d{2}|\[object\s+[^\]]+\]|undefined|NaN)(?:\b|$)|^\s*at\s+\S+\s+\(/im;

const GENERIC_ZH_RE = /^(?:请求失败|操作失败|未知错误|系统错误|错误|失败|服务器错误|服务器返回\s*\d+|本地服务返回了无法识别的内容（\d+）)$/;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/** 提取 HTTP 状态码（优先读取 status / code / response.status，其次匹配消息中的 HTTP 4xx/5xx） */
export function extractErrorStatus(err: unknown): number | null {
  if (err == null) return null;
  if (isObject(err)) {
    const candidates = [
      err.status,
      err.statusCode,
      isObject(err.response) ? err.response.status : undefined,
      err.code
    ];
    for (const c of candidates) {
      if (typeof c === "number" && Number.isInteger(c) && c >= 400 && c <= 599) return c;
      if (typeof c === "string" && /^[45]\d{2}$/.test(c.trim())) return Number(c.trim());
    }
  }
  const msg = rawErrorMessage(err);
  if (msg) {
    const m =
      /\b(?:HTTP|status(?:\s+code)?)\s*[:：]?\s*([45]\d{2})\b/i.exec(msg) ||
      /(?:服务器返回|状态码|无法识别的内容[（(])\s*([45]\d{2})(?:[）)]|\b)/.exec(msg);
    if (m) return Number(m[1]);
  }
  return null;
}

function rawErrorName(err: unknown): string {
  if (!isObject(err)) return "";
  return typeof err.name === "string" ? err.name.trim() : "";
}

function rawErrorCode(err: unknown): string {
  if (!isObject(err)) return "";
  const c = err.code ?? err.error;
  if (typeof c === "string") return c.trim().toUpperCase();
  if (typeof c === "number") return String(c);
  return "";
}

function rawRetryAfter(err: unknown): number | null {
  if (!isObject(err)) return null;
  const v = err.retryAfter ?? (isObject(err.data) ? err.data.retryAfter : undefined);
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.ceil(n) : null;
}

function rawErrorMessage(err: unknown): string {
  if (err == null) return "";
  if (typeof err === "string") return err.trim();
  if (isObject(err)) {
    for (const key of ["message", "msg", "detail", "reason"] as const) {
      const v = err[key];
      if (typeof v === "string" && v.trim()) return v.trim();
    }
  }
  return "";
}

function isCleanUserChinese(msg: string): boolean {
  if (!msg || !CJK_RE.test(msg)) return false;
  if (GENERIC_ZH_RE.test(msg)) return false;
  if (TECH_NOISE_RE.test(msg)) return false;
  if (/\n\s*at\s+/.test(msg)) return false;
  return true;
}

function sanitizeCleanChinese(msg: string): string {
  const firstLines = msg
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^at\s+/.test(line));
  return firstLines.join("\n").trim();
}

/** 判断是否为用户主动取消 / AbortError */
export function isAbortError(err: unknown): boolean {
  if (err == null) return false;
  const name = rawErrorName(err);
  const code = rawErrorCode(err);
  const msg = rawErrorMessage(err);
  if (name === "AbortError" || code === "ABORTED" || code === "ERR_CANCELED") return true;
  return /\b(?:AbortError|user aborted|signal is aborted|request was aborted|operation was aborted)\b/i.test(msg);
}

function isOfflineNow(): boolean {
  try {
    return typeof navigator !== "undefined" && navigator.onLine === false;
  } catch {
    return false;
  }
}

function mapHttpStatus(status: number, retryAfter: number | null): { kind: ErrorKind; text: string } | null {
  switch (status) {
    case 401:
      return { kind: "auth", text: "登录已失效，请重新登录后重试" };
    case 403:
      return { kind: "forbidden", text: "没有权限执行此操作，请检查账号或会员状态" };
    case 404:
      return { kind: "not_found", text: "未找到对应内容，可能已被移除或暂不可用" };
    case 408:
      return { kind: "timeout", text: "请求超时，请检查网络后重试" };
    case 409:
      return { kind: "conflict", text: "当前状态已变化，请刷新后重试" };
    case 413:
      return { kind: "other", text: "提交的内容过大，请精简后再试" };
    case 429:
      return {
        kind: "rate_limit",
        text: retryAfter ? `请求过于频繁，请 ${retryAfter} 秒后再试` : "请求过于频繁，请稍后再试"
      };
    case 500:
      return { kind: "server", text: "服务器开了点小差，请稍后重试" };
    case 502:
      return { kind: "server", text: "服务网关暂时不可用，请稍后重试" };
    case 503:
      return { kind: "server", text: "服务暂时繁忙，请稍后重试" };
    case 504:
      return { kind: "timeout", text: "服务响应超时，请稍后重试" };
    default:
      if (status >= 500 && status <= 599) {
        return { kind: "server", text: "服务器暂时不可用，请稍后重试" };
      }
      return null;
  }
}

/** 结构化错误分类与中文友好翻译 */
export function classifyError(err: unknown, fallbackZh = DEFAULT_FALLBACK): FriendlyErrorResult {
  const fb = fallbackZh.trim() || DEFAULT_FALLBACK;
  if (err == null || err === "") {
    return { kind: "other", status: null, text: fb };
  }

  const name = rawErrorName(err);
  const code = rawErrorCode(err);
  const msg = rawErrorMessage(err);
  const status = extractErrorStatus(err);
  const retryAfter = rawRetryAfter(err);

  // 1. 主动取消
  if (isAbortError(err)) {
    return { kind: "abort", status, text: "操作已取消" };
  }

  // 2. JSON / 响应解析错误
  if (
    name === "SyntaxError" ||
    /\b(?:Unexpected token|Unexpected end of JSON|Unexpected character|is not valid JSON|JSON\.parse|Unexpected non-whitespace)\b/i.test(msg)
  ) {
    return { kind: "parse", status, text: "服务返回了异常数据，请稍后重试" };
  }

  // 3. 超时错误
  if (
    name === "TimeoutError" ||
    code === "TIMEOUT" ||
    code === "ETIMEDOUT" ||
    code === "ESOCKETTIMEDOUT" ||
    /\b(?:timed?\s*out|request timeout|gateway timeout)\b/i.test(msg)
  ) {
    return {
      kind: "timeout",
      status,
      text: isCleanUserChinese(msg) ? sanitizeCleanChinese(msg) : "请求超时，请检查网络后重试"
    };
  }

  // 4. 明确业务错误码
  if (code === "QUOTA_EXCEEDED" || code === "AI_QUOTA_EXCEEDED") {
    return {
      kind: "quota",
      status,
      text: isCleanUserChinese(msg) ? sanitizeCleanChinese(msg) : "当前额度已用完，请稍后再试或升级套餐"
    };
  }
  if (code === "RATE_LIMITED" || code === "TOO_MANY_REQUESTS") {
    return {
      kind: "rate_limit",
      status: status ?? 429,
      text: isCleanUserChinese(msg)
        ? sanitizeCleanChinese(msg)
        : retryAfter
          ? `请求过于频繁，请 ${retryAfter} 秒后再试`
          : "请求过于频繁，请稍后再试"
    };
  }
  if (/^(?:UNAUTHORIZED|TOKEN_EXPIRED|TOKEN_INVALID|LOGIN_REQUIRED|AI_LOGIN_REQUIRED)$/.test(code)) {
    return {
      kind: "auth",
      status: status ?? 401,
      text: isCleanUserChinese(msg) ? sanitizeCleanChinese(msg) : "登录已失效，请重新登录后重试"
    };
  }
  if (code === "ACCOUNT_MISMATCH") {
    return {
      kind: "conflict",
      status: status ?? 409,
      text: isCleanUserChinese(msg) ? sanitizeCleanChinese(msg) : "当前账号状态已变更，请刷新后重试"
    };
  }
  if (code === "ACCOUNT_DISABLED" || code === "FORBIDDEN") {
    return {
      kind: "forbidden",
      status: status ?? 403,
      text: isCleanUserChinese(msg) ? sanitizeCleanChinese(msg) : "没有权限执行此操作，请检查账号或会员状态"
    };
  }
  if (code === "NOT_FOUND") {
    return {
      kind: "not_found",
      status: status ?? 404,
      text: isCleanUserChinese(msg) ? sanitizeCleanChinese(msg) : "未找到对应内容，可能已被移除或暂不可用"
    };
  }
  if (code === "AI_UNAVAILABLE" || code === "SERVICE_UNAVAILABLE") {
    return {
      kind: "server",
      status: status ?? 503,
      text: isCleanUserChinese(msg) ? sanitizeCleanChinese(msg) : "服务暂时繁忙，请稍后重试"
    };
  }

  // 5. 网络 / Fetch 失败
  if (
    code === "NETWORK" ||
    code === "ERR_NETWORK" ||
    code === "ECONNREFUSED" ||
    code === "ECONNRESET" ||
    code === "ENOTFOUND" ||
    /\b(?:Failed to fetch|NetworkError|Load failed|fetch failed|Network request failed|ERR_INTERNET_DISCONNECTED|ERR_CONNECTION_REFUSED|ERR_NAME_NOT_RESOLVED|ECONNREFUSED|ECONNRESET|ENOTFOUND)\b/i.test(msg)
  ) {
    if (isCleanUserChinese(msg)) {
      return { kind: "network", status, text: sanitizeCleanChinese(msg) };
    }
    return {
      kind: "network",
      status,
      text: isOfflineNow() ? "当前网络已断开，请检查网络连接后重试" : "网络连接不稳定，请检查网络后重试"
    };
  }

  // 6. HTTP 状态码映射（若后端已给明确中文业务原因则保留，否则统一翻译）
  if (status !== null) {
    const mapped = mapHttpStatus(status, retryAfter);
    if (mapped) {
      if (status < 500 && isCleanUserChinese(msg)) {
        return { kind: mapped.kind, status, text: sanitizeCleanChinese(msg) };
      }
      return { kind: mapped.kind, status, text: mapped.text };
    }
  }

  // 7. 业务侧已翻译好的干净中文消息（排除英文栈、undefined、泛化“请求失败”）
  if (isCleanUserChinese(msg)) {
    return { kind: "other", status, text: sanitizeCleanChinese(msg) };
  }

  // 8. 兜底中文
  return { kind: "other", status, text: fb };
}

/** 将任意异常转换为面向考生的自然中文提示 */
export function friendlyError(err: unknown, fallbackZh = DEFAULT_FALLBACK): string {
  return classifyError(err, fallbackZh).text;
}
