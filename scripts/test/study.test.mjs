import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { newCard, review } from "../../src/app/dist-electron/main/fsrs.js";
import { PackStore } from "../../src/app/dist-electron/main/pack/store.js";
import { vocabRoutes } from "../../src/app/dist-electron/main/vocabStore.js";

const require = createRequire(import.meta.url);
const NativeDb = process.env.STUDY_SQLITE_MODULE ? require(process.env.STUDY_SQLITE_MODULE) : null;
const root = { packId: "sample", unitId: "unit-1", partId: "part-1" };
const sentenceText = "🦋 The tiny moth sees another moth.";
const translate = "这只小蛾看见另一只蛾。";
const utcAfter = (iso, ms) => new Date(Date.parse(iso) + ms).toISOString();

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ielts-study-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const packsDir = path.join(dir, "packs");
  const file = path.join(dir, "localapp-user.db");
  const json = (rel, data) => {
    const dest = path.join(packsDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, JSON.stringify(data));
  };
  json("registry.json", { packs: [{ packId: "sample", enabled: true }, { packId: "other", enabled: true }] });
  for (const packId of ["sample", "other"]) {
    json(`${packId}/manifest.json`, {});
    json(`${packId}/content/units/unit-1.json`, { parts: [{
      id: "part-1",
      audioUrl: "media:sample.test/part.mp3",
      articleJson: JSON.stringify({ segments: [{
        sentences: [{ sentence_index: 0, text: sentenceText }, { sentence_index: 1, text: "Birds fly south." }],
        words: [{ sentence_index: 0, text: "The", start_time: 2.25 }, { sentence_index: 0, text: "moth", end_time: 4.5 }]
      }] })
    }] });
    json(`${packId}/content/translations/part-1.json`, { translations: [{ sentenceIndex: 0, zhText: packId === "sample" ? translate : "另一份译文" }] });
  }

  function open() {
    const db = NativeDb ? new NativeDb(file) : new DatabaseSync(file);
    if (!NativeDb) {
      db.transaction = (fn) => Object.assign(
        () => transaction("BEGIN", fn),
        { immediate: () => transaction("BEGIN IMMEDIATE", fn) }
      );
    }
    function transaction(begin, fn) {
      db.exec(begin);
      try {
        const result = fn();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
    db.exec("CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)");
    const packs = new PackStore(packsDir, { mediaPrefix: "http://127.0.0.1:28080/media/" });
    const kvGet = (key, fallback) => {
      const row = db.prepare("SELECT v FROM kv WHERE k=?").get(key);
      return row ? JSON.parse(row.v) : fallback;
    };
    const kvSet = (key, value) => db.prepare("INSERT OR REPLACE INTO kv(k,v) VALUES(?,?)").run(key, JSON.stringify(value));
    const B = { db, packs, kvGet, kvSet, usingPacks: true };
    const routes = new Map();
    vocabRoutes(B, (method, url, fn) => routes.set(`${method} ${url}`, fn),
      (data) => ({ code: "200", data }), (code, msg, data = null) => ({ code, msg, data }));
    function response(method, endpoint, { body, query, id } = {}) {
      const fn = routes.get(`${method} /local/vocab/${endpoint}`);
      assert.ok(fn, `route ${method} ${endpoint} exists`);
      const name = /\{(\w+)\}/.exec(endpoint)?.[1];
      return fn({ body, query: query ?? {}, params: name ? { [name]: id } : {} });
    }
    function request(method, endpoint, options) {
      const result = response(method, endpoint, options);
      assert.equal(result.code, "200", result.msg);
      return result.data;
    }
    return { request, response, close: () => db.close() };
  }
  return open;
}

function addSentence(client, sentenceIndex = 0, overrides = {}) {
  return client.request("POST", "sentences", { body: { source: { ...root, sentenceIndex }, ...overrides } });
}

test("sentences use pack data, have ready-to-render exercise prompts, and dedupe by source", (t) => {
  const c = fixture(t)();
  try {
    const { review: wordReview } = c.request("PUT", "article-words", { body: { source: root, text: "moth", wordId: "entry-moth", translation: "蛾" } });
    assert.equal(wordReview.state, 0);
    const { card, created } = addSentence(c, 0, { note: "复习比较结构" });
    assert.equal(created, true);
    assert.equal(card.text, sentenceText);
    assert.equal(card.translation, translate);
    assert.equal(card.note, "复习比较结构");
    assert.deepEqual(card.words, [
      { text: "moth", translation: "蛾", wordId: "entry-moth", start: 12, end: 16 },
      { text: "moth", translation: "蛾", wordId: "entry-moth", start: 30, end: 34 }
    ]);
    assert.deepEqual(card.prompts.cloze.map(({ prompt }) => prompt), ["🦋 The tiny ____ sees another moth.", "🦋 The tiny moth sees another ____."]);
    assert.deepEqual(card.prompts.dictation.audio, { type: "clip", url: "media:sample.test/part.mp3", startSeconds: 2.25, endSeconds: 4.5 });
    assert.deepEqual(card.prompts.translation.zhToEn, { prompt: translate, answer: sentenceText });
    assert.equal(card.review.due, card.createdAt);
    const duplicate = addSentence(c, 0, { source: { unitId: root.unitId, sentenceIndex: 0 }, note: "different retry" });
    assert.deepEqual(duplicate, { card, created: false });

    const other = addSentence(c, 0, { source: { ...root, packId: "other", sentenceIndex: 0 } }).card;
    assert.notEqual(other.id, card.id);
    assert.equal(other.translation, "另一份译文");
    const untimed = addSentence(c, 1).card;
    assert.deepEqual(untimed.prompts.dictation.audio, { type: "tts", text: "Birds fly south.", lang: "en-GB" });
    assert.deepEqual(untimed.prompts.cloze[0], { start: 0, end: 5, answer: "Birds", prompt: "____ fly south." });
    assert.equal(untimed.prompts.translation, null);

    const article = c.request("GET", "article", { query: { unitId: root.unitId } });
    assert.deepEqual(article.source, root);
    assert.deepEqual(article.stats, { wordCount: 1, sentenceCount: 2 });
    assert.deepEqual(article.sentences.map((s) => s.id), [card.id, untimed.id]);
    assert.equal(c.request("GET", "sentences", { query: { limit: "1", offset: "1" } }).total, 3);
    assert.equal(c.request("DELETE", "sentences/{id}", { id: card.id }).removed, true);
    assert.equal(c.request("DELETE", "sentences/{id}", { id: card.id }).removed, false);
    assert.deepEqual(c.request("GET", "article", { query: root }).stats, { wordCount: 1, sentenceCount: 1 });
  } finally { c.close(); }
});

test("mixed due queue includes legacy word cards and writes both types back with FSRS", (t) => {
  const c = fixture(t)();
  try {
    const card = addSentence(c).card;
    const id = card.id; // Deliberately reuse the ID in the legacy word table.
    const legacy = newCard(id, "legacy", Date.parse(card.createdAt) - 1000);
    const future = newCard("future", "legacy", Date.parse(card.createdAt) + 60_000);
    c.request("PUT", "cards", { body: { cards: [legacy, future, { ...legacy, id: "mastered", mastered: true }] } });
    const initial = c.request("GET", "review-queue", { query: { asOf: card.createdAt } });
    assert.deepEqual(initial.items.map(({ type, id }) => [type, id]), [["word", id], ["sentence", id]]);
    assert.deepEqual(initial.items[0], { type: "word", id, word: null, review: legacy });
    const limited = c.request("GET", "review-queue", { query: { asOf: card.createdAt, limit: "1" } });
    assert.equal(limited.items.length, 1);
    assert.equal(limited.total, 2);
    for (const [type, rating] of [["word", 2], ["sentence", 1]]) {
      const { item } = c.request("POST", "review", { body: { type, id, rating, expectedReps: 0 } });
      const before = type === "word" ? legacy : card.review;
      const { lastRating, unsure, ...schedule } = item.review;
      assert.deepEqual(schedule, review(before, rating, Date.parse(item.review.last)));
      if (type === "sentence") {
        assert.equal(lastRating, 1);
        assert.equal(unsure, 1);
        assert.equal(item.review.due, utcAfter(item.review.last, 10 * 60_000));
        assert.equal(c.request("GET", "review-queue", { query: { type, asOf: utcAfter(item.review.due, -1) } }).total, 0);
        assert.equal(c.request("GET", "review-queue", { query: { type, asOf: item.review.due } }).items[0].id, id);
      }
      const retry = c.response("POST", "review", { body: { type, id, rating, expectedReps: 0 } });
      assert.equal(retry.code, "409");
      assert.equal(retry.data.review.reps, 1);
    }
    assert.equal(c.request("GET", "review-queue").total, 0);
    assert.equal(c.request("GET", "log").events[0].rating, 2);
    const next = c.request("POST", "review", { body: { type: "sentence", id, rating: 3, expectedReps: 1 } }).item.review;
    assert.equal(next.reps, 2);
    assert.equal(next.state, 2);
    assert.equal(addSentence(c).card.review.reps, 2);
    assert.equal(c.request("DELETE", "cards/{id}", { id }), true);
    assert.equal(c.request("GET", "cards").cards.some((w) => w.id === id), false);
    assert.equal(c.request("GET", "article", { query: root }).sentences[0].id, id);
  } finally { c.close(); }
});

test("all article styles and study progress survive closing and reopening user storage", (t) => {
  const open = fixture(t);
  const first = open();
  let sentence, annotationId;
  try {
    first.request("PUT", "article-words", { body: { source: root, text: "moth" } });
    sentence = addSentence(first).card;
    first.request("POST", "review", { body: { type: "sentence", id: sentence.id, rating: 3 } });
    const styles = [
      ...["yellow", "green", "blue", "pink"].map((color) => ({ type: "highlight", color })),
      { type: "underline" }, { type: "wavy" }, { type: "note", note: "原批注" }
    ];
    const annotations = styles.map((style) => first.request("POST", "annotations", { body: {
      ...style, source: root, sentenceIndex: 0, range: { start: 12, end: 16, text: "moth" }
    } }).annotation);
    annotationId = annotations.at(-1).id;
    const edit = first.request("PUT", "annotations/{id}", { id: annotationId, body: { note: "修改批注" } }).annotation;
    assert.equal(edit.createdAt, annotations.at(-1).createdAt);
    assert.equal(first.request("GET", "article", { query: root }).annotations.length, 7);
  } finally { first.close(); }

  const reopened = open();
  try {
    const { annotations, stats, sentences } = reopened.request("GET", "article", { query: root });
    assert.deepEqual(stats, { wordCount: 1, sentenceCount: 1 });
    assert.deepEqual(annotations.slice(0, 4).map((a) => a.color), ["yellow", "green", "blue", "pink"]);
    assert.deepEqual(annotations.slice(4).map((a) => a.type), ["underline", "wavy", "note"]);
    assert.equal(annotations.at(-1).note, "修改批注");
    assert.deepEqual(sentences[0].words, sentence.words);
    assert.equal(sentences[0].review.reps, 1);
    assert.equal(reopened.request("DELETE", "annotations/{id}", { id: annotationId }).removed, true);
    assert.equal(reopened.request("GET", "article", { query: { ...root, packId: "other" } }).annotations.length, 0);

    const word = reopened.request("GET", "review-queue", { query: { type: "word" } }).items[0];
    assert.equal(word.word.text, "moth");
    assert.equal(reopened.request("GET", "kv/{key}", { id: "stars" }).value[word.id].word, "moth");
    reopened.request("PUT", "cards", { body: { cards: [word.review] } });
    assert.equal(reopened.request("GET", "review-queue", { query: { type: "word" } }).items[0].word.text, "moth");
    assert.equal(reopened.request("DELETE", "cards/{id}", { id: word.id }), true);
    const afterWordDelete = reopened.request("GET", "article", { query: root });
    assert.deepEqual(afterWordDelete.stats, { wordCount: 0, sentenceCount: 1 });
    assert.deepEqual(afterWordDelete.sentences[0].words, sentence.words);
    assert.equal(afterWordDelete.annotations.length, 6);
  } finally { reopened.close(); }
});

test("invalid offsets, colors and ratings are rejected without writing", (t) => {
  const c = fixture(t)();
  try {
    const source = { ...root, sentenceIndex: 0 };
    assert.equal(c.response("POST", "sentences", { body: { source, words: [{ text: "moth", start: 11, end: 15 }] } }).code, "400");
    assert.equal(c.response("POST", "sentences", { body: { source, words: ["mot"] } }).code, "400");
    assert.equal(c.response("POST", "annotations", { body: { source: root, type: "highlight", color: "purple", range: { start: 0, end: 1 } } }).code, "400");
    assert.equal(c.response("POST", "review", { body: { type: "sentence", id: "anything", rating: 4 } }).code, "400");
    assert.equal(c.response("POST", "review", { body: { type: "sentence", id: "anything", rating: 3 } }).code, "40404");
    assert.deepEqual(c.request("GET", "article", { query: root }).stats, { wordCount: 0, sentenceCount: 0 });
    assert.deepEqual(c.request("GET", "article", { query: root }).annotations, []);
  } finally { c.close(); }
});
