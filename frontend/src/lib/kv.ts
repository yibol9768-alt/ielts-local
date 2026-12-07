// 前端小块状态，存本地后端 /local/kv/<key>（写作记录、AI 改卷结果、口语记录等）
import { api } from "./api";
export async function kvGet<T>(key: string, d: T): Promise<T> { try { const r = await api.get<{ value: T | null }>(`/local/kv/${encodeURIComponent(key)}`); return (r.value ?? d) as T; } catch { return d; } }
export function kvSet(key: string, value: unknown) { return api.put(`/local/kv/${encodeURIComponent(key)}`, { value }); }
