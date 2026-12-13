// localapp: 在 Electron 打开用户数据目录前选择档案。
import fs from "node:fs";
import path from "node:path";
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const dbName = "localapp-user.db";
const dbFiles = [dbName, `${dbName}-wal`, `${dbName}-journal`];
const choiceName = ".legacy-profile.json";
const excludedFiles = new Set([...dbFiles, `${dbName}-shm`, choiceName, "SingletonLock", "SingletonCookie", "SingletonSocket", "DevToolsActivePort"]);
const learningTables = [
  "attempts", "question_notes", "tags", "tag_questions", "vocab_cards", "vocab_log",
  "sentence_cards", "article_word_marks", "article_annotations", "ai_messages", "speaking_audio"
];
const learningKeys = new Set([
  "vocab:stars", "vocab:checkins", "vocab-flags", "review-dictionary", "review-dictionary:hidden",
  "assessment-favorites", "spelling-wrong", "dictation-wrong", "dictation-exclusions",
  "ui:writing-history", "ui:speaking-history", "ui:speaking-practiced", "coach:profile",
  "coach:plan", "coach:chat", "coach:diagnostic", "coach:exam-reviews"
]);
const learningPrefixes = ["writing-draft:", "composition:", "highlights:", "kepu:", "ui:writing-grade:"];

function processExists(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}

function profileInUse(dir) {
  const lock = path.join(dir, "SingletonLock");
  let owner;
  try { owner = fs.readlinkSync(lock); }
  catch (error) { return error.code !== "ENOENT"; }
  const match = /^(.*)-(\d+)$/.exec(owner);
  if (!match || match[1] !== hostname()) return true;
  return processExists(Number(match[2]));
}

function dbVersion(dir) {
  return dbFiles.map((name) => {
    const file = fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false, bigint: true });
    if (!file) return null;
    if (!file.isFile()) throw new Error(`档案中的 ${name} 不是普通文件`);
    return [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join(":");
  });
}

function verifyDbVersion(dir, version) {
  if (dbVersion(dir).some((entry, index) => entry !== version[index])) {
    throw new Error("迁移期间学习数据库发生变化");
  }
}

function hasLearningValue(raw) {
  if (raw == null || raw === "") return false;
  try {
    const value = JSON.parse(raw);
    return value !== null && (typeof value === "object" ? Object.keys(value).length > 0 : Boolean(value));
  } catch { return true; }
}

function learningRows(db) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(({ name }) => name));
  let count = 0;
  for (const table of learningTables) {
    if (tables.has(table)) count += db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  }
  if (tables.has("kv")) {
    for (const { k, v } of db.prepare("SELECT k, v FROM kv").iterate()) {
      if ((learningKeys.has(k) || learningPrefixes.some((prefix) => k?.startsWith(prefix))) && hasLearningValue(v)) count++;
    }
  }
  return count;
}

function snapshotDb(dir, scratch) {
  const version = dbVersion(dir);
  if (!version[0]) {
    if (version.some(Boolean)) throw new Error("缺少 SQLite 主数据库");
    return { count: 0, version };
  }
  // 只在私有副本上重建 WAL 索引和 checkpoint，原目录连 SQLite 边车文件也不写。
  fs.mkdirSync(scratch);
  for (const [index, name] of dbFiles.entries()) {
    if (version[index]) fs.copyFileSync(path.join(dir, name), path.join(scratch, name));
  }
  verifyDbVersion(dir, version);
  const file = path.join(scratch, dbName);
  const db = new DatabaseSync(file);
  try {
    if (db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get().busy !== 0) throw new Error("SQLite checkpoint 未完成");
    if (db.prepare("PRAGMA journal_mode = DELETE").get().journal_mode !== "delete") throw new Error("SQLite 快照仍在使用 WAL");
    if (db.prepare("PRAGMA quick_check(1)").get().quick_check !== "ok") throw new Error("SQLite 快照完整性检查失败");
    return { file, count: learningRows(db), version };
  } finally { db.close(); }
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")) ?? fallback; }
  catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}

