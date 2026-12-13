// localapp: 设置 → 更多设置 →「导出学习档案」。把本机学习记录导出成一个 JSON 文件，自己留作备份，
// 也可以在网页版「导入桌面应用的学习记录」里合并到账号（格式见 docs/WEB-API.md「桌面档案和账号导入」，
// 与 webapi/export-desktop.mjs 命令行导出同格式、同来源 ID，重复导入不会产生重复记录）。
// 做法：SQLite 在线备份出一致快照（含 WAL 里已提交的数据）→ 只读快照按表取记录 → 生成清单和摘要。
// 不导出：登录凭据和访问码（kv 里的敏感键）、AI 配置、口语录音原声等不在档案格式里的表（写进 manifest.excluded）。
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { backup, DatabaseSync } from "node:sqlite";

export const ARCHIVE_LIMIT = 64 * 1024 ** 2; // 网页版导入上限
const FORMAT = "ielts-learning";
const SOURCE_RE = /^[A-Za-z0-9_-]{8,128}$/;
// 表 → 主键（排序用）。与 webapi/archive.mjs 的 tables 保持一致
const TABLES = {
  attempts: ["id"], tags: ["id"], tag_questions: ["tag_id", "question_id"], question_notes: ["scope", "question_id"], kv: ["k"],
  vocab_cards: ["id"], vocab_log: ["seq"], sentence_cards: ["id"], article_word_marks: ["pack_id", "unit_id", "part_id", "word_id"],
  article_annotations: ["id"], ai_conversations: ["id"], ai_messages: ["conversation_id", "seq"], ai_usage_log: ["id"],
  web_records: ["kind", "id"], web_conflicts: ["id"]
};
const RENDERER_KEYS = new Set(["trainer.prefs.v1", "trainer.speakpack.v1", "trainer.review.view.v1", "trainer.intensive.view.v1", "trainer.diag.v1", "trainer.coachMock.v1"]);
const RENDERER_PREFIXES = ["trainer.exam.v1:", "trainer.write.v1:", "trainer.unknown.v1:", "trainer.unknown.synced.v1:", "trainer.intensive.pos.v1:"];
export const allowedRendererKey = (key) => typeof key === "string" && (RENDERER_KEYS.has(key) || RENDERER_PREFIXES.some((p) => key.startsWith(p) && key.length > p.length));
const PRIVATE_KEY = /(?:access.?code|api.?key|token|credential|password|secret|bank.?config)/i;

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const ident = (s) => '"' + String(s).replaceAll('"', '""') + '"';
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** 与网页版相同的编码：超出安全整数的 SQLite 整数写成 {sqliteInteger:"…"} */
export function encode(value) {
  return JSON.stringify(value, (_, v) => {
    if (typeof v !== "bigint") return v;
    if (v >= Number.MIN_SAFE_INTEGER && v <= Number.MAX_SAFE_INTEGER) return Number(v);
    return { sqliteInteger: String(v) };
  });
}

/** 从（快照）库读学习记录。不认识的表不报错，记进 excluded（桌面库里有录音等档案格式不收的表） */
export function readLearningRows(db, renderer = null) {
  const present = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const rows = Object.create(null);
  const excluded = [];
  for (const name of present) if (!Object.hasOwn(TABLES, name)) excluded.push(name);
  for (const table of Object.keys(TABLES)) {
    if (!present.includes(table)) continue;
    const st = db.prepare(`SELECT * FROM ${ident(table)} ORDER BY ${TABLES[table].map(ident).join(", ")}`);
    st.setReadBigInts(true);
    rows[table] = [];
    for (const row of st.iterate()) {
      if (table === "kv" && PRIVATE_KEY.test(row.k)) { excluded.push(row.k); continue; }
      rows[table].push(row);
    }
  }
  if (renderer && typeof renderer === "object" && !Array.isArray(renderer)) {
    const converted = [];
    for (const [id, raw] of Object.entries(renderer).sort(([a], [b]) => compare(a, b))) {
      if (!allowedRendererKey(id) || typeof raw !== "string") { excluded.push("renderer key outside learning allowlist"); continue; }
      converted.push({ kind: "renderer", id, revision: 1, updated_at: "1970-01-01T00:00:00.000Z", data: JSON.stringify(raw) });
    }
    if (converted.length) rows.web_records = [...(rows.web_records ?? []), ...converted];
  }
  return { rows, excluded: [...new Set(excluded)].sort() };
}

export function makeArchive({ sourceId, rows, content = [], excluded = [] }) {
  if (!SOURCE_RE.test(sourceId)) throw new Error("Invalid learning source id");
  const records = Object.fromEntries(Object.entries(rows).filter(([, v]) => v.length).sort(([a], [b]) => compare(a, b)));
  const manifest = {
    format: FORMAT, formatVersion: 1, sourceId, content,
    counts: Object.fromEntries(Object.entries(records).map(([k, v]) => [k, v.length])),
    recordsSha256: sha256(encode(records)), excluded, sources: []
  };
  return Buffer.from(encode({ manifest, records }));
}

function installedContent(userData) {
  try {
    const packs = JSON.parse(fs.readFileSync(path.join(userData, "packs", "registry.json"), "utf8")).packs;
    return Array.isArray(packs) ? packs.filter((p) => typeof p.packId === "string" && p.version != null).map((p) => ({ packId: p.packId, version: String(p.version) })) : [];
  } catch { return []; }
}

/** 同一台机器、同一个数据目录的来源 ID 固定（与命令行导出相同），网页版据此去重 */
export function desktopSourceId(userData) {
  let real = userData; try { real = fs.realpathSync(userData); } catch { /* 用原路径 */ }
  return `desktop-${sha256(`${os.hostname()}\0${real}`).slice(0, 40)}`;
}

/** 生成档案字节。出错时抛带 code 的 Error：NO_DATA / TOO_LARGE / CORRUPT */
export async function buildLearningArchive(userData, { renderer = null, sourceId = desktopSourceId(userData) } = {}) {
  const original = path.join(userData, "localapp-user.db");
  if (!fs.existsSync(original)) throw Object.assign(new Error("还没有学习记录"), { code: "NO_DATA" });
  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), "ielts-export-"));
  const snapshot = path.join(scratch, "snapshot.db");
  try {
    const source = new DatabaseSync(original, { readOnly: true });
    try { await backup(source, snapshot); } finally { source.close(); }
    const copy = new DatabaseSync(snapshot, { readOnly: true });
    try {
      if (copy.prepare("PRAGMA quick_check").get().quick_check !== "ok") throw Object.assign(new Error("学习记录数据库校验没有通过"), { code: "CORRUPT" });
      const { rows, excluded } = readLearningRows(copy, renderer);
      const data = makeArchive({ sourceId, rows, content: installedContent(userData), excluded });
      if (data.length > ARCHIVE_LIMIT) throw Object.assign(new Error("学习记录超过 64 MB，网页版无法导入"), { code: "TOO_LARGE" });
      return data;
    } finally { copy.close(); }
  } finally { await fsp.rm(scratch, { recursive: true, force: true }).catch(() => {}); }
}

/** 先写临时文件再改名，导出中途失败不会留下半个文件 */
export async function writeArchiveFile(file, data) {
  const tmp = `${file}.part-${process.pid}`;
  await fsp.writeFile(tmp, data, { mode: 0o600 });
  try { await fsp.rename(tmp, file); } catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
}

const two = (n) => String(n).padStart(2, "0");
export const defaultArchiveName = (d = new Date()) => `雅思训练学习档案-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}.json`;
