import { randomUUID } from "node:crypto";
import { newCard, review } from "./fsrs.js";
import { audioClip, sentencePrompts, sentenceWords, wordKey } from "./sentencePrompts.js";

const STYLES = new Set(["highlight", "underline", "wavy", "note"]);
const COLORS = new Set(["yellow", "green", "blue", "pink"]);
const REPLAY_PACK = "@replay";
const scopeWhere = "pack_id=? AND unit_id=? AND part_id=?";
const read = (row) => row && JSON.parse(row.data);

export function initStudyDb(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sentence_cards (
      id TEXT PRIMARY KEY, pack_id TEXT NOT NULL, unit_id TEXT NOT NULL, part_id TEXT NOT NULL,
      sentence_index INTEGER NOT NULL, data TEXT NOT NULL, due TEXT NOT NULL, created_at TEXT NOT NULL,
      UNIQUE (pack_id, unit_id, part_id, sentence_index)
    );
    CREATE INDEX IF NOT EXISTS sentence_cards_due ON sentence_cards(due);
    CREATE TABLE IF NOT EXISTS article_word_marks (
      pack_id TEXT NOT NULL, unit_id TEXT NOT NULL, part_id TEXT NOT NULL, word_id TEXT NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY (pack_id, unit_id, part_id, word_id)
    );
    CREATE INDEX IF NOT EXISTS article_word_marks_word ON article_word_marks(word_id);
    CREATE TABLE IF NOT EXISTS article_annotations (
      id TEXT PRIMARY KEY, pack_id TEXT NOT NULL, unit_id TEXT NOT NULL, part_id TEXT NOT NULL, data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS article_annotations_source ON article_annotations(pack_id, unit_id, part_id);
  `);
}

function identifier(value, name, optional = false) {
  if (value == null || value === "") {
    if (optional) return null;
    throw new TypeError(`${name} is required`);
  }
  if (typeof value === "number" && Number.isSafeInteger(value)) value = String(value);
  if (typeof value !== "string" || !value.trim() || /[\u0000-\u001f]/.test(value)) throw new TypeError(`invalid ${name}`);
  return value;
}

function textField(value, name, fallback = null) {
  if (value == null) return fallback;
  if (typeof value !== "string") throw new TypeError(`${name} must be a string`);
  return value.trim() ? value : fallback;
}

function integer(value, name, min = 0) {
  if (!Number.isSafeInteger(value) || value < min) throw new TypeError(`invalid ${name}`);
  return value;
}

function resolveArticle(B, input) {
  const unitId = identifier(input?.unitId, "unitId");
  const owner = B.packs.unitPackId(unitId);
  const packId = identifier(input?.packId, "packId", true) ?? owner ?? REPLAY_PACK;
  const unit = packId === REPLAY_PACK
    ? B.usingPacks ? null : B.getExam(unitId)
    : B.packs.studyUnit(packId, unitId);
  const parts = unit?.parts ?? [];
  let partId = identifier(input?.partId, "partId", true);
  if (partId === null && parts.length > 1) throw new TypeError("partId is required for a multi-part unit");
  if (partId === null && parts.length === 1) partId = String(parts[0].id);
  const part = parts.find((p) => String(p.id) === partId);
  return { source: { packId, unitId, partId }, keys: [packId, unitId, partId ?? ""], part };
}

function sentenceFromArticle(B, { part, source }, index) {
  if (!part) return {};
  let article = part.articleJson;
  if (typeof article === "string") {
    try { article = JSON.parse(article); } catch { article = null; }
  }
  const segments = article?.segments ?? [];
  for (const segment of segments) {
    const sentence = (segment.sentences ?? []).find((item) => Number(item.sentence_index) === index);
    if (!sentence) continue;
    const times = (segment.words ?? []).filter((word) => Number(word.sentence_index) === index);
    const start = sentence.start_time ?? times[0]?.start_time;
    const end = sentence.end_time ?? times.at(-1)?.end_time;
    const translations = source.packId === REPLAY_PACK
      ? B.replayData("GET", `/practice/v1/parts/${encodeURIComponent(source.partId)}/sentence-translations`, { locale: "zh-CN" })
      : B.packs.studyTranslations(source.packId, source.partId);
    const translation = translations?.translations?.find((item) => Number(item.sentenceIndex) === index)?.zhText;
    const clip = start == null || end == null ? null : audioClip(part.audioUrl, Number(start), Number(end));
    return { text: sentence.text, translation, clip };
  }
  return {};
}

function annotationFields(body, previous = {}) {
  const type = body.type ?? previous.type;
  if (!STYLES.has(type)) throw new TypeError("invalid annotation type");
  const color = type === "highlight" ? body.color ?? previous.color ?? "yellow" : null;
  if (color !== null && !COLORS.has(color)) throw new TypeError("invalid highlight color");
  const note = body.note === undefined ? previous.note ?? null : textField(body.note, "note");
  if (type === "note" && note === null) throw new TypeError("note is required for this type");

  const index = body.sentenceIndex === undefined ? previous.sentenceIndex : body.sentenceIndex;
  const sentenceIndex = index == null ? null : integer(index, "sentenceIndex");
  const inputRange = body.range ?? previous.range;
  const start = integer(inputRange?.start, "range.start");
  const end = integer(inputRange?.end, "range.end", start + 1);
  const text = textField(inputRange?.text, "range.text");
  if (text !== null && text.length !== end - start) throw new TypeError("range.text length must match its offsets");
  const area = textField(inputRange?.area, "range.area", "text");
  if (area !== "text" && area !== "question") throw new TypeError("invalid range.area");
  const rootScope = textField(inputRange?.rootScope, "range.rootScope");
  return { type, color, note, sentenceIndex, range: { start, end, text, area, rootScope } };
}

const reviewTypes = new Set(["word", "sentence"]);
const ratings = new Set([1, 2, 3]);
const wordQueueItem = ({ word = null, ...card }) => ({ type: "word", id: card.id, word, review: card });
const sentenceQueueItem = ({ review: card, ...sentence }) => ({ type: "sentence", id: sentence.id, sentence, review: card });

export function studyRoutes(B, on, ok, fail) {
  const db = B.db;
  initStudyDb(db);
  const route = (method, path, handler) => on(method, `/local/vocab/${path}`, (c) => {
    try { return handler(c); } catch (error) {
      if (error instanceof TypeError) return fail("400", error.message);
      throw error;
    }
  });
  const sentencesForArticle = db.prepare(`SELECT data FROM sentence_cards WHERE ${scopeWhere} ORDER BY sentence_index`);
  const wordsForArticle = db.prepare(`SELECT data FROM article_word_marks WHERE ${scopeWhere} ORDER BY word_id`);
  const annotationsForArticle = db.prepare(`SELECT data FROM article_annotations WHERE ${scopeWhere} ORDER BY rowid`);
  const wordById = db.prepare("SELECT data FROM vocab_cards WHERE id=?");
  const sentenceById = db.prepare("SELECT data FROM sentence_cards WHERE id=?");
  const saveWord = db.prepare(`
    INSERT INTO vocab_cards(id,data,due,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET data=excluded.data, due=excluded.due, updated_at=excluded.updated_at
  `);

  route("GET", "article", (c) => {
    const { source, keys } = resolveArticle(B, c.query);
    const sentences = sentencesForArticle.all(...keys).map(read);
    const words = wordsForArticle.all(...keys).map(read);
    const annotations = annotationsForArticle.all(...keys).map(read);
    return ok({ source, sentences, words, annotations, stats: { wordCount: words.length, sentenceCount: sentences.length } });
  });

  route("PUT", "article-words", (c) => {
    const body = c.body ?? {};
    const { source, keys } = resolveArticle(B, body.source);
    const text = textField(body.text, "text")?.trim();
    if (!text) throw new TypeError("text is required");
    const wordId = identifier(body.wordId, "wordId", true) ?? `w:${wordKey(text)}`;
    const suppliedTranslation = textField(body.translation, "translation");
    const book = identifier(body.book, "book", true) ?? "";
    return db.transaction(() => {
      const at = new Date().toISOString();
      const previous = read(db.prepare(`SELECT data FROM article_word_marks WHERE ${scopeWhere} AND word_id=?`).get(...keys, wordId));
      const translation = body.translation === undefined ? previous?.translation ?? null : suppliedTranslation;
      const word = { wordId, text, translation, source };
      db.prepare(`
        INSERT INTO article_word_marks(pack_id,unit_id,part_id,word_id,data) VALUES(?,?,?,?,?)
        ON CONFLICT(pack_id,unit_id,part_id,word_id) DO UPDATE SET data=excluded.data
      `).run(...keys, wordId, JSON.stringify(word));
      const existing = read(wordById.get(wordId));
      const card = existing ?? newCard(wordId, book, Date.parse(at));
      const details = { text, translation: translation ?? existing?.word?.translation ?? null };
      saveWord.run(wordId, JSON.stringify({ ...card, word: details }), card.due ?? null, at);
      const stars = B.kvGet("vocab:stars", {}) ?? {};
      if (!Object.hasOwn(stars, wordId)) {
        B.kvSet("vocab:stars", { ...stars, [wordId]: { at, word: text, source } });
      }
      return ok({ word, review: wordQueueItem(card).review });
    }).immediate();
  });

  route("DELETE", "article-words/{id}", (c) => {
    const { keys } = resolveArticle(B, c.query);
    const { changes } = db.prepare(`DELETE FROM article_word_marks WHERE ${scopeWhere} AND word_id=?`).run(...keys, c.params.id);
    return ok({ removed: changes > 0 });
  });

  route("POST", "sentences", (c) => {
    const body = c.body ?? {};
    const article = resolveArticle(B, body.source);
    const sentenceIndex = integer(body.source.sentenceIndex, "sentenceIndex");
    return db.transaction(() => {
      const existing = read(db.prepare(`SELECT data FROM sentence_cards WHERE ${scopeWhere} AND sentence_index=?`).get(...article.keys, sentenceIndex));
      if (existing) return ok({ card: existing, created: false });

      const installed = sentenceFromArticle(B, article, sentenceIndex);
      const text = textField(body.text, "text") ?? textField(installed.text, "text");
      if (!text) throw new TypeError("sentence text is required when absent from the installed article");
      const translation = body.translation === undefined ? textField(installed.translation, "translation") : textField(body.translation, "translation");
      const note = textField(body.note, "note");
      const words = sentenceWords(text, body.words === undefined ? [] : body.words, wordsForArticle.all(...article.keys).map(read));
      const clip = body.audio === undefined ? installed.clip : body.audio === null ? null :
        audioClip(body.audio?.url, body.audio?.startSeconds, body.audio?.endSeconds);
      if (body.audio != null && !clip) throw new TypeError("audio needs a local media URL and a valid time range");
      const id = randomUUID();
      const now = Date.now();
      const createdAt = new Date(now).toISOString();
      const card = {
        id, source: { ...article.source, sentenceIndex }, text, translation, words, note, createdAt,
        prompts: sentencePrompts(text, translation, words, clip), review: newCard(id, article.source.packId, now)
      };
      db.prepare("INSERT INTO sentence_cards(id,pack_id,unit_id,part_id,sentence_index,data,due,created_at) VALUES(?,?,?,?,?,?,?,?)")
        .run(id, ...article.keys, sentenceIndex, JSON.stringify(card), card.review.due, createdAt);
      return ok({ card, created: true });
    }).immediate();
  });

  route("GET", "sentences", (c) => {
    const limit = Math.min(500, integer(Number(c.query.limit ?? 100), "limit", 1));
    const offset = integer(Number(c.query.offset ?? 0), "offset");
    const cards = db.prepare("SELECT data FROM sentence_cards ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?").all(limit, offset).map(read);
    const { total } = db.prepare("SELECT COUNT(*) AS total FROM sentence_cards").get();
    return ok({ cards, total, limit, offset });
  });

  route("DELETE", "sentences/{id}", (c) => {
    const { changes } = db.prepare("DELETE FROM sentence_cards WHERE id=?").run(c.params.id);
    return ok({ removed: changes > 0 });
  });

  route("POST", "annotations", (c) => {
    const body = c.body ?? {};
    const { source, keys } = resolveArticle(B, body.source);
    const createdAt = new Date().toISOString();
    const annotation = { id: randomUUID(), source, ...annotationFields(body), createdAt, updatedAt: createdAt };
    db.prepare("INSERT INTO article_annotations(id,pack_id,unit_id,part_id,data) VALUES(?,?,?,?,?)")
      .run(annotation.id, ...keys, JSON.stringify(annotation));
    return ok({ annotation });
  });

  route("PUT", "annotations/{id}", (c) => db.transaction(() => {
    const previous = read(db.prepare("SELECT data FROM article_annotations WHERE id=?").get(c.params.id));
    if (!previous) return fail("40404", "没有这条标注");
    const annotation = { ...previous, ...annotationFields(c.body ?? {}, previous), updatedAt: new Date().toISOString() };
    db.prepare("UPDATE article_annotations SET data=? WHERE id=?").run(JSON.stringify(annotation), annotation.id);
    return ok({ annotation });
  }).immediate());

  route("DELETE", "annotations/{id}", (c) => {
    const { changes } = db.prepare("DELETE FROM article_annotations WHERE id=?").run(c.params.id);
    return ok({ removed: changes > 0 });
  });

  route("GET", "review-queue", (c) => {
    const type = c.query.type ?? null;
    if (type !== null && !reviewTypes.has(type)) throw new TypeError("invalid card type");
    const limit = Math.min(500, integer(Number(c.query.limit ?? 100), "limit", 1));
    const instant = c.query.asOf === undefined ? Date.now() : Date.parse(c.query.asOf);
    if (!Number.isFinite(instant)) throw new TypeError("invalid asOf");
    const asOf = new Date(instant).toISOString();
    const rows = db.prepare(`
      WITH cards AS (
        SELECT 'word' AS type, id, data, julianday(due) AS due FROM vocab_cards
          WHERE (? IS NULL OR ? = 'word') AND COALESCE(json_extract(data,'$.mastered'),0) = 0
        UNION ALL
        SELECT 'sentence' AS type, id, data, julianday(due) AS due FROM sentence_cards
          WHERE (? IS NULL OR ? = 'sentence')
      )
      SELECT type, data, COUNT(*) OVER () AS total FROM cards
      WHERE due <= julianday(?) ORDER BY due, type, id LIMIT ?
    `).all(type, type, type, type, asOf, limit);
    const items = rows.map((r) => r.type === "word" ? wordQueueItem(read(r)) : sentenceQueueItem(read(r)));
    return ok({ items, total: rows[0]?.total ?? 0, asOf });
  });

  route("POST", "review", (c) => {
    const { type, id: rawId, rating, expectedReps } = c.body ?? {};
    if (!reviewTypes.has(type)) throw new TypeError("invalid card type");
    const id = identifier(rawId, "id");
    if (!ratings.has(rating)) throw new TypeError("rating must be 1, 2 or 3");
    if (expectedReps !== undefined) integer(expectedReps, "expectedReps");
    return db.transaction(() => {
      const sentence = type === "sentence";
      const stored = read((sentence ? sentenceById : wordById).get(id));
      if (!stored) return fail("40404", "没有这张卡片");

      const metadata = sentence ? stored.review : stored;
      const reps = metadata.reps ?? 0;
      if (expectedReps !== undefined && expectedReps !== reps) {
        return fail("409", "复习状态已更新", { review: sentence ? metadata : wordQueueItem(metadata).review });
      }
      const now = Date.now();
      const at = new Date(now).toISOString();
      const next = review({ ...newCard(id, metadata.book ?? "", now), ...metadata }, rating, now);
      if (rating === 1) next.unsure = (next.unsure ?? 0) + 1;
      if (sentence) {
        const card = { ...stored, review: { ...next, lastRating: rating } };
        db.prepare("UPDATE sentence_cards SET data=?, due=? WHERE id=?").run(JSON.stringify(card), next.due, id);
        return ok({ item: sentenceQueueItem(card) });
      }
      saveWord.run(id, JSON.stringify(next), next.due, at);
      db.prepare("INSERT INTO vocab_log(entry_id,book,at,kind,rating) VALUES(?,?,?,?,?)").run(id, next.book, at, "review", rating);
      return ok({ item: wordQueueItem(next) });
    }).immediate();
  });
}
