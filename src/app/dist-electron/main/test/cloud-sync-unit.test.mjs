import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gzipSync } from "node:zlib";
import { initLearningDb } from "../learningCore.js";
import { initVocabDb } from "../vocabStore.js";
import { initStudyDb } from "../studyStore.js";
import { initAiLearningDb } from "../ai/store.js";
import { initSpeakingDb } from "../speakingStore.js";
import { mergeSyncSnapshot, readSyncSnapshot } from "../account/syncMerge.js";
import { CloudSync } from "../account/cloudSync.js";

function memDb() {
  const db = new DatabaseSync(":memory:");
  initLearningDb(db);
  initVocabDb(db);
  initStudyDb(db);
  initAiLearningDb(db);
  initSpeakingDb(db);
  return db;
}

test("syncMerge: 复盘标记/撤销协调、句子卡、精读批注、AI对话、口语保留本地录音引用", () => {
  const db = memDb();
  // 本地初始状态：复盘 la1(T1)、口语 s1 带本地 audioRef、句子卡 reps=3
  db.prepare("INSERT INTO kv(k,v,updated_at) VALUES(?,?,?)").run(
    "coach:exam-reviews", JSON.stringify({ la1: "2026-12-08T08:00:00.000Z" }), "2026-12-08T08:00:00.000Z"
  );
  db.prepare("INSERT INTO kv(k,v,updated_at) VALUES(?,?,?)").run(
    "ui:speaking-history",
    JSON.stringify([{ id: "s1", at: "2026-12-08T08:00:00.000Z", part: 1, question: "Q1", transcript: "Hello", audioRef: "s1", band: null, grade: null }]),
    "2026-12-08T08:00:00.000Z"
  );
  db.prepare("INSERT INTO sentence_cards(id,pack_id,unit_id,part_id,sentence_index,data,due,created_at) VALUES(?,?,?,?,?,?,?,?)").run(
    "sc1", "p1", "u1", "pt1", 2,
    JSON.stringify({ id: "sc1", text: "Hello.", note: "本地笔记", review: { reps: 3, last: "2026-12-08T08:00:00.000Z", due: "2026-12-15T00:00:00.000Z" } }),
    "2026-12-15T00:00:00.000Z", "2026-12-01T00:00:00.000Z"
  );

  // 远端：撤销 la1(T3 > T1)、新增复盘 la2(T2)、口语 s1 有评分(无 audioRef)、同一句子卡另一 id 但 reps=1、精读批注与 AI 对话
  const incoming = {
    protocolVersion: 1,
    tables: {
      kv: [
        { k: "coach:exam-reviews", v: JSON.stringify({ la2: "2026-12-08T09:00:00.000Z" }), updated_at: "2026-12-08T09:00:00.000Z" },
        { k: "coach:exam-review-revocations", v: JSON.stringify({ la1: "2026-12-08T08:00:00.000Z" }), updated_at: "2026-12-08T09:30:00.000Z" },
        { k: "ui:speaking-history", v: JSON.stringify([{ id: "s1", at: "2026-12-08T08:00:00.000Z", part: 1, question: "Q1", transcript: "Hello", band: 7.5, grade: { overallBand: 7.5 } }]), updated_at: "2026-12-08T09:00:00.000Z" }
      ],
      sentence_cards: [{
        id: "sc-other-id", pack_id: "p1", unit_id: "u1", part_id: "pt1", sentence_index: 2,
        data: JSON.stringify({ id: "sc-other-id", text: "Hello.", translation: "你好。", review: { reps: 1, last: "2026-12-07T08:00:00.000Z", due: "2026-12-10T00:00:00.000Z" } }),
        due: "2026-12-10T00:00:00.000Z", created_at: "2026-12-02T00:00:00.000Z"
      }],
      article_annotations: [{
        id: "ann1", pack_id: "p1", unit_id: "u1", part_id: "pt1",
        data: JSON.stringify({ id: "ann1", type: "highlight", color: "yellow", updatedAt: "2026-12-08T09:00:00.000Z" })
      }],
      ai_conversations: [{ id: "conv1", scope: "review:la1", config_id: "builtin", system: "sys", created_at: "2026-12-08T09:00:00.000Z", updated_at: "2026-12-08T09:00:00.000Z" }],
      ai_messages: [{ conversation_id: "conv1", seq: 1, role: "user", content: "为什么选 A？" }]
    },
    drafts: []
  };

  const res = mergeSyncSnapshot(db, incoming, { isServer: false, localDrafts: [] });
  assert.equal(res.changed, true);

  const marks = JSON.parse(db.prepare("SELECT v FROM kv WHERE k='coach:exam-reviews'").get().v);
  assert.equal(marks.la1, undefined, "newer revocation removes la1");
  assert.equal(marks.la2, "2026-12-08T09:00:00.000Z", "la2 preserved");

  const spk = JSON.parse(db.prepare("SELECT v FROM kv WHERE k='ui:speaking-history'").get().v);
  assert.equal(spk.length, 1);
  assert.equal(spk[0].audioRef, "s1", "desktop preserves local audioRef");
  assert.equal(spk[0].band, 7.5, "merged remote band");

  const sc = JSON.parse(db.prepare("SELECT data FROM sentence_cards WHERE id='sc1'").get().data);
  assert.equal(sc.review.reps, 3, "sentence card never regresses reps");
  assert.equal(sc.note, "本地笔记");
  assert.equal(sc.translation, "你好。");

  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM article_annotations").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_messages").get().n, 1);
  db.close();
});

