import { api, mediaUrl } from "./api";
import { kvGet, kvSet } from "./kv";
import type { Grade } from "./ai";

export interface WUnitRow { id: string; albumId: string; title: string; titleZh?: string; cardBodyText?: string; writingTaskType?: string; writingTaskTypeLabel?: string; materialThumbnail?: { thumbnailUrl?: string; url?: string } | string | null; displayOrder?: number }
export interface WAlbum { id: string; title: string; unitCount?: number }
export interface WRef { chartSummary?: string; outlineZh?: string[]; modelEssays?: { band?: string; text: string; wordCount?: number }[]; analysisZh?: string; expressions?: { en: string; zh: string; note?: string }[] }
export interface WPart { reference?: WRef | null; id: string; partNum?: string; description?: string; articleJson?: string | null; assets?: { url: string; mimeType?: string; displayOrder?: number }[]; groups?: { questions?: { prompt?: string; question?: string }[] }[]; writingTaskType?: string; writingTaskTypeLabel?: string }
export interface WUnit { unit: { id: string; albumId: string; title: string; titleZh?: string }; parts: WPart[] }
export interface WRecord { attemptId: string; unitId: string; title: string; task: "task1" | "task2"; words: number; at: string; elapsed: number; band?: number | null }

export const thumbOf = (u: WUnitRow) => { const t = u.materialThumbnail; return mediaUrl(typeof t === "string" ? t : t?.thumbnailUrl || t?.url || null); };
export const taskOf = (p?: WPart | WUnitRow) => (/^task1/.test(String(p?.writingTaskType || "")) || /Part 1/.test(String((p as WPart)?.partNum || "")) ? "task1" : "task2");
export function promptText(p: WPart): string {
  let aj: any = p.articleJson; if (typeof aj === "string") { try { aj = JSON.parse(aj); } catch { aj = null; } }
  const paras = (aj?.segments || []).map((s: any) => (s.sentences || []).map((x: any) => x.text).join(" ")).filter(Boolean);
  if (paras.length) return paras.join("\n\n");
  const q = (p.groups || []).flatMap((g) => g.questions || []).map((q) => q.prompt || q.question).filter(Boolean);
  return q.join("\n\n");
}
export const images = (p: WPart) => [...(p.assets || [])].filter((a) => /image|png|jpe?g|gif|webp/i.test(a.mimeType || a.url)).sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0)).map((a) => mediaUrl(a.url)!);
// 词＝字母或数字开头结尾、中间可带连字符或撇号（well-known、don't 算 1 个）；单独的标点（---、'）不算
export const countWords = (t: string) => (t.match(/[A-Za-z0-9]+(?:[’'-][A-Za-z0-9]+)*/g) || []).length;
/** Task 1 改卷时交给 AI 的图表数据：优先用题包参考里的图表文字转写（可核对考生报的数字） */
export const chartText = (p: WPart) => (p.reference?.chartSummary || "").trim().slice(0, 12000);
export async function albums() { const r = await api.get<{ list?: WAlbum[]; albums?: WAlbum[] }>("/practice/v1/units/writing/albums"); return r?.list || r?.albums || []; }
export async function albumUnits(id: string) { const r = await api.get<{ list?: WUnitRow[]; units?: WUnitRow[]; taskTypeTabs?: { code: string; label: string; count: number }[] }>(`/practice/v1/units/writing/albums/${id}/units`); return { list: r?.list || r?.units || [], tabs: r?.taskTypeTabs || [] }; }
export const getUnit = (id: string) => api.get<WUnit>(`/practice/v1/units/writing/${id}`);
export const history = () => kvGet<WRecord[]>("writing-history", []);
export async function addHistory(r: WRecord) { const h = await history(); h.unshift(r); await kvSet("writing-history", h.slice(0, 500)); }
export async function setBand(attemptId: string, band: number) { const h = await history(); const x = h.find((r) => r.attemptId === attemptId); if (x) { x.band = band; await kvSet("writing-history", h); } }
export const getGrade = (attemptId: string) => kvGet<Grade | null>(`writing-grade:${attemptId}`, null);
export const saveGrade = (attemptId: string, g: Grade) => kvSet(`writing-grade:${attemptId}`, g);
export const hasRef = (p?: WPart | null) => { const r = p?.reference; return !!r && !!(r.modelEssays?.length || r.outlineZh?.length || r.analysisZh || r.chartSummary || r.expressions?.length); };
