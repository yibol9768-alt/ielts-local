// 前端小块状态，存本地后端 /local/kv/<key>（写作记录、AI 改卷结果、口语记录等）
import { api } from "./api";
import type { DesktopKvMeta } from "./speakingSession";

export interface KvGetOptions {
  strict?: boolean;
  query?: Record<string, string | number | boolean | undefined | null>;
  onMeta?: (meta: DesktopKvMeta | null) => void;
}

export async function kvGet<T>(key: string, d: T, opts?: KvGetOptions): Promise<T> {
  const query = opts?.query;
  const hasQuery = !!query && Object.values(query).some((v) => v !== undefined && v !== null && v !== "");
  try {
    const r = await api.get<{ value: T | null; _kvMeta?: DesktopKvMeta | null }>(
      `/local/kv/${encodeURIComponent(key)}`,
      hasQuery ? query : undefined
    );
    opts?.onMeta?.(r?._kvMeta && typeof r._kvMeta === "object" ? r._kvMeta : null);
    return (r?.value ?? d) as T;
  } catch (err) {
    if (opts?.strict) throw err;
    return d;
  }
}

export function kvSet(key: string, value: unknown, guard?: Record<string, unknown>) {
  const body = guard && typeof guard === "object" ? { value, ...guard } : { value };
  return api.put(`/local/kv/${encodeURIComponent(key)}`, body);
}
