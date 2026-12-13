// localapp: 内置题库 AI 网关协议、取消和用量统计。
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { AiError } from "./store.js";
import { bankConnection, readBankConfig } from "./bank-config.js";
import { AccountError, getAccountApi } from "../account/api.js";

export const MAX_COMPLETION_TOKENS = 4000;

const LIMIT = 2 * 1024 * 1024;
const upstreamError = (message) => new AiError(502, "AI_UPSTREAM_ERROR", message);
const malformed = () => upstreamError("模型服务返回的响应无法识别");
const unavailable = (message = "内置 AI 暂时不可用，请检查题库连接后重试") => new AiError(503, "AI_UNAVAILABLE", message);
const routeUnavailable = (route) => unavailable({
  vision: "拍照识别暂不可用，请手动输入作文", transcribe: "录音转写暂不可用，请手动输入"
}[route]);
const loginRequired = () => new AiError(401, "AI_LOGIN_REQUIRED", "请先登录账号再使用 AI。");
const legacyRetired = () => new AiError(401, "AI_LEGACY_RETIRED", "访问码已停用，请登录账号使用 AI。");
const offline = () => new AiError(503, "NETWORK", "连不上 AI 服务，检查网络后重试。");
const disabled = () => new AiError(403, "ACCOUNT_DISABLED", "该账号已被停用，如有疑问请联系客服。");
function fromAccountError(error) {
  if (!(error instanceof AccountError)) return error;
  if (error.code === "NETWORK") return offline();
  if (error.code === "ACCOUNT_DISABLED") return disabled();
  if (["TOKEN_INVALID", "LOGIN_REQUIRED", "TOKEN_EXPIRED"].includes(error.code)) return loginRequired();
  return unavailable();
}
export const estimateTokens = (text) => Math.ceil(Buffer.byteLength(text, "utf8") / 4);

export function measuredUsage(raw, input, output, _config) {
  const n = (v) => Number.isSafeInteger(v) && v >= 0;
  const promptTokens = n(raw?.prompt_tokens) ? raw.prompt_tokens : estimateTokens(input);
  const completionTokens = n(raw?.completion_tokens) ? raw.completion_tokens : estimateTokens(output);
  const estimated = !(n(raw?.prompt_tokens) && n(raw?.completion_tokens));
  return { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens, estimated, costEstimate: null };
}

