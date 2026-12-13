// 错题：弱项里的「典型错题」合并、错题本数据、「已复盘」状态（与解析页「标为已复盘」、计划排题用同一份记录）。
// 已复盘记录存在主进程 /local/coach/exam-reviews/{attemptId}（reports/redo-tasks-frontend-spec.md）；
// 旧主进程没有这条接口时退回本机 localStorage，只影响错题本和弱项里的错题展示，不影响计划。
import { reactive } from "vue";
import { api } from "./api";
import { findUnit, loadLibrary } from "./library";
import type { ReviewData } from "./types";
import { stripVersion } from "./coach/title";

// ------------------------------------------------------------ 纯函数（有单元测试）
/** 题数少于这个数时不当弱项下结论，只提示「再练几题才准」 */
export const LOW_SAMPLE = 5;
export const isLowSample = (n: number | null | undefined) => n == null || n < LOW_SAMPLE;
/** 弱项是否题太少（只对按题型统计的阅读/听力弱项生效；写作口语分项不按题数判断） */
export const thinFinding = (f: { questionType?: string; n?: number | null; channel?: string }) =>
  (f.channel === "reading" || f.channel === "listening" || !!f.questionType) && f.n != null && isLowSample(f.n);

/** 「需要处理」拆成正式弱项和题少题型：主进程给了 thinTypes 就照用（weaknesses 已不含题少的）；否则前端自己挪出不到 5 题的 */
export function splitWeak<T extends { questionType?: string; n?: number | null; channel?: string }>(list: T[], thinTypes?: T[] | null): { solid: T[]; thin: T[] } {
  if (Array.isArray(thinTypes)) return { solid: list, thin: thinTypes };
  return { solid: list.filter((f) => !thinFinding(f)), thin: list.filter(thinFinding) };
}

export const hasCJK = (s: string) => /[㐀-鿿]/.test(s);
/** 显示宽度：中文算 2，其他算 1 */
export const textWidth = (s: string) => [...s].reduce((w, c) => w + (/[⺀-￯]/.test(c) ? 2 : 1), 0);
/** 按显示宽度截断，超出加「…」；max 指宽度（约等于英文字符数） */
export function truncate(s: string, max = 24): string {
  const t = s.replace(/\s+/g, " ").trim();
  if (textWidth(t) <= max) return t;
  let out = "", w = 0;
  for (const c of t) { const cw = /[⺀-￯]/.test(c) ? 2 : 1; if (w + cw > max - 1) break; out += c; w += cw; }
  return out.replace(/[\s,，:：·\-–—]+$/, "") + "…";
}
/** 短标题：优先中文名；英文标题去掉「：副标题」再截断。full 留给悬停提示 */
export function shortTitle(cands: (string | null | undefined)[], max = 24): { short: string; full: string } {
  const list = cands.map((x) => stripVersion(String(x ?? "").trim())).filter(Boolean);
  const full = list[0] || "";
  const zh = list.find(hasCJK);
  // 「（第 2 套题）」要留着，否则同一篇的两套题在错题本里同名
  if (zh) { const set = /[（(]第\s*\d+\s*套题[）)]\s*$/.exec(zh)?.[0] || ""; const head = zh.replace(/[（(][^）)]*[）)]\s*$/, "").split(/\s*[：:]|——/)[0].trim(); return { short: truncate((head.length >= 2 ? head : zh) + (set && !(head.length >= 2 ? head : zh).endsWith(set) ? set : ""), max), full: (() => { const en = list.find((x) => !hasCJK(x)); return en ? `${zh}（${en}）` : zh; })() }; }
  if (!full) return { short: "未命名篇目", full: "" };
  const main = full.split(/\s*[:：]\s+|\s+[–—-]\s+/)[0];
  return { short: truncate(main.length >= 4 ? main : full, max), full };
}
const qn = (x: string) => { const n = parseFloat(x); return Number.isFinite(n) ? n : 1e9; };
/** 「第 8、9、10 题」；超过 4 道写「第 8、9、10 等 6 题」 */
export function fmtQNums(nums: string[]): string {
  const l = [...new Set(nums.filter(Boolean))].sort((a, b) => qn(a) - qn(b) || a.localeCompare(b));
  if (!l.length) return "";
  return l.length <= 4 ? `第 ${l.join("、")} 题` : `第 ${l.slice(0, 3).join("、")} 等 ${l.length} 题`;
}

