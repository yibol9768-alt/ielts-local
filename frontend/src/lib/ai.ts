// 本地后端 AI 接口（/ai/*，契约见 localapp/app/dist-electron/main/ai/API.md）。
// 12-07 起为「内置 AI」：主进程把请求转给题库服务的 /v1/ai/*，凭已保存的访问码使用；客户端没有模型地址和密钥，也不再有自定义接口设置。
import { reactive } from "vue";
import { MEDIA_ORIGIN } from "./api";

const BASE = `${MEDIA_ORIGIN}/ai`;
export class AiError extends Error { constructor(msg: string, public code: string, public status = 0, public data?: any) { super(msg); } }
export interface Usage { promptTokens?: number; completionTokens?: number; totalTokens?: number; estimated?: boolean; costEstimate?: { amount: number; currency: string } | null }

/** ready 已启用；needs_code 没填访问码；invalid_code 访问码无效；rate_limited 限流；unavailable 服务暂时不可用 */
export type AiStatus = "checking" | "ready" | "needs_code" | "invalid_code" | "rate_limited" | "unavailable";
export interface AiCaps { chat: boolean; transcribe: boolean; vision: boolean }
export const aiState = reactive({
  checked: false, status: "checking" as AiStatus, configured: false,
  caps: { chat: true, transcribe: true, vision: true } as AiCaps,
  retryAfter: 0, message: "", mock: false, codeDialog: false
});

const CODE_STATUS: Record<string, AiStatus> = {
  AI_NEEDS_ACCESS_CODE: "needs_code", AI_NOT_CONFIGURED: "needs_code", ACCESS_CODE_REQUIRED: "needs_code",
  ACCESS_CODE_INVALID: "invalid_code", AI_ACCESS_CODE_INVALID: "invalid_code",
  AI_RATE_LIMITED: "rate_limited", RATE_LIMITED: "rate_limited",
  AI_UNAVAILABLE: "unavailable", NETWORK: "unavailable"
};
const retrySecs = (e: AiError | any) => Number(e?.data?.retryAfter ?? e?.data?.retryAfterSeconds ?? e?.retryAfter ?? 0) || 0;
/** 能力不可用（如服务端还不能转写/识别图片） */
export const isCapMissing = (e: any) => /CAPABILITY|NOT_SUPPORTED|UNSUPPORTED|TRANSCRIBE_UNAVAILABLE|VISION_UNAVAILABLE/.test(String(e?.code || ""));
/** 全局状态相关的错误（访问码、限流、不可用）顺带更新 aiState，供各处引导一致 */
export function noteAiError(e: any) {
  const st = CODE_STATUS[String(e?.code || "")];
  if (!st || st === "unavailable" && e?.code === "NETWORK") return;
  aiState.status = st; aiState.configured = false; aiState.retryAfter = retrySecs(e); aiState.checked = true;
  if (st === "rate_limited") { aiState.configured = true; setTimeout(() => { if (aiState.status === "rate_limited") { aiState.status = "ready"; } }, Math.max(5, aiState.retryAfter) * 1000); }
}
/** 统一的中文提示（所有 AI 功能共用） */
export function aiErrorText(e: any, what = "AI"): string {
  const code = String(e?.code || "");
  if (code === "ABORTED") return "已停止";
  const st = CODE_STATUS[code];
  if (st === "needs_code") return `填访问码即可使用${what === "AI" ? " AI" : what}`;
  if (st === "invalid_code") return "访问码不正确或已失效，重新填写后即可使用 AI";
  if (st === "rate_limited") { const n = retrySecs(e); return `用的人有点多，${n ? `${n} 秒后` : "稍后"}再试`; }
  if (code === "AI_UNAVAILABLE") return "AI 服务暂时不可用，请稍后重试";
  if (code === "NETWORK") return "连不上 AI 服务，检查网络后重试";
  if (isCapMissing(e)) return `${what}暂时不可用（服务端还不支持），其他 AI 功能不受影响`;
  return e?.message || "出错了";
}
export function statusText(st = aiState.status) {
  return { checking: "正在检查…", ready: "已启用", needs_code: "需要访问码", invalid_code: "访问码无效", rate_limited: "使用人数较多", unavailable: "暂时不可用" }[st];
}

async function call<T>(method: string, path: string, body?: unknown, raw?: { data: BodyInit; type: string }): Promise<T> {
  const mock = mockError(path);
  if (mock) throw mock;
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      method, cache: "no-store",
      headers: raw ? { "Content-Type": raw.type } : body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: raw ? raw.data : body !== undefined ? JSON.stringify(body) : undefined
    });
  } catch { throw new AiError("本地服务没有响应", "NETWORK"); }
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
  gradeSpeaking: (b: { question: string; transcript: string }) => call<Grade>("POST", "/grade/speaking", b),
  transcribe: (blob: Blob, language = "en") => call<{ text: string; usage: Usage | null }>("POST", `/transcribe?language=${language}&filename=answer.webm`, undefined, { data: blob, type: blob.type || "audio/webm" }),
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
}

