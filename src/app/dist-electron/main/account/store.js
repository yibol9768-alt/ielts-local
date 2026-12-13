import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { encryptionAvailable } from "../bankConfigStore.js";
import { newDeviceId } from "./device.js";

const STORAGE_PREFIX = "safeStorage:v1:";

export class AccountStore {
  constructor({ file, safeStorage }) {
    this.file = file;
    this.safeStorage = safeStorage;
    try {
      const saved = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!saved || typeof saved !== "object" || Array.isArray(saved)) throw new SyntaxError();
      this.data = {
        deviceId: typeof saved.deviceId === "string" ? saved.deviceId : null,
        legacyPromptedFor: Array.isArray(saved.legacyPromptedFor) ? saved.legacyPromptedFor : [],
        session: saved.session ?? null
      };
      try { fs.chmodSync(file, 0o600); }
      catch { this.readUnavailable = true; }
    } catch (error) {
      this.readUnavailable = error.code !== "ENOENT";
      this.data = { deviceId: null, legacyPromptedFor: [], session: null };
    }
  }

  get plaintext() { return Boolean(this.data.session?.refreshToken); }

  read() {
    const saved = this.data.session;
    if (!saved) return null;
    const { refreshTokenCipher, ...session } = saved;
    if (!refreshTokenCipher) return session;
    try {
      if (!refreshTokenCipher.startsWith(STORAGE_PREFIX)) throw new Error();
      const encrypted = Buffer.from(refreshTokenCipher.slice(STORAGE_PREFIX.length), "base64");
      return { ...session, refreshToken: this.safeStorage.decryptString(encrypted) };
    } catch {
      // 保留磁盘上的密文，系统钥匙串下次可读时仍能恢复会话。
      return { source: session.source, unreadable: true };
    }
  }

  deviceId() {
    if (!this.data.deviceId) this.#write({ ...this.data, deviceId: newDeviceId() });
    return this.data.deviceId;
  }

  save({ source, refreshToken, user, quota, legacy }) {
    const session = { source, user, quota, legacy };
    if (encryptionAvailable(this.safeStorage)) {
      try {
        const encrypted = this.safeStorage.encryptString(refreshToken);
        session.refreshTokenCipher = STORAGE_PREFIX + encrypted.toString("base64");
      } catch { /* 钥匙串在检查之后仍可能变得不可用。 */ }
    }
    if (!session.refreshTokenCipher) session.refreshToken = refreshToken;
    this.#write({ ...this.data, session });
  }

  clear() {
    if (this.data.session) this.#write({ ...this.data, session: null });
  }

  markLegacyPrompted(source, userId) {
    const key = JSON.stringify([source, userId]);
    if (this.data.legacyPromptedFor.includes(key)) return false;
    this.#write({ ...this.data, legacyPromptedFor: [...this.data.legacyPromptedFor, key] });
    return true;
  }

  #write(data) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = this.file + "." + randomUUID() + ".tmp";
    try {
      const fd = fs.openSync(temp, "wx", 0o600);
      try {
        fs.writeFileSync(fd, JSON.stringify(data), "utf8");
        fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
      fs.renameSync(temp, this.file);
      this.data = data;
      this.readUnavailable = false;
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
}
