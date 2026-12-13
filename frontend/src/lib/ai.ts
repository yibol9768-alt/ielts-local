import { SUPPORT_CONTACT } from "./support";
// 本地后端 AI 接口（/ai/*，契约见 localapp/app/dist-electron/main/ai/API.md）。
// 12-07 起为「内置 AI」：主进程把请求转给题库服务的 /v1/ai/*；客户端没有模型地址和密钥，也不再有自定义接口设置。
// 0.3.0 起 AI 凭账号使用（lib/auth.ts，LOGIN-UI-SPEC §2.3、§5、§6.2）；旧访问码只在 30 天过渡期内继续可用。
import { reactive } from "vue";
import { API_BASE, MEDIA_ORIGIN } from "./api";
import { IS_WEB, WEB_API, requestId, webFetch } from "../web/session";
import { fmtDuration } from "./format";
import { authState, initAuth, noteQuota, noteQuotaExceeded, onAuthChange, openAuth, refreshAccount } from "./auth";
import { exhaustedText } from "./quota";
import { toast } from "./overlay";

const BASE = IS_WEB ? `${API_BASE}/ai` : `${MEDIA_ORIGIN}/ai`;
/** 网页版：经站点会话（自动刷新 Cookie）；POST 带 X-AI-Request-Id，断网重试用同一个 ID，服务端不会重复扣额度 */
async function aiFetch(url: string, init: RequestInit, aiId?: string): Promise<Response> {
  if (!IS_WEB) return fetch(url, init);
  const headers = { ...(init.headers as Record<string, string> || {}), ...(aiId ? { "X-AI-Request-Id": aiId } : {}) };
  try { return await webFetch(url.slice(WEB_API.length), { ...init, headers }, { timeout: 180000 }); }
  catch (e: any) {
    if (e?.code === "ABORTED") throw e;
    if (!aiId || e?.code !== "NETWORK" || init.body instanceof ReadableStream) throw new TypeError("network");
    return webFetch(url.slice(WEB_API.length), { ...init, headers }, { timeout: 180000 }).catch(() => { throw new TypeError("network"); });
  }
}
/** 录音的实际格式 → 文件名（Safari 录 MP4/AAC，Chrome 录 WebM） */
export function audioFileName(type: string) {
  const t = (type || "").split(";")[0].trim().toLowerCase();
  return t === "audio/mp4" || t === "video/mp4" || t === "audio/x-m4a" ? "answer.m4a" : t === "audio/aac" ? "answer.aac" : t === "audio/ogg" ? "answer.ogg" : t === "audio/wav" ? "answer.wav" : "answer.webm";
}
export class AiError extends Error { constructor(msg: string, public code: string, public status = 0, public data?: any) { super(code === "ACCOUNT_DISABLED" ? `该账号已被停用。如有疑问，请联系人工客服。\n${SUPPORT_CONTACT}` : msg); } }
export interface Usage { promptTokens?: number; completionTokens?: number; totalTokens?: number; estimated?: boolean; costEstimate?: { amount: number; currency: string } | null }

/**
 * ready 已启用（账号）；legacy 已启用（过渡期旧访问码）；needs_login 需要登录（含登录已失效）；legacy_retired 旧访问码已停用；
 * quota_exceeded 某类额度用完（只在单个 AI 面板里显示，不改全局状态）；rate_limited 限流；unavailable 服务暂时不可用；offline 离线。
 * needs_code / invalid_code 只留给旧外壳（没有账号桥）的访问码模式。
 */
export type AiStatus = "checking" | "ready" | "legacy" | "needs_login" | "legacy_retired" | "quota_exceeded" | "needs_code" | "invalid_code" | "rate_limited" | "unavailable" | "offline";
export interface AiCaps { chat: boolean; transcribe: boolean; vision: boolean }
export const aiState = reactive({
  checked: false, status: "checking" as AiStatus, configured: false,
  caps: { chat: true, transcribe: true, vision: true } as AiCaps,
  retryAfter: 0, message: "", mock: false
});