// ------------------------------------------------------------ 状态检测
// 1) 新后端：GET /ai/status → {status|state, capabilities, retryAfter?}，或直接返回上面的结构化错误码
// 2) 旧后端（没有 /ai/status，接口没好前）：按是否填了访问码判断；仍带旧的自配接口时视为可用
// 3) 调试模拟：localStorage["trainer.ai.mock"] = ready|needs_code|invalid_code|rate_limited|unavailable，
//    localStorage["trainer.ai.mock.caps"] = "chat" 之类（逗号分隔，缺的能力视为不可用）
function readMock(): { st: AiStatus; caps: AiCaps } | null {
  try {
    const st = localStorage.getItem("trainer.ai.mock") as AiStatus | null;
    if (!st) return null;
    const c = localStorage.getItem("trainer.ai.mock.caps");
    const list = c ? c.split(",").map((x) => x.trim()) : ["chat", "transcribe", "vision"];
    return { st, caps: { chat: list.includes("chat"), transcribe: list.includes("transcribe"), vision: list.includes("vision") } };
  } catch { return null; }
}
function mockError(path: string): AiError | null {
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
  Object.assign(aiState, { status: st, configured: st === "ready" || st === "rate_limited", checked: true, message: "", retryAfter: 0 }, extra);
}
let checking: Promise<void> | null = null;
export function refreshAi(): Promise<void> {
  if (checking) return checking;
  checking = (async () => {
    const m = readMock();
    if (m) { set(m.st, { caps: m.caps, mock: true, retryAfter: m.st === "rate_limited" ? 30 : 0 }); return; }
    // 没填访问码就不必问服务（避免一次注定 401 的请求）
    try { const cfg = await window.trainer?.bank.getConfig(); if (cfg && !cfg.accessCode) { set("needs_code"); return; } } catch { /* 无桥：继续问 */ }
    try {
      const d = await call<any>("GET", "/status");
      const raw = String(d?.status || d?.state || (d?.enabled === false || d?.available === false ? "unavailable" : "ready")).toLowerCase();
      const st: AiStatus = /needs|missing|required|no_code/.test(raw) ? "needs_code" : /invalid/.test(raw) ? "invalid_code" : /rate|limit|busy/.test(raw) ? "rate_limited" : /unavail|down|error|off/.test(raw) ? "unavailable" : "ready";
      set(st, { caps: capsOf(d?.capabilities), retryAfter: Number(d?.retryAfter) || 0, message: d?.message || d?.msg || "" });
    } catch (e: any) {
      const st = CODE_STATUS[String(e?.code || "")];
      if (st && e.code !== "NETWORK") { set(st, { retryAfter: retrySecs(e) }); return; }
      if (e?.status === 404 || e?.code === "404" || e?.code === "NOT_FOUND") { await legacy(); return; }
      set("unavailable", { message: e?.message || "" });
    }
  })().finally(() => { checking = null; });
  return checking;
}
async function legacy() {
  // 旧版主进程：AI 还是自配接口。访问码为空 → 需要访问码；否则看旧配置是否存在
  let code = "";
  try { code = (await window.trainer?.bank.getConfig())?.accessCode || ""; } catch { /* 无桥（浏览器调试） */ }
  if (!code) { set("needs_code"); return; }
  try {
    const r = await fetch(`${BASE}/configs`, { cache: "no-store" }).then((x) => x.json());
    set(String(r?.code) === "200" && r.data?.configs?.length ? "ready" : "unavailable", { message: "内置 AI 服务还没有接好" });
  } catch { set("unavailable"); }
}
export function openAccessCode() { aiState.codeDialog = true; }

/** SSE 流：逐段回调文本；返回 meta 与 done 的数据。出错时抛 AiError。 */
export async function stream(path: string, body: unknown, h: { onMeta?: (m: any) => void; onDelta: (t: string) => void; signal?: AbortSignal }) {
  const mock = mockError(path);
  if (mock) { noteAiError(mock); throw mock; }
  let res: Response;
  try { res = await fetch(BASE + path, { method: "POST", headers: { "Content-Type": "application/json", Accept: "text/event-stream" }, body: JSON.stringify(body), signal: h.signal }); }
  catch (e: any) { if (h.signal?.aborted) throw new AiError("已停止", "ABORTED"); throw new AiError("本地服务没有响应", "NETWORK"); }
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
export function usageText(u?: Usage | null) {
  if (!u) return "";
  const t = u.totalTokens ? `${u.totalTokens}${u.estimated ? "≈" : ""} tokens` : "";
  const c = u.costEstimate ? ` · 约 ${u.costEstimate.amount.toFixed(4)} ${u.costEstimate.currency}` : "";
  return t + c;
}