export interface RefLike { resultId: string; qNumber?: string; questionId?: string; title?: string; titleZh?: string; unitId?: string }
export interface RefGroup { key: string; resultId: string; unitId?: string; title: string; fullTitle: string; qNumbers: string[]; label: string; questionId?: string; qNumber?: string; count: number }
/** 同一次交卷（同一篇）的多道错题并成一条；保持第一次出现的顺序 */
export function groupRefs(refs: RefLike[], titleOf: (r: RefLike) => (string | null | undefined)[] = (r) => [r.title, r.titleZh], max = 24): RefGroup[] {
  const m = new Map<string, RefGroup>();
  for (const r of refs) {
    if (!r?.resultId) continue;
    const k = r.resultId;
    let g = m.get(k);
    if (!g) { const t = shortTitle(titleOf(r), max); g = { key: k, resultId: r.resultId, unitId: r.unitId, title: t.short, fullTitle: t.full, qNumbers: [], label: "", questionId: r.questionId, qNumber: r.qNumber, count: 0 }; m.set(k, g); }
    g.count++;
    if (r.qNumber) g.qNumbers.push(String(r.qNumber));
  }
  return [...m.values()].map((g) => {
    // 跳到这一篇里题号最小的那道错题
    const first = [...g.qNumbers].sort((a, b) => qn(a) - qn(b))[0];
    const ref = refs.find((r) => r.resultId === g.resultId && String(r.qNumber || "") === (first || ""));
    return { ...g, qNumber: first || g.qNumber, questionId: ref?.questionId ?? g.questionId, label: [g.title, fmtQNums(g.qNumbers)].filter(Boolean).join(" · ") };
  });
}
/** 题型名统一成可比较的键（主进程与本地分析的叫法略有差别：「判断题（TFNG）」/「判断题 TFNG」） */
export const typeKey = (label: string) => label.replace(/^(阅读|听力)\s*·\s*/, "").replace(/[\s（）()·/、或]/g, "").replace("示意图", "图示").toLowerCase();

// ------------------------------------------------------------ 已复盘状态
const LOCAL_KEY = "trainer.mistakes.reviewed.v1";
export const reviewed = reactive({ marks: {} as Record<string, string | null>, backend: null as boolean | null, stamp: 0 });
const localMarks = (): Record<string, string> => { try { return JSON.parse(localStorage.getItem(LOCAL_KEY) || "{}"); } catch { return {}; } };
function saveLocal(id: string, at: string | null) { try { const m = localMarks(); if (at) m[id] = at; else delete m[id]; localStorage.setItem(LOCAL_KEY, JSON.stringify(m)); } catch { /* */ } }
export const isMissingRoute = (e: any) => /404|not\s*found|找不到接口|no route/i.test(`${e?.code || ""} ${e?.message || ""}`) && !/找不到这次练习/.test(String(e?.message || ""));