const CODE_STATUS: Record<string, AiStatus> = {
  AI_LOGIN_REQUIRED: "needs_login", LOGIN_REQUIRED: "needs_login", TOKEN_INVALID: "needs_login", access_code_required: "needs_login",
  AI_LEGACY_RETIRED: "legacy_retired", ACCESS_CODE_RETIRED: "legacy_retired",
  AI_QUOTA_EXCEEDED: "quota_exceeded",
  AI_NEEDS_ACCESS_CODE: "needs_code", AI_NOT_CONFIGURED: "needs_code", ACCESS_CODE_REQUIRED: "needs_code",
  ACCESS_CODE_INVALID: "invalid_code", AI_ACCESS_CODE_INVALID: "invalid_code",
  AI_RATE_LIMITED: "rate_limited", RATE_LIMITED: "rate_limited",
  AI_UNAVAILABLE: "unavailable", NETWORK: "unavailable", AI_OFFLINE: "offline"
};
/** 有账号桥时，旧的“需要访问码”类错误一律按“需要登录”处理（不再引导填访问码） */
const accountMode = () => authState.supported;
function statusOfCode(code: string): AiStatus | undefined {
  const st = CODE_STATUS[code];
  if (accountMode() && (st === "needs_code" || st === "invalid_code")) return authState.legacy.has && st === "invalid_code" ? "invalid_code" : "needs_login";
  return st;
}
/** 需要登录（含旧外壳的“需要访问码”）：AI 入口点了就弹登录 / 填码窗口 */
export const needsLogin = (st = aiState.status) => st === "needs_login" || st === "legacy_retired" || st === "needs_code" || st === "invalid_code";
const retrySecs = (e: AiError | any) => Math.ceil(Number(e?.data?.retryAfter ?? e?.data?.retryAfterSeconds ?? e?.retryAfter ?? 0) || 0);
/** 能力不可用（如服务端还不能转写/识别图片） */
export const isCapMissing = (e: any) => /CAPABILITY|NOT_SUPPORTED|UNSUPPORTED|TRANSCRIBE_UNAVAILABLE|VISION_UNAVAILABLE/.test(String(e?.code || ""));
/** 全局状态相关的错误（访问码、限流、不可用）顺带更新 aiState，供各处引导一致 */
export function noteAiError(e: any) {
  const st = statusOfCode(String(e?.code || ""));
  if (!st || st === "unavailable" && e?.code === "NETWORK") return;
  // 额度用完只影响这一类 AI：本地置 0、首次归零提示一次，不改全局状态（其他类照常可用）
  if (st === "quota_exceeded") { noteQuotaExceeded(e?.data || {}); onceExhaustedToast(); return; }
  aiState.status = st; aiState.configured = false; aiState.retryAfter = retrySecs(e); aiState.checked = true;
  if (st === "legacy_retired") authState.legacy = { ...authState.legacy, retired: true };
  if (st === "rate_limited") { aiState.configured = true; setTimeout(() => { if (aiState.status === "rate_limited") { aiState.status = "ready"; } }, Math.max(5, aiState.retryAfter) * 1000); }
}
/** 统一的中文提示（所有 AI 功能共用） */
let exhaustedToasted = "";
function onceExhaustedToast() {
  const day = authState.quota?.resetAt || new Date().toDateString();
  if (exhaustedToasted === day) return; exhaustedToasted = day;
  toast("今天的 AI 额度已用完，北京时间 0 点重置。", "info");
}
export function aiErrorText(e: any, what = "AI"): string {
  const code = String(e?.code || "");
  if (code === "ABORTED") return "已停止";
  const st = statusOfCode(code);
  if (st === "needs_login") return authState.status === "expired" ? "登录已失效，请重新登录后继续使用 AI。" : "登录后即可使用 AI。";
  if (st === "legacy_retired") return "访问码已停用，请登录账号使用 AI。";
  if (st === "quota_exceeded") return exhaustedText(e?.data);
  if (st === "offline") return "离线了。AI 需要联网才能用，已装题包的练习、录音回放、单词和计划都可以照常使用。";
  if (st === "needs_code") return `填访问码即可使用${what === "AI" ? " AI" : what}`;
  if (st === "invalid_code") return "访问码不正确或已失效，重新填写后即可使用 AI";
  if (st === "rate_limited") { const n = retrySecs(e); return `用的人有点多，${n ? `${fmtDuration(n)}后` : "稍后"}再试`; }
  if (code === "AI_UPLOAD_TIMEOUT") return "网速较慢，上传超时，请稍后重试或换个网络";
  if (code === "AI_UNAVAILABLE") return "AI 服务暂时不可用，请稍后重试";
  if (code === "NETWORK") return "连不上 AI 服务，检查网络后重试";
  if (code === "AI_BODY_TOO_LARGE") return "文件太大，换一个小一点的再试";
  if (code === "AI_INVALID_REQUEST") return "这次请求没能处理，请重试或缩短内容";
  if (isCapMissing(e)) return `${what}暂时不可用（服务端还不支持），其他 AI 功能不受影响`;
  return e?.message || "出错了";
}
export function statusText(st = aiState.status) {
  return { checking: "正在检查…", ready: "已启用", legacy: "已启用（旧访问码）", needs_login: authState.status === "expired" ? "登录已失效" : "需要登录", legacy_retired: "访问码已停用", quota_exceeded: "额度已用完", needs_code: "需要访问码", invalid_code: "访问码无效", rate_limited: "使用人数较多", unavailable: "暂时不可用", offline: "离线" }[st];
}

