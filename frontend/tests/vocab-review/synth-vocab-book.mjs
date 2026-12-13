// 纯合成小词书夹具（6 词，零外部依赖、零商业题库内容），供桌面 localBackend 与 webapi 复用。
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ZipWriter } from "../../../localapp/app/dist-electron/main/pack/zip.js";
import { splitPacks } from "../../../webapi/split-pack.mjs";
import { sha256 } from "../../../webapi/media.mjs";

export const SYNTH_BOOK_ID = "vocab-synth-46";
export const SYNTH_BOOK_VERSION = "1";
export const SYNTH_BOOK_TITLE = "合成验收小词书 46";

export const SYNTH_ENTRIES = Object.freeze([
  {
    id: "v46-almond",
    headword: "almond",
    lemma: "almond",
    phonetic: "ˈɑːmənd",
    partOfSpeech: ["n"],
    senses: [{ partOfSpeech: "n", zh: "杏仁", ieltsCommon: true }],
    examples: [{ id: "ex-1", en: "She added crushed almond to the cake.", zh: "她在蛋糕里加了碎杏仁。", matchedForm: "almond" }],
    distractors: [{ senseIndex: 0, meaningsZh: ["灯塔", "峡谷", "细雨"], lookalikes: ["almost", "amount", "aliment"] }]
  },
  {
    id: "v46-beacon",
    headword: "beacon",
    lemma: "beacon",
    phonetic: "ˈbiːkən",
    partOfSpeech: ["n"],
    senses: [{ partOfSpeech: "n", zh: "灯塔；信号灯", ieltsCommon: true }],
    examples: [{ id: "ex-2", en: "The coastal beacon guided ships through fog.", zh: "海岸灯塔引导船只穿过浓雾。", matchedForm: "beacon" }],
    distractors: [{ senseIndex: 0, meaningsZh: ["杏仁", "余烬", "猎隼"], lookalikes: ["bacon", "beaker", "deacon"] }]
  },
  {
    id: "v46-canyon",
    headword: "canyon",
    lemma: "canyon",
    phonetic: "ˈkænjən",
    partOfSpeech: ["n"],
    senses: [{ partOfSpeech: "n", zh: "峡谷", ieltsCommon: true }],
    examples: [{ id: "ex-3", en: "A narrow river carved the deep canyon.", zh: "一条窄河冲刷出这座深峡谷。", matchedForm: "canyon" }],
    distractors: [{ senseIndex: 0, meaningsZh: ["细雨", "杏仁", "余烬"], lookalikes: ["cannon", "crayon", "canton"] }]
  },
  {
    id: "v46-drizzle",
    headword: "drizzle",
    lemma: "drizzle",
    phonetic: "ˈdrɪzəl",
    partOfSpeech: ["n"],
    senses: [{ partOfSpeech: "n", zh: "毛毛雨；细雨", ieltsCommon: true }],
    examples: [{ id: "ex-4", en: "A light drizzle fell across the harbor.", zh: "港口上空下起了细雨。", matchedForm: "drizzle" }],
    distractors: [{ senseIndex: 0, meaningsZh: ["猎隼", "灯塔", "峡谷"], lookalikes: ["frizzle", "grizzle", "dazzle"] }]
  },
  {
    id: "v46-ember",
    headword: "ember",
    lemma: "ember",
    phonetic: "ˈembər",
    partOfSpeech: ["n"],
    senses: [{ partOfSpeech: "n", zh: "余烬；炭火", ieltsCommon: true }],
    examples: [{ id: "ex-5", en: "One glowing ember remained in the stove.", zh: "炉子里还留着一点发亮的余烬。", matchedForm: "ember" }],
    distractors: [{ senseIndex: 0, meaningsZh: ["杏仁", "毛毛雨", "猎隼"], lookalikes: ["amber", "umber", "enter"] }]
  },
  {
    id: "v46-falcon",
    headword: "falcon",
    lemma: "falcon",
    phonetic: "ˈfɔːlkən",
    partOfSpeech: ["n"],
    senses: [{ partOfSpeech: "n", zh: "猎隼", ieltsCommon: true }],
    examples: [{ id: "ex-6", en: "The falcon circled above the cliff.", zh: "猎隼在悬崖上方盘旋。", matchedForm: "falcon" }],
    distractors: [{ senseIndex: 0, meaningsZh: ["余烬", "灯塔", "毛毛雨"], lookalikes: ["balcony", "talon", "flacon"] }]
  }
]);

