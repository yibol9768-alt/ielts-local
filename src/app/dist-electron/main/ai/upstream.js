// localapp: OpenAI 兼容协议、取消、重试与用量统计。
import { setTimeout as delay } from "node:timers/promises";
import { AiError } from "./store.js";

const LIMIT = 2 * 1024 * 1024;
const upstreamError = (message) => new AiError(502, "AI_UPSTREAM_ERROR", message);
const malformed = () => upstreamError("模型服务返回的响应无法识别");
const timeout = () => new AiError(504, "AI_TIMEOUT", "AI 请求超时");
export const estimateTokens = (text) => Math.ceil(Buffer.byteLength(text, "utf8") / 4);

export function measuredUsage(raw, input, output, config) {
  const n = (v) => Number.isSafeInteger(v) && v >= 0;
  const promptTokens = n(raw?.prompt_tokens) ? raw.prompt_tokens : estimateTokens(input);
  const completionTokens = n(raw?.completion_tokens) ? raw.completion_tokens : estimateTokens(output);
  const estimated = !(n(raw?.prompt_tokens) && n(raw?.completion_tokens));
  const costEstimate = config.inputPricePerMillion == null || config.outputPricePerMillion == null ? null : {
    amount: (promptTokens * config.inputPricePerMillion + completionTokens * config.outputPricePerMillion) / 1e6,
    currency: config.currency
  };
  return { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens, estimated, costEstimate };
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
    return { text: content, rawUsage: result.usage, finishReason: choice.finish_reason ?? null };
  }
  if (allowTextFallback) {
    const alternate = typeof result === "string" ? result : result?.text ?? result?.content;
    if (typeof alternate === "string" && alternate.trim()) return { text: alternate, rawUsage: result?.usage, finishReason: null, fallback: "text" };
  }
  throw malformed();
}

export class AiUpstream {
  constructor(store) { this.store = store; }

  async request({ url, key, body, signal, read, canRetry = () => true }) {
    const deadline = AbortSignal.timeout(120_000);
    const lifetime = AbortSignal.any([signal, deadline]);
    for (let attempt = 0; ; attempt++) {
      try {
        const headers = key ? { Authorization: `Bearer ${key}` } : {};
        const payload = body instanceof FormData ? body : JSON.stringify(body);
        if (typeof payload === "string") headers["Content-Type"] = "application/json";
        const res = await fetch(url, { method: "POST", body: payload, headers, redirect: "error", signal: lifetime });
        if (!res.ok) {
          await res.body?.cancel();
          const retryable = res.status === 408 || res.status === 429 || res.status >= 500;
          throw new AiError(502, "AI_UPSTREAM_HTTP", `模型服务返回 HTTP ${res.status}`, { retryable, data: { upstreamStatus: res.status } });
        }
        if (!res.body) throw malformed();
        return await read(res, lifetime);
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        if (deadline.aborted) throw timeout();
        const failure = error instanceof AiError ? error
          : new AiError(502, "AI_UPSTREAM_NETWORK", "无法连接模型服务或连接已中断", { retryable: true });
        if (attempt || !failure.retryable || !canRetry()) throw failure;
        try { await delay(350, undefined, { signal: lifetime }); }
        catch { if (signal.aborted) throw signal.reason; throw timeout(); }
      }
    }
  }

  async chat(config, { messages, options, signal, onDelta, model = config.model, json: jsonMode,
    allowTextFallback = false, retryTransport = true }) {
    const url = `${config.baseUrl}/chat/completions`;
    const key = this.store.decrypt(config.apiKey);
    const body = { model, messages, ...options, stream: !!onDelta };
    if (jsonMode) body.response_format = { type: "json_object" };
    const readCompletion = async (response, abortSignal) => {
      const result = await readChat(response, abortSignal, allowTextFallback);
      return { ...result, text: redact(result.text, key) };
    };
    if (!onDelta) {
      return this.request({ url, key, body, signal, read: readCompletion, canRetry: () => retryTransport });
    }
    let started = false;
    const read = async (response, abortSignal) => {
      if (!response.headers.get("content-type")?.toLowerCase().includes("text/event-stream")) {
        if (!allowTextFallback) throw malformed();
        const result = await readCompletion(response, abortSignal);
        if (result.text) await onDelta(result.text);
        return { ...result, fallback: result.fallback ?? "text" };
      }
      let text = "", pending = "", rawUsage, finishReason = null, ended = false, fallback;
      for await (const data of sse(response.body, abortSignal)) {
        if (data.trim() === "[DONE]") { ended = true; break; }
        let chunk;
        try { chunk = parse(data); } catch (error) {
          if (!allowTextFallback) throw error;
          if (protocolPayload(data)) continue;
          chunk = { text: data };
          fallback = "text";
        }
        if (!chunk || typeof chunk !== "object" || chunk.error) {
          if (allowTextFallback && (text || pending)) { finishReason = "length"; break; }
          throw malformed();
        }
        rawUsage = chunk.usage ?? rawUsage;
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
      if (pending) { text += pending; await onDelta(pending); }
      if (!text.trim() && !allowTextFallback) throw malformed();
      return { text, rawUsage, finishReason, ...(fallback ? { fallback } : {}) };
    };
    return this.request({ url, key, body: { ...body, stream_options: { include_usage: true } }, signal, read, canRetry: () => !started })
      .catch((e) => {
        if (e.data?.upstreamStatus !== 400 && e.data?.upstreamStatus !== 422) throw e;
        return this.request({ url, key, body, signal, read, canRetry: () => !started });
      });
  }

  async transcribe(config, { bytes, mime, filename, language, signal }) {
    const url = config.transcriptionUrl || `${config.baseUrl}/audio/transcriptions`;
    const sameOrigin = new URL(url).origin === new URL(config.baseUrl).origin;
    const key = this.store.decrypt(config.transcriptionApiKey || (sameOrigin ? config.apiKey : ""));
    const body = new FormData();
    body.append("file", new Blob([bytes], { type: mime }), filename);
    body.append("model", config.transcriptionModel || "whisper-1");
    body.append("response_format", "json");
    if (language) body.append("language", language);
    const result = await this.request({ url, key, body, signal, read: readJson });
    if (typeof result?.text !== "string") throw malformed();
    return { text: redact(result.text, key), rawUsage: result.usage };
  }
}
