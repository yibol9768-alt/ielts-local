#!/usr/bin/env node
/**
 * 独立子进程 webapi 工人：在调用方传入的真实 OS TZ 环境变量下运行真实 webapi/server.mjs，
 * 并通过父子 IPC 精确控制绝对 UTC 时钟（毫秒时间戳），用于双真实时区同绝对时刻实测。
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CANDIDATE_DIR = resolve(__dirname, "../../..");
const { startWebApi } = await import(resolve(CANDIDATE_DIR, "webapi/server.mjs"));

const cfg = JSON.parse(process.env.WORKER_CFG || "{}");
let offsetMs = Number.isFinite(cfg.initialEpochMs) ? (cfg.initialEpochMs - Date.now()) : 0;

const app = await startWebApi({
  stateDir: cfg.stateDir,
  mediaRoot: cfg.mediaRoot,
  packs: JSON.parse(readFileSync(cfg.packsJsonFile, "utf8")),
  port: cfg.port,
  origin: cfg.origin,
  basePath: cfg.basePath || "/web",
  staticRoot: cfg.staticRoot || undefined,
  clock: () => Date.now() + offsetMs
});

process.on("message", async (msg) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "setEpochMs") {
    offsetMs = Number(msg.epochMs) - Date.now();
    process.send?.({ type: "ack", id: msg.id, nowIso: new Date(Date.now() + offsetMs).toISOString() });
  } else if (msg.type === "close") {
    try { await app.close(); } catch {}
    process.send?.({ type: "closed", id: msg.id });
    process.exit(0);
  }
});

process.send?.({
  type: "ready",
  port: app.port,
  tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  nowIso: new Date(Date.now() + offsetMs).toISOString()
});
