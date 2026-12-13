// localapp: trainer.ai.probe(accessCode)——设置页、首次使用向导「先验证再保存」访问码用。
// 用给定的码请求题库的 /v1/ai/status，不读写已保存的访问码；结果和错误里都不带访问码本身。
import { AiUpstream } from "./upstream.js";

const PROBE_TIMEOUT_MS = 15_000;

/**
 * 返回 { ok: true, status: "ready" | "unavailable", capabilities }：码有效（status 为 unavailable 表示码对、AI 暂时不能用）；
 * 或 { ok: false, code, message, error }：ACCESS_CODE_INVALID 码不对、AI_NEEDS_ACCESS_CODE 没填、AI_TIMEOUT 超时、其他为服务不可用。
 * message 是约定字段；error 是同一段文字，留给早先按 error 读的调用方（lib/firstrun.ts）。
 */
const failure = (code, message) => ({ ok: false, code, message, error: message });
export async function probeAi(input, upstream = new AiUpstream(), timeoutMs = PROBE_TIMEOUT_MS) {
  try {
    const r = await upstream.probe(input?.accessCode, AbortSignal.timeout(timeoutMs));
    return { ok: true, status: r.status, capabilities: r.capabilities };
  } catch (e) {
    if (e?.name === "TimeoutError" || e?.name === "AbortError") return failure("AI_TIMEOUT", "连接内置 AI 超时，请稍后重试");
    return failure(typeof e?.code === "string" ? e.code : "AI_UNAVAILABLE", e?.message || "暂时连不上内置 AI");
  }
}
