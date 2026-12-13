// localapp: 本机 AI HTTP 接口与来自应用渲染器的访问控制。
import { randomUUID } from "node:crypto";
import { checkLocalRequest, registerRendererAccess } from "../localAccess.js";
import { once } from "node:events";
import { basename } from "node:path";
import { AiError, AiStore, field, invalid, missing } from "./store.js";
import { AiUpstream, MAX_COMPLETION_TOKENS, measuredUsage } from "./upstream.js";
import { DEFAULT_TEMPERATURE, explainPrompt, gradePrompt, hasSummaryBody, invalidGrade, parseGrade, plainResultSummary, summaryPrompt, vocabPrompt, VOCAB_TASKS } from "./prompts.js";

const MAX_TEXT = 160_000;
const AUDIO_LIMIT = 15 * 1024 * 1024;
const IMAGE_LIMIT = 8 * 1024 * 1024;
// 访问控制（Host、Origin、每次启动的随机令牌）与本地后端其他接口共用，见 ../localAccess.js。
export function registerAiRendererAccess(session, localOrigin, rendererUrls) {
  registerRendererAccess(session, localOrigin, rendererUrls);
}
export function isAiPath(path) { return path === "/ai" || path.startsWith("/ai/"); }
function authorized(req) { return checkLocalRequest(req).ok; }
const object = (v) => !!v && typeof v === "object" && !Array.isArray(v);
function id(value, name, optional = false) {
  const str = field(value, name, 128, { optional });
  if (str && !/^[a-z0-9_.:-]+$/i.test(str)) throw invalid(`${name} 含有无效字符`);
  return str;
}
function chatOptions(body) {
  const options = {};
  if (body.temperature != null) {
    const t = body.temperature;
    if (!Number.isFinite(t) || t < 0 || t > 2) throw invalid("temperature 必须在 0 到 2 之间");
    options.temperature = t;
  }
  if (body.max_tokens != null) {
    const n = body.max_tokens;
    if (!Number.isSafeInteger(n) || n < 1 || n > 32000) throw invalid("max_tokens 必须是 1 到 32000 的整数");
    options.max_tokens = Math.min(n, MAX_COMPLETION_TOKENS);
  }
  return options;
}
function inputMessages(body) {
  if (!Array.isArray(body.messages) || !body.messages.length || body.messages.length > 200) {
    throw invalid("messages 必须是非空消息数组");
  }
  const messages = body.messages.map((message) => {
    if (!object(message)) throw invalid("每条消息必须是对象");
    const { role, content } = message;
    if (!["user", "assistant", "system"].includes(role)) throw invalid("不支持该消息角色");
    return { role, content: field(content, "content", MAX_TEXT, { preserve: true }) };
  });
  const system = messages[0].role === "system" ? messages.shift().content : undefined;
  if (messages.some((m) => m.role === "system") || messages.at(-1)?.role !== "user") {
    throw invalid("messages 只能在首条包含 system，最后一条必须是 user");
  }
  return { messages, system };
}
async function readRequest(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      req.resume();
      throw new AiError(413, "AI_BODY_TOO_LARGE", "请求内容过大");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}
function parseJson(buffer) {
  let body;
  try { body = buffer.length ? JSON.parse(buffer.toString("utf8")) : {}; } catch { throw invalid("请求 JSON 无效"); }
  if (!object(body)) throw invalid("请求 JSON 必须是对象");
  return body;
}
const AUDIO = {
  "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/mp4": "m4a", "audio/x-m4a": "m4a", "audio/wav": "wav",
  "audio/x-wav": "wav", "audio/webm": "webm", "video/webm": "webm", "audio/ogg": "ogg",
  "audio/flac": "flac", "audio/aac": "aac", "video/mp4": "mp4", "application/ogg": "ogg", "audio/m4a": "m4a"
};
const IMAGE = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };

