// localapp: 背单词（新前端用）。读取已安装词书包（contentType: "vocab"，见 vocab/SCHEMA-vocab.md），
// 保存学习记录（FSRS 卡片、作答日志、设置/打卡/生词本等键值），以及在已装题包原文里检索真题例句。
// 另：口语题（题包 content/speaking/*.json）与前端的小块状态（/local/kv/*，如 AI 改卷结果、口语记录）。
// 记忆算法在前端，这里只做存取；不改原有接口。
import fs from "node:fs";
import path from "node:path";
import { resolveMediaRefs } from "./pack/format.js";

export function initVocabDb(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS vocab_cards (id TEXT PRIMARY KEY, data TEXT NOT NULL, due TEXT, updated_at TEXT);
    CREATE INDEX IF NOT EXISTS vocab_cards_due ON vocab_cards(due);
    CREATE TABLE IF NOT EXISTS vocab_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, entry_id TEXT, book TEXT, at TEXT NOT NULL,
      kind TEXT, mode TEXT, rating INTEGER, correct INTEGER, ms INTEGER);
    CREATE INDEX IF NOT EXISTS vocab_log_at ON vocab_log(at);
  `);
}

const isVocab = (p) => p?.source?.kind === "vocab" || p?.contentType === "vocab";
function readJson(f) { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } }

export function vocabRoutes(B, on, ok, fail) {
  initVocabDb(B.db);
  const packsDir = B.packs.packsDir;
  const prefix = B.packs.mediaPrefix;
  const books = () => B.packs.list().filter(isVocab).map((p) => {
    const book = readJson(path.join(packsDir, p.packId, "content", "vocab", "book.json"));
    return book ? { packId: p.packId, version: p.version, enabled: p.enabled, installedAt: p.installedAt, vocabVersion: book.vocabVersion ?? p.source?.vocabVersion ?? 1, book } : null;
  }).filter(Boolean);
  const entryCache = new Map(); // packId -> {mtime, text}

  on("GET", "/local/vocab/books", () => ok({ books: books() }));
  on("GET", "/local/vocab/books/{id}/entries", (c) => {
    const id = c.params.id;
    if (!/^[A-Za-z0-9._-]+$/.test(id)) return fail("400", "bad id");
    const b = books().find((x) => x.packId === id);
    if (!b) return fail("40404", "没有这本词书");
    const f = path.join(packsDir, id, b.book.entriesPath || "content/vocab/entries.json");
    let st; try { st = fs.statSync(f); } catch { return fail("40404", "词书内容缺失"); }
    let hit = entryCache.get(id);
    if (!hit || hit.mtime !== st.mtimeMs) { hit = { mtime: st.mtimeMs, data: JSON.parse(resolveMediaRefs(fs.readFileSync(f, "utf8"), prefix)) }; entryCache.set(id, hit); }
    return ok(hit.data);
  });

  // ---- 学习记录
  on("GET", "/local/vocab/cards", () => ok({ cards: B.db.prepare("SELECT data FROM vocab_cards").all().map((r) => JSON.parse(r.data)) }));
  on("PUT", "/local/vocab/cards", (c) => {
    const list = Array.isArray(c.body?.cards) ? c.body.cards : [];
    const st = B.db.prepare("INSERT INTO vocab_cards(id,data,due,updated_at) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data, due=excluded.due, updated_at=excluded.updated_at");
    const now = new Date().toISOString();
    B.db.transaction(() => { for (const k of list) if (k?.id) st.run(String(k.id), JSON.stringify(k), k.due ?? null, now); })();
    return ok({ saved: list.length });
  });
  on("DELETE", "/local/vocab/cards/{id}", (c) => { B.db.prepare("DELETE FROM vocab_cards WHERE id=?").run(c.params.id); return ok(true); });
  on("POST", "/local/vocab/log", (c) => {
    const ev = Array.isArray(c.body?.events) ? c.body.events : [];
    const st = B.db.prepare("INSERT INTO vocab_log(entry_id,book,at,kind,mode,rating,correct,ms) VALUES(?,?,?,?,?,?,?,?)");
    B.db.transaction(() => { for (const e of ev) st.run(String(e.id ?? ""), e.book ?? null, e.at ?? new Date().toISOString(), e.kind ?? null, e.mode ?? null, e.rating ?? null, e.correct == null ? null : e.correct ? 1 : 0, e.ms ?? null); })();
    return ok({ saved: ev.length });
  });
  on("GET", "/local/vocab/log", (c) => {
    const since = String(c.query.since || "1970-01-01");
    const rows = B.db.prepare("SELECT entry_id id, book, at, kind, mode, rating, correct, ms FROM vocab_log WHERE at >= ? ORDER BY seq").all(since);
    return ok({ events: rows.map((r) => ({ ...r, correct: r.correct == null ? null : !!r.correct })) });
  });
  on("GET", "/local/vocab/kv/{key}", (c) => ok({ value: B.kvGet(`vocab:${c.params.key}`, null) }));
  on("PUT", "/local/vocab/kv/{key}", (c) => { B.kvSet(`vocab:${c.params.key}`, c.body?.value ?? null); return ok(true); });

  // ---- 真题例句：在已装题包原文里按词形检索（第一次调用时建倒排索引）
  let corpus = null;
  const buildCorpus = () => {
    const idx = new Map();
    for (const unitId of B.content.unitIds ? B.content.unitIds() : []) {
      const exam = B.getExam(unitId);
      for (const part of exam?.parts || []) {
        let aj = part.articleJson; if (typeof aj === "string") { try { aj = JSON.parse(aj); } catch { aj = null; } }
        for (const seg of aj?.segments || []) for (const s of seg.sentences || []) {
          const text = String(s.text || ""); if (!text) continue;
          const ref = { unitId: String(unitId), partId: String(part.id), title: String(exam.title || part.title || "").trim(), channel: exam.channel, sentenceIndex: s.sentence_index, text };
          for (const w of new Set(text.toLowerCase().match(/[a-z][a-z'-]*/g) || [])) { if (!idx.has(w)) idx.set(w, []); const a = idx.get(w); if (a.length < 40) a.push(ref); }
        }
      }
    }
    return idx;
  };
  on("GET", "/local/vocab/corpus", (c) => {
    if (!corpus || corpus.stamp !== B.packs.enabled.length) { corpus = { idx: buildCorpus(), stamp: B.packs.enabled.length }; }
    const forms = String(c.query.forms || c.query.word || "").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
    const seen = new Set(); const out = [];
    for (const f of forms) for (const r of corpus.idx.get(f) || []) { const k = `${r.unitId}:${r.sentenceIndex}`; if (!seen.has(k)) { seen.add(k); out.push({ ...r, form: f }); } }
    out.sort((a, b) => (a.channel === b.channel ? a.text.length - b.text.length : a.channel === "reading" ? -1 : 1));
    return ok({ list: out.slice(0, Number(c.query.limit) || 6), total: out.length });
  });

  // ---- 旧版口语套题。topics.json 由 trainer.speaking.topics 单独读取。
  on("GET", "/local/speaking/sets", () => {
    const out = [];
    for (const pk of B.packs.enabled || []) {
      const dir = path.join(pk.dir, "content", "speaking");
      let files = []; try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "topics.json"); } catch { continue; }
      for (const f of files) { const j = readJson(path.join(dir, f)); if (j) out.push({ packId: pk.packId, packName: pk.name, setId: `${pk.packId}:${f.replace(/\.json$/, "")}`, ...j }); }
    }
    return ok({ sets: out });
  });
  // ---- 前端小块状态（键值，存 kv 表 ui:<key>）
  on("GET", "/local/kv/{key}", (c) => ok({ value: B.kvGet(`ui:${c.params.key}`, null) }));
  on("PUT", "/local/kv/{key}", (c) => { B.kvSet(`ui:${c.params.key}`, c.body?.value ?? null); return ok(true); });
}
