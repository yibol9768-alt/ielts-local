#!/usr/bin/env node
/**
 * 轻量真实 CoachService + webapi/learning.mjs 跨时区子进程（用于 Vitest 组件级双真实时区同绝对时刻实测）。
 * 不改动父进程全局 TZ；仅在子进程使用调用方指定的 TZ 环境变量。
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = resolve(__dirname, "../..");
const CANDIDATE_DIR = resolve(FRONTEND_DIR, "..");

const { initLearningDb, LearningCore } = await import(resolve(CANDIDATE_DIR, "localapp/app/dist-electron/main/learningCore.js"));
const { PackStore } = await import(resolve(CANDIDATE_DIR, "localapp/app/dist-electron/main/pack/store.js"));
const { appendSpeakingFeedback, initSpeakingDb, speakingState } = await import(resolve(CANDIDATE_DIR, "localapp/app/dist-electron/main/speakingStore.js"));
const { initVocabDb } = await import(resolve(CANDIDATE_DIR, "localapp/app/dist-electron/main/vocabStore.js"));
const { coachRoute } = await import(resolve(CANDIDATE_DIR, "webapi/learning.mjs"));
const { buildSyntheticSpeakingPacks } = await import(resolve(FRONTEND_DIR, "tests/speaking-pack/generate-synthetic-packs.mjs"));

const cfg = JSON.parse(process.env.COACH_RPC_CFG || "{}");
const packsDir = path.join(cfg.tmpDir, "packs");
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
};

// 1. Starter pack + 38 synthetic multi-day speaking packs
const starterDir = path.join(packsDir, "starter-mock-1");
writeJson(path.join(starterDir, "manifest.json"), { packId: "starter-mock-1", name: "合成入门模考 · 第 1 套", version: "1" });
writeJson(path.join(starterDir, "content/speaking/set-1.json"), {
  part1: [{ topic: "Daily commute", topicZh: "日常通勤", questions: ["How do you usually commute?", "Do you enjoy your daily journey?"] }],
  part2: { topic: "Describe a small park near your home", topicZh: "描述你家附近的小公园", bullets: ["You should say:", "where it is", "how often you go there"], followUp: "Do you prefer visiting parks in the morning?" },
  part3: [{ theme: "Green spaces", themeZh: "城市绿地", questions: ["Why are neighbourhood parks valuable?"] }]
});
const syn = buildSyntheticSpeakingPacks();
const p1Dir = path.join(packsDir, "speaking-part1");
writeJson(path.join(p1Dir, "manifest.json"), { packId: "speaking-part1", name: "合成口语 · Part 1", version: "1" });
writeJson(path.join(p1Dir, "content/speaking/topics.json"), { topics: syn.part1Topics });
const p2Dir = path.join(packsDir, "speaking-part2-3");
writeJson(path.join(p2Dir, "manifest.json"), { packId: "speaking-part2-3", name: "合成口语 · Part 2-3", version: "1" });
writeJson(path.join(p2Dir, "content/speaking/topics.json"), { topics: syn.part23Topics });
writeJson(path.join(packsDir, "registry.json"), {
  version: 1,
  packs: [
    { packId: "starter-mock-1", name: "合成入门模考 · 第 1 套", version: "1", enabled: true },
    { packId: "speaking-part1", name: "合成口语 · Part 1", version: "1", enabled: true },
    { packId: "speaking-part2-3", name: "合成口语 · Part 2-3", version: "1", enabled: true }
  ]
});

const backend = new LearningCore("test-47-rpc");
const db = new DatabaseSync(":memory:");
db.transaction = (fn) => () => {
  db.exec("BEGIN");
  try { const r = fn(); db.exec("COMMIT"); return r; }
  catch (e) { db.exec("ROLLBACK"); throw e; }
};
backend.db = db;
initLearningDb(db);
initSpeakingDb(db);
initVocabDb(db);
backend.packs = new PackStore(packsDir, { mediaPrefix: "media:" });
backend.content = backend.packs;
backend.contentSource = () => ({ kind: "packs", packs: backend.packs.enabled.map((p) => p.packId) });
backend.contentEnvelope = (m, p, q) => {
  const d = backend.packs.lookup(m, p, q);
  return d === undefined ? null : { code: "200", data: d, msg: "OK" };
};
backend.ai = { store: { hasConfigs: () => false }, getReview: () => null };

let epochMs = Number(cfg.initialEpochMs);
const clock = () => epochMs;

await coachRoute(backend, "PUT", "profile", {
  targetBand: { overall: 7 },
  currentBand: { overall: 6, listening: 6, reading: 6, writing: 6, speaking: 6 },
  prepWeeks: cfg.prepWeeks ?? 2,
  dailyMinutes: 18,
  studyDays: [0, 1, 2, 3, 4, 5, 6]
}, clock);
await coachRoute(backend, "POST", "generate-plan", { useAi: false }, clock);

process.on("message", async (msg) => {
  if (!msg || typeof msg !== "object") return;
  const { id, op, args } = msg;
  try {
    if (op === "setEpochMs") {
      epochMs = Number(args.epochMs);
      process.send?.({ id, ok: true, data: { epochMs, iso: new Date(epochMs).toISOString() } });
      return;
    }
    if (op === "route") {
      const res = await coachRoute(backend, args.method, args.endpoint, args.body ?? {}, clock);
      if (res.status >= 400) {
        process.send?.({ id, ok: false, error: res.body?.error || res.body?.msg || `HTTP ${res.status}` });
      } else {
        process.send?.({ id, ok: true, data: res.body?.data ?? res.body });
      }
      return;
    }
    if (op === "completeSpeaking") {
      const { task, atIso } = args;
      const keys = (task.target.speakingQuestions || []).map((q) => q.key);
      const saved = appendSpeakingFeedback(backend, {
        at: atIso,
        part: 0,
        question: task.titleZh,
        transcript: "",
        band: 6.5,
        source: "chatgpt",
        feedback: "SCORES: FC 6.5 | LR 6.5 | GRA 6.5 | P 6.5 | Overall 6.5",
        scope: {
          taskId: task.id,
          topicId: task.target.speakingSetId ? undefined : task.target.speakingTopicId,
          keys
        }
      }, { practicedKeys: keys });
      process.send?.({ id, ok: true, data: saved });
      return;
    }
    if (op === "speakingRecords") {
      process.send?.({ id, ok: true, data: speakingState(backend) });
      return;
    }
    if (op === "close") {
      try { db.close(); } catch {}
      process.send?.({ id, ok: true, data: true });
      process.exit(0);
    }
    process.send?.({ id, ok: false, error: `Unknown op ${op}` });
  } catch (err) {
    process.send?.({ id, ok: false, error: err?.message || String(err) });
  }
});

process.send?.({
  type: "ready",
  tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  epochMs
});