async function call<T>(method: string, path: string, body?: unknown, raw?: { data: BodyInit; type: string }): Promise<T> {
  const mock = mockError(path);
  if (mock) throw mock;
  let res: Response;
  try {
    res = await aiFetch(BASE + path, {
      method, cache: "no-store",
      headers: raw ? { "Content-Type": raw.type } : body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: raw ? raw.data : body !== undefined ? JSON.stringify(body) : undefined
    }, method === "POST" ? requestId() : undefined);
  } catch { throw new AiError(IS_WEB ? "连不上服务器，请检查网络后重试" : "本地服务没有响应", "NETWORK"); }
  const j = await res.json().catch(() => null);
  if (!j || String(j.code) !== "200") {
    const ra = Number(res.headers.get("retry-after")) || undefined;
    const err = new AiError(j?.msg || `AI 接口返回 ${res.status}`, j?.code || String(res.status), res.status, { ...(j?.data || {}), ...(ra && !j?.data?.retryAfter ? { retryAfter: ra } : {}) });
    noteAiError(err); throw err;
  }
  return j.data as T;
}
export const ai = {
  status: () => call<any>("GET", "/status"),
  conversations: (scope: string) => call<{ conversations: { id: string; scope: string; updatedAt: string }[] }>("GET", `/conversations?scope=${encodeURIComponent(scope)}`),
  conversation: (id: string) => call<{ id: string; messages: { role: string; content: string }[] }>("GET", `/conversations/${id}`),
  gradeWriting: (b: { task: "task1" | "task2"; question: string; answerText: string; chartDescription?: string }) => call<Grade>("POST", "/grade/writing", b),
  /** mode = "transcript"：整段练习记录（0.3.1 外壳起有专用提示词；旧外壳忽略该字段，按单题口语评分处理） */
  gradeSpeaking: (b: { question: string; transcript: string; mode?: "transcript" }) => call<Grade>("POST", "/grade/speaking", b),
  transcribe: (blob: Blob, language = "en") => call<{ text: string; usage: Usage | null }>("POST", `/transcribe?language=${language}&filename=${audioFileName(blob.type)}`, undefined, { data: blob, type: (blob.type || "audio/webm").split(";")[0] }),
  ocr: (file: File) => call<{ text: string; requiresConfirmation: boolean }>("POST", `/vision-ocr?filename=${encodeURIComponent(file.name)}`, undefined, { data: file, type: file.type })
};
export interface Grade {
  scores: Record<string, number | null>; overallBand: number;
  annotations: { start: number; end: number; type: string; comment: string; suggestion: string }[];
  rewrite: string; improvementChecklist: string[]; limitations: string[]; disclaimer: string; usage?: Usage;
  criterionFeedback?: Record<string, { band: number; comment: string; nextBandAction?: string; evidence?: string }>;
  confidence?: { level?: number; lower: number | null; upper: number | null; calibrationSize?: number; method?: string };
  /** 后端新增的估分范围（名字未定，几种写法都认；见 lib/band.ts） */
  bandRange?: { low?: number; high?: number; lower?: number; upper?: number } | [number, number] | null;
  anchorsCompared?: { band: number; comparison: string }[];
  /** 口语整段记录模式（mode = "transcript"）才有 */
  mode?: "transcript"; pronunciationInferred?: boolean; strengths?: string[];
}

