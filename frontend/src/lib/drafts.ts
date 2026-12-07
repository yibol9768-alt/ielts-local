import type { Annotation } from "./types";
// 未交卷进度（本机 localStorage，单用户）：答案、书签、批注、当前 Part/题、计时
export interface TimerState { mode: "timed" | "untimed" | "manual" | "auto_audio"; durationMin: number; startedAt: number; pausedMs: number; pausedAt: number | null; pauseCount: number; overtime: boolean }
export interface Draft {
  v: 1; unitId: string; channel: string; title?: string; answers: Record<string, string>; bookmarks: Record<string, boolean>;
  annotations: Annotation[]; partIdx: number; currentQ: string | null; timer: TimerState | null; savedAt: number; split?: number;
}
const key = (unitId: string) => `trainer.exam.v1:${unitId}`;
export function readDraft(unitId: string): Draft | null {
  try { const d = JSON.parse(localStorage.getItem(key(unitId)) || "null"); return d && d.v === 1 ? d : null; } catch { return null; }
}
export function writeDraft(d: Draft) { try { localStorage.setItem(key(d.unitId), JSON.stringify({ ...d, savedAt: Date.now() })); } catch { /* 空间满 */ } }
export function clearDraft(unitId: string) { try { localStorage.removeItem(key(unitId)); } catch { /* */ } }
export function draftSummary(unitId: string): { answered: number; lastQ: string | null; savedAt: number } | null {
  const d = readDraft(unitId);
  if (!d) return null;
  const answered = Object.values(d.answers || {}).filter((v) => String(v ?? "").trim()).length;
  if (!answered && !(d.annotations || []).length && !d.timer) return null;
  return { answered, lastQ: d.currentQ, savedAt: d.savedAt };
}
