import fs from "node:fs";
import path from "node:path";
import { resolveMediaRefs } from "./pack/format.js";

const isVocab = (p) => p?.source?.kind === "vocab" || p?.contentType === "vocab";
function readJson(f) { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } }

export function createVocabContent(packs) {
  const packsDir = packs.packsDir;
  const prefix = packs.mediaPrefix;
  const books = () => packs.list().filter(isVocab).map((p) => {
    const book = readJson(path.join(packsDir, p.packId, "content", "vocab", "book.json"));
    return book ? { packId: p.packId, version: p.version, enabled: p.enabled, installedAt: p.installedAt, vocabVersion: book.vocabVersion ?? p.source?.vocabVersion ?? 1, book } : null;
  }).filter(Boolean);
  const entryCache = new Map(); // packId -> {mtime, text}

  function entries(id, ok, fail) {
    if (!/^[A-Za-z0-9._-]+$/.test(id)) return fail("400", "bad id");
    const b = books().find((x) => x.packId === id);
    if (!b) return fail("40404", "没有这本词书");
    const f = path.join(packsDir, id, b.book.entriesPath || "content/vocab/entries.json");
    let st; try { st = fs.statSync(f); } catch { return fail("40404", "词书内容缺失"); }
    let hit = entryCache.get(id);
    if (!hit || hit.mtime !== st.mtimeMs) { hit = { mtime: st.mtimeMs, data: JSON.parse(resolveMediaRefs(fs.readFileSync(f, "utf8"), prefix)) }; entryCache.set(id, hit); }
    return ok(hit.data);
  }

  // ---- 旧版口语套题。topics.json 由 trainer.speaking.topics 单独读取。
  function speakingSets() {
    const out = [];
    for (const pk of packs.enabled || []) {
      const dir = path.join(pk.dir, "content", "speaking");
      let files = []; try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "topics.json"); } catch { continue; }
      for (const f of files) { const j = readJson(path.join(dir, f)); if (j) out.push({ packId: pk.packId, packName: pk.name, setId: `${pk.packId}:${f.replace(/\.json$/, "")}`, ...j }); }
    }
    return out;
  }
  return { books, entries, speakingSets };
}