/** 读一次交卷的复盘时间。返回 { supported:false } 表示主进程没有这条接口（旧版本）。 */
export async function getReviewMark(attemptId: string): Promise<{ supported: boolean; reviewedAt: string | null }> {
  try {
    const r = await api.get<{ attemptId?: string; reviewedAt?: string | null }>(`/local/coach/exam-reviews/${encodeURIComponent(attemptId)}`);
    if (!r || !r.attemptId) return { supported: false, reviewedAt: null };
    reviewed.backend = true; reviewed.marks[attemptId] = r.reviewedAt ?? null;
    return { supported: true, reviewedAt: r.reviewedAt ?? null };
  } catch (e: any) {
    if (isMissingRoute(e) || reviewed.backend === false) { reviewed.backend = false; const at = localMarks()[attemptId] ?? null; reviewed.marks[attemptId] = at; return { supported: false, reviewedAt: at }; }
    throw e;
  }
}
/** 标为已复盘。主进程有接口时写主进程（计划排题会跟着变）；没有时只记在本机。 */
export async function markReviewed(attemptId: string, opts: { allowLocal?: boolean } = {}): Promise<string> {
  if (reviewed.backend !== false) {
    try {
      const r = await api.put<{ attemptId?: string; reviewedAt?: string }>(`/local/coach/exam-reviews/${encodeURIComponent(attemptId)}`, {});
      if (r?.attemptId) { reviewed.backend = true; const at = r.reviewedAt || new Date().toISOString(); reviewed.marks[attemptId] = at; reviewed.stamp++; return at; }
    } catch (e: any) { if (!isMissingRoute(e) || !opts.allowLocal) throw e; reviewed.backend = false; }
  }
  if (!opts.allowLocal) throw new Error("复盘状态没有保存");
  const at = new Date().toISOString(); saveLocal(attemptId, at); reviewed.marks[attemptId] = at; reviewed.stamp++;
  return at;
}
/** 本机兜底记录的撤销（旧主进程） */
export function unmarkLocal(attemptId: string) { saveLocal(attemptId, null); reviewed.marks[attemptId] = null; reviewed.stamp++; }
/** 主进程能否撤销：null 还没试过；false 表示主进程有标记接口但没有 DELETE（中间版本），这时不显示「撤销」 */
export const undoState = reactive({ backend: null as boolean | null });
/** 撤销已复盘。新主进程走 DELETE /local/coach/exam-reviews/{id}（今天的复盘任务会恢复）；旧主进程只撤本机记录。
 *  返回 "backend" | "local"；主进程有标记接口但不能撤销时抛错。 */
export async function unmarkReviewed(attemptId: string): Promise<"backend" | "local"> {
  if (reviewed.backend === false) { unmarkLocal(attemptId); return "local"; }
  try {
    const r = await api.del<{ attemptId?: string; reviewedAt?: string | null }>(`/local/coach/exam-reviews/${encodeURIComponent(attemptId)}`);
    if (!r?.attemptId) throw new Error("撤销没有成功");
    undoState.backend = true; reviewed.marks[attemptId] = null; reviewed.stamp++;
    return "backend";
  } catch (e: any) {
    if (!isMissingRoute(e)) throw e;
    if (localMarks()[attemptId]) { unmarkLocal(attemptId); return "local"; }
    undoState.backend = false;
    throw new Error("当前版本不支持撤销");
  }
}
/** 这篇的「撤销」能不能点：旧主进程（本机记录）可以；主进程确认没有 DELETE 时不行 */
export const canUndo = (attemptId: string) => reviewed.backend === false || !!localMarks()[attemptId] || undoState.backend !== false;
export async function loadReviewMarks(ids: string[]) {
  const todo = [...new Set(ids)].filter((id) => id && !(id in reviewed.marks));
  for (let i = 0; i < todo.length; i += 8) await Promise.all(todo.slice(i, i + 8).map((id) => getReviewMark(id).catch(() => null)));
}

