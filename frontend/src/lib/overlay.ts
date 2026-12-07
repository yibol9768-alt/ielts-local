import { reactive } from "vue";

export interface Toast { id: number; text: string; kind: "info" | "ok" | "error"; action?: { label: string; run: () => void } }
export const toasts = reactive<Toast[]>([]);
let seq = 0;
export function toast(text: string, kind: Toast["kind"] = "info", opts: { ms?: number; action?: Toast["action"] } = {}) {
  const t: Toast = { id: ++seq, text, kind, action: opts.action };
  toasts.push(t);
  setTimeout(() => { const i = toasts.findIndex((x) => x.id === t.id); if (i >= 0) toasts.splice(i, 1); }, opts.ms ?? (kind === "error" ? 5000 : 2800));
}

export interface ConfirmReq { id: number; title: string; body?: string; ok: string; cancel?: string; danger?: boolean; resolve: (v: boolean) => void }
export const confirms = reactive<ConfirmReq[]>([]);
export function confirmDialog(o: { title: string; body?: string; ok?: string; cancel?: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => confirms.push({ id: ++seq, title: o.title, body: o.body, ok: o.ok || "确定", cancel: o.cancel ?? "取消", danger: o.danger, resolve }));
}