test("CloudSync: TOKEN_EXPIRED 自动刷新重试 + 写入防抖自动同步", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jfxz-sync-unit-"));
  const db = memDb();
  let token = "at_expired";
  let retryCalled = 0;
  let syncPosts = 0;

  const account = {
    async aiCredentials() { return { source: "https://example.test", token, session: 7 }; },
    async retryAccess(_sid, prev) {
      assert.equal(prev, "at_expired");
      retryCalled++;
      token = "at_fresh";
      return token;
    },
    async observeAi() {}
  };

  const fetchImpl = async (url, init) => {
    const auth = init.headers?.Authorization;
    if (auth === "Bearer at_expired") {
      return new Response(JSON.stringify({ error: "TOKEN_EXPIRED", message: "expired" }), { status: 401, headers: { "Content-Type": "application/json" } });
    }
    assert.equal(auth, "Bearer at_fresh");
    if (String(url).includes("/head")) {
      return new Response(JSON.stringify({ code: "200", data: { accountId: "55", revision: 1, changed: true, empty: true } }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    syncPosts++;
    return new Response(JSON.stringify({ code: "200", data: { accountId: "55", revision: 2, changedOnServer: true, snapshot: null } }), { status: 200, headers: { "Content-Type": "application/json" } });
  };

  const sync = new CloudSync({
    db, userDataDir: dir, account,
    getBankConfig: () => ({ sourceUrl: "https://example.test", accessCode: "" }),
    syncBaseUrl: "https://example.test/web/api",
    fetchImpl, debounceMs: 40, pollMs: 0
  });

  try {
    db.prepare("INSERT INTO vocab_cards(id,data,due,updated_at) VALUES(?,?,?,?)").run("w:1", JSON.stringify({ id: "w:1", reps: 1 }), "2026-12-10T00:00:00.000Z", "2026-12-08T10:00:00.000Z");
    const r = await sync.syncNow({ reason: "login" });
    assert.equal(r.synced, true);
    assert.equal(retryCalled, 1, "should refresh expired token once");
    assert.equal(syncPosts, 1);

    // 写入后防抖自动同步
    db.prepare("INSERT INTO vocab_cards(id,data,due,updated_at) VALUES(?,?,?,?)").run("w:2", JSON.stringify({ id: "w:2", reps: 2 }), "2026-12-11T00:00:00.000Z", "2026-12-08T10:01:00.000Z");
    sync.notifyLocalChange();
    await new Promise((res) => setTimeout(res, 150));
    assert.equal(syncPosts, 2, "debounced local change must auto-sync");
  } finally {
    sync.dispose();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("体积基准：重度考生（20次模考+200词卡+500背词日志+10篇作文+30条口语+计划与聊天）仍极轻量", () => {
  const db = memDb();
  for (let i = 0; i < 20; i++) {
    db.prepare("INSERT INTO attempts(id,kind,unit_id,channel,created_at,elapsed_seconds,correct,total,graded,payload,result) VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(
      `la_bench_${i}`, "exam", `u${i}`, i % 2 ? "reading" : "listening", `2026-12-08T0${i % 10}:00:00.000Z`, 1800, 32, 40, 1,
      JSON.stringify({ unitId: `u${i}`, parts: [{ id: "p1", groups: [{ id: "g1", questions: Array.from({ length: 13 }, (_, q) => ({ qNumber: String(q + 1), userAnswer: "A" })) }] }] }),
      JSON.stringify({ correct: 32, total: 40, questionCount: 40, gradingVersion: 1 })
    );
  }
  for (let i = 0; i < 10; i++) {
    db.prepare("INSERT INTO attempts(id,kind,unit_id,channel,created_at,elapsed_seconds,correct,total,graded,payload,result) VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(
      `wr_bench_${i}`, "writing", `w${i}`, "writing", `2026-12-08T0${i}:00:00.000Z`, 2400, null, null, 0,
      JSON.stringify({ unitId: `w${i}`, content: "In contemporary society, technology has reshaped education. ".repeat(25) }),
      JSON.stringify({ wordCount: 250 })
    );
  }
  for (let i = 0; i < 200; i++) {
    db.prepare("INSERT INTO vocab_cards(id,data,due,updated_at) VALUES(?,?,?,?)").run(
      `w:word${i}`, JSON.stringify({ id: `w:word${i}`, reps: (i % 6) + 1, lapses: i % 2, stability: 4.5, difficulty: 5.1, due: "2026-12-20T00:00:00.000Z", last: "2026-12-08T08:00:00.000Z" }),
      "2026-12-20T00:00:00.000Z", "2026-12-08T08:00:00.000Z"
    );
  }
  for (let i = 0; i < 500; i++) {
    db.prepare("INSERT INTO vocab_log(entry_id,book,at,kind,mode,rating,correct,ms) VALUES(?,?,?,?,?,?,?,?)").run(
      `w:word${i % 200}`, "ielts-core", `2026-12-08T08:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
      "review", "card", (i % 3) + 1, 1, 1100
    );
  }
  const spk = Array.from({ length: 30 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    at: `2026-12-08T09:${String(i).padStart(2, "0")}:00.000Z`,
    part: (i % 3) + 1, question: `Speaking question ${i}?`,
    transcript: "Well, I think this is quite interesting because people nowadays tend to spend more time outdoors. ".repeat(3),
    band: 6.5
  }));
  db.prepare("INSERT INTO kv(k,v,updated_at) VALUES(?,?,?)").run("ui:speaking-history", JSON.stringify(spk), "2026-12-08T10:00:00.000Z");
  const chat = Array.from({ length: 30 }, (_, i) => ({
    id: `chat-${i}`, role: i % 2 ? "assistant" : "user",
    text: i % 2 ? "建议本周重点练阅读判断题和听力地图题，每天保持 30 个核心词复习。" : "我最近阅读速度太慢怎么办？",
    at: `2026-12-08T10:${String(i).padStart(2, "0")}:00.000Z`
  }));
  db.prepare("INSERT INTO kv(k,v,updated_at) VALUES(?,?,?)").run("coach:chat", JSON.stringify(chat), "2026-12-08T10:30:00.000Z");

  const snap = readSyncSnapshot(db, { drafts: [], stripWebReview: true, stripAudioRef: true });
  const rawBytes = Buffer.byteLength(JSON.stringify(snap), "utf8");
  const gzBytes = gzipSync(Buffer.from(JSON.stringify(snap), "utf8"), { level: 6 }).length;
  console.log(`HEAVY_USER_BENCHMARK raw=${rawBytes}B (${(rawBytes / 1024).toFixed(1)}KB) gzip=${gzBytes}B (${(gzBytes / 1024).toFixed(1)}KB)`);
  assert.ok(gzBytes < 40 * 1024, `heavy user gzipped payload should be < 40KB, got ${gzBytes}B`);
  db.close();
});
