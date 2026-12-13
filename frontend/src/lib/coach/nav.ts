// 任务卡 → 对应页面（做题 / 写作 / 口语 / 背词 / 组卷）。带 from=today|plan|stats，做完退出时回到原来的页面。
// 旧值 "diagnosis"（强弱项页已并入「报告 · 能力画像」）按 "stats" 处理。
import type { RouteLocationRaw, Router } from "vue-router";
import { api } from "../api";
import { allUnits, findUnit, loadLibrary } from "../library";
import { toast } from "../overlay";
import { loadSpeaking, setQueue, spk, topicQs } from "../speaking";
import { loadSpeakingRecords } from "../speakingRecords";
import { history as writingHistory } from "../writing";
import { answeredKeys, latestExamResult, refLocation, latestWriting, matchSpeakingRecords, resumeIndex, taskAction, taskUnitIds, type RecLite } from "./taskaction";
import { isOfflineNow, isWebMode, resolveMissingTaskAction, resolveMockGuidance, type ExamChannel, type MaterialGuidance, type MaterialSnapshot } from "./practiceNav";
import type { Task } from "./types";
import { dayKey as dayKeyNow } from "./dates";

export type Back = "today" | "plan" | "stats" | "diagnosis";
export interface OpenTaskOptions {
  snapshot?: () => MaterialSnapshot;
  onGuidance?: (g: MaterialGuidance) => void;
}
function fallbackSnapshot(): MaterialSnapshot {
  return {
    isWeb: isWebMode(),
    online: !isOfflineNow(),
    libLoaded: true,
    libError: "",
    albums: [],
    units: allUnits()
  };
}
export async function openTask(router: Router, t: Task, back: Back = "today", opts?: OpenTaskOptions) {
  const g = t.target || {};
  const from = { from: back === "diagnosis" ? "stats" : back };
  switch (t.kind) {
    case "reading": case "listening": {
      const id = g.unitId || g.unitIds?.find((x) => !findUnit(x)?.resultId) || g.unitIds?.[0];
      if (!id) {
        if (!isWebMode()) return router.push({ path: "/downloads" });
        const snap = opts?.snapshot ? opts.snapshot() : fallbackSnapshot();
        const res = resolveMissingTaskAction(t, snap);
        if (res.directTo) return router.push(res.directTo);
        if (res.guidance) {
          if (opts?.onGuidance) { opts.onGuidance(res.guidance); return; }
          toast(res.guidance.body, res.guidance.alert ? "error" : "info");
        }
        return;
      }
      const qid = (g.questionIds as string[] | undefined)?.[0] || (g.questionId as string | undefined);
      return router.push({ name: "exam", params: { unitId: id }, query: { ...(g.albumId ? { albumId: g.albumId } : {}), ...(qid ? { questionId: String(qid) } : g.qNumber ? { q: String(g.qNumber) } : {}), ...from } });
    }
    case "writing":
      if (g.writingUnitId) return router.push({ path: `/write/${g.writingUnitId}`, query: from });
      if (isWebMode() && opts?.onGuidance && opts?.snapshot) {
        const res = resolveMissingTaskAction(t, opts.snapshot());
        if (res.directTo) return router.push(res.directTo);
        if (res.guidance) { opts.onGuidance(res.guidance); return; }
      }
      return router.push({ path: "/writing" });
    case "speaking":
      if (g.speakingMock) return router.push({ path: "/speaking/practice", query: { mock: "random", ...from } });
      // 整套口语：主进程同时给 speakingTopicId 和 speakingSetId（同值），按套题打开，与「口语 → 模考与记录」同一入口
      if (g.speakingSetId) return router.push({ path: "/speaking/practice", query: { set: String(g.speakingSetId), part: "0", ...from } });
      // 单个话题：打开该话题的资料包页（主按钮是复制给 ChatGPT 语音练），与口语改版一致
      if (g.speakingTopicId) return router.push({ path: `/speaking/t/${encodeURIComponent(String(g.speakingTopicId))}`, query: from });
      if (isWebMode() && opts?.onGuidance && opts?.snapshot) {
        const res = resolveMissingTaskAction(t, opts.snapshot());
        if (res.directTo) return router.push(res.directTo);
        if (res.guidance) { opts.onGuidance(res.guidance); return; }
      }
      return router.push({ path: "/speaking" });
    case "vocab": {
      // 按任务指定的词书与定额启动：新学定额为 0 时只复习
      const n = g.newWords, r = g.reviewWords;
      const mode = n === 0 && (r ?? 0) > 0 ? "review" : "new";
      return router.push({ path: "/vocab/study", query: { mode, ...(g.vocabBook ? { book: String(g.vocabBook) } : {}), ...(n != null ? { n: String(n) } : {}), ...(r != null ? { r: String(r) } : {}), ...from } });
    }
    case "review": {
      // 错题复盘任务（主进程 redo-tasks）：先打开原交卷的解析，看完可在解析页「标为已复盘」或「再做一次」
      if (g.reviewResultId) return router.push({ name: "review", params: { resultId: String(g.reviewResultId) }, query: { ...(g.questionId ? { questionId: String(g.questionId) } : {}), ...(g.albumId ? { albumId: String(g.albumId) } : {}), ...from } });
      if (g.resultId) return router.push({ name: "review", params: { resultId: String(g.resultId) }, query: { ...(g.questionId ? { questionId: String(g.questionId) } : {}), ...from } });
      if (g.mode === "vocab-wrong" || g.mode === "wrong") return router.push({ path: "/vocab/study", query: { mode: "wrong", ...from } });
      // 复盘任务：主进程给 channel + unitId，表示把低正确率的那篇重做一遍
      if (g.unitId) return router.push({ name: "exam", params: { unitId: String(g.unitId) }, query: { ...(g.albumId ? { albumId: g.albumId } : {}), fresh: "1", ...from } });
      return router.push({ path: "/stats" });
    }
    case "mock": {
      const c = g.compose;
      const ch: ExamChannel = c?.channel === "listening" ? "listening" : "reading";
      await loadLibrary().catch(() => null);
      const snap = opts?.snapshot ? opts.snapshot() : fallbackSnapshot();
      if (snap.libError && !snap.libLoaded) {
        const guidance = resolveMockGuidance(ch, { notEnough: false, error: snap.libError }, snap);
        if (opts?.onGuidance) opts.onGuidance(guidance);
        toast(guidance.body, "error");
        return;
      }
      try {
        let comp: { compositionId: string };
        const sel = (c as any)?.selections as { unitId: string; albumId: string; partId: string }[] | undefined;
        if (sel?.length) comp = await api.post("/practice/v1/mixed-practice/manual-compositions", { channel: ch, selections: sel.map(({ unitId, albumId, partId }) => ({ unitId, albumId, partId })) });
        else if (g.unitIds?.length) {
          const selections = g.unitIds.map((id) => findUnit(id)).filter(Boolean).map((u) => ({ albumId: u!.albumId, unitId: u!.id, partId: u!.partId }));
          if (!selections.length && snap.libError) throw new Error(snap.libError);
          comp = await api.post("/practice/v1/mixed-practice/manual-compositions", { channel: c?.channel || findUnit(g.unitIds[0])?.channel || ch, selections });
        } else {
          if (!allUnits().some((u) => u.channel === ch)) {
            if (!snap.isWeb) { toast("还没有可以组卷的题包，先去「题包」页装题包", "info"); return router.push("/downloads"); }
            const guidance = resolveMockGuidance(ch, { notEnough: true }, snap);
            if (opts?.onGuidance) { opts.onGuidance(guidance); return; }
            toast(guidance.body, "info");
            if (guidance.actions[0]?.to) return router.push(guidance.actions[0].to);
            return;
          }
          comp = await api.post("/practice/v1/mixed-practice/compose", { channel: ch, onlyUndone: true, difficulty: "random", seed: Date.now() });
        }
        return router.push({ name: "exam", params: { unitId: "c" }, query: { composition: comp.compositionId, ...from } });
      } catch (e: any) {
        const rawMsg = String(e?.message || "");
        const notEnough = /NOT_ENOUGH/.test(rawMsg) || /NOT_ENOUGH/.test(String(e?.code || ""));
        const guidance = resolveMockGuidance(ch, { notEnough, error: rawMsg || "组卷失败" }, snap);
        if (opts?.onGuidance) opts.onGuidance(guidance);
        toast(guidance.body, "error");
      }
      return;
    }
  }
}

