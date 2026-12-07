import type { Article, Paragraph, Part, Sentence, Word } from "./types";

/** 解析 articleJson（字符串或对象）为段落/句子；听力带逐词时间轴 */
export function parseArticle(part: Part): Article | null {
  let aj: any = part.articleJson;
  if (typeof aj === "string") { try { aj = JSON.parse(aj); } catch { aj = null; } }
  if (!aj || !Array.isArray(aj.segments) || !aj.segments.length) return null;
  const timed = aj.segments.some((s: any) => Array.isArray(s.words) && s.words.length);
  const paragraphs: Paragraph[] = aj.segments.map((seg: any) => {
    const words: Word[] = (Array.isArray(seg.words) ? seg.words : []).map((w: any) => ({ text: String(w.text ?? ""), start: Number(w.start_time), end: Number(w.end_time), si: Number(w.sentence_index) }));
    const sentences: Sentence[] = (Array.isArray(seg.sentences) ? seg.sentences : []).map((s: any) => ({
      index: Number(s.sentence_index), text: String(s.text ?? ""),
      start: s.start_time != null ? Number(s.start_time) : undefined, end: s.end_time != null ? Number(s.end_time) : undefined,
      words: words.filter((w) => w.si === Number(s.sentence_index))
    }));
    if (!sentences.length && seg.text) sentences.push({ index: -1, text: String(seg.text) });
    const p: Paragraph = { sentences };
    if (!timed && sentences[0]) {
      // 段落字母：“A  The story …” / “(A) In 1956 …”（下面再核对是否 A、B、C 连续，避免把冠词 A 当成段落号）
      const m = /^\(?([A-Z])\)?\s{1,3}(?=\S)/.exec(sentences[0].text);
      if (m) { p.label = m[1]; (p as any).raw = sentences[0].text; sentences[0] = { ...sentences[0], text: sentences[0].text.slice(m[0].length) }; }
    }
    if (timed) { p.start = Number(seg.start_time); p.end = Number(seg.end_time); }
    return p;
  }).filter((p: Paragraph) => p.sentences.length);
  const labeled = paragraphs.filter((p) => p.label);
  const seq = labeled.length >= 2 && labeled.every((p, i) => p.label === String.fromCharCode(65 + i));
  for (const p of paragraphs) {
    const raw = (p as any).raw; delete (p as any).raw;
    if (p.label && !seq) { p.sentences[0] = { ...p.sentences[0], text: raw }; delete p.label; }
  }
  return { title: aj.title, paragraphs, timed };
}

/** "5-7" / "18" / "3,5" → 句号集合 */
export function sentenceSet(si?: string | null): number[] {
  if (si == null || si === "") return [];
  const out: number[] = [];
  for (const part of String(si).split(/[,，\s]+/)) {
    const m = /^(\d+)\s*[-–~]\s*(\d+)$/.exec(part);
    if (m) { for (let i = Number(m[1]); i <= Number(m[2]) && out.length < 400; i++) out.push(i); }
    else if (/^\d+$/.test(part)) out.push(Number(part));
  }
  return out;
}
