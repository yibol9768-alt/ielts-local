// 任务卡 → 对应页面（做题 / 写作 / 口语 / 背词 / 组卷）。带 from=today，做完退出时回到「今天」。
import type { Router } from "vue-router";
import { api } from "../api";
import { allUnits, findUnit, loadLibrary } from "../library";
import { toast } from "../overlay";
import type { Task } from "./types";

export async function openTask(router: Router, t: Task, back: "today" | "diagnosis" = "today") {
  const g = t.target || {};
  const from = { from: back };
  switch (t.kind) {
    case "reading": case "listening": {
      const id = g.unitId || g.unitIds?.find((x) => !findUnit(x)?.resultId) || g.unitIds?.[0];
      if (!id) return router.push({ path: "/library" });
      const qid = (g.questionIds as string[] | undefined)?.[0] || (g.questionId as string | undefined);
      return router.push({ name: "exam", params: { unitId: id }, query: { ...(g.albumId ? { albumId: g.albumId } : {}), ...(qid ? { questionId: String(qid) } : g.qNumber ? { q: String(g.qNumber) } : {}), ...from } });
    }
    case "writing": return router.push(g.writingUnitId ? { path: `/write/${g.writingUnitId}`, query: from } : { path: "/writing" });
    case "speaking":
      if (g.speakingMock) return router.push({ path: "/speaking/practice", query: { mock: "random", ...from } });
      // 整套口语：主进程同时给 speakingTopicId 和 speakingSetId（同值），按套题打开，与「口语 → 模考与记录」同一入口
      if (g.speakingSetId) return router.push({ path: "/speaking/practice", query: { set: String(g.speakingSetId), part: "0", ...from } });
      return router.push(g.speakingTopicId ? { path: "/speaking/practice", query: { topic: g.speakingTopicId, ...from } } : { path: "/speaking" });
    case "vocab": {
      // 按任务指定的词书与定额启动：新学定额为 0 时只复习
      const n = g.newWords, r = g.reviewWords;
      const mode = n === 0 && (r ?? 0) > 0 ? "review" : "new";
      return router.push({ path: "/vocab/study", query: { mode, ...(g.vocabBook ? { book: String(g.vocabBook) } : {}), ...(n != null ? { n: String(n) } : {}), ...(r != null ? { r: String(r) } : {}), ...from } });
    }
    case "review": {
      if (g.resultId) return router.push({ name: "review", params: { resultId: String(g.resultId) }, query: { ...(g.questionId ? { questionId: String(g.questionId) } : {}), ...from } });
      if (g.mode === "vocab-wrong" || g.mode === "wrong") return router.push({ path: "/vocab/study", query: { mode: "wrong", ...from } });
      // 复盘任务：主进程给 channel + unitId，表示把低正确率的那篇重做一遍
      if (g.unitId) return router.push({ name: "exam", params: { unitId: String(g.unitId) }, query: { ...(g.albumId ? { albumId: g.albumId } : {}), fresh: "1", ...from } });
      return router.push({ path: "/stats" });
    }
    case "mock": {
      const c = g.compose;
      await loadLibrary().catch(() => null);
      try {
        let comp: { compositionId: string };
        const sel = (c as any)?.selections as { unitId: string; albumId: string; partId: string }[] | undefined;
        if (sel?.length) comp = await api.post("/practice/v1/mixed-practice/manual-compositions", { channel: c?.channel || "reading", selections: sel.map(({ unitId, albumId, partId }) => ({ unitId, albumId, partId })) });
        else if (g.unitIds?.length) {
          const selections = g.unitIds.map((id) => findUnit(id)).filter(Boolean).map((u) => ({ albumId: u!.albumId, unitId: u!.id, partId: u!.partId }));
          comp = await api.post("/practice/v1/mixed-practice/manual-compositions", { channel: c?.channel || findUnit(g.unitIds[0])?.channel || "reading", selections });
        } else {
          if (!allUnits().some((u) => u.channel === (c?.channel || "reading"))) { toast("还没有可以组卷的题包，先去下载中心装题包", "info"); return router.push("/downloads"); }
          comp = await api.post("/practice/v1/mixed-practice/compose", { channel: c?.channel || "reading", onlyUndone: true, difficulty: "random", seed: Date.now() });
        }
        return router.push({ name: "exam", params: { unitId: "c" }, query: { composition: comp.compositionId, ...from } });
      } catch (e: any) { toast(/NOT_ENOUGH/.test(String(e?.message)) ? "本地题库凑不齐一整套，多装几个题包再试" : e?.message || "组卷失败", "error"); }
      return;
    }
  }
}