// ------------------------------------------------------------ 做完的任务 → 复盘；做了一部分 → 继续
/** 口语复盘页按 ?task= 取任务：从行里点进来时先记下（计划里非今天的任务不在 cs.today 里） */
let stashed: { task: Task; day: string | null } | null = null;
export function stashedTask(id: string) { return stashed && stashed.task.id === id ? stashed : null; }

/** 口语任务的题队列 key（套题 / 话题），用来匹配记录和算「继续」从哪题开始 */
function speakingQueueKeys(t: Task): string[] {
  const g = t.target || {};
  if (g.speakingSetId) { const st = spk.sets.find((x) => x.setId === String(g.speakingSetId)); return st ? setQueue(st, 0).map((q) => q.key) : []; }
  const tp = g.speakingTopicId ? spk.topics.find((x) => x.id === String(g.speakingTopicId)) : undefined;
  return tp ? topicQs(tp).map((q) => q.key) : [];
}
async function speakingMatches(t: Task, day: string | null) {
  if (!spk.loaded) await loadSpeaking().catch(() => null);
  const keys = speakingQueueKeys(t);
  const hist = await loadSpeakingRecords().then((r) => r.history || []).catch(() => []);
  return { keys, recs: matchSpeakingRecords(t, hist, { keys, day }) };
}
/** 任务所在的那天；没给时按 doneAt 的当地日期（提前完成的任务） */
const taskDay = (t: Task, day?: string | null) => {
  if (day) return day;
  if (!t.doneAt) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(t.doneAt))) return String(t.doneAt);
  const d = new Date(String(t.doneAt));
  return Number.isNaN(d.getTime()) ? String(t.doneAt).slice(0, 10) : dayKeyNow(d);
};