export const SYNTH_BOOK_META = Object.freeze({
  id: SYNTH_BOOK_ID,
  title: SYNTH_BOOK_TITLE,
  description: "仅用于跨层词汇验收的纯合成小词书",
  kind: "core",
  level: "6",
  vocabVersion: 2,
  entryCount: SYNTH_ENTRIES.length,
  entriesPath: "content/vocab/entries.json"
});

/** 直接在桌面 userData/packs 下写入合成词书与 registry.json，供 localBackend.js 读取 */
export function installDesktopSynthVocabPack(packsDir) {
  const packDir = join(packsDir, SYNTH_BOOK_ID);
  const vocabDir = join(packDir, "content", "vocab");
  mkdirSync(vocabDir, { recursive: true });

  const bookBytes = Buffer.from(JSON.stringify(SYNTH_BOOK_META));
  const entriesBytes = Buffer.from(JSON.stringify({ entries: SYNTH_ENTRIES }));
  writeFileSync(join(vocabDir, "book.json"), bookBytes);
  writeFileSync(join(vocabDir, "entries.json"), entriesBytes);

  const manifest = {
    format: "ieltspack",
    schemaVersion: 1,
    packId: SYNTH_BOOK_ID,
    version: SYNTH_BOOK_VERSION,
    name: SYNTH_BOOK_TITLE,
    counts: { vocabEntries: SYNTH_ENTRIES.length },
    source: { kind: "vocab", vocabVersion: 2 },
    files: {
      "content/vocab/book.json": { size: bookBytes.length, sha256: sha256(bookBytes) },
      "content/vocab/entries.json": { size: entriesBytes.length, sha256: sha256(entriesBytes) }
    }
  };
  writeFileSync(join(packDir, "manifest.json"), JSON.stringify(manifest));

  const registry = {
    version: 1,
    packs: [
      {
        packId: SYNTH_BOOK_ID,
        name: SYNTH_BOOK_TITLE,
        version: SYNTH_BOOK_VERSION,
        enabled: true,
        installedAt: "2026-12-12T00:00:00.000Z",
        counts: manifest.counts,
        source: manifest.source
      }
    ]
  };
  writeFileSync(join(packsDir, "registry.json"), JSON.stringify(registry));
  return { packId: SYNTH_BOOK_ID, entries: SYNTH_ENTRIES };
}

/** 打包为 .ieltspack 并经 splitPacks 生成 webapi 所需的 mediaRoot 与 refs */
export async function buildWebapiSynthVocabPack(rootDir) {
  mkdirSync(rootDir, { recursive: true });
  const packFile = join(rootDir, `${SYNTH_BOOK_ID}-${SYNTH_BOOK_VERSION}.ieltspack`);
  const writer = new ZipWriter(packFile);
  await writer.open();
  const files = {};
  const add = async (name, obj) => {
    const bytes = Buffer.from(JSON.stringify(obj));
    files[name] = { size: bytes.length, sha256: sha256(bytes) };
    await writer.add(name, bytes, { compress: true });
  };
  await add("content/vocab/book.json", SYNTH_BOOK_META);
  await add("content/vocab/entries.json", { entries: SYNTH_ENTRIES });
  await writer.add(
    "manifest.json",
    JSON.stringify({
      format: "ieltspack",
      schemaVersion: 1,
      packId: SYNTH_BOOK_ID,
      version: SYNTH_BOOK_VERSION,
      name: SYNTH_BOOK_TITLE,
      counts: { vocabEntries: SYNTH_ENTRIES.length },
      source: { kind: "vocab", vocabVersion: 2 },
      files
    })
  );
  await writer.close();

  const mediaRoot = join(rootDir, "media");
  const refs = await splitPacks([{ file: packFile }], mediaRoot);
  return { packFile, mediaRoot, refs };
}
