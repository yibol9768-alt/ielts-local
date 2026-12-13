// localapp: 已安装题包的内容库。把 userData/packs/<packId>/ 里的规范化内容（SCHEMA.md v1）
// 还原成原版前端需要的接口返回（不含信封），供本地后端使用。多个启用的包按注册表顺序合并（先装的优先）。
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { installPack, resolveMediaRefs } from "./format.js";
import { albumContentFiles, albumDisplayNames, cleanPackContent, packDisplayFields } from "./displayNames.js";
import speakingTagAliases from "./speaking-tags.json" with { type: "json" };

const DEFAULTS_ALBUM = { completedUnitCount: 0, progressPercent: 0 };
const DEFAULTS_UNIT_ROW = { myAccuracy: null, resultId: null, lastAttemptAt: null, progressStatus: "todo" };
const DEFAULTS_QUESTION = { rightAnswer: null, userAnswer: null, state: null, bookmarked: null };
const DEFAULTS_WRITING_ROW = { hasDraft: false, hasSubmitted: false, lastSavedAt: null, latestAttemptId: null, latestAttemptStatus: null, reviewAttemptId: null, reviewAvailable: false, actionState: "start", primaryActionType: "start", primaryActionLabel: "去写作", secondaryActionType: null, secondaryActionLabel: null };
const ALBUM_UNITS_RE = /^\/practice\/v1\/albums\/([^/]+)\/units$/;
// localapp: 注册表里的 packId 会拼成目录名。新装的包已按严格白名单校验；这里兼容旧版装过的包，
// 但仍拒绝 "."、".."、分隔符等能逃出题包目录的值。
const LEGACY_PACK_ID = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
function safePackId(id) { return typeof id === "string" && LEGACY_PACK_ID.test(id); }

// 已安装题包在磁盘上的实际占用：解压后所有普通文件的 size 之和（不含文件系统的块开销）。
// 不跟随符号链接，避免统计到题包目录以外的文件；读不了的项跳过而不是让整个列表失败。
function dirBytes(dir) {
  let total = 0;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { total += dirBytes(p); continue; }
    if (!e.isFile()) continue;
    try { total += fs.statSync(p).size; } catch {}
  }
  return total;
}

// 内容量取自 manifest.counts。不同包类型的字段不同（units/questions/speakingTopics/vocabEntries…），
// 所以只做数值清洗，不限定字段名：保留非负整数，其余丢掉。
function cleanCounts(counts) {
  if (!counts || typeof counts !== "object" || Array.isArray(counts)) return {};
  const out = {};
  for (const [k, v] of Object.entries(counts)) {
    if (!k || k.length > 64) continue;
    if (Number.isSafeInteger(v) && v >= 0) out[k] = v;
  }
  return out;
}

function readManifestMeta(dir) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    return m && typeof m === "object" ? m : null;
  } catch { return null; }
}

