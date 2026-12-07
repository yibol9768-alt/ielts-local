// localapp: AI 配置、成功对话和调用指标存 SQLite，密钥由 Electron safeStorage 加密。
import { randomUUID } from "node:crypto";

export class AiError extends Error {
  constructor(status, code, message, { retryable = false, data } = {}) {
    super(message);
    Object.assign(this, { status, code, retryable, data });
  }
}
export const invalid = (message) => new AiError(400, "AI_INVALID_REQUEST", message);
export const missing = (message) => new AiError(404, "AI_NOT_FOUND", message);
const MASK = "••••••••";

export function field(value, name, max, { optional = false, preserve = false } = {}) {
  if (value == null && optional) return "";
  if (typeof value !== "string" || value.length > max || (!optional && !value.trim())) {
    throw invalid(`${name} 必须是长度不超过 ${max} 的${optional ? "" : "非空"}字符串`);
  }
  return preserve ? value : value.trim();
}
function endpoint(value, name, optional = false) {
  const raw = field(value, name, 2048, { optional });
  if (!raw) return "";
  let url;
  try { url = new URL(raw); } catch { throw invalid(`${name} 不是有效的 URL`); }
  const host = url.hostname.replace(/\.$/, "");
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(host);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
      url.username || url.password || url.hash || url.search) {
    throw invalid(`${name} 必须使用 HTTPS 或本机 HTTP，且不能包含凭据、查询参数或片段`);
  }
  return url.href.replace(/\/+$/, "");
}
function rate(value, name) {
  if (value == null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1e6) {
    throw invalid(`${name} 必须是非负费率`);
  }
  return value;
}
const publicConfig = ({ apiKey, transcriptionApiKey, ...config }) => ({
  ...config, apiKey: apiKey ? MASK : "", transcriptionApiKey: transcriptionApiKey ? MASK : ""
});