function pendingBackup(target, work) {
  const name = readJson(path.join(work, "backup.json"), null);
  if (typeof name !== "string" || name !== path.basename(name) || !name.startsWith(`${path.basename(target)}.empty-`)) return;
  return path.join(path.dirname(target), name);
}

function removeWorkspace(work) {
  try { fs.rmSync(work, { recursive: true, force: true }); }
  catch (error) { console.warn("[profile] 无法清理迁移临时目录", error.code ?? error.message); }
}

function lockMigration(target) {
  const file = path.join(path.dirname(target), `.${path.basename(target)}-migration.lock`);
  const lock = new DatabaseSync(file, { timeout: 0 });
  try {
    // 不写锁库。SQLite 在退出或崩溃时释放跨进程锁，锁文件路径必须保持固定。
    lock.exec("BEGIN IMMEDIATE");
    return lock;
  } catch (error) {
    lock.close();
    if (error.errcode === 5 || error.errcode === 6) return;
    throw error;
  }
}

function copyLegacyProfile(legacy, target, work, previous, current) {
  const timestamp = new Date().toISOString().replaceAll(/[:.]/g, "-");
  const backup = `${target}.empty-${timestamp}-${randomUUID().slice(0, 8)}`;
  const staged = path.join(work, "profile");
  if (profileInUse(legacy) || profileInUse(target)) throw new Error("学习档案正在使用");
  verifyDbVersion(legacy, previous.version);
  verifyDbVersion(target, current.version);
  const journal = path.join(work, "backup.json");
  fs.writeFileSync(`${journal}.tmp`, JSON.stringify(path.basename(backup)));
  fs.renameSync(`${journal}.tmp`, journal);
  fs.renameSync(target, backup);
  try {
    fs.cpSync(legacy, staged, {
      recursive: true, preserveTimestamps: true, verbatimSymlinks: true,
      filter: (file) => !excludedFiles.has(path.relative(legacy, file))
    });
    fs.copyFileSync(previous.file, path.join(staged, dbName));
    fs.writeFileSync(path.join(staged, choiceName), JSON.stringify({ migratedFrom: previous.version }), { mode: 0o600 });
    if (profileInUse(legacy)) throw new Error("迁移期间旧档案已打开");
    verifyDbVersion(legacy, previous.version);
    fs.renameSync(staged, target);
  } catch (error) {
    if (!fs.existsSync(target)) {
      try { fs.renameSync(backup, target); }
      catch (restoreError) {
        console.warn("[profile] 无法恢复新档案目录名，将打开保留的档案", restoreError.code ?? restoreError.message);
        return { path: backup, error };
      }
    }
    throw error;
  }
  console.info(`[profile] 旧学习档案已迁移（${previous.count} 条），原新档案备份在 ${backup}`);
  return { path: target };
}

const choiceFile = (target) => path.join(target, choiceName);

function withLegacyChoice(target, legacy, choice) {
  const active = choice.active === "legacy" ? "legacy" : "current";
  return {
    path: active === "legacy" ? legacy : target,
    legacyData: { path: legacy, active, prompt: active === "current" && choice.dismissed !== true },
    currentPath: target
  };
}