async function upload(req, url, kind) {
  const type = req.headers["content-type"] || "";
  const contentType = type.split(";")[0].trim().toLowerCase();
  const meta = Object.fromEntries(url.searchParams);
  const limit = kind === "audio" ? AUDIO_LIMIT : IMAGE_LIMIT;
  const payload = await readRequest(req, contentType === "application/json" ? Math.ceil(limit * 4 / 3) + 8192 : limit + 65536);
  let bytes, mime, fileName;
  if (contentType === "multipart/form-data") {
    let form;
    try { form = await new Response(payload, { headers: { "Content-Type": type } }).formData(); }
    catch { throw invalid("无效的 multipart 上传"); }
    const file = form.get("file");
    if (!(file instanceof File)) throw invalid("请在 file 字段上传文件");
    bytes = Buffer.from(await file.arrayBuffer());
    mime = file.type;
    fileName = file.name;
    if (form.has("language")) meta.language = form.get("language");
  } else if (contentType === "application/json") {
    const body = parseJson(payload);
    const encoded = field(body[kind + "Base64"], kind + "Base64", Math.ceil(limit * 4 / 3) + 4);
    if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw invalid("无效的 Base64 文件");
    bytes = Buffer.from(encoded, "base64");
    mime = field(body.mimeType, "mimeType", 120);
    fileName = body.filename;
    meta.language = body.language ?? meta.language;
  } else {
    bytes = payload;
    mime = contentType;
    fileName = meta.filename;
  }
  mime = mime.split(";")[0].trim().toLowerCase();
  const ext = (kind === "audio" ? AUDIO : IMAGE)[mime];
  if (typeof ext !== "string" || !bytes.length) throw invalid("文件为空或媒体类型不受支持");
  if (bytes.length > limit) throw new AiError(413, "AI_BODY_TOO_LARGE", "媒体文件过大");
  const name = field(fileName, "filename", 300, { optional: true });
  const filename = basename(name).replace(/[^\w.-]/g, "_");
  const language = field(meta.language, "language", 12, { optional: true });
  if (language && !/^[a-z]{2}$/i.test(language)) throw invalid("language 必须是两位语言代码");
  return { bytes, mime, filename: filename.includes(".") && !filename.startsWith(".") ? filename : `upload.${ext}`, language };
}

