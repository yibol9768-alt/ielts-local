// 没交卷的组卷 / 整套模考（qa-1208-B）：草稿存在 trainer.exam.v1:composition-<id>，原来退出后没有入口能回去。
// 题库页列出来，可以继续或放弃；整套模考按专辑记住上次的组卷，再点「整套做」先接着做。
import { clearDraft, readDraft, type Draft } from "@/lib/drafts";

export interface CompDraft { compId: string; channel: string; parts: string[]; answered: number; savedAt: number; timer: Draft["timer"] }
const PREFIX = "trainer.exam.v1:composition-";
export function compDrafts(): CompDraft[] {
  const out: CompDraft[] = [];
  let keys: string[] = [];
  try { keys = Object.keys(localStorage).filter((k) => k.startsWith(PREFIX)); } catch { return out; }
  for (const k of keys) {
    const compId = k.slice(PREFIX.length);
    const d = readDraft(`composition-${compId}`);
    if (!d) continue;
    const answered = Object.values(d.answers || {}).filter((v) => String(v ?? "").trim()).length;
    if (!answered && !(d.annotations || []).length && !d.timer) continue; // 只点开过、没作答也没开始计时的不算（和 readDraft 同一口径）
    out.push({ compId, channel: d.channel, parts: d.parts || [], answered, savedAt: d.savedAt || 0, timer: d.timer });
  }
  return out.sort((a, b) => b.savedAt - a.savedAt);
}
export const dropCompDraft = (compId: string) => clearDraft(`composition-${compId}`);

// 整套模考：专辑 → 上次为它建的组卷
const MOCK_KEY = "trainer.mock.comp.v1";
function mockMap(): Record<string, string> { try { return JSON.parse(localStorage.getItem(MOCK_KEY) || "{}"); } catch { return {}; } }
export function mockComp(albumId: string): string | null {
  const id = mockMap()[albumId];
  return id && readDraft(`composition-${id}`) ? id : null;
}
export function rememberMockComp(albumId: string, compId: string) {
  const m = mockMap(); m[albumId] = compId;
  try { localStorage.setItem(MOCK_KEY, JSON.stringify(m)); } catch { /* */ }
}
/** 剩余时间文字：计时模式按草稿算（离开的时间不计） */
export function remainText(t: Draft["timer"], savedAt: number): string {
  if (!t || t.mode !== "timed") return "";
  const used = ((t.pausedAt ?? savedAt) - t.startedAt - t.pausedMs) / 1000;
  const left = Math.round(t.durationMin * 60 - Math.max(0, used));
  return left > 0 ? `剩 ${Math.ceil(left / 60)} 分` : "已超时";
}
