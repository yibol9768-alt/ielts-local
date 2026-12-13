import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gzipSync } from "node:zlib";
import { startWebApi } from "../../../../../webapi/server.mjs";
import { packFixture, submit, unitId } from "../../../../../webapi/test/fixture.mjs";
import { ZipWriter } from "../pack/zip.js";
import { splitPacks } from "../../../../../webapi/split-pack.mjs";
import { sha256 } from "../../../../../webapi/media.mjs";
import { initLearningDb } from "../learningCore.js";
import { initSpeakingDb } from "../speakingStore.js";
import { initVocabDb } from "../vocabStore.js";
import { initStudyDb } from "../studyStore.js";
import { initAiLearningDb } from "../ai/store.js";
import { localAccessHeaders, setLocalPort } from "../localAccess.js";
import { startLocalBackend } from "../localBackend.js";
import { readSyncSnapshot } from "../account/syncMerge.js";

const WEB_PORT = 39421;
const WEB_ORIGIN = `https://127.0.0.1:${WEB_PORT}`;

function openNodeSqlite(file) {
  mkdirSync(join(file, ".."), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
  initLearningDb(db);
  initSpeakingDb(db);
  initVocabDb(db);
  initStudyDb(db);
  initAiLearningDb(db);
  db.transaction = (fn) => {
    const run = (...args) => {
      if (db.isTransaction) return fn(...args);
      db.exec("BEGIN IMMEDIATE");
      try { const r = fn(...args); db.exec("COMMIT"); return r; }
      catch (e) { db.exec("ROLLBACK"); throw e; }
    };
    run.immediate = run;
    return run;
  };
  return db;
}

async function webReq(base, path, { method = "GET", token, body, idem } = {}) {
  const headers = {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    ...(idem ? { "Idempotency-Key": idem } : {})
  };
  const res = await fetch(`${base}${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

async function localReq(port, path, { method = "GET", body } = {}) {
  const headers = {
    ...localAccessHeaders(),
    ...(body !== undefined ? { "Content-Type": "application/json" } : {})
  };
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method, headers, body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

async function registerUser(webBase, phone, password = "E2ePassword1") {
  const res = await fetch(`${webBase}/v1/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Auth-Mode": "bearer" },
    body: JSON.stringify({ phone, password, deviceId: `e2e-${phone}`, deviceName: "E2E" })
  });
  const j = await res.json();
  assert.equal(res.status, 201, "register should return 201");
  return { token: j.accessToken, user: j.user };
}

function makeAccountBridge(webBase) {
  const state = { token: null, session: null, offline: false };
  return {
    state,
    signIn(token, session = 1) { state.token = token; state.session = session; },
    signOut() { state.token = null; state.session = null; },
    bridge: {
      async aiCredentials() {
        if (!state.token || state.session == null) throw Object.assign(new Error("请先登录"), { code: "LOGIN_REQUIRED" });
        return { source: webBase, token: state.token, session: state.session };
      },
      async retryAccess() { throw Object.assign(new Error("TOKEN_EXPIRED"), { code: "TOKEN_EXPIRED" }); },
      async observeAi() {}
    }
  };
}