function sendEvent(res, event, data) {
  return res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
function joinUsage(a, b) {
  if (!a) return b;
  const costEstimate = a.costEstimate ? { ...a.costEstimate, amount: a.costEstimate.amount + b.costEstimate.amount } : null;
  return {
    promptTokens: a.promptTokens + b.promptTokens, completionTokens: a.completionTokens + b.completionTokens,
    totalTokens: a.totalTokens + b.totalTokens, estimated: a.estimated || b.estimated, costEstimate
  };
}

// localapp: 保留首段流式输出，一次续写后仍不可用则用实际数据补齐。
async function streamSummary(call, messages, options, evidence, onDelta) {
  const requestId = randomUUID();
  let text = "", finishReason = null, fallback;
  async function segment(prompt, maxTokens, stream) {
    let pending = "";
    let started = false;
    const emit = async (delta) => {
      pending += delta;
      if (!started && !hasSummaryBody(pending)) return;
      if (!started && text) pending = "\n\n" + pending;
      started = true;
      await onDelta(pending);
      text += pending;
      pending = "";
    };
    try {
      const result = await call(prompt, {
        options: { ...options, max_tokens: maxTokens }, allowTextFallback: true, requestId, responseType: "summary",
        ...(stream ? { onDelta: emit } : {})
      });
      if (!stream) await emit(result.text);
      return { started, finishReason: result.finishReason, fallback: result.fallback };
    } catch (error) {
      const interrupted = (started || text) && error.code === "AI_UNAVAILABLE";
      if (error.code !== "AI_UPSTREAM_ERROR" && !interrupted) throw error;
      return { started, finishReason: "length" };
    }
  }

  const maxTokens = options.max_tokens ?? MAX_COMPLETION_TOKENS;
  const first = await segment(messages, maxTokens, true);
  ({ finishReason, fallback } = first);
  if (first.started && finishReason !== "length") return { text, finishReason, fallback };

  const nextMessages = first.started ? [
    ...messages, { role: "assistant", content: text },
    { role: "user", content: "报告被截断了。从已写内容之后另起一段，只续写尚未完成的部分。不要重复前文。" }
  ] : [
    ...messages, { role: "user", content: "请用完整的纯文本段落写出成绩、错因和改进计划。每个部分都要有正文。" }
  ];
  const next = await segment(nextMessages, Math.min(MAX_COMPLETION_TOKENS, maxTokens * 2), first.started);
  if (next.started && next.finishReason !== "length") {
    return { text, finishReason: next.finishReason, fallback: next.fallback ?? (first.started ? fallback : "text") };
  }
  const local = (text ? "\n\n" : "") + plainResultSummary(evidence);
  await onDelta(local);
  return { text: text + local, finishReason: null, fallback: "evidence" };
}

export class AiRoutes {
  // authorize / fetch / requestIdOf：网页版服务端复用本类时传入（站点会话鉴权、带真实客户端地址的转发、客户端请求 ID）；桌面端不传，行为不变。
  constructor({ db, safeStorage, getReview, getBankConfig, account, authorize, fetch: fetchImpl, requestIdOf }) {
    this.store = new AiStore(db, safeStorage);
    this.upstream = new AiUpstream(this.store, getBankConfig, account, fetchImpl);
    this.authorize = authorize ?? authorized;
    this.requestIdOf = requestIdOf ?? (() => undefined);
    this.getReview = getReview;
    this.activeConversations = new Set();
  }

  async handle({ req, res, url, path, localOrigin, json, headers }) {
    if (!this.authorize(req)) {
      res.writeHead(403, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      return res.end(JSON.stringify({ code: "AI_FORBIDDEN", msg: "AI 接口仅允许本地应用访问" }));
    }
    if (req.method === "OPTIONS") { res.writeHead(204, headers); return res.end(); }
    const controller = new AbortController();
    const disconnect = () => controller.abort();
    res.once("close", disconnect);
    let usage = null, quota, operation = null, inputLength = 0, status = "OK", droppedAnnotations = null;
    const start = Date.now();
    const signal = controller.signal;
    const ok = (data, httpStatus = 200) => json(httpStatus, { code: "200", data, msg: "OK" });
    const configFor = () => this.store.getConfig();
    const read = async () => parseJson(await readRequest(req, 2 * 1024 * 1024));
    const call = async (config, messages, extra = {}) => {
      const input = JSON.stringify(messages);
      inputLength += input.length;
      const result = await this.upstream.chat(config, { messages, signal, ...extra });
      quota = result.quota ?? quota;
      usage = joinUsage(usage, measuredUsage(result.rawUsage, input, result.text, config));
      return result;
    };
    try {
      const route = `${req.method} ${path}`;
      if (route === "GET /ai/status") return ok(await this.upstream.status(signal));
      if (route === "GET /ai/logs") return ok({ logs: this.store.logs() });
      if (route === "GET /ai/configs") return ok({ configs: this.store.listConfigs() });
      if (route === "GET /ai/configs/builtin") return ok(configFor());
      if (route === "POST /ai/configs/builtin/test") {
        operation = "test";
        const config = configFor();
        const result = await call(config, [{ role: "user", content: "Reply OK." }], { options: { max_tokens: 16 } });
        return ok({ ok: true, model: config.model, usage, finishReason: result.finishReason, ...(quota ? { quota } : {}) });
      }
      if (route === "DELETE /ai/logs") { this.store.clearLogs(); return ok({ deleted: true }); }
      if (route === "GET /ai/conversations") return ok({ conversations: this.store.conversations(url.searchParams.get("scope")) });
      const conversationRoute = /^\/ai\/conversations\/([^/]+)$/.exec(path);
      if (conversationRoute && req.method === "GET") {
        const cid = id(conversationRoute[1], "conversationId");
        const conversation = this.store.conversation(cid);
        if (!conversation) throw missing("找不到该对话");
        return ok({ ...conversation, messages: this.store.messages(cid) });
      }
      if (route === "POST /ai/transcribe" || route === "POST /ai/vision-ocr") {
        const transcribe = route.endsWith("transcribe");
        operation = transcribe ? "transcribe" : "vision-ocr";
        const file = await upload(req, url, transcribe ? "audio" : "image");
        const config = configFor();
        inputLength = file.bytes.length;
        if (transcribe) {
          const result = await this.upstream.transcribe(config, { ...file, signal, requestId: this.requestIdOf(req) });
          const tokenUsage = result.rawUsage?.type === "duration" ? undefined
            : measuredUsage(result.rawUsage, "", result.text, config);
          // Whisper 的音频计量单位因供应商而异，缺少 token 数据时不估算音频费用。
          usage = result.rawUsage && tokenUsage && !tokenUsage.estimated ? tokenUsage : null;
          return ok({ text: result.text, usage, ...(result.quota ? { quota: result.quota } : {}) });
        }
        const result = await this.upstream.vision(config, { ...file, signal });
        usage = result.rawUsage ? measuredUsage(result.rawUsage, "", result.text, config) : null;
        return ok({ text: result.text, requiresConfirmation: true, usage, ...(result.quota ? { quota: result.quota } : {}) });
      }
      if (["POST /ai/chat", "POST /ai/explain", "POST /ai/result-summary", "POST /ai/vocab/assist"].includes(route)) {
        operation = path.slice(4);
        const body = await read();
        const info = this.prepareStream(path, body);
        const options = chatOptions(body);
        // 讲题、总结、词汇使用固定温度；用户或前端显式传入时以传入值为准。
        if (options.temperature == null && DEFAULT_TEMPERATURE[path] != null) options.temperature = DEFAULT_TEMPERATURE[path];
        await this.upstream.credentials(); // 缺少凭据时在开始 SSE 前返回 HTTP 401。
        signal.throwIfAborted();
        const cid = id(body.conversationId, "conversationId", true) || randomUUID();
        if (this.activeConversations.has(cid)) throw new AiError(409, "AI_CONVERSATION_BUSY", "该对话正在生成回复");
        const previous = this.store.conversation(cid);
        const scope = info.scope ?? (body.scope == null ? previous?.scope ?? "general" : field(body.scope, "scope", 300));
        if (previous && previous.scope !== scope) throw new AiError(409, "AI_CONVERSATION_SCOPE_MISMATCH", "对话范围与当前请求不符");
        const system = info.system ?? previous?.system ?? "";
        const messages = [...(previous ? this.store.messages(cid) : []), ...info.messages];
        if (system) messages.unshift({ role: "system", content: system });
        if (JSON.stringify(messages).length > MAX_TEXT) throw invalid("对话上下文过长，请新建对话");
        const config = configFor();
        this.activeConversations.add(cid);
        try {
          res.writeHead(200, { ...headers, "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" });
          sendEvent(res, "meta", { conversationId: cid, scope, model: config.model, ...(info.evidence ? { context: info.evidence } : {}) });
          const onDelta = async (delta) => {
            signal.throwIfAborted();
            if (!sendEvent(res, "delta", { text: delta })) await once(res, "drain", { signal });
          };
          const result = path === "/ai/result-summary"
            ? await streamSummary((prompt, extra) => call(config, prompt, extra), messages, options, info.evidence, onDelta)
            : await call(config, messages, { options, onDelta });
          signal.throwIfAborted();
          this.store.saveTurn({ id: cid, scope, configId: config.id, system, messages: info.messages, reply: result.text });
          sendEvent(res, "done", { conversationId: cid, finishReason: result.finishReason, usage,
            ...(quota ? { quota } : {}),
            ...(result.fallback ? { fallback: result.fallback } : {}) });
          return res.end();
        } finally { this.activeConversations.delete(cid); }
      }
      if (route === "POST /ai/grade/writing" || route === "POST /ai/grade/speaking") {
        const speaking = route.endsWith("speaking");
        operation = speaking ? "grade/speaking" : "grade/writing";
        const body = await read();
        const task = speaking ? "speaking" : body.task;
        if (!speaking && !["task1", "task2"].includes(task)) throw invalid("task 必须是 task1 或 task2");
        const question = field(body.question, "question", 12000);
        const answer = field(speaking ? body.transcript : (body.answerText ?? body.answer), speaking ? "transcript" : "answerText", 24000, { preserve: true });
        const chart = field(body.chartDescription, "chartDescription", 12000, { optional: true });
        const config = configFor();
        const options = { temperature: 0.2, max_tokens: MAX_COMPLETION_TOKENS, ...chatOptions(body) };
        if (!speaking) {
          const input = { task, question, answerText: answer, ...(chart ? { chartDescription: chart } : {}) };
          const grade = await this.upstream.gradeWriting(input, signal, this.requestIdOf(req));
          if (grade) {
            inputLength = question.length + answer.length + chart.length;
            usage = grade.usage ?? null;
            droppedAnnotations = grade.droppedAnnotations ?? null;
            return ok(grade);
          }
        }
        // 口语 mode = "transcript"：整段练习记录（多题），见 prompts.js 的 SPEAKING_TRANSCRIPT_SYSTEM；旧客户端不传，行为不变
        const transcriptMode = speaking && body.mode === "transcript";
        if (speaking && body.mode != null && body.mode !== "transcript") throw invalid("mode 只能是 transcript");
        const prompt = gradePrompt(task, question, answer, chart, { transcript: transcriptMode });
        const messages = [{ role: "system", content: prompt.system }, { role: "user", content: prompt.user }];
        let jsonMode = true;
        const maxAttempts = speaking ? 2 : 3;
        const requestId = this.requestIdOf(req) ?? randomUUID();
        for (let attempt = 1; ; attempt++) {
          try {
            const result = await call(config, messages, {
              options, json: jsonMode, retryTransport: speaking, feature: speaking ? "speaking" : "writing",
              requestId, responseType: "grade"
            });
            if (result.finishReason === "length") options.max_tokens = Math.min(options.max_tokens * 2, MAX_COMPLETION_TOKENS);
            const grade = parseGrade(result.text, task, answer, { transcript: transcriptMode });
            droppedAnnotations = grade.droppedAnnotations ?? null;
            return ok({ ...grade, usage, ...(quota ? { quota } : {}) });
          } catch (error) {
            const incompatibleJson = jsonMode && [400, 422].includes(error.data?.upstreamStatus);
            const invalidResponse = ["AI_INVALID_GRADE", "AI_UPSTREAM_ERROR"].includes(error.code);
            if (!incompatibleJson && !invalidResponse && !(error.retryable && !speaking)) throw error;
            if (attempt === maxAttempts) throw invalidResponse ? invalidGrade() : error;
            if (incompatibleJson) jsonMode = false;
            if (invalidResponse) {
              messages[0].content = prompt.system +
                "\n上次未得到完整可用的评分。请优先输出完整 scores、rewrite 和 improvementChecklist，再添加简洁且逐字匹配的批注。";
            }
          }
        }
      }
      throw missing("找不到 AI 接口");
    } catch (error) {
      if (signal.aborted || res.destroyed) { status = "AI_CANCELLED"; return; }
      const e = error instanceof AiError ? error : new AiError(500, "AI_INTERNAL_ERROR", "AI 请求处理失败");
      status = e.code;
      const retryAfter = e.data?.retryAfter;
      const data = { code: e.code, msg: e.message, ...(e.data ? { data: e.data } : {}),
        ...(retryAfter !== undefined ? { retryAfter } : {}), ...(usage ? { usage } : {}) };
      if (res.headersSent) { sendEvent(res, "error", data); return res.end(); }
      if (retryAfter !== undefined) res.setHeader("Retry-After", String(retryAfter));
      return json(e.status, data);
    } finally {
      res.off("close", disconnect);
      // 日志不写请求/响应正文、配置 ID、URL、密钥或提供方的错误详情。
      if (operation) { try { this.store.log(operation, status, inputLength, Date.now() - start, usage, droppedAnnotations); } catch {} }
    }
  }

  prepareStream(path, body) {
    let prompt;
    if (path === "/ai/chat") {
      const input = inputMessages(body);
      return { ...input, system: body.system == null ? input.system : field(body.system, "system", MAX_TEXT, { optional: true, preserve: true }) };
    }
    if (path === "/ai/vocab/assist") {
      const word = field(body.word, "word", 150);
      if (typeof body.type !== "string" || !Object.hasOwn(VOCAB_TASKS, body.type)) throw invalid("无效的单词辅助类型");
      const reviewWords = body.words ?? [];
      if (!Array.isArray(reviewWords) || reviewWords.length > 50) throw invalid("words 必须是最多 50 个词的数组");
      prompt = vocabPrompt(word, body.type, reviewWords.map((w) => field(w, "word", 150)));
    } else {
      const resultId = id(body.resultId, "resultId");
      const review = this.getReview(resultId);
      if (!review) throw missing("找不到该阅读或听力作答");
      prompt = path === "/ai/explain" ? explainPrompt(review, id(body.questionId, "questionId")) : summaryPrompt(review, resultId);
    }
    return { ...prompt, messages: [{ role: "user", content: prompt.user }] };
  }
}
