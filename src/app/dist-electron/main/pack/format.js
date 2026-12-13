// localapp: 题包格式 v1（.ieltspack）。说明见 localapp/pack/SCHEMA.md。
// 本文件只依赖 Node 标准库：CLI（系统 Node）和本地后端（Electron 主进程）共用。
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { ZipWriter, ZipReader } from "./zip.js";
import { albumContentFiles, albumDisplayNames, cleanPackContent, packDisplayFields } from "./displayNames.js";

export const PACK_FORMAT = "ieltspack";
export const SCHEMA_VERSION = 1;
export const PACK_EXT = ".ieltspack";

// ---------------------------------------------------------------- 媒体引用
// 包内所有媒体地址写成 "media:<host>/<path>"，对应包里 media/<host>/<path>。
const URL_RE = /https?:\\?\/\\?\/([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})((?:\\?\/[^\s"'<>\\?#)]*)+)(?:\?[^\s"'<>\\#)]*)?/g;
export function toMediaRefs(value, refs) {
  const text = JSON.stringify(value).replace(URL_RE, (m, host, p) => {
    const h = host.toLowerCase();
    if (h === "localhost" || h === "127.0.0.1") return m;
    const clean = p.replace(/\\\//g, "/");
    refs?.add(`${h}${clean}`);
    return `media:${h}${clean}`;
  });
  return JSON.parse(text);
}
// "media:<host>/<path>" → 给定前缀的地址（后端用 http://127.0.0.1:28080/media/）
export const MEDIA_REF_RE = /media:((?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s"'<>\\)]*)/g;
export function resolveMediaRefs(text, prefix) { return text.replace(MEDIA_REF_RE, (_, rel) => prefix + rel); }

// ---------------------------------------------------------------- 读取导出数据（E 的 data/）
const USER_FIELDS_ALBUM = ["completedUnitCount", "progressPercent", "lastStudiedAt"];
const USER_FIELDS_UNIT_ROW = ["myAccuracy", "resultId", "lastAttemptAt", "progressStatus", "lastSubmittedAt", "submittedAt", "status"];
const USER_FIELDS_QUESTION = ["rightAnswer", "userAnswer", "state", "bookmarked"];
const USER_FIELDS_WRITING_ROW = ["hasDraft", "hasSubmitted", "lastSavedAt", "latestAttemptId", "latestAttemptStatus", "reviewAttemptId", "reviewAvailable", "actionState", "primaryActionType", "primaryActionLabel", "secondaryActionType", "secondaryActionLabel"];
const omit = (o, keys) => { const r = { ...o }; for (const k of keys) delete r[k]; return r; };

class ExportData {
  constructor(dir) {
    this.dir = dir;
    this.idx = fs.readFileSync(path.join(dir, "responses", "index.jsonl"), "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.ok !== false && !(e.status >= 400));
  }
  read(e) { try { const j = JSON.parse(fs.readFileSync(path.join(this.dir, "responses", `${e.key}.json`), "utf8")); return j && typeof j === "object" && "data" in j ? j.data : j; } catch { return null; } }
  all(re) { return this.idx.filter((e) => re.test(e.path)).map((e) => ({ e, m: re.exec(e.path), data: this.read(e) })).filter((x) => x.data != null); }
  one(p, queryRe) { const e = this.idx.find((x) => x.path === p && (!queryRe || queryRe.test(x.query || ""))); return e ? this.read(e) : null; }
}

// 生成规范化内容：返回 Map<包内路径, 对象>，以及统计
export function convertExport(dataDir, { albums: albumFilter = null, name } = {}) {
  const D = new ExportData(dataDir);
  const files = new Map();
  const refs = new Set();
  const want = albumFilter && albumFilter.length ? new Set(albumFilter.map(String)) : null;
  const selectedAlbums = (route) => (D.one(route)?.list || [])
    .filter((a) => !want || want.has(String(a.id))).map((a) => omit(a, USER_FIELDS_ALBUM));
  const albums = selectedAlbums("/api/practice/v1/albums");
  const wAlbums = selectedAlbums("/api/practice/v1/units/writing/albums");
  const names = albumDisplayNames(name, [...albums, ...wAlbums]);
  const put = (p, obj) => files.set(p, toMediaRefs(cleanPackContent(p, obj, names), refs));
  const unitIds = new Set();
  const counts = { albums: 0, units: 0, questions: 0, translations: 0, writingAlbums: 0, writingUnits: 0, spellingUnits: 0, vocabularyWords: 0, answers: 0 };

  // 1) 阅读/听力专辑与单元目录
  for (const { m, data } of D.all(/^\/api\/practice\/v1\/albums\/(\d+)\/units$/)) {
    const albumId = m[1];
    if (want && !want.has(albumId)) continue;
    const { list = [], ...view } = data;
    const units = list.map((r) => omit(r, USER_FIELDS_UNIT_ROW));
    units.forEach((u) => unitIds.add(String(u.id)));
    put(`content/catalog/album-units/${albumId}.json`, { albumId, view, units });
  }
  if (albums.length) put("content/catalog/albums.json", { albums });
  counts.albums = albums.length;
  // 高频榜（整包时才带；按专辑拆时只保留包内单元的行）
  const hf = D.one("/api/practice/v1/high-frequency/albums");
  if (hf?.list) {
    const boards = hf.list.map((b) => ({ ...b, slots: (b.slots || []).map((s) => ({ ...s, list: (s.list || []).map((r) => omit(r, USER_FIELDS_UNIT_ROW)).filter((r) => !want || unitIds.has(String(r.unitId ?? r.id))) })) }));
    if (!want) boards.forEach((b) => b.slots.forEach((s) => s.list.forEach((r) => unitIds.add(String(r.unitId ?? r.id)))));
    put("content/catalog/high-frequency.json", { boards });
  }
  const dir = D.one("/api/practice/v1/unit-title-directory");
  if (dir?.items) put("content/catalog/title-directory.json", { ...dir, items: dir.items.filter((i) => !want || unitIds.has(String(i.unitId))) });

  // 2) 卷面（每个 unit 一份；题目上的作答字段去掉，答案另放 answers/）
  const partIds = new Set();
  for (const { m, data } of D.all(/^\/api\/practice\/v1\/units\/(\d+)\/exam$/)) {
    const unitId = m[1];
    if (want && !unitIds.has(unitId)) continue;
    if (!want) unitIds.add(unitId);
    const exam = data.parts ? data : data;
    const parts = (exam.parts || []).map((p) => {
      partIds.add(String(p.id));
      return { ...p, groups: (p.groups || []).map((g) => ({ ...g, questions: (g.questions || []).map((q) => { counts.questions += 1; return omit(q, USER_FIELDS_QUESTION); }) })) };
    });
    const rp = D.one(`/api/practice/v1/units/${unitId}/required-parts`);
    put(`content/units/${unitId}.json`, { ...omit(exam, ["parts"]), id: String(exam.id ?? unitId), parts, requiredParts: rp?.parts ?? [] });
    counts.units += 1;
    // 标准答案
    const af = path.join(dataDir, "answers", `${unitId}.json`);
    if (fs.existsSync(af)) {
      const a = JSON.parse(fs.readFileSync(af, "utf8"));
      const questions = {};
      for (const [qid, v] of Object.entries(a.questions || {})) {
        if (v?.rightAnswer == null || v.rightAnswer === "") continue;
        questions[qid] = { qNumber: String(v.qNumber ?? ""), partId: v.partId ?? null, groupId: v.groupId ?? null, type: v.type ?? v.groupType ?? null, rightAnswer: String(v.rightAnswer), acceptedAnswers: String(v.rightAnswer).split("|").map((s) => s.trim()).filter(Boolean) };
      }
      if (Object.keys(questions).length) { files.set(`answers/${unitId}.json`, { unitId, source: a.source || "review", questions }); counts.answers += 1; }
    }
  }
  // 没有卷面的单元（如“只有机经”）也保留 required-parts，原版前端在资源包模式下会查
  const rpMap = {};
  for (const { m, data } of D.all(/^\/api\/practice\/v1\/units\/(\d+)\/required-parts$/)) if (!files.has(`content/units/${m[1]}.json`) && (!want || unitIds.has(m[1]))) rpMap[m[1]] = data.parts ?? [];
  if (Object.keys(rpMap).length) put("content/catalog/required-parts.json", { units: rpMap });
  // 逐句译文
  for (const { m, data } of D.all(/^\/api\/practice\/v1\/parts\/(\d+)\/sentence-translations$/)) {
    if (!partIds.has(m[1])) continue;
    put(`content/translations/${m[1]}.json`, data);
    counts.translations += 1;
  }
  const gaud = D.one("/api/practice/v1/listening/guidance-audios");
  if (gaud && !want) put("content/listening/guidance-audios.json", gaud);

  // 3) 写作
  const wUnitIds = new Set();
  for (const { m, data } of D.all(/^\/api\/practice\/v1\/units\/writing\/albums\/(\d+)\/units$/)) {
    if (want && !want.has(m[1])) continue;
    const { list = [], ...view } = data;
    list.forEach((r) => wUnitIds.add(String(r.id)));
    put(`content/writing/album-units/${m[1]}.json`, { albumId: m[1], view, units: list.map((r) => omit(r, USER_FIELDS_WRITING_ROW)) });
  }
  if (wAlbums.length) put("content/writing/albums.json", { albums: wAlbums });
  counts.writingAlbums = wAlbums.length;
  for (const { m, data } of D.all(/^\/api\/practice\/v1\/units\/writing\/(\d+)$/)) {
    if (!wUnitIds.has(m[1])) continue;
    put(`content/writing/units/${m[1]}.json`, omit(data, ["attempt"]));
    counts.writingUnits += 1;
  }

  // 4) 拼写、听力词表、听写分组、搜索索引（属于“全局”内容，只在整包时带）
  if (!want) {
    const sc = D.one("/api/practice/v1/spelling-recall/catalog");
    if (sc) put("content/spelling/catalog.json", sc);
    const sp = new Map();
    for (const { m, data } of D.all(/^\/api\/practice\/v1\/spelling-recall\/units\/(\d+)$/)) sp.set(m[1], { ...(sp.get(m[1]) || {}), unit: data });
    for (const { e, m, data } of D.all(/^\/api\/practice\/v1\/spelling-recall\/units\/(\d+)\/view$/)) {
      const mode = /mode=study/.test(e.query || "") ? "studyView" : "examView";
      sp.set(m[1], { ...(sp.get(m[1]) || {}), [mode]: data });
    }
    for (const [id, v] of sp) { put(`content/spelling/units/${id}.json`, { unitId: id, ...v }); counts.spellingUnits += 1; }
    const words = new Map();
    let vmeta = null;
    for (const { data } of D.all(/^\/api\/practice\/v1\/listening\/vocabulary$/)) {
      for (const w of data.words || []) words.set(String(w.keyDigest || w.key), w);
      if (!vmeta || (data.limit || 0) > (vmeta.limit || 0)) vmeta = data;
    }
    if (words.size) {
      const { words: _w, cursor, nextCursor, hasMore, limit, viewer, ...meta } = vmeta;
      put("content/vocabulary/words.json", { ...meta, words: [...words.values()] });
      counts.vocabularyWords = words.size;
    }
    const dg = D.one("/api/practice/v1/listening/vocabulary-dictation/groups");
    if (dg) put("content/vocabulary/dictation-groups.json", omit(dg, ["viewer"]));
    const kw = D.one("/api/practice/v1/part-keyword-search/manifest");
    if (kw) put("content/search/keyword-manifest.json", kw);
  }

  // 5) 媒体：只收被内容引用、且导出目录里确实有的文件
  const media = [];
  let mediaBytes = 0, mediaMissing = 0;
  for (const rel of [...refs].sort()) {
    const f = path.join(dataDir, "media", rel);
    if (fs.existsSync(f) && fs.statSync(f).isFile()) { const size = fs.statSync(f).size; media.push({ rel, file: f, size }); mediaBytes += size; }
    else mediaMissing += 1;
  }
  return { files, media, counts: { ...counts, mediaFiles: media.length, mediaMissing, mediaRefs: refs.size }, mediaBytes };
}

// ---------------------------------------------------------------- build / inspect / verify
export async function buildPack(dataDir, outPath, { albums = null, name, packId, version = "1", author = "", log = () => {} } = {}) {
  const conv = convertExport(dataDir, { albums, name });
  const packedAlbums = albumContentFiles.flatMap((file) => conv.files.get(file)?.albums || []);
  const defaultName = packedAlbums.length === 1 ? packedAlbums[0].title
    : albums?.length ? `题包（专辑 ${albums.join(",")}）` : "本地题库（全量）";
  const exportManifest = (() => { try { return JSON.parse(fs.readFileSync(path.join(dataDir, "manifest.json"), "utf8")); } catch { return null; } })();
  const id = packId || `pack-${albums?.length ? albums.join("-").slice(0, 60) : "all"}-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}`;
  const tmp = `${outPath}.partial`;
  const w = new ZipWriter(tmp);
  await w.open();
  const fileTable = {};
  let n = 0;
  for (const [p, obj] of conv.files) {
    const r = await w.add(p, JSON.stringify(obj), { compress: true });
    fileTable[p] = r; n += 1;
  }
  log(`content/answers: ${n} 个文件`);
  let mb = 0;
  for (const m of conv.media) {
    const ext = path.extname(m.rel).toLowerCase();
    const r = await w.add(`media/${m.rel}`, { file: m.file }, { compress: [".json", ".txt", ".svg", ".html"].includes(ext) });
    fileTable[`media/${m.rel}`] = r;
    mb += r.size;
    if (++n % 200 === 0) log(`… ${n} 个文件，媒体 ${(mb / 1048576).toFixed(0)} MB`);
  }
  const manifest = packDisplayFields({
    format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION, packId: id, name: name || defaultName,
    version: String(version), author, createdAt: new Date().toISOString(),
    source: { kind: "ielts-trainer-pack", exportedAt: exportManifest?.exportedAt ?? null, sourceBase: exportManifest?.sourceBase ?? null, albums: albums?.length ? albums.map(String) : null },
    counts: conv.counts, mediaBytes: mb, fileCount: Object.keys(fileTable).length, files: fileTable
  });
  await w.add("manifest.json", JSON.stringify(manifest, null, 1), { compress: true });
  await w.close();
  await fsp.rename(tmp, outPath);
  return manifest;
}

// localapp: packId 白名单——只允许小写字母、数字和连字符，首字符不能是连字符；拒绝 Windows 保留名。
// 它会成为 userData/packs/<packId>/ 目录名和下载临时文件名的一部分。
export const PACK_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,99}$/;
const RESERVED_NAMES = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9]|registry)$/;
export function validPackId(id) { return typeof id === "string" && PACK_ID_PATTERN.test(id) && !RESERVED_NAMES.test(id); }
export const PACK_ID_RE = Object.freeze({ test: validPackId });
const MANIFEST_MAX = 16 * 1024 * 1024;   // manifest.json 上限（真实题包最大约 1.5 MB）
const PACK_TOTAL_MAX = 32 * 1024 ** 3;   // 整包解压总量上限（真实题包最大约 3.2 GB）
const DISK_RESERVE = 256 * 1024 * 1024;  // 解压后至少还要留出的磁盘空间
const SEGMENT_OK = (seg) => seg && seg !== "." && seg !== ".." && !/[\\\0:<>|"?*]/.test(seg) && !/[. ]$/.test(seg);
async function readManifest(r) {
  try { return JSON.parse((await r.readBuffer("manifest.json", { maxBytes: MANIFEST_MAX })).toString("utf8")); }
  catch (e) { throw new Error(`manifest.json 损坏：${e.message}`); }
}

export function validateManifest(m) {
  const errs = [];
  if (!m || typeof m !== "object") return ["manifest.json 不是 JSON 对象"];
  if (m.format !== PACK_FORMAT) errs.push(`format 应为 "${PACK_FORMAT}"`);
  if (m.schemaVersion !== SCHEMA_VERSION) errs.push(`不支持的 schemaVersion ${m.schemaVersion}（本程序支持 ${SCHEMA_VERSION}）`);
  if (!validPackId(m.packId)) errs.push("packId 缺失或含非法字符（只允许小写字母、数字和连字符）");
  if (!m.files || typeof m.files !== "object") errs.push("缺少 files 清单");
  else for (const [p, f] of Object.entries(m.files)) {
    if (!/^(content|answers|media)\//.test(p) || !p.split("/").every(SEGMENT_OK) || p.length > 1024) errs.push(`清单里有非法路径 ${p}`);
    if (!f || !/^[0-9a-f]{64}$/.test(String(f.sha256)) || !Number.isSafeInteger(f.size) || f.size < 0) errs.push(`清单条目 ${p} 缺少 sha256/size`);
  }
  return errs;
}

export async function inspectPack(file) {
  const r = await new ZipReader(file).open();
  try {
    if (!r.has("manifest.json")) throw new Error("包里没有 manifest.json");
    const m = await readManifest(r);
    const { files, ...summary } = m;
    return { manifest: m, summary, zipEntries: r.entries.size, errors: validateManifest(m) };
  } finally { await r.close(); }
}

// 校验：清单里每个文件都在、大小和 sha256 对得上；包里不能有清单外的文件。可选 onFile 进度回调。
export async function verifyPack(file, { onFile } = {}) {
  const r = await new ZipReader(file).open();
  const problems = [];
  try {
    if (!r.has("manifest.json")) return { ok: false, problems: ["包里没有 manifest.json"] };
    let m;
    try { m = await readManifest(r); } catch (e) { return { ok: false, problems: [e.message] }; }
    problems.push(...validateManifest(m));
    if (problems.length) return { ok: false, problems, manifest: m };
    for (const name of r.entries.keys()) if (name !== "manifest.json" && !(name in m.files)) problems.push(`包里有清单外的文件 ${name}`);
    let i = 0;
    for (const [p, f] of Object.entries(m.files)) {
      if (!r.has(p)) { problems.push(`缺少文件 ${p}`); continue; }
      try {
        const h = await r.hashEntry(p, { maxBytes: f.size });
        if (h.size !== f.size || h.sha256 !== f.sha256) problems.push(`${p} 校验不符（sha256/大小）`);
      } catch (e) { problems.push(`${p}：${e.message}`); }
      onFile?.(++i, p);
    }
    return { ok: problems.length === 0, problems, manifest: m };
  } finally { await r.close(); }
}

// 安装：先解到临时目录并逐个校验 sha256，全部通过后整体换入 packsDir/<packId>/。失败不留残余。
// localapp: 解压前先核对每个条目的声明大小与清单一致、总量和磁盘余量；解压时按清单大小截断。
export async function installPack(file, packsDir, { onFile } = {}) {
  await fsp.mkdir(packsDir, { recursive: true });
  const realPacks = await fsp.realpath(packsDir);
  const r = await new ZipReader(file).open();
  const staging = path.join(realPacks, `.staging-${process.pid}-${Date.now()}`);
  try {
    if (!r.has("manifest.json")) throw new Error("包里没有 manifest.json，不是题包");
    const m = await readManifest(r);
    const errs = validateManifest(m);
    if (errs.length) throw new Error(`题包清单无效：${errs.slice(0, 3).join("；")}`);
    for (const name of r.entries.keys()) if (name !== "manifest.json" && !(name in m.files)) throw new Error(`包里有清单外的文件 ${name}`);
    let total = 0;
    for (const [p, f] of Object.entries(m.files)) {
      const e = r.entries.get(p);
      if (!e) throw new Error(`题包不完整：缺少 ${p}`);
      if (e.usize !== f.size) throw new Error(`题包已损坏：${p} 的大小与清单不符`);
      total += f.size;
    }
    if (total > PACK_TOTAL_MAX) throw new Error("题包解压后过大，拒绝安装");
    try {
      const st = await fsp.statfs(realPacks);
      if (st.bavail * st.bsize < total + DISK_RESERVE) throw new Error("磁盘空间不足，无法安装这个题包");
    } catch (e) { if (/磁盘空间不足/.test(e.message)) throw e; }
    const target = path.join(realPacks, m.packId);
    if (path.dirname(target) !== realPacks || path.basename(target) !== m.packId) throw new Error("题包安装路径无效");
    await fsp.mkdir(staging, { recursive: true });
    let i = 0;
    for (const [p, f] of Object.entries(m.files)) {
      const dest = path.join(staging, ...p.split("/"));
      if (!dest.startsWith(staging + path.sep)) throw new Error(`非法路径 ${p}`);
      let h;
      try { h = await r.extractTo(p, dest, { maxBytes: f.size }); } catch (e) { throw new Error(`题包已损坏：${p} ${e.message}`); }
      if (h.size !== f.size || h.sha256 !== f.sha256) throw new Error(`题包已损坏：${p} 的 sha256 与清单不符`);
      onFile?.(++i, p);
    }
    await fsp.writeFile(path.join(staging, "manifest.json"), JSON.stringify(m, null, 1));
    const old = `${target}.old-${Date.now()}`;
    const existing = await fsp.lstat(target).catch(() => null);
    if (existing && !existing.isDirectory()) throw new Error("题包目录被占用（不是普通目录），没有安装");
    if (existing) await fsp.rename(target, old);
    await fsp.rename(staging, target);
    if (fs.existsSync(old)) await fsp.rm(old, { recursive: true, force: true });
    return { manifest: m, dir: target };
  } catch (e) {
    await fsp.rm(staging, { recursive: true, force: true }).catch(() => {});
    throw e;
  } finally { await r.close(); }
}