export class PackStore {
  constructor(packsDir, { mediaPrefix, log = () => {} } = {}) {
    this.packsDir = packsDir;
    this.mediaPrefix = mediaPrefix;
    this.log = log;
    this.registryFile = path.join(packsDir, "registry.json");
    fs.mkdirSync(packsDir, { recursive: true });
    this.cache = new Map();
    this.load();
  }
  // ---------- 注册表
  readRegistry() {
    try { const r = JSON.parse(fs.readFileSync(this.registryFile, "utf8")); return Array.isArray(r.packs) ? r : { version: 1, packs: [] }; } catch { return { version: 1, packs: [] }; }
  }
  writeRegistry(reg) {
    const tmp = `${this.registryFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(reg, null, 1));
    fs.renameSync(tmp, this.registryFile);
  }
  // localapp: 已安装题包列表。除注册表里的字段外，每条都带：
  //   installedBytes —— 解压后在磁盘上的实际占用（旧包第一次读取时遍历目录算好并写回 registry.json 缓存）；
  //   counts         —— 内容量（单元数/题数/词条数…，取自包内 manifest.json；旧包同样首次读取时补齐并缓存）。
  list() {
    const reg = this.readRegistry();
    let dirty = false;
    const packs = [];
    for (const p of reg.packs) {
      if (!safePackId(p.packId)) continue;
      const dir = path.join(this.packsDir, p.packId);
      const dirExists = fs.existsSync(path.join(dir, "manifest.json"));
      const entry = { ...packDisplayFields(p), dirExists };
      if (!dirExists) {
        // 目录已经不在了：大小记 0，不写缓存（重新导入时会得到新的条目）。
        entry.installedBytes = 0;
        entry.counts = cleanCounts(entry.counts);
        packs.push(entry);
        continue;
      }
      const patch = {};
      if (!Number.isSafeInteger(entry.installedBytes) || entry.installedBytes < 0) patch.installedBytes = dirBytes(dir);
      if (!entry.counts || typeof entry.counts !== "object" || Array.isArray(entry.counts)) patch.counts = cleanCounts(readManifestMeta(dir)?.counts);
      if (Object.keys(patch).length) { Object.assign(entry, patch); Object.assign(p, patch); dirty = true; }
      packs.push(entry);
    }
    if (dirty) {
      // 写缓存失败（如磁盘只读）不影响本次返回，下次读取会再算一遍。
      try { this.writeRegistry(reg); } catch (e) { this.log(`registry 缓存写回失败：${e?.message || e}`); }
    }
    return packs;
  }
  get hasEnabled() { return this.enabled.length > 0; }
  async import(file, { onFile } = {}) {
    const { manifest, dir } = await installPack(file, this.packsDir, { onFile });
    const reg = this.readRegistry();
    const entry = {
      packId: manifest.packId, name: manifest.name, version: manifest.version, author: manifest.author || "", createdAt: manifest.createdAt,
      installedAt: new Date().toISOString(), enabled: true, counts: cleanCounts(manifest.counts), installedBytes: dirBytes(dir),
      mediaBytes: manifest.mediaBytes, fileCount: manifest.fileCount, source: manifest.source, importedFrom: path.basename(file)
    };
    const i = reg.packs.findIndex((p) => p.packId === manifest.packId);
    if (i >= 0) reg.packs[i] = { ...entry, enabled: reg.packs[i].enabled }; else reg.packs.push(entry);
    this.writeRegistry(reg);
    this.load();
    return { ...packDisplayFields(entry), dirExists: true };
  }
  setEnabled(packId, enabled) {
    const reg = this.readRegistry();
    const p = reg.packs.find((x) => x.packId === packId);
    if (!p) return null;
    p.enabled = !!enabled;
    this.writeRegistry(reg);
    this.load();
    // 与 GET /local/packs 返回同一种条目（含 installedBytes、counts）
    return this.list().find((x) => x.packId === packId)
      ?? { ...packDisplayFields(p), dirExists: fs.existsSync(path.join(this.packsDir, packId, "manifest.json")) };
  }
  async remove(packId) {
    const reg = this.readRegistry();
    const i = reg.packs.findIndex((x) => x.packId === packId);
    if (i < 0) return false;
    reg.packs.splice(i, 1);
    this.writeRegistry(reg);
    if (safePackId(packId) && path.dirname(path.join(this.packsDir, packId)) === path.resolve(this.packsDir)) await fsp.rm(path.join(this.packsDir, packId), { recursive: true, force: true });
    this.load();
    return true;
  }
  // ---------- 合并索引
  load() {
    this.cache.clear();
    this.albumNamesByPack = new Map();
    this.enabled = this.readRegistry().packs.filter((p) => p.enabled && safePackId(p.packId) && fs.existsSync(path.join(this.packsDir, p.packId, "manifest.json")))
      .map((p) => ({ ...packDisplayFields(p), dir: path.join(this.packsDir, p.packId) }));
    const X = (this.ix = {
      albums: new Map(), albumUnits: new Map(), units: new Map(), translations: new Map(), answers: new Map(),
      requiredParts: [], wAlbums: new Map(), wAlbumUnits: new Map(), wUnits: new Map(), spellingUnits: new Map(), words: new Map(),
      single: {} // 只取第一个包的：高频榜、标题目录、引导音频、拼写目录、词表元信息、听写分组、搜索清单
    });
    const ls = (d) => { try { return fs.readdirSync(d).filter((f) => f.endsWith(".json")); } catch { return []; } };
    for (const pk of this.enabled) {
      const c = (...p) => path.join(pk.dir, "content", ...p);
      const catalogs = albumContentFiles.map((file) => [file, this.#read(path.join(pk.dir, file))]);
      const albums = catalogs.flatMap(([, doc]) => doc?.albums || []);
      if (albums.length) {
        const manifest = this.#read(path.join(pk.dir, "manifest.json"));
        const names = albumDisplayNames(manifest?.name ?? pk.name, albums);
        this.albumNamesByPack.set(pk.packId, names);
        for (const [file, doc] of catalogs) {
          const index = file.startsWith("content/writing/") ? X.wAlbums : X.albums;
          for (const a of cleanPackContent(file, doc, names)?.albums || []) {
            if (!index.has(String(a.id))) index.set(String(a.id), a);
          }
        }
      }
      for (const f of ls(c("catalog", "album-units"))) {
        const j = this.#read(c("catalog", "album-units", f));
        if (!j) continue;
        const cur = X.albumUnits.get(String(j.albumId)) || { view: j.view, units: new Map() };
        for (const u of j.units || []) if (!cur.units.has(String(u.id))) cur.units.set(String(u.id), u);
        X.albumUnits.set(String(j.albumId), cur);
      }
      if (fs.existsSync(c("catalog", "required-parts.json"))) X.requiredParts.push(c("catalog", "required-parts.json"));
      for (const f of ls(c("units"))) { const id = f.slice(0, -5); if (!X.units.has(id)) X.units.set(id, c("units", f)); }
      for (const f of ls(c("translations"))) { const id = f.slice(0, -5); if (!X.translations.has(id)) X.translations.set(id, c("translations", f)); }
      for (const f of ls(path.join(pk.dir, "answers"))) { const id = f.slice(0, -5); if (!X.answers.has(id)) X.answers.set(id, path.join(pk.dir, "answers", f)); }
      for (const f of ls(c("writing", "album-units"))) {
        const j = this.#read(c("writing", "album-units", f));
        if (!j) continue;
        const cur = X.wAlbumUnits.get(String(j.albumId)) || { view: j.view, units: new Map() };
        for (const u of j.units || []) if (!cur.units.has(String(u.id))) cur.units.set(String(u.id), u);
        X.wAlbumUnits.set(String(j.albumId), cur);
      }
      for (const f of ls(c("writing", "units"))) { const id = f.slice(0, -5); if (!X.wUnits.has(id)) X.wUnits.set(id, c("writing", "units", f)); }
      for (const f of ls(c("spelling", "units"))) { const id = f.slice(0, -5); if (!X.spellingUnits.has(id)) X.spellingUnits.set(id, c("spelling", "units", f)); }
      const vw = this.#read(c("vocabulary", "words.json"));
      if (vw) { for (const w of vw.words || []) { const k = String(w.keyDigest || w.key); if (!X.words.has(k)) X.words.set(k, w); } X.single.wordsMeta ??= { ...vw, words: undefined }; }
      for (const [k, p] of [["hf", ["catalog", "high-frequency.json"]], ["titles", ["catalog", "title-directory.json"]], ["guidance", ["listening", "guidance-audios.json"]],
        ["spellingCatalog", ["spelling", "catalog.json"]], ["dictationGroups", ["vocabulary", "dictation-groups.json"]], ["keywordManifest", ["search", "keyword-manifest.json"]]])
        if (!X.single[k] && fs.existsSync(c(...p))) X.single[k] = c(...p);
    }
    this.log(`packs: ${this.enabled.length} 个启用，${X.units.size} 套卷面，${X.albums.size} 个专辑`);
  }
  #read(file) {
    if (!file) return null;
    if (this.cache.has(file)) return this.cache.get(file);
    let v = null;
    try { v = JSON.parse(fs.readFileSync(file, "utf8")); } catch { v = null; }
    const [packId, ...relative] = path.relative(this.packsDir, file).split(path.sep);
    v = cleanPackContent(relative.join("/"), v, this.albumNamesByPack.get(packId));
    if (this.cache.size > 300) this.cache.delete(this.cache.keys().next().value);
    this.cache.set(file, v);
    return v;
  }
  #media(obj) { return obj == null ? obj : JSON.parse(resolveMediaRefs(JSON.stringify(obj), this.mediaPrefix)); }
  // ---------- 给后端用的统一接口（与 ReplayStore 对应）
  hasUnit(unitId) { return this.ix.units.has(String(unitId)); }
  unitIds() { return [...this.ix.units.keys()]; }
  unitPackId(unitId) {
    const file = this.ix.units.get(String(unitId));
    return file ? path.relative(this.packsDir, file).split(path.sep)[0] : null;
  }
  #studyFile(packId, folder, id) {
    if (!safePackId(packId) || typeof id !== "string" || /[/\\]/.test(id)) return null;
    const dir = this.enabled.find((p) => p.packId === packId)?.dir ?? path.join(this.packsDir, packId);
    return this.#media(this.#read(path.join(dir, "content", folder, `${id}.json`)));
  }
  studyUnit(packId, unitId) { return this.#studyFile(packId, "units", unitId); }
  studyTranslations(packId, partId) { return this.#studyFile(packId, "translations", partId); }
  albumUnitRows() {
    const out = [];
    for (const [albumId, v] of this.ix.albumUnits) for (const u of v.units.values()) out.push({ albumId, row: { ...u, ...DEFAULTS_UNIT_ROW } });
    for (const [albumId, v] of this.ix.wAlbumUnits) for (const u of v.units.values()) out.push({ albumId, row: { ...u, ...DEFAULTS_WRITING_ROW } });
    return out;
  }
  vocabularyWords() { return this.#media([...this.ix.words.values()]); }
  speakingTopics() {
    const topics = [];
    for (const pack of this.enabled) {
      const content = this.#read(path.join(pack.dir, "content", "speaking", "topics.json"));
      if (!Array.isArray(content?.topics)) continue;
      for (const topic of content.topics) {
        if (typeof topic?.id !== "string" || ![1, 2].includes(topic.part)) continue;
        const tags = Array.isArray(topic.tags) ? topic.tags.filter((tag) => typeof tag === "string") : [];
        const labels = tags.map((tag) => Object.hasOwn(speakingTagAliases, tag) ? speakingTagAliases[tag] : tag);
        topics.push({ ...topic, tags: [...new Set(labels)], packId: pack.packId });
      }
    }
    return this.#media(topics);
  }
  answersJson(unitId) { return this.#read(this.ix.answers.get(String(unitId))); }
  mediaFile(rel) {
    for (const pk of this.enabled) {
      const base = path.join(pk.dir, "media");
      const f = path.resolve(base, "." + path.posix.normalize("/" + rel));
      if (f.startsWith(base + path.sep) && fs.existsSync(f)) return f;
    }
    return null;
  }
  // 按原版接口路径返回 data（不含信封）；不认识的返回 undefined
  lookup(method, apiPath, query = {}) {
    if (method !== "GET") return undefined;
    const d = this.#lookup(apiPath, query);
    return d === undefined ? undefined : this.#media(d);
  }
  #lookup(p, q) {
    const X = this.ix;
    let m;
    if (p === "/practice/v1/albums") return { list: [...X.albums.values()].map((a) => ({ ...a, ...DEFAULTS_ALBUM, lastStudiedAt: null })) };
    if ((m = ALBUM_UNITS_RE.exec(p))) {
      const v = X.albumUnits.get(m[1]);
      return v ? { ...v.view, list: [...v.units.values()].map((u) => ({ ...u, ...DEFAULTS_UNIT_ROW })) } : undefined;
    }
    if ((m = /^\/practice\/v1\/units\/([^/]+)\/exam$/.exec(p))) {
      const u = this.#read(X.units.get(m[1]));
      if (!u) return undefined;
      const { requiredParts: _rp, ...exam } = u;
      return { ...exam, parts: (u.parts || []).map((pt) => ({ ...pt, groups: (pt.groups || []).map((g) => ({ ...g, questions: (g.questions || []).map((qq) => ({ ...qq, ...DEFAULTS_QUESTION })) })) })) };
    }
    if ((m = /^\/practice\/v1\/units\/([^/]+)\/required-parts$/.exec(p))) {
      const u = this.#read(X.units.get(m[1]));
      if (u) return { parts: u.requiredParts ?? [], unitId: m[1] };
      for (const f of X.requiredParts) { const rp = this.#read(f)?.units?.[m[1]]; if (rp) return { parts: rp, unitId: m[1] }; }
      return undefined;
    }
    if ((m = /^\/practice\/v1\/parts\/([^/]+)\/sentence-translations$/.exec(p))) return this.#read(X.translations.get(m[1])) ?? undefined;
    if (p === "/practice/v1/high-frequency/albums") {
      const hf = this.#read(X.single.hf);
      return hf ? { list: hf.boards.map((b) => ({ ...b, slots: (b.slots || []).map((s) => ({ ...s, list: (s.list || []).map((r) => ({ ...r, ...DEFAULTS_UNIT_ROW })) })) })) } : undefined;
    }
    if (p === "/practice/v1/unit-title-directory") return this.#read(X.single.titles) ?? undefined;
    if (p === "/practice/v1/listening/guidance-audios") return this.#read(X.single.guidance) ?? undefined;
    if (p === "/practice/v1/units/writing/albums") return { list: [...X.wAlbums.values()].map((a) => ({ ...a, ...DEFAULTS_ALBUM })) };
    if ((m = /^\/practice\/v1\/units\/writing\/albums\/([^/]+)\/units$/.exec(p))) {
      const v = X.wAlbumUnits.get(m[1]);
      return v ? { ...v.view, list: [...v.units.values()].map((u) => ({ ...u, ...DEFAULTS_WRITING_ROW })) } : undefined;
    }
    if ((m = /^\/practice\/v1\/units\/writing\/([^/]+)$/.exec(p))) { const u = this.#read(X.wUnits.get(m[1])); return u ? { ...u, attempt: null } : undefined; }
    if (p === "/practice/v1/spelling-recall/catalog") return this.#read(X.single.spellingCatalog) ?? undefined;
    if ((m = /^\/practice\/v1\/spelling-recall\/units\/([^/]+)(\/view)?$/.exec(p))) {
      const s = this.#read(X.spellingUnits.get(m[1]));
      if (!s) return undefined;
      if (!m[2]) return s.unit ?? undefined;
      return (q.mode === "study" ? s.studyView : s.examView) ?? undefined;
    }
    if (p === "/practice/v1/listening/vocabulary") {
      const meta = X.single.wordsMeta;
      if (!meta) return undefined;
      return { ...meta, words: [...X.words.values()], cursor: null, nextCursor: null, hasMore: false, limit: Number(q.limit) || X.words.size, viewer: "authenticated" };
    }
    if (p === "/practice/v1/listening/vocabulary-dictation/groups") { const g = this.#read(X.single.dictationGroups); return g ? { ...g, viewer: "authenticated" } : undefined; }
    if (p === "/practice/v1/part-keyword-search/manifest") return this.#read(X.single.keywordManifest) ?? undefined;
    return undefined;
  }
}
