// localapp: 题库源配置（地址 + 访问码）的读写。
// 访问码用 Electron safeStorage 加密后落盘；启动时把旧版明文迁移成密文并删除明文。
// safeStorage 不可用（没有系统钥匙串）时保留旧行为，并把访问码文件权限收紧到 0600。
// 这个模块不直接 import electron，方便用 node 跑单元测试（safeStorage 由调用方注入）。
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export const DEFAULT_BANK_SOURCE = process.env.TRAINER_BANK_URL || "https://ielts.deepresearcharena.com";
export const CIPHER_FIELD = "accessCodeCipher";
const CIPHER_PREFIX = "safeStorage:v1:";
export const ACCESS_CODE_RECOVERY = process.platform === "darwin"
  ? "暂时无法读取旧访问码，已保留原记录。请解锁登录钥匙串，完全退出并重新打开雅思训练，在系统提示中选择「允许」。"
  : "暂时无法读取旧访问码，已保留原记录。请使用当初保存访问码的系统账号，完全退出并重新打开雅思训练。";
// 允许用 http 的本机主机名：访问码只在本机回环内明文传输。
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
export const SHA256_RE = /^[a-f0-9]{64}$/i;

export function isLocalHost(hostname) {
  return LOCAL_HOSTS.has(String(hostname || "").toLowerCase());
}

// 题库目录里的 sha256：缺失或不是 64 位十六进制就返回 null，调用方拒绝下载安装。
export function packChecksum(pack) {
  const value = String(pack?.sha256 ?? "").trim();
  return SHA256_RE.test(value) ? value.toLowerCase() : null;
}

// 题库源地址规则：只接受 http/https；非本机地址必须是 https。
// 返回 { ok: true, url } 或 { ok: false, code, error }，调用方据此返回结构化错误。
export function validateSourceUrl(value, { allowEmpty = false } = {}) {
  const url = String(value ?? "").trim().replace(/\/+$/, "");
  if (!url) {
    return allowEmpty ? { ok: true, url: "" } : { ok: false, code: "SOURCE_NOT_CONFIGURED", error: "还没有设置题库源地址" };
  }
  let parsed;
  try { parsed = new URL(url); }
  catch { return { ok: false, code: "INVALID_SOURCE_URL", error: "题库源地址格式无效，必须是完整的 http(s) 地址" }; }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    return { ok: false, code: "INVALID_SOURCE_URL", error: "题库源地址必须使用 HTTP 或 HTTPS" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, code: "INVALID_SOURCE_URL", error: "题库源地址不能包含用户名或密码" };
  }
  if (parsed.protocol === "http:" && !isLocalHost(parsed.hostname)) {
    return { ok: false, code: "INSECURE_SOURCE_URL", error: "题库地址必须使用 HTTPS（只有本机 127.0.0.1/localhost 可以用 HTTP）" };
  }
  return { ok: true, url };
}

// safeStorage 能不能真正加密：Linux 的 basic_text 后端用固定密钥，等于没加密，按“不可用”处理。
export function encryptionAvailable(safeStorage) {
  if (!safeStorage || typeof safeStorage.encryptString !== "function" || typeof safeStorage.decryptString !== "function") return false;
  let available = false;
  try { available = !!safeStorage.isEncryptionAvailable?.(); } catch { available = false; }
  if (!available) return false;
  try {
    if (typeof safeStorage.getSelectedStorageBackend === "function" && safeStorage.getSelectedStorageBackend() === "basic_text") return false;
  } catch {}
  return true;
}

function emptyConfig() { return { sourceUrl: DEFAULT_BANK_SOURCE, accessCode: "" }; }

export class BankConfigStore {
  #reportedDecryptFailure = false;

  constructor({ file, safeStorage = null, log = (...args) => console.warn(...args) }) {
    this.file = file;
    this.safeStorage = safeStorage;
    this.log = log;
  }

