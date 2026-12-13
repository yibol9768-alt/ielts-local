import { readJson } from "./catalog.js";
import { isBlankExamPayload } from "./examAttempts.js";
import { listMistakes } from "./mistakes.js";
import { speakingHistory } from "../speakingStore.js";

export const EXAM_SKILLS = ["reading", "listening"];
export const PRACTICE_REVIEW_SKILLS = ["speaking", "writing"];
const KEY = "coach:exam-reviews";
const REVOKED = "coach:exam-review-revocations";
const storedMarks = (backend) => new Map(Object.entries(backend.kvGet(KEY) ?? {}));

export function taskReviewId(task) {
  if (task.kind === "review") return task.target?.reviewResultId;
  if (PRACTICE_REVIEW_SKILLS.includes(task.kind)) return task.target?.reviewRecordId;
}

export function reviewMarks(backend, cutoff) {
  return new Map([...storedMarks(backend)].filter(([, at]) => typeof at === "string" && (!cutoff || at <= cutoff)));
}

// 保留撤销前的复盘时间，用于识别仅靠这次标记完成的任务。旧笔记和手动任务仍保留。
export function reviewRevocations(backend) {
  return new Map(Object.entries(backend.kvGet(REVOKED) ?? {}));
}

export function saveReviewReceipts(backend, entries) {
  if (!entries.size) return;
  const marks = storedMarks(backend);
  const revoked = reviewRevocations(backend);
  let changed = false;
  for (const [id, at] of entries) {
    if (marks.has(id) || revoked.has(id)) continue;
    marks.set(id, at);
    changed = true;
  }
  if (changed) backend.kvSet(KEY, Object.fromEntries(marks));
}

export function examReviewRoutes(backend, on, ok, fail) {
  const route = "/local/coach/exam-reviews/{id}";
  const find = (id) => {
    const attempt = backend.db.prepare("SELECT * FROM attempts WHERE id=? AND kind IN ('exam','writing')").get(id);
    if (attempt?.kind === "writing" || (attempt?.kind === "exam" && EXAM_SKILLS.includes(attempt.channel))) return attempt;
    return speakingHistory(backend).find((record) => record.id === id);
  };
  on("GET", "/local/coach/mistakes", () => ok({ list: listMistakes(backend, reviewMarks(backend)) }));
  on("GET", route, ({ params: { id } }) => {
    const attempt = find(id);
    if (!attempt) return fail("40404", "找不到这次练习");
    return ok({ attemptId: id, reviewedAt: reviewMarks(backend).get(id) ?? null });
  });
  on("PUT", route, ({ params: { id } }) => {
    const attempt = find(id);
    if (!attempt) return fail("40404", "找不到这次练习");
    if (attempt.kind === "exam" && (!attempt.graded || !Number.isFinite(attempt.correct) || !(attempt.total > attempt.correct) ||
      isBlankExamPayload(readJson(attempt.payload)))) {
      return fail("409", "这次练习没有可标记的错题");
    }
    const marks = storedMarks(backend);
    const revoked = reviewRevocations(backend);
    const previous = marks.get(id);
    const reviewedAt = typeof previous === "string" ? previous : new Date().toISOString();
    if (reviewedAt !== previous || revoked.has(id)) backend.db.transaction(() => {
      marks.set(id, reviewedAt);
      backend.kvSet(KEY, Object.fromEntries(marks));
      if (revoked.delete(id)) backend.kvSet(REVOKED, Object.fromEntries(revoked));
    })();
    return ok({ attemptId: id, reviewedAt });
  });
  on("DELETE", route, ({ params: { id } }) => {
    const attempt = find(id);
    if (!attempt) return fail("40404", "找不到这次练习");
    const marks = storedMarks(backend);
    const reviewedAt = marks.get(id);
    if (typeof reviewedAt === "string") backend.db.transaction(() => {
      const revoked = reviewRevocations(backend);
      revoked.set(id, reviewedAt);
      marks.delete(id);
      backend.kvSet(KEY, Object.fromEntries(marks));
      backend.kvSet(REVOKED, Object.fromEntries(revoked));
    })();
    return ok({ attemptId: id, reviewedAt: null });
  });
}

export function reviewReceipts(backend, cutoff, marked, revoked) {
  const notes = new Map();
  for (const row of backend.db.prepare(`SELECT scope, question_id, updated_at FROM question_notes
    WHERE scope LIKE 'attempt:%' AND updated_at <= ? AND trim(content) <> ''`).all(cutoff)) {
    const id = row.scope.slice("attempt:".length);
    if (!notes.has(id)) notes.set(id, new Map());
    notes.get(id).set(String(row.question_id), row.updated_at);
  }
  return (attempt) => {
    if (revoked.has(attempt.id)) return null;
    const at = marked.get(attempt.id);
    if (at >= attempt.at) return at;
    const written = notes.get(attempt.id);
    if (!written) return null;
    const wrong = backend.ai.getReview?.(attempt.id)?.details?.filter(({ state }) => state === "0" || state === "2") ?? [];
    // 解析接口也会被报告预读。只有该次交卷的每道错题都留了笔记，才用旧笔记推断复盘。
    const times = wrong.map(({ questionId }) => written.get(String(questionId)));
    return times.length && times.every((time) => time >= attempt.at) ? times.sort().at(-1) : null;
  };
}