export class AiStore {
  constructor(db, safeStorage) {
    this.db = db;
    this.safeStorage = safeStorage;
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_configs (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS ai_conversations (
        id TEXT PRIMARY KEY, scope TEXT NOT NULL, config_id TEXT NOT NULL, system TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS ai_conversations_scope ON ai_conversations(scope, updated_at DESC);
      CREATE TABLE IF NOT EXISTS ai_messages (
        conversation_id TEXT NOT NULL, seq INTEGER NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL,
        PRIMARY KEY (conversation_id, seq)
      );
      CREATE TABLE IF NOT EXISTS ai_usage_log (
        id INTEGER PRIMARY KEY, at TEXT NOT NULL, operation TEXT NOT NULL, status TEXT NOT NULL,
        input_length INTEGER NOT NULL, elapsed_ms INTEGER NOT NULL, usage TEXT, dropped_annotations INTEGER
      );
    `);
    // localapp: 兼容已安装应用的调用日志。
    if (!db.prepare("PRAGMA table_info(ai_usage_log)").all().some(({ name }) => name === "dropped_annotations")) {
      db.exec("ALTER TABLE ai_usage_log ADD COLUMN dropped_annotations INTEGER");
    }
  }

  requireStorage() {
    if (!this.safeStorage?.isEncryptionAvailable() ||
        this.safeStorage.getSelectedStorageBackend?.() === "basic_text") {
      throw new AiError(503, "AI_KEY_STORAGE_UNAVAILABLE", "系统密钥存储不可用，请先解锁钥匙串");
    }
  }
  encrypt(key) {
    if (!key) return "";
    this.requireStorage();
    try { return this.safeStorage.encryptString(key).toString("base64"); }
    catch { throw new AiError(503, "AI_KEY_STORAGE_UNAVAILABLE", "无法使用系统密钥存储加密密钥"); }
  }
  decrypt(value) {
    if (!value) return "";
    this.requireStorage();
    try { return this.safeStorage.decryptString(Buffer.from(value, "base64")); }
    catch { throw new AiError(503, "AI_KEY_STORAGE_UNAVAILABLE", "无法解密密钥，请检查钥匙串或重新填写密钥"); }
  }

  hasConfigs() { return !!this.db.prepare("SELECT 1 FROM ai_configs LIMIT 1").get(); }
  getConfig(id) {
    const row = id == null ? this.db.prepare("SELECT value FROM ai_configs ORDER BY rowid LIMIT 1").get()
      : this.db.prepare("SELECT value FROM ai_configs WHERE id=?").get(id);
    if (!row) throw missing("找不到 AI 配置");
    return JSON.parse(row.value);
  }
  listConfigs() { return this.db.prepare("SELECT value FROM ai_configs ORDER BY rowid").all().map(({ value }) => publicConfig(JSON.parse(value))); }
  readConfig(id) { return publicConfig(this.getConfig(id)); }
  saveConfig(id, body, editing = false) {
    const old = editing ? this.getConfig(id) : {};
    const value = (name) => Object.hasOwn(body, name) ? body[name] : old[name];
    const config = {
      id,
      name: field(value("name"), "name", 200),
      baseUrl: endpoint(value("baseUrl"), "baseUrl"),
      model: field(value("model"), "model", 200),
      visionModel: field(value("visionModel"), "visionModel", 200, { optional: true }),
      transcriptionModel: field(value("transcriptionModel"), "transcriptionModel", 200, { optional: true }),
      transcriptionUrl: endpoint(value("transcriptionUrl"), "transcriptionUrl", true),
      inputPricePerMillion: rate(value("inputPricePerMillion"), "inputPricePerMillion"),
      outputPricePerMillion: rate(value("outputPricePerMillion"), "outputPricePerMillion"),
      currency: field(value("currency"), "currency", 12, { optional: true }) || "USD"
    };
    const keys = [
      ["apiKey", config.baseUrl, old.baseUrl],
      ["transcriptionApiKey", config.transcriptionUrl || config.baseUrl, old.transcriptionUrl || old.baseUrl]
    ];
    for (const [name, url, oldUrl] of keys) {
      if (body[name] === MASK && !editing) throw invalid(`${name} 不能是掩码`);
      if (!Object.hasOwn(body, name) || body[name] === MASK) {
        if (old[name] && new URL(url).origin !== new URL(oldUrl).origin) {
          throw invalid(`更换服务地址时请重新填写或清空 ${name}`);
        }
        config[name] = old[name] || "";
      } else {
        const key = field(body[name], name, 4096, { optional: true });
        if (/[^\x21-\x7e]/.test(key)) throw invalid(`${name} 包含无效字符`);
        config[name] = this.encrypt(key);
      }
    }
    const serialized = JSON.stringify(config);
    if (editing) this.db.prepare("UPDATE ai_configs SET value=? WHERE id=?").run(serialized, id);
    else if (!this.db.prepare("INSERT OR IGNORE INTO ai_configs VALUES (?,?)").run(id, serialized).changes) {
      throw new AiError(409, "AI_CONFIG_EXISTS", "AI 配置 ID 已存在");
    }
    return publicConfig(config);
  }
  deleteConfig(id) {
    if (!this.db.prepare("DELETE FROM ai_configs WHERE id=?").run(id).changes) throw missing("找不到 AI 配置");
  }

  conversation(id) {
    return this.db.prepare(`SELECT id, scope, config_id AS configId, system, created_at AS createdAt,
      updated_at AS updatedAt FROM ai_conversations WHERE id=?`).get(id);
  }
  messages(id) {
    return this.db.prepare("SELECT role, content FROM ai_messages WHERE conversation_id=? ORDER BY seq").all(id);
  }
  conversations(scope) {
    const select = `SELECT id, scope, config_id AS configId, created_at AS createdAt, updated_at AS updatedAt
      FROM ai_conversations`;
    return scope === null ? this.db.prepare(`${select} ORDER BY updated_at DESC, id LIMIT 200`).all()
      : this.db.prepare(`${select} WHERE scope=? ORDER BY updated_at DESC, id LIMIT 200`).all(scope);
  }
  saveTurn({ id = randomUUID(), scope, configId, system, messages, reply }) {
    this.db.transaction(() => {
      const now = new Date().toISOString();
      this.db.prepare(`INSERT INTO ai_conversations VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        config_id=excluded.config_id, system=excluded.system, updated_at=excluded.updated_at`).run(id, scope, configId, system, now, now);
      let seq = this.db.prepare("SELECT coalesce(max(seq),0) AS seq FROM ai_messages WHERE conversation_id=?").get(id).seq;
      const insert = this.db.prepare("INSERT INTO ai_messages VALUES (?,?,?,?)");
      for (const message of [...messages, { role: "assistant", content: reply }]) {
        insert.run(id, ++seq, message.role, message.content);
      }
    })();
  }

  log(operation, status, inputLength, elapsedMs, usage, droppedAnnotations) {
    this.db.prepare("INSERT INTO ai_usage_log(at, operation, status, input_length, elapsed_ms, usage, dropped_annotations) VALUES (?,?,?,?,?,?,?)")
      .run(new Date().toISOString(), operation, status, inputLength, elapsedMs, usage ? JSON.stringify(usage) : null, droppedAnnotations);
  }
  logs() {
    return this.db.prepare(`SELECT at, operation, status, input_length AS inputLength, elapsed_ms AS elapsedMs, usage, dropped_annotations AS droppedAnnotations
      FROM ai_usage_log ORDER BY id DESC LIMIT 200`).all().map((row) => ({ ...row, usage: JSON.parse(row.usage) }));
  }
  clearLogs() { this.db.prepare("DELETE FROM ai_usage_log").run(); }
}
