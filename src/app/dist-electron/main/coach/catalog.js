import fs from "node:fs";
import path from "node:path";
import { SKILLS } from "./strategy.js";
import { cleanUnitTitles } from "./titles.js";

export function readJson(value, fallback = null) {
  try { return JSON.parse(value) ?? fallback; } catch { return fallback; }
}

function readFile(file) {
  try { return readJson(fs.readFileSync(file, "utf8")); } catch { return null; }
}

const partNumber = (value) => Number(/([1-4])(?:\D*)$/.exec(String(value ?? ""))?.[1]) || 0;

function questions(topic) {
  if (topic.part === 1) return (topic.questions || []).filter((q) => q?.id).map((q) => ({ key: q.id, text: q.text, part: 1 }));
  return [
    ...(topic.cueCard?.prompt ? [{ key: `${topic.id}:cue`, text: topic.cueCard.prompt, part: 2 }] : []),
    ...(topic.part3 || []).filter((q) => q?.id).map((q) => ({ key: q.id, text: q.text, part: 3 }))
  ];
}

export function speakingCatalog(packs) {
  const out = new Map();
  for (const topic of packs?.speakingTopics?.() ?? []) {
    const entries = questions(topic);
    if (entries.length && !out.has(topic.id)) out.set(topic.id, {
      id: topic.id, part: topic.part, title: topic.titleZh || topic.title, questions: entries
    });
  }
  for (const pack of packs?.enabled ?? []) {
    const dir = path.join(pack.dir, "content", "speaking");
    let filenames;
    try { filenames = fs.readdirSync(dir); } catch { continue; }
    for (const name of filenames.sort()) {
      if (!name.endsWith(".json") || name === "topics.json") continue;
      const set = readFile(path.join(dir, name));
      if (!Array.isArray(set?.part1) || !set.part2?.topic) continue;
      const id = `${pack.packId}:${name.slice(0, -5)}`;
      const prompts = [
        set.part1.slice(0, 2).flatMap((part) => (part.questions || []).slice(0, 2)),
        [set.part2.topic, set.part2.followUp],
        (set.part3 || []).flatMap((part) => (part.questions || []).slice(0, 2))
      ].flatMap((entries, i) => entries
        .filter((prompt) => typeof prompt === "string" && prompt)
        .map((text) => ({ key: `${id}:${text}`, text, part: i + 1 })));
      out.set(id, {
        id, part: 0, legacy: true, title: `${pack.name} · 口语整套练习`,
        questions: [...new Map(prompts.map((q) => [q.key, q])).values()]
      });
    }
  }
  return [...out.values()];
}

export function loadCatalog(backend) {
  const pools = Object.fromEntries(SKILLS.map((skill) => [skill, []]));
  const high = new Map();
  const boards = backend.contentEnvelope("GET", "/practice/v1/high-frequency/albums", {})?.data?.list ?? [];
  for (const board of boards) for (const slot of board.slots || []) for (const row of slot.list || []) {
    const id = String(row.unitId ?? row.id ?? "");
    high.set(id, Math.max(high.get(id) ?? 0, 1 + (Number(row.sevenDayReportTotal) || 0)));
  }

  const seen = new Set();
  for (const { albumId, row } of backend.content.albumUnitRows()) {
    const id = String(row.unitId ?? row.id ?? "");
    const kind = String(row.channel ?? (row.writingTaskType ? "writing" : "")).toLowerCase();
    if (!id || seen.has(id) || !["reading", "listening", "writing"].includes(kind) ||
      row.available === false || row.lockedForOrdinaryUsers || /memory|external/.test(row.entryMode ?? "")) continue;
    const hasUnit = kind === "writing"
      ? !!backend.contentEnvelope("GET", `/practice/v1/units/writing/${id}`, { albumId })
      : backend.content.hasUnit(id);
    if (!hasUnit) continue;
    seen.add(id);
    const part = kind === "writing" ? partNumber(row.writingTaskType?.split("_")[0])
      : partNumber(row.mixedSlot || row.partNo || row.parts?.[0]?.partNo);
    pools[kind].push({
      id, albumId: String(row.albumId ?? albumId), part, partId: row.partId ?? row.parts?.[0]?.partId,
      title: row.titleZh || row.title || id, mix: row.mixedSelectable !== false,
      high: Math.max(high.get(id) ?? 0, Number(row.sevenDayReportTotal) || 0)
    });
  }
  for (const kind of ["reading", "listening", "writing"]) cleanUnitTitles(pools[kind]);
  pools.speaking = speakingCatalog(backend.packs);
  pools.vocab = backend.packs.enabled.flatMap((pack) => {
    const book = readFile(path.join(pack.dir, "content", "vocab", "book.json"));
    return book?.entryCount > 0 ? [{ id: pack.packId, title: book.title || pack.name, count: book.entryCount,
      core: book.level === "core" }] : [];
  }).sort((a, b) => Number(b.core) - Number(a.core));
  return pools;
}
