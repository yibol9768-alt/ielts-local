// localapp: AI 对话及调用指标存 SQLite。
import { randomUUID } from "node:crypto";

export class AiError extends Error {
  constructor(status, code, message, { retryable = false, data } = {}) {
    super(message);
    Object.assign(this, { status, code, retryable, data });
  }
}
export const invalid = (message) => new AiError(400, "AI_INVALID_REQUEST", message);
export const missing = (message) => new AiError(404, "AI_NOT_FOUND", message);
const BUILTIN = Object.freeze({ id: "builtin", name: "内置 AI", model: "内置 AI" });

export function field(value, name, max, { optional = false, preserve = false } = {}) {
  if (value == null && optional) return "";
  if (typeof value !== "string" || value.length > max || (!optional && !value.trim())) {
    throw invalid(`${name} 必须是长度不超过 ${max} 的${optional ? "" : "非空"}字符串`);
  }
  return preserve ? value : value.trim();
}
export function initAiLearningDb(db) {
  db.exec(`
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

export class AiStore {
  constructor(db, _safeStorage) {
    this.db = db;
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ai_configs'").get()) {
      db.exec("PRAGMA secure_delete=ON; DROP TABLE ai_configs;");
      db.pragma("wal_checkpoint(TRUNCATE)");
    }
    initAiLearningDb(db);
  }

  // 兼容已有对话及教练调用中的配置 ID。
  hasConfigs() { return true; }
  getConfig(_id) { return BUILTIN; }
  listConfigs() { return [BUILTIN]; }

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