async function* decoded(body, signal) {
  const decoder = new TextDecoder();
  for await (const chunk of body) {
    signal.throwIfAborted();
    yield decoder.decode(chunk, { stream: true });
  }
  yield decoder.decode();
}
// localapp: 部分兼容服务省略最后一帧的空行。
function eventData(frame) {
  return frame.split(/\r?\n/)
    .filter((line) => line.startsWith("data:")).map((line) => line.slice(5).replace(/^ /, "")).join("\n");
}
async function* sse(body, signal) {
  let buffer = "";
  for await (const chunk of decoded(body, signal)) {
    buffer += chunk;
    if (buffer.length > LIMIT) throw malformed();
    let divider;
    while ((divider = /\r?\n\r?\n/.exec(buffer))) {
      const data = eventData(buffer.slice(0, divider.index));
      buffer = buffer.slice(divider.index + divider[0].length);
      if (data) yield data;
    }
  }
  if (buffer.trim()) {
    const data = eventData(buffer);
    if (data) yield data;
    else throw malformed();
  }
}
function parse(text) {
  try { return JSON.parse(text); } catch { throw malformed(); }
}
async function readText(response, signal) {
  let text = "";
  for await (const chunk of decoded(response.body, signal)) {
    text += chunk;
    if (text.length > LIMIT) throw malformed();
  }
  return text;
}
const readJson = async (response, signal) => parse(await readText(response, signal));
function redact(text, key) { return key ? text.replaceAll(key, "[REDACTED]") : text; }
const protocolPayload = (text) => /^\s*(?:<[a-z!/]|\{|\[\s*[{["])/i.test(text);

// localapp: 总结可消费普通文本、非流式 JSON 和标准 SSE。
async function readChat(response, signal, allowTextFallback) {
  const text = await readText(response, signal);
  let result;
  try { result = JSON.parse(text); }
  catch {
    if (allowTextFallback && text.trim() && !protocolPayload(text)) return { text, finishReason: null, fallback: "text" };
    throw malformed();
  }
  const choice = result?.choices?.[0];
  const content = choice?.message?.content;
  if (typeof content === "string" && (content.trim() || choice.finish_reason === "length")) {
    return { text: content, rawUsage: result.usage, finishReason: choice.finish_reason ?? null, quota: result.quota };
  }
  if (allowTextFallback) {
    const alternate = typeof result === "string" ? result : result?.text ?? result?.content;
    if (typeof alternate === "string" && alternate.trim()) {
      return { text: alternate, rawUsage: result?.usage, finishReason: null, fallback: "text", quota: result?.quota };
    }
  }
  throw malformed();
}

export class AiUpstream {
  constructor(_store, getBankConfig = readBankConfig, account = process.versions.electron ? getAccountApi() : null, fetchImpl) {
    this.getBankConfig = getBankConfig;
    this.account = account;
    this.fetch = fetchImpl ?? ((...args) => fetch(...args));
  }

  // accessCodeOverride：只用这个码试连（trainer.ai.probe），不读也不写已保存的访问码；题库地址仍用已保存的
  async connection(accessCodeOverride) {
    const config = await this.getBankConfig();
    return bankConnection(() => accessCodeOverride === undefined ? config : { ...config, accessCode: accessCodeOverride });
  }

  async credentials(accessCodeOverride) {
    const connection = await this.connection(accessCodeOverride);
    let credentials;
    try {
      credentials = accessCodeOverride === undefined && this.account
        ? await this.account.aiCredentials(connection) : connection;
    } catch (error) { throw fromAccountError(error); }
    if (credentials.retired) throw legacyRetired();
    if (!credentials.token && !credentials.accessCode) throw loginRequired();
    return credentials;
  }

  async request({ route, method = "POST", body, mime = "application/json", query = "", signal, read,
    feature = "chat", canRetry = () => true, canReplay = () => true, accessCode: accessCodeOverride,
    requestId = method === "POST" ? randomUUID() : undefined, responseType }) {
    const credentials = await this.credentials(accessCodeOverride);
    const { source, accessCode, session } = credentials;
    const account = accessCodeOverride === undefined ? this.account : null;
    const deadline = AbortSignal.timeout(120_000);
    const lifetime = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let replayed = false, retriedTransport = false;
    for (;;) {
      try {
        const { token } = credentials;
        const headers = token ? { Authorization: "Bearer " + token } : { "X-Access-Code": accessCode };
        if (route === "chat") headers["X-AI-Feature"] = feature;
        if (requestId) headers["X-AI-Request-Id"] = requestId;
        if (responseType) headers["X-AI-Response-Type"] = responseType;
        if (body !== undefined) headers["Content-Type"] = mime;
        const res = await this.fetch(`${source}/v1/ai/${route}${query}`, { method, body, headers, redirect: "error", signal: lifetime });
        if (!res.ok) {
          const retry = res.headers.get("retry-after");
          const retryAfter = /^\d+$/.test(retry) ? Number(retry) : NaN;
          let info;
          try { info = await readJson(res, lifetime); } catch {}
          lifetime.throwIfAborted();
          const code = info?.error;
          const capability = route === "vision" || route === "transcribe";
          if (res.status === 401 && code === "TOKEN_EXPIRED" && session && !replayed && canReplay()) {
            replayed = true;
            credentials.token = await account.retryAccess(session, token);
            continue;
          }
          await account?.observeAi(credentials, info, code);
          if (res.status === 401) throw code === "ACCESS_CODE_RETIRED" ? legacyRetired() : loginRequired();
          if (res.status === 403 && code === "ACCOUNT_DISABLED") throw disabled();
          if (res.status === 403) {
            if (token) throw unavailable();
            throw new AiError(403, "ACCESS_CODE_INVALID", "题库访问码不正确");
          }
          if (res.status === 429 && code === "AI_QUOTA_EXCEEDED") {
            const seconds = Number.isSafeInteger(info.retryAfterSeconds) ? info.retryAfterSeconds : retryAfter;
            throw new AiError(429, "AI_QUOTA_EXCEEDED", "今天的 AI 次数用完了，北京时间 0 点重置。", {
              data: { feature: info.feature, limit: info.limit, used: info.used, resetAt: info.resetAt,
                ...(Number.isSafeInteger(seconds) ? { retryAfter: seconds, retryAfterSeconds: seconds } : {}) }
            });
          }
          if (res.status === 429) throw new AiError(429, "AI_RATE_LIMITED", "AI 请求过多，请稍后重试", {
            ...(Number.isSafeInteger(retryAfter) && { data: { retryAfter } })
          });
          if (code === "invalid_grade") throw new AiError(502, "AI_INVALID_GRADE", "评分结果格式无效，请重试");
          if (code === "invalid_completion") throw malformed();
          if (code === "ai_request_conflict") throw new AiError(409, "AI_REQUEST_CONFLICT", "这次 AI 请求已处理，请重新发起。");
          if (res.status === 413) throw new AiError(413, "AI_BODY_TOO_LARGE", "请求内容过大");
          // 上传正文超时直接提示网速问题，由用户选择是否重试。
          if (res.status === 408) throw new AiError(408, "AI_UPLOAD_TIMEOUT", "网速较慢，上传超时，请稍后重试或换个网络");
          if (route === "grade/writing") {
            if (res.status === 404 && info?.error === "not_found") return null;
            if ([400, 415].includes(res.status)) {
              throw new AiError(400, "AI_INVALID_REQUEST", "题库 AI 无法处理本次写作评分请求");
            }
          }
          if (capability && info?.error === "media_unreadable") throw new AiError(422, "AI_MEDIA_UNREADABLE",
            route === "vision" ? "无法识别图片中的文字，请换一张清晰的照片或手动输入" : "无法读取录音，请重录或手动输入");
          if (capability && (res.status === 404 || info?.error === "capability_unavailable")) {
            throw new AiError(503, "AI_CAPABILITY_UNAVAILABLE", routeUnavailable(route).message, { data: { capability: route } });
          }
          if (capability && res.status >= 500) throw routeUnavailable(route);
          if (route === "chat" && [400, 422].includes(res.status)) {
            throw new AiError(400, "AI_INVALID_REQUEST", "题库 AI 无法处理本次请求", { data: { upstreamStatus: res.status } });
          }
          if (capability && [400, 415].includes(res.status)) throw new AiError(400, "AI_INVALID_REQUEST", "文件格式或语言不受支持");
          throw routeUnavailable(route);
        }
        if (!res.body) throw malformed();
        const result = await read(res, lifetime, token || accessCode);
        await account?.observeAi(credentials, result);
        return result;
      } catch (error) {
        if (signal?.aborted) throw signal.reason;
        if (error instanceof AccountError) throw fromAccountError(error);
        // 仅在没有收到明确错误且仍可重试时重连一次。
        if (error instanceof AiError && !deadline.aborted) throw error;
        if (deadline.aborted || retriedTransport || replayed || !canRetry()) {
          await account?.observeAi(credentials, null, "NETWORK");
          throw offline();
        }
        retriedTransport = true;
        try { await delay(350, undefined, { signal: lifetime }); }
        catch {
          if (signal?.aborted) throw signal.reason;
          await account?.observeAi(credentials, null, "NETWORK");
          throw offline();
        }
      }
    }
  }

  async status(signal, accessCode) {
    const response = await this.request({ route: "status", method: "GET", signal, read: readJson, accessCode });
    const capabilities = response?.capabilities;
    if (!capabilities || ["chat", "transcribe", "vision"].some((key) => typeof capabilities[key] !== "boolean")) throw unavailable();
    const { quota, account, user, legacy } = response;
    return { provider: "builtin", status: capabilities.chat ? "ready" : "unavailable", capabilities,
      ...(quota ? { quota } : {}), ...(account ? { account } : {}), ...(user ? { user } : {}), ...(legacy ? { legacy } : {}) };
  }

  /** 用给定访问码查 AI 状态（保存前先验证），不读写已保存的访问码。结果同 status()；码不对抛 ACCESS_CODE_INVALID */
  async probe(accessCode, signal) {
    const code = typeof accessCode === "string" ? accessCode.trim() : "";
    if (!code) throw new AiError(401, "AI_NEEDS_ACCESS_CODE", "请先填写访问码");
    if (code.length > 200 || /[\u0000-\u001f\u007f]/.test(code)) throw new AiError(400, "ACCESS_CODE_INVALID", "访问码格式不正确");
    return this.status(signal, code);
  }

  async gradeWriting(input, signal, requestId) {
    const result = await this.request({ route: "grade/writing", body: JSON.stringify(input), signal, requestId,
      canRetry: () => false, read: readJson });
    if (result === null) return null;
    if (!Number.isFinite(result?.overallBand) || !result.scores || !Array.isArray(result.annotations) ||
        !Array.isArray(result.improvementChecklist) || !Array.isArray(result.anchorsCompared) || !result.confidence) throw malformed();
    return result;
  }

  async chat(_config, { messages, options, signal, onDelta, json: jsonMode,
    allowTextFallback = false, retryTransport = true, feature, requestId, responseType }) {
    const body = { messages, ...options, stream: !!onDelta };
    if (body.max_tokens > MAX_COMPLETION_TOKENS) body.max_tokens = MAX_COMPLETION_TOKENS;
    if (jsonMode) body.response_format = { type: "json_object" };
    const request = { route: "chat", body: JSON.stringify(body), signal, feature, requestId, responseType };
    const readCompletion = async (response, abortSignal, key) => {
      const result = await readChat(response, abortSignal, allowTextFallback);
      return { ...result, text: redact(result.text, key) };
    };
    if (!onDelta) return this.request({ ...request, read: readCompletion, canRetry: () => retryTransport });
    let started = false;
    const read = async (response, abortSignal, key) => {
      if (!response.headers.get("content-type")?.toLowerCase().includes("text/event-stream")) {
        if (!allowTextFallback) throw malformed();
        const result = await readCompletion(response, abortSignal, key);
        if (result.text) { started = true; await onDelta(result.text); }
        return { ...result, fallback: result.fallback ?? "text" };
      }
      let text = "", pending = "", rawUsage, quota, finishReason = null, ended = false, fallback;
      for await (const data of sse(response.body, abortSignal)) {
        if (data.trim() === "[DONE]") { ended = true; break; }
        let chunk;
        try { chunk = parse(data); } catch (error) {
          if (!allowTextFallback) throw error;
          if (protocolPayload(data)) continue;
          chunk = { text: data };
          fallback = "text";
        }
        if (chunk?.error === "ai_unavailable") throw unavailable();
        if (chunk?.error === "invalid_completion") throw malformed();
        if (!chunk || typeof chunk !== "object" || chunk.error) {
          if (allowTextFallback && (text || pending)) { finishReason = "length"; break; }
          throw malformed();
        }
        rawUsage = chunk.usage ?? rawUsage;
        quota = chunk.quota ?? quota;
        const choice = chunk.choices?.[0];
        finishReason = choice?.finish_reason ?? finishReason;
        const content = choice?.delta?.content ??
          (allowTextFallback ? choice?.message?.content ?? chunk.text ?? chunk.content : undefined);
        if (typeof content !== "string") continue;
        pending = redact(pending + content, key);
        // 保留可能跨两个 SSE 帧的密钥前缀，避免将密钥回显给客户端。
        let boundary = pending.length;
        if (key) {
          for (let n = Math.min(key.length - 1, pending.length); n > 0; n--) {
            if (pending.endsWith(key.slice(0, n))) { boundary -= n; break; }
          }
        }
        const delta = pending.slice(0, boundary);
        pending = pending.slice(boundary);
        if (delta) {
          started = true;
          text += delta;
          if (text.length > LIMIT) throw malformed();
          await onDelta(delta);
        }
      }
      if (!ended && finishReason == null) {
        if (!allowTextFallback || !(text || pending)) throw malformed();
        finishReason = "length";
      }
      if (pending) { started = true; text += pending; await onDelta(pending); }
      if (!text.trim() && !allowTextFallback) throw malformed();
      return { text, rawUsage, finishReason, quota, ...(fallback ? { fallback } : {}) };
    };
    return this.request({ ...request, read, canRetry: () => retryTransport && !started, canReplay: () => !started });
  }

  async transcribe(_config, { bytes, mime, language, signal, requestId }) {
    return this.media("transcribe", { bytes, mime, language, signal, requestId });
  }

  async vision(_config, { bytes, mime, signal }) {
    return this.media("vision", { bytes, mime, signal });
  }

  async media(route, { bytes, mime, language, signal, requestId }) {
    const query = language ? "?language=" + encodeURIComponent(language) : "";
    return this.request({ route, mime, body: bytes, query, signal, requestId, canRetry: () => false,
      read: async (res, lifetime, accessCode) => {
        const result = await readJson(res, lifetime);
        if (typeof result?.text !== "string") throw malformed();
        return { text: redact(result.text, accessCode), rawUsage: result.usage, quota: result.quota };
      }
    });
  }
}
