import { readJson } from "./catalog.js";
import { examTitles, isBlankExamPayload } from "./examAttempts.js";
import { classifyQuestion, QUESTION_LABELS } from "./questionTypes.js";

export function listMistakes(backend, marks) {
  // 组卷交卷的单篇子卷也存为 exam。每篇只看最近交卷，重做全对后便移出错题本。
  const latest = backend.db.prepare(`
    WITH ranked AS (
      SELECT id, channel, unit_id, payload, created_at, correct, total, graded,
        ROW_NUMBER() OVER by_unit AS recency, COUNT(*) OVER (PARTITION BY channel, unit_id) AS attempts
      FROM attempts WHERE kind='exam' AND channel IN ('reading', 'listening')
      WINDOW by_unit AS (PARTITION BY channel, unit_id ORDER BY created_at DESC, rowid DESC)
    )
    SELECT * FROM ranked WHERE recency=1 AND graded=1 AND correct<total ORDER BY created_at DESC, id
  `);
  const list = [];
  for (const row of latest.iterate()) {
    if (isBlankExamPayload(readJson(row.payload))) continue;
    const review = backend.ai.getReview(row.id);
    if (!review?.parts?.length) continue;
    const wrong = [];
    let total = 0, correct = 0;
    for (const part of review.parts) for (const group of part.groups ?? []) for (const q of group.questions ?? []) {
      if (q.state == null || q.rightAnswer == null) continue;
      total++;
      if (String(q.state) === "1") { correct++; continue; }
      const questionType = classifyQuestion(row.channel, group, q);
      const typeLabel = QUESTION_LABELS[questionType];
      wrong.push({
        questionId: String(q.id ?? ""), qNumber: String(q.qNumber ?? ""), partId: part.id,
        questionType, typeLabel, typeKey: typeLabel.replace(/[\s（）()·/、或]/g, "").replace("示意图", "图示").toLowerCase(),
        userAnswer: String(q.userAnswer ?? ""), rightAnswer: String(q.rightAnswer).split("|")[0]
      });
    }
    if (!wrong.length) continue;
    const meta = backend.unitMeta(row.unit_id);
    const { title, titleZh } = examTitles(row.unit_id, row.channel, meta, review.unit, review.parts[0]);
    list.push({
      resultId: row.id, unitId: row.unit_id, albumId: meta?.albumId, channel: row.channel,
      title: titleZh, titleZh, fullTitle: titleZh === title ? title : `${titleZh}（${title}）`, at: row.created_at,
      correct, total, wrong, attempts: row.attempts, reviewedAt: marks.get(row.id) ?? null
    });
  }
  return list;
}
