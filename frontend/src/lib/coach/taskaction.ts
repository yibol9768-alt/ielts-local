// 今天 / 计划里任务行的主按钮：做完的是「复盘」，做了一部分是「继续」，没做是「开始」。
// 「再练一次」只作为复盘时的次要入口。这里只放纯函数（有单元测试），跳转在 nav.ts。
import type { RouteLocationRaw } from "vue-router";
import type { Task } from "./types";
import { dayKey } from "./dates";

export type TaskAction = "start" | "continue" | "review" | "again";
/** 做完后点进去是复盘的科目；单词、组卷模考保持原来的「再练一次」 */
const REVIEWABLE = new Set<Task["kind"]>(["reading", "listening", "writing", "speaking", "review"]);

export function taskAction(t: Pick<Task, "kind" | "status"> & Partial<Pick<Task, "doneRef" | "target">>): TaskAction {
  // 口语 / 写作复盘待办：打开的是原记录，不论做没做都叫「复盘」
  if (reviewRecordOf(t)) return "review";
  if (t.status === "done") {
    // 组卷模考：主进程记下了当次交卷才能直接打开整套解析；没有时保持「再练一次」
    if (t.kind === "mock") return doneRefOk(t.doneRef) ? "review" : "again";
    return REVIEWABLE.has(t.kind) ? "review" : "again";
  }
  if (t.status === "partial") return "continue";
  return "start";
}
export const ACTION_ZH: Record<TaskAction, string> = { start: "开始", continue: "继续", review: "复盘", again: "再练一次" };

// ------------------------------------------------------------ 阅读 / 听力：最近一次交卷
export interface UnitLite { id: string; resultId?: string | null; lastAttemptAt?: string | null; albumId?: string }
export interface RecLite { recordId?: string; unitId?: string; completedAt?: string; reviewTarget?: { attemptId?: string } | null }
export function taskUnitIds(t: Pick<Task, "target">): string[] {
  const g = t.target || {};
  return [...new Set([g.unitId, ...(g.unitIds || [])].filter(Boolean).map(String))];
}
/** 任务里的篇目在题库 / 练习记录里的最近一次交卷。题库行带 resultId（最近一次）；没有时用练习记录兜底 */
export function latestExamResult(t: Pick<Task, "target">, units: (UnitLite | undefined)[], recs: RecLite[] = []): { resultId: string; unitId: string; albumId?: string } | null {
  const ids = new Set(taskUnitIds(t));
  if (!ids.size) return null;
  type Hit = { resultId: string; unitId: string; albumId?: string; at: string };
  const hits: Hit[] = [];
  for (const u of units) if (u && ids.has(String(u.id)) && u.resultId) hits.push({ resultId: String(u.resultId), unitId: String(u.id), albumId: u.albumId, at: u.lastAttemptAt || "" });
  for (const r of recs) {
    const rid = r.reviewTarget?.attemptId || r.recordId;
    if (r.unitId && ids.has(String(r.unitId)) && rid) hits.push({ resultId: String(rid), unitId: String(r.unitId), at: r.completedAt || "" });
  }
  if (!hits.length) return null;
  hits.sort((a, b) => b.at.localeCompare(a.at));
  const h = hits[0];
  const albumId = h.albumId || (t.target?.albumId ? String(t.target.albumId) : undefined);
  return { resultId: h.resultId, unitId: h.unitId, ...(albumId ? { albumId } : {}) };
}

// ------------------------------------------------------------ 写作：最近一次提交
export interface WRecLite { attemptId: string; unitId: string; at: string }
export function latestWriting(t: Pick<Task, "target">, hist: WRecLite[]): WRecLite | null {
  const id = t.target?.writingUnitId ? String(t.target.writingUnitId) : "";
  if (!id) return null;
  return [...hist].filter((r) => String(r.unitId) === id && r.attemptId).sort((a, b) => String(b.at).localeCompare(String(a.at)))[0] || null;
}

