// 本地后端 AI 接口（/ai/*，契约见 localapp/app/dist-electron/main/ai/API.md）。密钥只在主进程里，前端只见掩码。
import { reactive } from "vue";
import { MEDIA_ORIGIN } from "./api";

const BASE = `${MEDIA_ORIGIN}/ai`;
export class AiError extends Error { constructor(msg: string, public code: string, public status = 0, public data?: unknown) { super(msg); } }
export interface AiConfig { id: string; name: string; baseUrl: string; model: string; apiKey?: string; visionModel?: string; transcriptionModel?: string; transcriptionUrl?: string; transcriptionApiKey?: string; inputPricePerMillion?: number | null; outputPricePerMillion?: number | null; currency?: string }
export interface Usage { promptTokens?: number; completionTokens?: number; totalTokens?: number; estimated?: boolean; costEstimate?: { amount: number; currency: string } | null }

export const aiState = reactive({ checked: false, configured: false, configs: [] as AiConfig[] });

async function call<T>(method: string, path: string, body?: unknown, raw?: { data: BodyInit; type: string }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      method, cache: "no-store",
      headers: raw ? { "Content-Type": raw.type } : body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: raw ? raw.data : body !== undefined ? JSON.stringify(body) : undefined
    });
  } catch { throw new AiError("本地服务没有响应", "NETWORK"); }
  const j = await res.json().catch(() => null);
  if (!j || String(j.code) !== "200") throw new AiError(j?.msg || `AI 接口返回 ${res.status}`, j?.code || String(res.status), res.status, j?.data);
  return j.data as T;
}
export const ai = {
  configs: () => call<{ configs: AiConfig[] }>("GET", "/configs"),
  create: (c: Partial<AiConfig>) => call<AiConfig>("POST", "/configs", c),
  update: (id: string, c: Partial<AiConfig>) => call<AiConfig>("PUT", `/configs/${id}`, c),
  remove: (id: string) => call("DELETE", `/configs/${id}`),
  test: (id: string) => call<{ ok: boolean; model: string; usage: Usage }>("POST", `/configs/${id}/test`),
  logs: () => call<{ logs: { at: string; operation: string; status: string; inputLength: number; elapsedMs: number; usage: Usage | null }[] }>("GET", "/logs"),
  clearLogs: () => call("DELETE", "/logs"),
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
}
export async function refreshAi() {
  try { const r = await ai.configs(); aiState.configs = r.configs || []; aiState.configured = aiState.configs.length > 0; }
  catch (e: any) { aiState.configs = []; aiState.configured = false; if (e.code !== "AI_NOT_CONFIGURED") console.warn("ai configs", e.message); }
  aiState.checked = true;
}

/** SSE 流：逐段回调文本；返回 meta 与 done 的数据。出错时抛 AiError。 */
export async function stream(path: string, body: unknown, h: { onMeta?: (m: any) => void; onDelta: (t: string) => void; signal?: AbortSignal }) {
  let res: Response;
  try { res = await fetch(BASE + path, { method: "POST", headers: { "Content-Type": "application/json", Accept: "text/event-stream" }, body: JSON.stringify(body), signal: h.signal }); }
  catch (e: any) { if (h.signal?.aborted) throw new AiError("已停止", "ABORTED"); throw new AiError("本地服务没有响应", "NETWORK"); }
  if (!res.ok || !(res.headers.get("content-type") || "").includes("event-stream")) {
    const j = await res.json().catch(() => null);
    throw new AiError(j?.msg || `AI 接口返回 ${res.status}`, j?.code || String(res.status), res.status);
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
        else if (ev === "error") throw new AiError(d?.msg || "模型出错", d?.code || "AI_ERROR");
      }
    }
  } catch (e: any) { if (h.signal?.aborted) throw new AiError("已停止", "ABORTED"); throw e instanceof AiError ? e : new AiError(String(e?.message || e), "STREAM"); }
  return { meta, done };
}

/** 很小的 Markdown 渲染（转义后再处理粗体、斜体、代码、列表、标题、链接 [句 N](#sentence-N)） */
export function md(src: string): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
  const inline = (s: string) => esc(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<i>$2</i>")
    .replace(/\[([^\]]+)\]\(#sentence-(\d+)\)/g, '<a class="sent-link" data-si="$2">$1</a>')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  const out: string[] = []; let list: "ul" | "ol" | null = null;
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  let table: string[][] | null = null;
  const flushTable = () => { if (!table) return; const rows = table.filter((r) => !r.every((c) => /^:?-{2,}:?$/.test(c.trim()))); out.push(`<table class="md-t">${rows.map((r, i) => `<tr>${r.map((c) => `<${i ? "td" : "th"}>${inline(c.trim())}</${i ? "td" : "th"}>`).join("")}</tr>`).join("")}</table>`); table = null; };
  for (const line of src.split(/\n/)) {
    if (/^\s*\|.*\|\s*$/.test(line)) { close(); (table ||= []).push(line.trim().slice(1, -1).split("|")); continue; }
    flushTable();
    const ol = /^\s*(\d+)[.)]\s+(.*)$/.exec(line), ul = /^\s*[-*•]\s+(.*)$/.exec(line), hd = /^(#{1,4})\s+(.*)$/.exec(line);
    if (ol) { if (list !== "ol") { close(); out.push("<ol>"); list = "ol"; } out.push(`<li>${inline(ol[2])}</li>`); }
    else if (ul) { if (list !== "ul") { close(); out.push("<ul>"); list = "ul"; } out.push(`<li>${inline(ul[1])}</li>`); }
    else if (hd) { close(); out.push(`<h4>${inline(hd[2])}</h4>`); }
    else if (!line.trim()) close();
    else { close(); out.push(`<p>${inline(line)}</p>`); }
  }
  close(); flushTable();
  return out.join("");
}
export function usageText(u?: Usage | null) {
  if (!u) return "";
  const t = u.totalTokens ? `${u.totalTokens}${u.estimated ? "≈" : ""} tokens` : "";
  const c = u.costEstimate ? ` · 约 ${u.costEstimate.amount.toFixed(4)} ${u.costEstimate.currency}` : "";
  return t + c;
}