// ------------------------------------------------------------ 状态检测
// 1) 新后端：GET /ai/status → {status|state, capabilities, retryAfter?}，或直接返回上面的结构化错误码
// 2) 旧后端（没有 /ai/status，接口没好前）：按是否填了访问码判断；仍带旧的自配接口时视为可用
// 3) 调试模拟：localStorage["trainer.ai.mock"] = ready|needs_code|invalid_code|rate_limited|unavailable，
//    localStorage["trainer.ai.mock.caps"] = "chat" 之类（逗号分隔，缺的能力视为不可用）
function readMock(): { st: AiStatus; caps: AiCaps } | null {
  if (!import.meta.env.DEV) return null;
  try {
    const st = localStorage.getItem("trainer.ai.mock") as AiStatus | null;
    if (!st) return null;
    const c = localStorage.getItem("trainer.ai.mock.caps");
    const list = c ? c.split(",").map((x) => x.trim()) : ["chat", "transcribe", "vision"];
    return { st, caps: { chat: list.includes("chat"), transcribe: list.includes("transcribe"), vision: list.includes("vision") } };
  } catch { return null; }
}
function mockError(path: string): AiError | null {
  if (!import.meta.env.DEV) return null;
  const m = readMock(); if (!m) return null;
  if (m.st === "needs_code") return new AiError("需要访问码", "AI_NEEDS_ACCESS_CODE", 401);
  if (m.st === "invalid_code") return new AiError("访问码无效", "ACCESS_CODE_INVALID", 403);
  if (m.st === "rate_limited") return new AiError("限流", "AI_RATE_LIMITED", 429, { retryAfter: 30 });
  if (m.st === "unavailable") return new AiError("不可用", "AI_UNAVAILABLE", 503);
  if (/^\/transcribe/.test(path) && !m.caps.transcribe) return new AiError("服务端暂不支持转写", "AI_CAPABILITY_UNAVAILABLE", 501, { capability: "transcribe" });
  if (/^\/vision/.test(path) && !m.caps.vision) return new AiError("服务端暂不支持识别图片", "AI_CAPABILITY_UNAVAILABLE", 501, { capability: "vision" });
  return null;
}
function capsOf(c: any): AiCaps {
  if (Array.isArray(c)) return { chat: c.includes("chat"), transcribe: c.includes("transcribe"), vision: c.includes("vision") || c.includes("ocr") };
  if (c && typeof c === "object") return { chat: c.chat !== false, transcribe: c.transcribe !== false, vision: (c.vision ?? c.ocr) !== false };
  return { chat: true, transcribe: true, vision: true };
}
function set(st: AiStatus, extra: Partial<typeof aiState> = {}) {
  Object.assign(aiState, { status: st, configured: st === "ready" || st === "legacy" || st === "rate_limited", checked: true, message: "", retryAfter: 0 }, extra);
}
let checking: Promise<void> | null = null;
export function refreshAi(): Promise<void> {
  if (checking) return checking;
  checking = (async () => {
    const m = readMock();
    if (m) { set(m.st, { caps: m.caps, mock: true, retryAfter: m.st === "rate_limited" ? 30 : 0 }); return; }
    await initAuth().catch(() => null);
    // 账号模式（§2.3 凭据优先级）：有账号 → 问服务；没账号但有过渡期旧码 → 问服务（legacy）；都没有 → 需要登录，不发注定 401 的请求
    let legacyMode = false;
    if (accountMode()) {
      let a = authState.status as string;
      // 离线后重新联上：按刷新后的账号状态判断（以前沿用旧的 offline，已登录也会被当成「需要登录」）
      if (a === "offline") { await refreshAccount(); a = authState.status as string; if (a === "offline") { set("offline"); return; } }
      if (a !== "signedIn") {
        if (authState.legacy.retired) { set("legacy_retired"); return; }
        if (!authState.legacy.has) { set("needs_login"); return; }
        legacyMode = true;
      }
    } else {
      // 旧外壳：没填访问码就不必问服务
      try { const cfg = await window.trainer?.bank.getConfig(); if (cfg && !((cfg as any).hasAccessCode ?? cfg.accessCode)) { set("needs_code"); return; } } catch { /* 无桥：继续问 */ }
    }
    try {
      const d = await call<any>("GET", "/status");
      const raw = String(d?.status || d?.state || (d?.enabled === false || d?.available === false ? "unavailable" : "ready")).toLowerCase();
      let st: AiStatus = /login/.test(raw) ? "needs_login" : /retired/.test(raw) ? "legacy_retired" : /needs|missing|required|no_code/.test(raw) ? "needs_code" : /invalid/.test(raw) ? "invalid_code" : /rate|limit|busy/.test(raw) ? "rate_limited" : /offline/.test(raw) ? "offline" : /unavail|down|error|off/.test(raw) ? "unavailable" : "ready";
      if (accountMode() && (st === "needs_code" || st === "invalid_code")) st = "needs_login";
      if (st === "ready" && legacyMode) st = "legacy";
      noteQuota(d?.quota);
      set(st, { caps: capsOf(d?.capabilities), retryAfter: Number(d?.retryAfter) || 0, message: d?.message || d?.msg || "" });
    } catch (e: any) {
      const st = statusOfCode(String(e?.code || ""));
      if (st === "quota_exceeded") { set(legacyMode ? "legacy" : "ready"); return; }
      if (st && e.code !== "NETWORK") { set(st, { retryAfter: retrySecs(e) }); return; }
      if (e?.status === 404 || e?.code === "404" || e?.code === "NOT_FOUND") { await legacy(); return; }
      set("unavailable", { message: e?.message || "" });
    }
  })().finally(() => { checking = null; });
  return checking;
}
async function legacy() {
  // 旧版主进程：AI 还是自配接口。访问码为空 → 需要访问码；否则看旧配置是否存在
  // 有账号桥却没有 /ai/status：本地后端与外壳不配套，不能再提示“填访问码”
  if (accountMode()) { set(authState.status === "signedIn" ? "unavailable" : "needs_login", { message: "本地 AI 服务版本不匹配" }); return; }
  let code = "";
  try { code = (await window.trainer?.bank.getConfig())?.accessCode || ""; } catch { /* 无桥（浏览器调试） */ }
  if (!code) { set("needs_code"); return; }
  try {
    const r = await fetch(`${BASE}/configs`, { cache: "no-store" }).then((x) => x.json());
    set(String(r?.code) === "200" && r.data?.configs?.length ? "ready" : "unavailable", { message: "内置 AI 服务还没有接好" });
  } catch { set("unavailable"); }
}
/** AI 入口的统一引导：有账号桥 → 登录弹窗；旧外壳 → 弹窗里退回填访问码（AuthDialog 内部判断） */
export function openAccessCode() { openAuth("login"); }
// 登录、退出、失效、离线恢复：重新判断 AI 状态
onAuthChange(() => { refreshAi(); });