// ------------------------------------------------------------ 错题本数据
export interface MistakeQ { questionId: string; qNumber: string; typeLabel: string; typeKey: string; partId?: string; userAnswer: string; rightAnswer: string }
export interface MistakeSet {
  resultId: string; unitId: string; albumId?: string; channel: "reading" | "listening";
  title: string; fullTitle: string; at: string; correct: number; total: number; wrong: MistakeQ[]; attempts: number;
}
interface Rec { recordId: string; unitId?: string; channel: string; titleEn?: string; titleZh?: string; accuracy: number | null; completedAt: string; reviewTarget?: { attemptId: string } }
const SUB: Record<string, string> = {
  judgment_true_false_not_given: "判断题 TFNG", judgment_yes_no_not_given: "判断题 YNNG", reading_heading: "段落标题配对", reading_person_match: "人名/观点配对",
  contain: "段落信息配对", flowchart_fill: "流程图填空", diagram_fill: "图示填空", table_fill: "表格填空", note_fill: "笔记填空", summary_fill: "摘要填空",
  sentence_fill: "句子填空", form_fill: "表单填空", short_answer: "简答题", regular_single_choice: "单选题", sentence_ending: "句尾配对"
};
const TYPE: Record<string, string> = { "fill-in-the-blank": "填空题", "single-choice": "单选题", "multiple-choice": "多选题", matching: "配对题", map: "地图/平面图", contain: "段落信息配对" };
export function qTypeLabel(g: { type: string; questionSubtype?: string | null }, channel: string) {
  const sub = g.questionSubtype || "";
  if (sub && SUB[sub]) return SUB[sub];
  if (/fill/.test(sub)) return "填空题";
  if (g.type === "map" && channel === "reading") return "段落信息配对";
  return TYPE[g.type] || g.type || "其他题型";
}
const ts = (s: string) => String(s || "").replace(" ", "T");

/** 每条记录对应一篇的一次交卷：每篇只看最近一次（后来重做全对的篇目不再出现在错题本），attempts 记这篇做过几次。 */
export function latestPerUnit<T extends { unitId?: string; recordId: string; completedAt: string }>(recs: T[]): { rec: T; attempts: number }[] {
  const m = new Map<string, { rec: T; attempts: number }>();
  for (const r of [...recs].sort((a, b) => ts(b.completedAt).localeCompare(ts(a.completedAt)))) {
    const k = r.unitId || r.recordId; const e = m.get(k);
    if (e) e.attempts++; else m.set(k, { rec: r, attempts: 1 });
  }
  return [...m.values()];
}
export function buildSet(rec: Rec, d: ReviewData, attempts: number, titles: (string | null | undefined)[] = []): MistakeSet | null {
  const ch = (rec.channel === "listening" ? "listening" : "reading") as "reading" | "listening";
  const wrong: MistakeQ[] = []; let correct = 0, total = 0;
  for (const p of d.parts || []) for (const g of p.groups || []) for (const q of g.questions || []) {
    if (q.state == null || q.rightAnswer == null) continue;
    total++;
    if (q.state === "1") { correct++; continue; }
    const label = qTypeLabel(g, ch);
    wrong.push({ questionId: String(q.id ?? ""), qNumber: String(q.qNumber ?? ""), typeLabel: label, typeKey: typeKey(label), partId: p.id, userAnswer: String(q.userAnswer ?? ""), rightAnswer: String(q.rightAnswer ?? "").split("|")[0] });
  }
  if (!wrong.length) return null;
  const unitId = rec.unitId || d.attempt?.unitId || d.unit?.id || "";
  const t = shortTitle([...titles, rec.titleZh, d.unit?.titleZh, rec.titleEn, d.unit?.title], 64);
  return { resultId: rec.reviewTarget?.attemptId || rec.recordId, unitId, channel: ch, title: t.short, fullTitle: t.full, at: ts(rec.completedAt), correct, total, wrong, attempts };
}

