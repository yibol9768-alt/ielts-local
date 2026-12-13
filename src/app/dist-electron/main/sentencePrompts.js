// Offsets refer to the exact stored sentence, in JavaScript UTF-16 code units.
const tokenPattern = /[\p{L}\p{N}]+(?:['’\p{Pd}][\p{L}\p{N}]+)*/gu;
const wordChar = "[\\p{L}\\p{M}\\p{N}'’\\p{Pd}]";
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const wordKey = (s) => s.trim().normalize("NFKC").toLowerCase().replace(/’/g, "'");

function occurrences(sentence, text) {
  const pattern = escapeRegExp(text).replace(/['’]/g, "['’]");
  return [...sentence.matchAll(new RegExp(`(?<!${wordChar})${pattern}(?!${wordChar})`, "giu"))]
    .map((m) => ({ start: m.index, end: m.index + m[0].length }));
}

export function sentenceWords(sentence, requested, inferred) {
  if (!Array.isArray(requested)) throw new TypeError("words must be an array");
  const words = new Map();
  for (const [list, explicit] of [[requested, true], [inferred, false]]) {
    for (const item of list) {
      const { text, translation, wordId, start, end } = typeof item === "string" ? { text: item } : item ?? {};
      if (typeof text !== "string" || !text.trim() ||
          (translation != null && typeof translation !== "string") ||
          (wordId != null && (typeof wordId !== "string" || !wordId.trim()))) {
        throw new TypeError("each word needs text and optional translation and wordId");
      }
      let matches = occurrences(sentence, text.trim());
      if (start !== undefined || end !== undefined) {
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end > sentence.length ||
            end <= start || wordKey(sentence.slice(start, end)) !== wordKey(text)) {
          throw new TypeError("word offsets must match the sentence text");
        }
        matches = [{ start, end }];
      }
      if (explicit && !matches.length) throw new TypeError(`word is absent from sentence: ${text}`);
      for (const { start, end } of matches) {
        const key = `${start}:${end}`;
        if (!words.has(key)) {
          words.set(key, { text: sentence.slice(start, end), translation: translation ?? null, wordId: wordId ?? null, start, end });
        }
      }
    }
  }
  return [...words.values()].sort((a, b) => a.start - b.start || a.end - b.end);
}

export function audioClip(url, startSeconds, endSeconds) {
  if (typeof url !== "string" || !Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) ||
      startSeconds < 0 || endSeconds <= startSeconds) return null;
  // Store the media reference independently of the loopback port used this session.
  if (!url.startsWith("media:")) {
    const match = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/media\/(.+)$/.exec(url);
    if (!match) return null;
    url = `media:${match[1]}`;
  }
  return url.length > 6 ? { url, startSeconds, endSeconds } : null;
}

export function sentencePrompts(text, translation, words, clip) {
  const tokens = [...text.matchAll(tokenPattern)];
  const longest = tokens.reduce((best, token) => !best || token[0].length > best[0].length ? token : best, null);
  const targets = words.length ? words : longest ? [{ start: longest.index, end: longest.index + longest[0].length }] : [];
  return {
    cloze: targets.map(({ start, end }) => ({
      start, end, answer: text.slice(start, end), prompt: `${text.slice(0, start)}____${text.slice(end)}`
    })),
    dictation: {
      answer: text,
      audio: clip ? { type: "clip", ...clip } : { type: "tts", text, lang: "en-GB" }
    },
    translation: translation ? { enToZh: { prompt: text, answer: translation }, zhToEn: { prompt: translation, answer: text } } : null
  };
}