/** SSE 流：逐段回调文本；返回 meta 与 done 的数据。出错时抛 AiError。 */
export async function stream(path: string, body: unknown, h: { onMeta?: (m: any) => void; onDelta: (t: string) => void; signal?: AbortSignal }) {
  const mock = mockError(path);
  if (mock) { noteAiError(mock); throw mock; }
  let res: Response;
  try { res = await aiFetch(BASE + path, { method: "POST", headers: { "Content-Type": "application/json", Accept: "text/event-stream" }, body: JSON.stringify(body), signal: h.signal }); }
  catch (e: any) { if (h.signal?.aborted) throw new AiError("已停止", "ABORTED"); throw new AiError(IS_WEB ? "连不上服务器，请检查网络后重试" : "本地服务没有响应", "NETWORK"); }
  if (!res.ok || !(res.headers.get("content-type") || "").includes("event-stream")) {
    const j = await res.json().catch(() => null);
    const ra = Number(res.headers.get("retry-after")) || undefined;
    const err = new AiError(j?.msg || `AI 接口返回 ${res.status}`, j?.code || String(res.status), res.status, { ...(j?.data || {}), ...(ra && !j?.data?.retryAfter ? { retryAfter: ra } : {}) });
    noteAiError(err); throw err;
  }
  const reader = res.body!.getReader(); const dec = new TextDecoder(); let buf = ""; let meta: any = null; let done: any = null;
  try {
    for (;;) {
      const { value, done: end } = await reader.read();
      if (end) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        let ev = "message"; const data: string[] = [];
        for (const line of chunk.split("\n")) { if (line.startsWith("event:")) ev = line.slice(6).trim(); else if (line.startsWith("data:")) data.push(line.slice(5).trim()); }
        const d = data.length ? JSON.parse(data.join("\n")) : null;
        if (ev === "meta") { meta = d; h.onMeta?.(d); }
        else if (ev === "delta") h.onDelta(d?.text || "");
        else if (ev === "done") done = d;
        else if (ev === "error") { const err = new AiError(d?.msg || "模型出错", d?.code || "AI_ERROR", 0, d?.data || (d?.retryAfter ? { retryAfter: d.retryAfter } : undefined)); noteAiError(err); throw err; }
      }
    }
  } catch (e: any) { if (h.signal?.aborted) throw new AiError("已停止", "ABORTED"); throw e instanceof AiError ? e : new AiError(String(e?.message || e), "STREAM"); }
  return { meta, done };
}

/** 很小的 Markdown 渲染（转义后再处理粗体、斜体、代码、列表、标题、链接 [句 N](#sentence-N)） */
export { md, plainAi, tidyAiText } from "./mdtext";
/** 商业版 UI 严禁暴露底层 API Token 与 USD 成本；仅在 DEV 控制台记录调试信息 */
export function usageText(u?: Usage | null) {
  if (import.meta.env.DEV && u && (u.totalTokens || u.costEstimate)) {
    const t = u.totalTokens ? `${u.totalTokens}${u.estimated ? "≈" : ""} tokens` : "";
    const c = u.costEstimate ? ` · ~${u.costEstimate.amount.toFixed(4)} ${u.costEstimate.currency}` : "";
    console.debug?.(`[ai:usage] ${t}${c}`);
  }
  return "";
}