// ------------------------------------------------------------ 口语：这次练习的记录
export interface SpkRecLite {
  at: string; questionId?: string; topicId?: string; setId?: string; source?: string;
  scope?: { taskId?: string; keys?: string[]; topicId?: string; topicIds?: string[] } | null;
}
/** 任务的题 key：主进程给的 speakingQuestions（判完成用的同一份）+ 前端按套题 / 话题算出的队列 key */
export function taskSpeakingKeys(t: Pick<Task, "target">, extra: string[] = []): Set<string> {
  const qs = Array.isArray(t.target?.speakingQuestions) ? (t.target.speakingQuestions as any[]) : [];
  return new Set([...qs.map((q) => String(q?.key || "")), ...extra].filter(Boolean));
}
const localDay = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : dayKey(d); };
/** 口语记录里属于这项任务的：贴回时带了任务 id、题 key 在任务题里、或（没有题清单时）同一话题。day 给了就只取那一天的 */
export function matchSpeakingRecords<R extends SpkRecLite>(t: Pick<Task, "id" | "target">, hist: R[], o: { keys?: string[]; day?: string | null } = {}): R[] {
  const keys = taskSpeakingKeys(t, o.keys);
  const g = t.target || {};
  const topic = g.speakingSetId ? "" : String(g.speakingTopicId || "");
  const set = g.speakingSetId ? String(g.speakingSetId) : "";
  const hit = (r: R) => {
    if (r.scope?.taskId && r.scope.taskId === t.id) return true;
    if (r.questionId && keys.has(String(r.questionId))) return true;
    if (r.scope?.keys?.some((k) => keys.has(k))) return true;
    if (!keys.size && topic && (r.topicId === topic || r.scope?.topicId === topic || r.scope?.topicIds?.includes(topic))) return true;
    if (!keys.size && set && r.setId === set) return true;
    return false;
  };
  return (Array.isArray(hist) ? hist : [])
    .filter((r) => hit(r) && (!o.day || localDay(r.at) === o.day))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
}
/** 「继续」从第一道今天还没答的题开始；都答了或都没答时从头 */
export function resumeIndex(queueKeys: string[], doneKeys: Set<string>): number {
  if (!doneKeys.size) return 0;
  const i = queueKeys.findIndex((k) => !doneKeys.has(k));
  return i > 0 ? i : 0;
}
/** 记录里答过的题 key（应用内按题的 questionId，贴回的整段算 scope.keys 全部答过） */
export function answeredKeys(recs: SpkRecLite[]): Set<string> {
  const out = new Set<string>();
  for (const r of recs) { if (r.questionId) out.add(String(r.questionId)); for (const k of r.scope?.keys || []) out.add(k); }
  return out;
}

// ------------------------------------------------------------ 主进程给的实际记录（doneRef / reviewRecordId）
const nonEmpty = (x: unknown): x is string => typeof x === "string" && x.trim() !== "";
/** doneRef 字段齐全才用；缺字段（或旧后台没有）时按篇目 + 日期匹配 */
export function doneRefOk(r: Task["doneRef"]): boolean {
  if (!r || typeof r !== "object") return false;
  switch (r.kind) {
    case "exam": return nonEmpty(r.resultId);
    case "writing": return nonEmpty(r.attemptId);
    case "speaking": return Array.isArray(r.recordIds) && r.recordIds.some(nonEmpty);
    case "mock": return nonEmpty(r.compositionId) && nonEmpty(r.attemptId);
    default: return false;
  }
}
/** 口语 / 写作复盘待办指定的原记录 */
export function reviewRecordOf(t: Partial<Pick<Task, "kind" | "target">>): string {
  const id = t.target?.reviewRecordId;
  return (t.kind === "writing" || t.kind === "speaking") && nonEmpty(id) ? id : "";
}
/** 有实际记录 ID 时复盘直接打开它（不跳转，单测用）；没有时返回 null，由调用方按篇目 + 日期匹配 */
export function refLocation(t: Pick<Task, "id" | "kind" | "target"> & Partial<Pick<Task, "doneRef">>, from: string, day?: string | null): RouteLocationRaw | null {
  const g = t.target || {};
  const rec = reviewRecordOf(t);
  if (rec) return t.kind === "writing"
    ? { path: `/write/review/${encodeURIComponent(rec)}`, query: { from } }
    : { path: "/speaking/review", query: { task: t.id, ids: rec, ...(day ? { day } : {}), from } };
  const r = t.doneRef;
  if (!r || !doneRefOk(r)) return null;
  switch (r.kind) {
    case "exam":
      if (t.kind !== "reading" && t.kind !== "listening") return null;
      return { name: "review", params: { resultId: r.resultId }, query: { ...(g.albumId ? { albumId: String(g.albumId) } : {}), from } };
    case "writing":
      return t.kind === "writing" ? { path: `/write/review/${encodeURIComponent(r.attemptId)}`, query: { from } } : null;
    case "speaking":
      return t.kind === "speaking" ? { path: "/speaking/review", query: { task: t.id, ids: r.recordIds.filter(nonEmpty).join(","), ...(day ? { day } : {}), from } } : null;
    case "mock":
      return t.kind === "mock" ? { name: "review", params: { resultId: r.attemptId }, query: { composition: r.compositionId, from } } : null;
  }
  return null;
}

// ------------------------------------------------------------ 口语 / 写作「标为已复盘」：一页可能有多条记录，合起来显示
export interface MarkRead { supported: boolean; reviewedAt: string | null }
/** 每条都支持才显示；每条都标过才算「已复盘」（时间取最晚的一条） */
export function combineMarks(rs: MarkRead[]): MarkRead {
  if (!rs.length || rs.some((r) => !r.supported)) return { supported: false, reviewedAt: null };
  if (rs.some((r) => !r.reviewedAt)) return { supported: true, reviewedAt: null };
  return { supported: true, reviewedAt: rs.map((r) => r.reviewedAt as string).sort().at(-1) || null };
}