test("E2E 双端双向自动同步：电脑↔手机互通、离线双端合并、空桌面不覆盖、切换账号严格隔离、体积实测", async () => {
  const root = mkdtempSync(join(tmpdir(), "jfxz-sync-e2e-"));
  const { pack, mediaRoot, refs } = await packFixture(root);
  // 再生成一个包含写作题的小题包，覆盖写作交卷与批改的真实双端同步
  const writingPack = join(root, "fixture-writing-1.ieltspack");
  const wWriter = new ZipWriter(writingPack);
  await wWriter.open();
  const wFiles = {};
  const addW = async (name, data) => {
    const bytes = Buffer.from(JSON.stringify(data));
    wFiles[name] = { size: bytes.length, sha256: sha256(bytes) };
    await wWriter.add(name, bytes, { compress: true });
  };
  await addW("content/catalog/writing-albums.json", { albums: [{ id: "wa1", title: "Writing", channel: "writing" }] });
  await addW("content/catalog/writing-album-units/wa1.json", { albumId: "wa1", units: [{ id: "w-task2-1", title: "Education", albumId: "wa1", channel: "writing" }] });
  await addW("content/writing/units/w-task2-1.json", { id: "w-task2-1", title: "Education", channel: "writing", parts: [{ id: "wp1", prompt: "Discuss education." }] });
  await wWriter.add("manifest.json", JSON.stringify({
    format: "ieltspack", schemaVersion: 1, packId: "fixture-writing", version: "1",
    name: "Writing fixture", counts: { units: 1 }, files: wFiles
  }));
  await wWriter.close();
  const wRefs = await splitPacks([{ file: writingPack }], mediaRoot);
  const allRefs = [...refs, ...wRefs];

  const webState = join(root, "web-state");
  const web = await startWebApi({ stateDir: webState, mediaRoot, packs: allRefs, port: WEB_PORT, origin: WEB_ORIGIN });
  const webBase = `http://127.0.0.1:${WEB_PORT}`;

  const acc = makeAccountBridge(webBase);
  let forceOffline = false;
  let headRequests = 0;
  const trackedFetch = async (url, init) => {
    if (forceOffline) throw Object.assign(new Error("offline"), { code: "ECONNREFUSED" });
    if (String(url).includes("/v1/learning/sync/head")) headRequests++;
    return fetch(url, init);
  };

  const desk1Dir = join(root, "desk1");
  const desk1 = await startLocalBackend({
    app: { getPath: () => desk1Dir, isPackaged: false },
    getBankConfig: () => ({ sourceUrl: webBase, accessCode: "" }),
    account: acc.bridge,
    openDb: openNodeSqlite,
    isolated: true,
    preferredPort: 29421,
    syncOptions: { syncBaseUrl: webBase, fetchImpl: trackedFetch, debounceMs: 50, pollMs: 0 }
  });
  assert.equal(desk1.ok, true);
  await desk1.backend.importPack(pack);

  let desk2 = null;
  try {
    // 测试账号 199 开头，在临时目录中，测试完自动销毁
    const userA = await registerUser(webBase, "19900002001");
    const userB = await registerUser(webBase, "19900002002");

    // ---------------------------------------------------------
    // 场景 0：未登录时绝不发同步请求
    // ---------------------------------------------------------
    await localReq(desk1.port, "/local/vocab/cards", {
      method: "PUT",
      body: { cards: [{ id: "w:guest-word", reps: 1, due: "2026-12-10T00:00:00.000Z" }] }
    });
    const guestSync = await localReq(desk1.port, "/local/sync/now", { method: "POST", body: {} });
    assert.equal(guestSync.json.data.state, "guest");
    assert.equal(headRequests, 0, "guest mode must send zero sync requests");

    // ---------------------------------------------------------
    // 场景 1：电脑做阅读 + 背词 + 草稿 → 同步 → 手机立刻查到
    // ---------------------------------------------------------
    acc.signIn(userA.token, 1);
    const deskAttempt = await localReq(desk1.port, "/practice/v1/attempts", {
      method: "POST", body: submit(["A", "B", "bag", "wrong", ""])
    });
    const deskAttemptId = deskAttempt.json.data.attemptId;
    await localReq(desk1.port, "/local/vocab/cards", {
      method: "PUT",
      body: { cards: [{ id: "w:computer", reps: 2, due: "2026-12-12T00:00:00.000Z", last: "2026-12-08T09:00:00.000Z" }] }
    });
    await localReq(desk1.port, "/local/vocab/log", {
      method: "POST",
      body: { events: [{ id: "w:computer", book: "core", at: "2026-12-08T09:00:00.000Z", kind: "review", rating: 3, correct: true, ms: 900 }] }
    });
    await localReq(desk1.port, `/local/coach/exam-reviews/${deskAttemptId}`, { method: "PUT", body: {} });
    await localReq(desk1.port, "/local/sync/drafts", {
      method: "PUT",
      body: { kind: "exam-draft", id: unitId, updatedAt: "2026-12-08T09:05:00.000Z", data: { v: 1, unitId, answers: { "1": "A" }, savedAt: Date.parse("2026-12-08T09:05:00.000Z") } }
    });

    const s1 = await localReq(desk1.port, "/local/sync/now", { method: "POST", body: {} });
    assert.equal(s1.json.data.synced, true);
    assert.equal(s1.json.data.pushed, true);

    // 手机网页端查阅读解析、错题、单词、复盘标记、草稿
    const webRev = await webReq(webBase, `/practice/v1/results/${deskAttemptId}/review`, { token: userA.token });
    assert.equal(webRev.status, 200);
    assert.equal(webRev.json.data.attempt.correctCount, 3);
    const webCards = await webReq(webBase, "/local/vocab/cards", { token: userA.token });
    assert.ok(webCards.json.data.cards.some((c) => c.id === "w:computer" && c.reps === 2));
    assert.ok(webCards.json.data.cards.some((c) => c.id === "w:guest-word"), "first login merges prior guest work");
    const webLog = await webReq(webBase, "/local/vocab/log", { token: userA.token });
    assert.equal(webLog.json.data.events.length, 1);
    const webDraft = await webReq(webBase, `/v1/learning/records/exam-draft/${unitId}`, { token: userA.token });
    assert.equal(webDraft.json.data.data.answers["1"], "A");

    // ---------------------------------------------------------
    // 场景 2：手机做题 + 写作文 + 背词 + 口语文字评分 + 计划 → 同步 → 电脑立刻看到
    // ---------------------------------------------------------
    const webExam = await webReq(webBase, "/practice/v1/attempts", {
      method: "POST", token: userA.token, idem: "idem-web-exam-001",
      body: submit(["A", "B", "pack", "a bag", ""])
    });
    assert.equal(webExam.status, 200);
    const webExamId = webExam.json.data.attemptId;

    const webWriteSub = await webReq(webBase, "/practice/v1/units/writing/attempts/submit", {
      method: "POST", token: userA.token, idem: "idem-web-write-001",
      body: { unitId: "w-task2-1", answerText: "Education plays a vital role in modern society." }
    });
    assert.equal(webWriteSub.status, 200);
    const webWriteId = webWriteSub.json.data.attemptId;
    await webReq(webBase, `/local/kv/writing-grade:${webWriteId}`, {
      method: "PUT", token: userA.token, idem: "idem-web-wgrade-001",
      body: { value: { overallBand: 7.0, summary: "Clear argument." } }
    });
    await webReq(webBase, "/local/vocab/cards", {
      method: "PUT", token: userA.token, idem: "idem-web-vocab-001",
      body: { cards: [{ id: "w:phone", reps: 5, due: "2026-12-20T00:00:00.000Z", last: "2026-12-08T10:00:00.000Z" }] }
    });
    await webReq(webBase, "/local/vocab/log", {
      method: "POST", token: userA.token, idem: "idem-web-vlog-001",
      body: { events: [{ id: "w:phone", book: "core", at: "2026-12-08T10:00:00.000Z", kind: "review", rating: 3, correct: true, ms: 700 }] }
    });
    await webReq(webBase, "/local/kv/speaking-history", {
      method: "PUT", token: userA.token, idem: "idem-web-spk-001",
      body: { value: [{ at: "2026-12-08T10:02:00.000Z", part: 1, question: "Do you like music?", transcript: "Yes, I listen to music every day.", band: 7.0 }] }
    });
    const profRes = await webReq(webBase, "/v1/coach/profile", {
      method: "PUT", token: userA.token, idem: "idem-web-prof-001",
      body: { targetBand: { overall: 7.5, listening: 7.5, reading: 7.5, writing: 7, speaking: 7 }, prepWeeks: 8, dailyMinutes: 90, studyDays: [1, 2, 3, 4, 5] }
    });
    assert.equal(profRes.status, 200, JSON.stringify(profRes.json));
    const planRes = await webReq(webBase, "/v1/coach/generate-plan", {
      method: "POST", token: userA.token, idem: "idem-web-plan-001",
      body: { useAi: false }
    });
    assert.equal(planRes.status, 200, JSON.stringify(planRes.json));
    await webReq(webBase, "/v1/learning/records/writing-draft/w-task2-2", {
      method: "PUT", token: userA.token, idem: "idem-web-wdraft-001",
      body: { baseRevision: 0, data: { text: "Draft from mobile", savedAt: Date.parse("2026-12-08T10:05:00.000Z") } }
    });

    const s2 = await localReq(desk1.port, "/local/sync/now", { method: "POST", body: {} });
    assert.equal(s2.json.data.synced, true);
    assert.equal(s2.json.data.pulled, true);

    // 验证电脑端立即可见
    const deskRev2 = await localReq(desk1.port, `/practice/v1/results/${webExamId}/review`);
    assert.equal(deskRev2.json.data.attempt.correctCount, 4);
    const deskWrite = await localReq(desk1.port, "/practice/v1/units/writing/attempts/latest?unitId=w-task2-1");
    assert.ok(deskWrite.json.data.answerText.includes("vital role"));
    assert.equal(desk1.backend.kvGet(`ui:writing-grade:${webWriteId}`)?.overallBand, 7.0);
    const deskCards = await localReq(desk1.port, "/local/vocab/cards");
    assert.ok(deskCards.json.data.cards.some((c) => c.id === "w:phone" && c.reps === 5));
    const deskSpk = await localReq(desk1.port, "/local/speaking/records");
    assert.ok(deskSpk.json.data.history.some((h) => h.transcript.includes("music every day")));
    assert.equal(desk1.backend.kvGet("coach:profile")?.targetBand?.overall, 7.5);
    assert.ok(Array.isArray(desk1.backend.kvGet("coach:plan")?.days) && desk1.backend.kvGet("coach:plan").days.length > 0);
    const deskDrafts = await localReq(desk1.port, "/local/sync/drafts?kind=writing-draft&id=w-task2-2");
    assert.equal(deskDrafts.json.data.drafts[0].data.text, "Draft from mobile");

    // 空闲再同步一次（触发 trigger）：无变化，pushed=false, pulled=false
    const sIdle = await localReq(desk1.port, "/local/sync/trigger", { method: "POST", body: { reason: "online" } });
    assert.equal(sIdle.json.data.synced, true);
    assert.equal(sIdle.json.data.pushed, false);
    assert.equal(sIdle.json.data.pulled, false);

    // ---------------------------------------------------------
    // 场景 3：双端离线各自做不同题/背不同词/本地录口语音频 → 联网合并零丢失、无重复、不传大音频
    // ---------------------------------------------------------
    forceOffline = true;
    const offDeskAttempt = await localReq(desk1.port, "/practice/v1/attempts", {
      method: "POST", body: submit(["A", "A", "bag", "a bag", ""])
    });
    const offDeskId = offDeskAttempt.json.data.attemptId;
    await localReq(desk1.port, "/local/vocab/cards", {
      method: "PUT",
      body: { cards: [{ id: "w:conflict", reps: 6, due: "2026-12-25T00:00:00.000Z", last: "2026-12-08T11:00:00.000Z" }] }
    });
    const spkId = "11111111-2222-4333-8444-555555555555";
    await localReq(desk1.port, `/local/speaking/answers/${spkId}`, {
      method: "PUT",
      body: {
        questionId: "p1-q1", question: "Where do you live?", part: 1,
        transcript: "I live in Shanghai.",
        audio: { mime: "audio/wav", data: Buffer.from("RIFF_FAKE_AUDIO_BYTES").toString("base64") },
        grade: { overallBand: 6.5 }
      }
    });
    // 离线同步：平静进入 offline，不报错
    const sOff = await localReq(desk1.port, "/local/sync/now", { method: "POST", body: {} });
    assert.equal(sOff.json.data.synced, false);
    assert.equal(sOff.json.data.state, "offline");

    // 与此同时手机端在线做另一道题 + 背同一个词（reps 更低）+ 新词
    const offWebAttempt = await webReq(webBase, "/practice/v1/attempts", {
      method: "POST", token: userA.token, idem: "idem-web-off-001",
      body: submit(["B", "B", "pack", "a bag", ""])
    });
    const offWebId = offWebAttempt.json.data.attemptId;
    await webReq(webBase, "/local/vocab/cards", {
      method: "PUT", token: userA.token, idem: "idem-web-off-vocab-001",
      body: {
        cards: [
          { id: "w:conflict", reps: 1, due: "2026-12-09T00:00:00.000Z", last: "2026-12-08T10:30:00.000Z" },
          { id: "w:web-only", reps: 3, due: "2026-12-18T00:00:00.000Z", last: "2026-12-08T11:05:00.000Z" }
        ]
      }
    });

    // 恢复联网并同步
    forceOffline = false;
    const sMerge = await localReq(desk1.port, "/local/sync/now", { method: "POST", body: {} });
    assert.equal(sMerge.json.data.synced, true);
    assert.equal(sMerge.json.data.pushed, true);
    assert.equal(sMerge.json.data.pulled, true);

    // 验证双端都拥有所有记录，w:conflict 保留 reps=6，且服务端无音频、桌面保留本地音频
    const finalDeskCards = (await localReq(desk1.port, "/local/vocab/cards")).json.data.cards;
    const finalWebCards = (await webReq(webBase, "/local/vocab/cards", { token: userA.token })).json.data.cards;
    assert.equal(finalDeskCards.find((c) => c.id === "w:conflict").reps, 6);
    assert.equal(finalWebCards.find((c) => c.id === "w:conflict").reps, 6);
    assert.ok(finalDeskCards.some((c) => c.id === "w:web-only"));
    assert.ok(finalWebCards.some((c) => c.id === "w:computer"));

    assert.equal((await localReq(desk1.port, `/practice/v1/results/${offWebId}`)).json.code, "200");
    assert.equal((await webReq(webBase, `/practice/v1/results/${offDeskId}`, { token: userA.token })).json.code, "200");

    // 桌面本地录音依然可播放，服务端口语历史有转写但无 audioRef/音频数据
    const deskAudio = await fetch(`http://127.0.0.1:${desk1.port}/local/speaking/audio/${spkId}`, { headers: localAccessHeaders() });
    assert.equal(deskAudio.status, 200);
    const webSpk = (await webReq(webBase, "/local/speaking/records", { token: userA.token })).json.data.history;
    const syncedSpk = webSpk.find((h) => h.id === spkId);
    assert.equal(syncedSpk.transcript, "I live in Shanghai.");
    assert.equal(syncedSpk.audioRef, undefined, "must not leak desktop audioRef to web");

    // 重复同步两次确认零重复
    const beforeLogCount = (await localReq(desk1.port, "/local/vocab/log")).json.data.events.length;
    await localReq(desk1.port, "/local/sync/now", { method: "POST", body: {} });
    await localReq(desk1.port, "/local/sync/now", { method: "POST", body: {} });
    assert.equal((await localReq(desk1.port, "/local/vocab/log")).json.data.events.length, beforeLogCount);

    // ---------------------------------------------------------
    // 场景 4：全新空桌面登录已有云端数据的账号 → 拉下云端、绝不覆盖云端为空
    // ---------------------------------------------------------
    const desk2Dir = join(root, "desk2");
    desk2 = await startLocalBackend({
      app: { getPath: () => desk2Dir, isPackaged: false },
      getBankConfig: () => ({ sourceUrl: webBase, accessCode: "" }),
      account: acc.bridge,
      openDb: openNodeSqlite,
      isolated: true,
      preferredPort: 29422,
      syncOptions: { syncBaseUrl: webBase, debounceMs: 50, pollMs: 0 }
    });
    const sEmpty = await localReq(desk2.port, "/local/sync/now", { method: "POST", body: {} });
    assert.equal(sEmpty.json.data.synced, true);
    assert.equal(sEmpty.json.data.pulled, true);
    assert.equal(sEmpty.json.data.pushed, false, "empty desktop must NOT overwrite cloud");
    const desk2Cards = (await localReq(desk2.port, "/local/vocab/cards")).json.data.cards;
    assert.equal(desk2Cards.find((c) => c.id === "w:conflict").reps, 6);
    assert.equal(desk2.backend.kvGet("coach:profile")?.targetBand?.overall, 7.5);
    await new Promise((r) => desk2.server.close(r));
    desk2.backend.db.close();
    desk2 = null;
    setLocalPort(desk1.port);

    // ---------------------------------------------------------
    // 场景 5：切换账号严格隔离（红线：绝不串号，且不丢旧账号离线记录）
    // ---------------------------------------------------------
    // 先给账号 B 在云端写一条专属单词
    await webReq(webBase, "/local/vocab/cards", {
      method: "PUT", token: userB.token, idem: "idem-userB-001",
      body: { cards: [{ id: "w:account-b-only", reps: 3, due: "2026-12-22T00:00:00.000Z" }] }
    });
    // 账号 A 在 desk1 离线新增一条未同步的词
    forceOffline = true;
    await localReq(desk1.port, "/local/vocab/cards", {
      method: "PUT",
      body: { cards: [{ id: "w:account-a-unsynced", reps: 7, due: "2026-12-28T00:00:00.000Z" }] }
    });
    // 退出账号 A，登录账号 B，联网同步
    acc.signOut();
    await localReq(desk1.port, "/local/sync/trigger", { method: "POST", body: { signedIn: false, reason: "logout" } });
    forceOffline = false;
    acc.signIn(userB.token, 2);
    const sSwitch = await localReq(desk1.port, "/local/sync/now", { method: "POST", body: {} });
    assert.equal(sSwitch.json.data.synced, true);
    assert.equal(sSwitch.json.data.switchedAccount, true);
    assert.equal(sSwitch.json.data.accountSwitchSeq, 1);

    // 红线检查 1：账号 B 云端绝没有账号 A 的任何记录
    const bCloudCards = (await webReq(webBase, "/local/vocab/cards", { token: userB.token })).json.data.cards;
    assert.deepEqual(bCloudCards.map((c) => c.id), ["w:account-b-only"]);
    // 红线检查 2：桌面当前库只展示账号 B 的记录
    const deskAfterSwitch = (await localReq(desk1.port, "/local/vocab/cards")).json.data.cards;
    assert.deepEqual(deskAfterSwitch.map((c) => c.id), ["w:account-b-only"]);

    // 切回账号 A：旧账号未同步的本地记录从本地安全暂存恢复并上传到账号 A 云端，且不含账号 B 的记录
    acc.signIn(userA.token, 3);
    const sBack = await localReq(desk1.port, "/local/sync/now", { method: "POST", body: {} });
    assert.equal(sBack.json.data.synced, true);
    assert.equal(sBack.json.data.switchedAccount, true);
    const aCloudAfterBack = (await webReq(webBase, "/local/vocab/cards", { token: userA.token })).json.data.cards;
    assert.ok(aCloudAfterBack.some((c) => c.id === "w:account-a-unsynced" && c.reps === 7), "Account A unsynced work must survive switch");
    assert.ok(!aCloudAfterBack.some((c) => c.id === "w:account-b-only"), "Account B data must NEVER leak into Account A");

    // ---------------------------------------------------------
    // 场景 6：典型活跃用户同步体积实测
    // ---------------------------------------------------------
    const snap = readSyncSnapshot(desk1.backend.db, { drafts: desk1.backend.sync.getDrafts(), stripWebReview: true, stripAudioRef: true });
    const rawBytes = Buffer.byteLength(JSON.stringify(snap), "utf8");
    const gzBytes = gzipSync(Buffer.from(JSON.stringify(snap), "utf8")).length;
    assert.ok(rawBytes < 100 * 1024, `expected lightweight snapshot, got ${rawBytes} bytes`);
    assert.ok(gzBytes < 20 * 1024, `expected tiny gzipped snapshot, got ${gzBytes} bytes`);
    console.log(`SYNC_SIZE_MEASURED raw=${rawBytes}B gzip=${gzBytes}B`);
  } finally {
    await new Promise((r) => desk1.server.close(r));
    if (desk2) await new Promise((r) => desk2.server.close(r));
    desk1.backend.db.close();
    desk2?.backend.db.close();
    await web.close();
    rmSync(root, { recursive: true, force: true });
  }
});
