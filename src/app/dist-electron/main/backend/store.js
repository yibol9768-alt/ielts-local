import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { backup, DatabaseSync } from "node:sqlite";
import { compareUiVersions, shellSatisfies } from "../updater/hotui.js";
import { backendError, backendVersion, extractBackend, MANIFEST_NAME, verifyArchive, verifyBackendManifest } from "./package.js";

const DB_NAME = "localapp-user.db";
const STATE = "state.json";

function syncPath(file, directory = false) {
  if (directory && process.platform === "win32") return;
  const fd = fs.openSync(file, directory ? "r" : "r+");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function atomicJson(file, data) {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(data) + "\n", { flag: "wx", mode: 0o600, flush: true });
    fs.renameSync(temp, file);
    syncPath(path.dirname(file), true);
  } finally {
    try { fs.rmSync(temp, { force: true }); } catch {}
  }
}

function schema(file) {
  if (!fs.existsSync(file)) return [];
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare("SELECT type, name, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name").all();
  } finally { db.close(); }
}

export class BackendStore {
  constructor({ userData, keys, shellVersion, log = () => {} }) {
    const root = path.join(userData, "backend");
    Object.assign(this, { root, keys, shellVersion, log });
    this.bundled = `${shellVersion.split(/[-+]/)[0]}.0`;
    this.stateFile = path.join(root, STATE);
    this.db = path.join(userData, DB_NAME);
    this.snapshot = path.join(root, "trial.sqlite");
  }

  read() {
    let raw;
    try { raw = JSON.parse(fs.readFileSync(this.stateFile, "utf8")); }
    catch (error) {
      if (error.code !== "ENOENT") throw backendError("BACKEND_STATE_INVALID", "后台更新状态无法读取");
      raw = {};
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
      (raw.trial != null && (!backendVersion(raw.trial.version) || typeof raw.trial.hadDb !== "boolean"))) {
      throw backendError("BACKEND_STATE_INVALID", "后台更新状态无效");
    }
    return {
      staged: backendVersion(raw.staged),
      confirmed: Array.isArray(raw.confirmed) ? raw.confirmed.filter(backendVersion).slice(0, 2) : [],
      bad: Array.isArray(raw.bad) ? raw.bad.filter((entry) => backendVersion(entry?.version)) : [],
      trial: raw.trial ?? null,
      lastCheckAt: Number.isFinite(raw.lastCheckAt) ? raw.lastCheckAt : null
    };
  }

  write(patch) {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    atomicJson(this.stateFile, { ...this.read(), ...patch });
  }

  compatible(manifest) {
    return compareUiVersions(manifest.version, this.bundled) > 0 && shellSatisfies(manifest.minShell, this.shellVersion);
  }

  markBad(version, reason) {
    const before = this.read();
    this.write({
      staged: before.staged === version ? null : before.staged,
      confirmed: before.confirmed.filter((entry) => entry !== version),
      bad: [...before.bad.filter((entry) => entry.version !== version), { version, reason, at: Date.now() }],
      trial: null
    });
    this.log(`backend rollback ${version}: ${reason}`);
  }

  async stage(dir, manifest) {
    if (!this.compatible(manifest)) throw backendError("BACKEND_NEEDS_SHELL", "后台版本需要更新外壳");
    const archive = path.join(dir, manifest.file);
    verifyBackendManifest(manifest, this.keys);
    await verifyArchive(archive, manifest);
    const testDir = path.join(dir, "validation");
    await extractBackend(archive, testDir);
    await fsp.rm(testDir, { recursive: true });
    syncPath(archive);
    atomicJson(path.join(dir, MANIFEST_NAME), manifest);
    const target = path.join(this.root, manifest.version);
    // Unreferenced directories can survive an interrupted state write. Keep version IDs immutable.
    try {
      const installed = this.manifest(manifest.version);
      if (installed.sha256 !== manifest.sha256) throw backendError("BACKEND_VERSION_REUSED", "不能用同一个后台版本号覆盖不同内容");
      await verifyArchive(path.join(target, installed.file), installed);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await fsp.rename(dir, target);
      syncPath(this.root, true);
    }
    this.write({ staged: manifest.version });
  }

