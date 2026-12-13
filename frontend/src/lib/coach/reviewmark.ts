// 口语 / 写作复盘的「标为已复盘 / 撤销」（主进程 review-main-followup，/local/coach/exam-reviews/{id}）。
// 口语传 /local/speaking/records 的 history[].id，写作传交卷 attemptId；一页可能有多条口语记录，分别标记、合起来显示。
// 旧外壳没有接口（404 路由）、或接口还不认口语写作记录（40404 找不到）时 supported=false，界面不显示。
import { getReviewMark, markReviewed, unmarkReviewed } from "../mistakes";
import { combineMarks, type MarkRead } from "./taskaction";

export interface RecordMarks { supported: boolean; reviewedAt: string | null; each: Record<string, string | null> }
export async function readRecordMarks(ids: string[]): Promise<RecordMarks> {
  const uniq = [...new Set(ids.filter(Boolean))];
  const rs: MarkRead[] = await Promise.all(uniq.map((id) => getReviewMark(id).catch(() => ({ supported: false, reviewedAt: null }))));
  const c = combineMarks(rs);
  const each: Record<string, string | null> = {};
  uniq.forEach((id, i) => { each[id] = rs[i].reviewedAt; });
  return { ...c, each };
}
/** 逐条标记还没标过的（只写主进程，不落本机兜底）；返回合起来的时间 */
export async function markRecords(ids: string[], each: Record<string, string | null>): Promise<string | null> {
  for (const id of ids) if (!each[id]) each[id] = await markReviewed(id);
  return combineMarks(ids.map((id) => ({ supported: true, reviewedAt: each[id] ?? null }))).reviewedAt;
}
export async function unmarkRecords(ids: string[], each: Record<string, string | null>): Promise<void> {
  for (const id of ids) { await unmarkReviewed(id); each[id] = null; }
}