  // 读原始 JSON（不解密）；文件不存在或损坏时返回空对象。
  raw() {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return data && typeof data === "object" && !Array.isArray(data) ? data : {};
    } catch { return {}; }
  }

  // 给渲染层/其他主进程模块用的配置：访问码是明文，密文字段不外传。
  read() {
    const raw = this.raw();
    const { [CIPHER_FIELD]: cipher, accessCode: plain, accessCodeUnreadable: _unreadable, ...rest } = raw;
    const config = { ...emptyConfig(), ...rest };
    if (typeof plain === "string" && plain) config.accessCode = plain;
    else if (typeof cipher === "string" && cipher) {
      const code = this.#decrypt(cipher);
      config.accessCode = code ?? "";
      if (code === null) config.accessCodeUnreadable = true;
    }
    return config;
  }

  readSource() {
    const { sourceUrl = DEFAULT_BANK_SOURCE } = this.raw();
    return sourceUrl;
  }

  #canEncrypt() { return encryptionAvailable(this.safeStorage); }

  #encrypt(code) {
    const buf = this.safeStorage.encryptString(code);
    return CIPHER_PREFIX + Buffer.from(buf).toString("base64");
  }

  #decrypt(cipher) {
    try {
      if (!cipher.startsWith(CIPHER_PREFIX)) throw new Error("Unknown ciphertext format");
      const buf = Buffer.from(cipher.slice(CIPHER_PREFIX.length), "base64");
      const code = this.safeStorage.decryptString(buf);
      if (typeof code !== "string" || !code.trim()) throw new Error("Empty access code");
      this.#reportedDecryptFailure = false;
      return code;
    } catch {
      if (!this.#reportedDecryptFailure) this.log(`[bank-config] 访问码解密失败。${ACCESS_CODE_RECOVERY}`);
      this.#reportedDecryptFailure = true;
      return null;
    }
  }

  // 单独更新地址时保持访问码的原始存储。显式改码前确认原密文能解开。
  write(input = {}) {
    const { [CIPHER_FIELD]: _cipher, accessCodeUnreadable: _unreadable, accessCode, ...changes } = input;
    const raw = this.raw();
    const out = { sourceUrl: DEFAULT_BANK_SOURCE, ...raw, ...changes };
    const source = validateSourceUrl(out.sourceUrl, { allowEmpty: true });
    if (!source.ok) throw Object.assign(new Error(source.error), { code: source.code });
    out.sourceUrl = source.url;
    if (Object.hasOwn(input, "accessCode")) {
      const cipher = raw[CIPHER_FIELD];
      if (typeof cipher === "string" && cipher && this.#decrypt(cipher) === null) {
        throw Object.assign(new Error(ACCESS_CODE_RECOVERY), { code: "ACCESS_CODE_UNREADABLE" });
      }
      const code = String(accessCode ?? "").trim();
      delete out[CIPHER_FIELD];
      delete out.accessCode;
      if (code) {
        if (this.#canEncrypt()) out[CIPHER_FIELD] = this.#encrypt(code);
        else { out.accessCode = code; this.#logUnavailable("保存访问码"); }
      }
    }
    this.#writeRaw(out);
    return this.read();
  }

  // 启动时调用：旧版明文访问码 → 加密后写回，并删除明文字段。
  migrate() {
    const raw = this.raw();
    const plain = typeof raw.accessCode === "string" ? raw.accessCode.trim() : "";
    const hasCipher = typeof raw[CIPHER_FIELD] === "string" && raw[CIPHER_FIELD];
    if (!plain || hasCipher) {
      this.#chmod600(); // 没有访问码也把文件权限收紧
      return { migrated: false, encrypted: !!hasCipher };
    }
    if (!this.#canEncrypt()) {
      this.#logUnavailable("迁移明文访问码");
      this.#chmod600();
      return { migrated: false, encrypted: false, reason: "safeStorage-unavailable" };
    }
    const out = { ...raw };
    try {
      out[CIPHER_FIELD] = this.#encrypt(plain);
    } catch {
      this.log("[bank-config] 旧访问码加密失败，已保留原文件，将在下次启动重试。");
      this.#chmod600();
      return { migrated: false, encrypted: false, reason: "encryption-failed" };
    }
    delete out.accessCode;
    this.#writeRaw(out);
    return { migrated: true, encrypted: true };
  }

  #logUnavailable(action) {
    this.log(`[bank-config] safeStorage 不可用（${process.platform === "linux" ? "没有可用的系统钥匙串" : "当前环境"}），${action}时保留旧版明文行为，文件权限已设为 0600`);
  }

  #writeRaw(data) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp-${process.pid}`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
      fs.chmodSync(tmp, 0o600);
      fs.renameSync(tmp, this.file);
    } finally {
      try { fs.rmSync(tmp, { force: true }); } catch {}
    }
    this.#chmod600();
  }

  #chmod600() {
    try { fs.chmodSync(this.file, 0o600); } catch {}
  }
}

// 主进程共用的单例：trainerBridge 和 AI 上游都从这里读同一份 trainer-bank.json。
let shared = null;
export function getBankConfigStore() {
  if (shared) return shared;
  const { app, safeStorage } = require("electron");
  shared = new BankConfigStore({ file: path.join(app.getPath("userData"), "trainer-bank.json"), safeStorage });
  return shared;
}