/** 主进程 GET /local/coach/mistakes 的一条（reports/mistakes-backend.md） */
export interface BackendMistake {
  resultId: string; unitId: string; albumId?: string; channel: string; title?: string; titleZh?: string; fullTitle?: string;
  at: string; correct: number; total: number; attempts: number; reviewedAt?: string | null;
  wrong: { questionId: string; qNumber: string; questionType?: string; typeLabel: string; typeKey: string; partId?: string; userAnswer?: string; rightAnswer?: string }[];
}
/** 主进程条目转成错题本条目：主进程给的中文篇名优先，题库目录里的名字只作后备 */
export function fromBackend(m: BackendMistake, unit?: { titleZh?: string | null; title?: string | null; albumId?: string | null }): MistakeSet | null {
  if (!m?.resultId || !m.wrong?.length) return null;
  const ch = (m.channel === "listening" ? "listening" : "reading") as "reading" | "listening";
  // 主进程给的中文名优先；带「（版本二）」时改用题库目录里已按「第 N 套题」编号的名字
  const versioned = !!m.titleZh && stripVersion(m.titleZh) !== m.titleZh;
  const t = shortTitle(versioned && unit?.titleZh && /\p{Script=Han}/u.test(unit.titleZh) ? [unit.titleZh, m.title, unit.title] : [m.titleZh, m.title, unit?.titleZh, unit?.title], 64);
  const full = m.fullTitle && (hasCJK(m.titleZh || "") || !hasCJK(t.full)) ? m.fullTitle : t.full;
  return {
    resultId: m.resultId, unitId: m.unitId, albumId: m.albumId || unit?.albumId || undefined, channel: ch, title: t.short, fullTitle: full,
    at: ts(m.at), correct: m.correct, total: m.total, attempts: m.attempts || 1,
    wrong: m.wrong.map((w) => ({ questionId: String(w.questionId ?? ""), qNumber: String(w.qNumber ?? ""), typeLabel: w.typeLabel, typeKey: w.typeKey || typeKey(w.typeLabel), partId: w.partId, userAnswer: String(w.userAnswer ?? ""), rightAnswer: String(w.rightAnswer ?? "") }))
  };
}
/** 新主进程一次返回全部错题；旧主进程没有这条接口时返回 null，退回逐篇取解析 */
async function loadFromBackend(): Promise<MistakeSet[] | null> {
  let r: { list?: BackendMistake[] };
  try { r = await api.get<{ list?: BackendMistake[] }>("/local/coach/mistakes"); } catch (e: any) { if (isMissingRoute(e)) return null; throw e; }
  if (!r || !Array.isArray(r.list)) return null;
  await loadLibrary().catch(() => null);
  const list: MistakeSet[] = [];
  for (const m of r.list) {
    const x = fromBackend(m, m.unitId ? findUnit(m.unitId) : undefined);
    if (!x) continue;
    list.push(x);
    reviewed.marks[x.resultId] = m.reviewedAt ?? null;
  }
  reviewed.backend = true; reviewed.stamp++;
  return list.sort((a, b) => b.at.localeCompare(a.at));
}

let cache: { at: number; list: MistakeSet[] } | null = null;
export async function loadMistakes(force = false): Promise<MistakeSet[]> {
  if (!force && cache && Date.now() - cache.at < 30000) return cache.list;
  const fromMain = await loadFromBackend();
  if (fromMain) { cache = { at: Date.now(), list: fromMain }; return fromMain; }
  await loadLibrary().catch(() => null);
  let recs: Rec[] = [];
  try { const r = await api.get<{ records?: Rec[]; list?: Rec[] }>("/practice/v1/me/practice-history/records", { pageNo: 1, pageSize: 300 }); recs = (r.records || r.list || []).filter((x) => x.channel === "reading" || x.channel === "listening"); } catch { /* 没有记录 */ }
  // 最近一次全对或未判分的篇目不用拉解析
  const latest = latestPerUnit(recs).filter((x) => x.rec.accuracy == null || x.rec.accuracy < 100).slice(0, 120);
  const out: MistakeSet[] = [];
  for (let i = 0; i < latest.length; i += 10) {
    await Promise.all(latest.slice(i, i + 10).map(async ({ rec, attempts }) => {
      try {
        const d = await api.get<ReviewData>(`/practice/v1/results/${rec.reviewTarget?.attemptId || rec.recordId}/review`);
        const u = findUnit(rec.unitId || d.attempt?.unitId || "");
        const x = buildSet(rec, d, attempts, [u?.titleZh, u?.title]);
        if (x) out.push({ ...x, albumId: u?.albumId });
      } catch { /* 解析打不开就跳过 */ }
    }));
  }
  const list = out.sort((a, b) => b.at.localeCompare(a.at));
  await loadReviewMarks(list.map((x) => x.resultId));
  cache = { at: Date.now(), list };
  return list;
}
export function invalidateMistakes() { cache = null; }