/** 复盘的去处（不跳转，单测和行内文案用）：阅读听力 → 最近一次交卷的解析（解析页默认停在第一道错题）；写作 → 最近一次批改；
 *  口语 → 这次练习的记录页，没有记录时去话题页的记录区；组卷模考 → 当次整套解析（需要 doneRef）；单词照旧打开原任务 */
export async function reviewLocation(t: Task, back: Back = "today", day?: string | null): Promise<RouteLocationRaw | null> {
  const g = t.target || {};
  const from = back === "diagnosis" ? "stats" : back;
  // 主进程记下了计入任务的那次记录（doneRef）或复盘待办的原记录（reviewRecordId）：直接打开，不再按篇目 + 日期猜
  const direct = refLocation(t, from, taskDay(t, day));
  if (direct) return direct;
  switch (t.kind) {
    case "reading": case "listening": {
      await loadLibrary().catch(() => null);
      let hit = latestExamResult(t, taskUnitIds(t).map((id) => findUnit(id)));
      if (!hit) {
        const recs = await api.get<{ records?: RecLite[]; list?: RecLite[] }>("/practice/v1/me/practice-history/records", { pageNo: 1, pageSize: 300 }).then((r) => r.records || r.list || []).catch(() => [] as RecLite[]);
        hit = latestExamResult(t, [], recs);
      }
      if (!hit) return null;
      return { name: "review", params: { resultId: hit.resultId }, query: { ...(hit.albumId ? { albumId: hit.albumId } : {}), from } };
    }
    case "writing": {
      const w = latestWriting(t, await writingHistory().catch(() => []));
      return w ? { path: `/write/review/${w.attemptId}`, query: { from } } : { path: "/writing", query: { view: "history" } };
    }
    case "speaking": {
      const d = taskDay(t, day);
      const { recs } = await speakingMatches(t, d);
      if (recs.length) return { path: "/speaking/review", query: { task: t.id, ...(d ? { day: d } : {}), from } };
      if (g.speakingTopicId && !g.speakingSetId) return { path: `/speaking/t/${encodeURIComponent(String(g.speakingTopicId))}`, query: { from, focus: "history" } };
      return { path: "/speaking", query: { focus: "history" } };
    }
    default: return null;
  }
}

/** 主按钮：按任务状态开始 / 继续 / 复盘 */
export async function openTaskMain(router: Router, t: Task, back: Back = "today", day?: string | null, opts?: OpenTaskOptions) {
  const a = taskAction(t);
  if (a === "review") return openReview(router, t, back, day);
  if (a === "continue" && t.kind === "speaking") return openSpeakingContinue(router, t, back, day);
  return openTask(router, t, back, opts);
}
export async function openReview(router: Router, t: Task, back: Back = "today", day?: string | null) {
  if (t.kind === "review") return openTask(router, t, back);
  stashed = { task: t, day: taskDay(t, day) };
  const loc = await reviewLocation(t, back, day);
  if (loc) return router.push(loc);
  toast("没找到这次的交卷记录，可以在「报告 · 练习记录」里找", "info");
  return router.push({ path: "/stats", query: { tab: "records" } });
}
/** 口语做了一部分：从今天第一道还没答的题接着练（单话题、整套都适用；随机模考每次抽题不同，照旧打开） */
async function openSpeakingContinue(router: Router, t: Task, back: Back, day?: string | null) {
  const g = t.target || {};
  if (g.speakingMock || (!g.speakingSetId && !g.speakingTopicId)) return openTask(router, t, back);
  const from = back === "diagnosis" ? "stats" : back;
  const { keys, recs } = await speakingMatches(t, taskDay(t, day) || dayKeyNow());
  const start = resumeIndex(keys, answeredKeys(recs));
  if (g.speakingSetId) return router.push({ path: "/speaking/practice", query: { set: String(g.speakingSetId), part: "0", start: String(start), from } });
  return router.push({ path: "/speaking/practice", query: { topic: String(g.speakingTopicId), start: String(start), from } });
}