  manifest(version) {
    const dir = path.join(this.root, version);
    if (!backendVersion(version) || !fs.lstatSync(dir).isDirectory()) throw backendError("BACKEND_PACKAGE_INVALID", "后台版本目录无效");
    const file = path.join(dir, MANIFEST_NAME);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 64 * 1024) throw backendError("BACKEND_PACKAGE_INVALID", "本地后台清单无效");
    const manifest = verifyBackendManifest(JSON.parse(fs.readFileSync(file, "utf8")), this.keys);
    if (manifest.version !== version) throw backendError("BACKEND_PACKAGE_INVALID", "本地后台版本号不匹配");
    return manifest;
  }

  async prepare(version, manifest) {
    const zip = path.join(this.root, version, manifest.file);
    await verifyArchive(zip, manifest);
    const dir = await fsp.mkdtemp(path.join(this.root, ".run-"));
    try {
      await extractBackend(zip, dir);
      return dir;
    } catch (error) {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }

  async startTrial(version) {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const hadDb = fs.existsSync(this.db);
    const previousSchema = schema(this.db);
    const temp = `${this.snapshot}.tmp`;
    fs.rmSync(temp, { force: true });
    fs.rmSync(this.snapshot, { force: true });
    if (hadDb) {
      const db = new DatabaseSync(this.db, { readOnly: true });
      try {
        await backup(db, temp);
      } finally { db.close(); }
      syncPath(temp);
      fs.renameSync(temp, this.snapshot);
      syncPath(this.root, true);
    }
    // The marker must be durable before the first write from candidate code.
    this.write({ trial: { version, hadDb } });
    return previousSchema;
  }

  confirm(version, previousSchema) {
    const next = schema(this.db);
    const previousByKey = new Map(previousSchema.map((row) => [`${row.type}:${row.name}`, row.sql]));
    const nextByKey = new Map(next.map((row) => [`${row.type}:${row.name}`, row.sql]));
    const changesExisting = previousSchema.some((row) => nextByKey.get(`${row.type}:${row.name}`) !== row.sql);
    // Existing code issues positional INSERTs. Changed column layouts and new triggers can break it.
    const addsUnsafe = next.some((row) => !previousByKey.has(`${row.type}:${row.name}`) &&
      !["table", "index"].includes(row.type));
    if (changesExisting || addsUnsafe) throw backendError("BACKEND_SCHEMA_INCOMPATIBLE", "后台迁移会破坏旧版数据库兼容性");
    const before = this.read();
    this.write({ staged: before.staged === version ? null : before.staged,
      confirmed: [version, ...before.confirmed.filter((entry) => entry !== version)].slice(0, 2), trial: null });
    try { fs.rmSync(this.snapshot, { force: true }); } catch {}
  }

  recover(reason) {
    const { trial } = this.read();
    if (!trial) return null;
    // No SQLite process may still be running here. Preserve the snapshot until both
    // the replacement DB and the cleared marker are durable, so recovery is repeatable.
    if (trial.hadDb) {
      const temp = `${this.db}.restore`;
      fs.copyFileSync(this.snapshot, temp);
      syncPath(temp);
      for (const suffix of ["-wal", "-shm", "-journal"]) fs.rmSync(this.db + suffix, { force: true });
      fs.renameSync(temp, this.db);
    } else {
      for (const suffix of ["", "-wal", "-shm", "-journal"]) fs.rmSync(this.db + suffix, { force: true });
    }
    syncPath(path.dirname(this.db), true);
    this.markBad(trial.version, reason);
    try { fs.rmSync(this.snapshot, { force: true }); } catch {}
    return trial.version;
  }

  cleanup() {
    // The shell already owns the profile's instance lock when this runs.
    try {
      for (const entry of fs.readdirSync(this.root)) {
        if (/^\.(?:run|stage)-[a-zA-Z0-9]+$/.test(entry)) fs.rmSync(path.join(this.root, entry), { recursive: true, force: true });
      }
    } catch {}
  }
}