export function prepareUserData(appData, target, override) {
  const currentProfile = { path: override || target, legacyData: null };
  if (override) return currentProfile;
  const legacy = path.join(appData, "xxgg-ielts-local");
  const work = `${target}.migration`;
  let lock;
  let cleanWorkspace = false;
  try {
    const legacyExists = () => fs.lstatSync(legacy, { throwIfNoEntry: false })?.isDirectory();
    if (!legacyExists() && !fs.existsSync(work)) return currentProfile;
    lock = lockMigration(target);
    if (!lock) return { ...currentProfile, busy: true };
    if (fs.existsSync(work)) {
      const backup = pendingBackup(target, work);
      if (backup && !fs.existsSync(target)) fs.renameSync(backup, target);
      fs.rmSync(work, { recursive: true, force: true });
    }
    if (!legacyExists()) return currentProfile;
    const targetStat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (!targetStat) {
      if (profileInUse(legacy)) {
        console.warn("[profile] 旧用户目录正在使用，继续使用旧目录，退出旧版后将重新尝试迁移");
        return { ...currentProfile, path: legacy };
      }
      fs.renameSync(legacy, target);
      return currentProfile;
    }
    if (!targetStat.isDirectory()) return currentProfile;

    const choice = readJson(choiceFile(target), {});
    if (choice.active === "legacy" && fs.existsSync(path.join(legacy, dbName))) return withLegacyChoice(target, legacy, choice);

    fs.mkdirSync(work, { mode: 0o700 });
    cleanWorkspace = true;
    const previous = snapshotDb(legacy, path.join(work, "legacy-db"));
    if (previous.count === 0) return currentProfile;
    const current = snapshotDb(target, path.join(work, "current-db"));
    if (current.count > 0) {
      if (Array.isArray(choice.migratedFrom) && previous.version.every((entry, index) => entry === choice.migratedFrom[index])) return currentProfile;
      if (!choice.dismissed) console.warn(`[profile] 发现旧版本数据，位于 ${legacy}（旧档案 ${previous.count} 条，新档案 ${current.count} 条）`);
      return withLegacyChoice(target, legacy, { ...choice, active: "current" });
    }
    const copied = copyLegacyProfile(legacy, target, work, previous, current);
    if (copied.error) {
      cleanWorkspace = false;
      console.warn("[profile] 用户目录迁移未完成", copied.error.code ?? copied.error.message);
    }
    return { ...currentProfile, path: copied.path };
  } catch (error) {
    console.warn("[profile] 用户目录迁移未完成", error.code ?? error.message);
    if (!fs.existsSync(target)) {
      try {
        const backup = pendingBackup(target, work);
        if (backup && fs.existsSync(backup)) return { ...currentProfile, path: backup };
        if (!backup && fs.existsSync(legacy)) return { ...currentProfile, path: legacy };
      } catch {}
    }
    return currentProfile;
  } finally {
    if (cleanWorkspace) removeWorkspace(work);
    lock?.close();
  }
}

// 保留旧版调用约定，只有回退到其他目录时返回路径。
export function migrateUserData(appData, target) {
  const profile = prepareUserData(appData, target);
  if (profile.path !== target) return profile.path;
}

export function changeProfileChoice(profile, active) {
  const available = profile?.legacyData;
  const switchProfile = active !== undefined;
  if (!available || (switchProfile && !["current", "legacy"].includes(active))) {
    return { ok: false, code: "PROFILE_UNAVAILABLE", error: "没有可切换的学习档案。" };
  }
  const dir = active === "legacy" ? available.path : profile.currentPath;
  const changing = switchProfile && active !== available.active;
  const file = choiceFile(profile.currentPath);
  const stage = `${file}.${randomUUID()}.tmp`;
  try {
    if (changing && !fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
      return { ok: false, code: "PROFILE_UNAVAILABLE", error: "找不到要切换的学习档案。" };
    }
    if (changing && profileInUse(dir)) {
      return { ok: false, code: "PROFILE_IN_USE", error: "这个学习档案正在使用，请退出另一个实例后再试。" };
    }
    fs.writeFileSync(stage, JSON.stringify({ active: active ?? available.active, dismissed: true }), { mode: 0o600, flag: "wx" });
    fs.renameSync(stage, file);
    available.prompt = false;
    return { ok: true, restart: changing };
  } catch (error) {
    try { fs.rmSync(stage, { force: true }); } catch {}
    console.warn("[profile] 无法保存学习档案选择", error.code ?? error.message);
    return { ok: false, code: "PROFILE_WRITE_FAILED", error: "无法保存学习档案选择。" };
  }
}
