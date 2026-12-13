// localapp: 通过 Electron 主进程运行的 AI HTTP 集成测试。用法见 ../API.md。
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { CoachService } from "../../coach/service.js";
import { startLocalBackend, LOCAL_ORIGIN, rememberPickedPack } from "../../localBackend.js";
import { localAccessHeaders } from "../../localAccess.js";
import { migrateUserData } from "../../profile.js";
import { writingSamples } from "./writing-samples.mjs";

const accountsMode = process.argv.includes("--accounts");
const { app, safeStorage } = accountsMode ? {} : createRequire(import.meta.url)("electron");
const temp = accountsMode ? null : fs.mkdtempSync(path.join(os.tmpdir(), "ielts-ai-"));
const packs = process.argv.filter((arg) => arg.endsWith(".ieltspack"));
if (accountsMode) {
  await import("./accounts-integration.mjs");
} else {
  app.setPath("userData", temp);
  app.whenReady().then(main).then(() => app.exit(0), (error) => {
    console.error(error.stack);
    app.exit(1);
  });
}

async function main() {
  const fixtureCode = "local-fixture-only-code";
  const observed = { scoringRequests: 0, retryRequests: 0, chat: [], summaries: [] };
  const abortTimeout = () => AbortSignal.timeout(10_000);
  let cancelUpstream;
  const cancelled = new Promise((resolve) => { cancelUpstream = resolve; });
  const counters = { prompt_tokens: 20, completion_tokens: 5 };
  const gradeAnswer = "Many students has time for sports. They learn cooperation through sports.";
  const gradeSample = {
    scores: { taskResponse: 6, coherenceAndCohesion: 6, lexicalResource: 6.5, grammaticalRangeAndAccuracy: 5.5 },
    annotations: [{ start: 0, end: 1, quote: "has", type: "grammar", comment: "主语是复数。", suggestion: "have" }],
    rewrite: "Many students have time for sports, which helps them learn to cooperate.",
    improvementChecklist: ["检查主谓一致。"], limitations: []
  };
  const send = (res, body) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  const frame = (res, data) => res.write(`data: ${JSON.stringify(data)}\r\n\r\n`);
  const reply = (res, content, usage = counters) => send(res, { choices: [{ message: { content }, finish_reason: "stop" }], usage });
  const upstream = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      const given = req.headers["x-access-code"];
      if (given === "slow") {
        return res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "22" })
          .end(JSON.stringify({ error: "ai_busy" }));
      }
      if (given !== fixtureCode) return res.writeHead(403).end(JSON.stringify({ error: "bad_access_code" }));
      if (req.url === "/v1/ai/status") return send(res, { capabilities: { chat: true, transcribe: true, vision: true } });
      if (req.url === "/v1/ai/transcribe?language=en") {
        assert.equal(req.headers["content-type"], "audio/wav");
        assert.equal(bytes.toString(), "RIFF");
        return send(res, { text: "A sample transcription." });
      }
      if (req.url === "/v1/ai/vision") {
        assert.equal(req.headers["content-type"], "image/png");
        if (bytes.toString() === "unavailable") return res.writeHead(503).end('{"error":"capability_unavailable"}');
        assert.equal(bytes.toString(), "fixture");
        return send(res, { text: "I wrote this by hand." });
      }
      if (req.url === "/v1/ai/grade/writing") {
        return res.writeHead(404, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "not_found" }));
      }
      assert.equal(req.url, "/v1/ai/chat");
      assert.equal(req.headers.authorization, undefined);
      const body = JSON.parse(bytes);
      const last = body.messages.at(-1).content;
      if (body.messages[0].content.includes("复盘老师")) {
        observed.summaries.push(body);
        if (body.temperature === 0.8) return send(res, { unrecognized: true });
        if (!body.stream) {
          return res.writeHead(200, { "content-type": "text/plain" }).end("本次复盘应优先检查留空题，按照原文位置逐题核对。");
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        const continuation = body.messages.at(-2).role === "assistant";
        const content = continuation ? "练习计划：重做留空题，核对定位和拼写。"
          : body.temperature === 0.7 ? "# 本次复盘" : "# 成绩概况\n留空和失分题需要分别复盘，请先核对答题记录。";
        frame(res, { choices: [{ delta: { content }, finish_reason: continuation ? "stop" : "length" }] });
        return res.end("data: [DONE]");
      }
      if (body.stream) {
        if (last === "retry transient" && ++observed.retryRequests === 1) return res.writeHead(503).end();
        observed.chat.push(body);
        res.writeHead(200, { "content-type": "text/event-stream" });
        const delta = (content) => frame(res, { choices: [{ delta: { content } }] });
        if (last === "cancel me") {
          res.once("close", cancelUpstream);
          return delta("已开始");
        }
        delta("解析");
        if (last === "echo test") {
          delta(fixtureCode.slice(0, 9));
          delta(fixtureCode.slice(9));
        }
        delta("完成");
        frame(res, { choices: [{ delta: {}, finish_reason: "stop" }] });
        frame(res, { choices: [], usage: counters });
        return res.end("data: [DONE]\r\n\r\n");
      }
      if (body.messages[0].content.includes("turn") || last === "Reply OK.") return reply(res, "OK");
      if (last.includes('"task":"speaking"')) {
        return reply(res, "```json\n" + JSON.stringify({
          ...gradeSample, annotations: [...gradeSample.annotations, { ...gradeSample.annotations[0], quote: "not in transcript" }],
          scores: { fluencyAndCoherence: "6.0", lexicalResource: 6.5, grammaticalRangeAndAccuracy: 6, pronunciation: 8 }
        }) + "\n```");
      }
      if (last.includes('"task":"task1"')) {
        return reply(res, JSON.stringify({ ...gradeSample, annotations: [],
          scores: { taskAchievement: 6, coherenceAndCohesion: 6, lexicalResource: 6, grammaticalRangeAndAccuracy: 6 } }));
      }
      assert.equal(body.response_format?.type, "json_object");
      if (++observed.scoringRequests === 1) return reply(res, '{"scores":[]}');
      return reply(res, "评分如下。\n```json\n" + JSON.stringify({
        ...gradeSample,
        scores: { taskResponse: "6.2", coherenceAndCohesion: 9.5, lexicalResource: "无", unknown: 8 },
        annotations: [
          ...gradeSample.annotations,
          { ...gradeSample.annotations[0], quote: "sports" },
          { ...gradeSample.annotations[0], quote: "missing quotation" }
        ],
      }) + "\n```\n已完成。");
    } catch { res.writeHead(500).end(); }
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const fakeOrigin = `http://127.0.0.1:${upstream.address().port}`;
  const legacy = "old-config-fixture-value";
  const legacyDbFile = path.join(temp, "localapp-user.db");
  const legacyDb = new DatabaseSync(legacyDbFile);
  legacyDb.exec("PRAGMA journal_mode=WAL; CREATE TABLE ai_configs (id TEXT PRIMARY KEY, value TEXT NOT NULL)");
  legacyDb.prepare("INSERT INTO ai_configs VALUES (?,?)").run("old", legacy);
  legacyDb.close();
  const backend = await startLocalBackend({ app, safeStorage });
  const saveBank = (sourceUrl, accessCode) => fs.writeFileSync(path.join(temp, "trainer-bank.json"),
    JSON.stringify({ sourceUrl, accessCode }), { mode: 0o600 });
  if (!backend.ok) throw new Error("本地后端启动失败");

  // 主进程内的测试请求带本次启动的本地令牌；noToken 用来模拟外部网页。
  const request = (url, { body, headers, noToken, ...init } = {}) => fetch(LOCAL_ORIGIN + url, {
    ...init, headers: { ...(noToken ? {} : localAccessHeaders()), ...(body && typeof body === "string" ? { "Content-Type": "application/json" } : {}), ...headers }, body
  });
  // fetch 不允许改 Host，用 http.request 模拟 DNS rebinding 和预检。
  const rawRequest = (method, url, headers) => new Promise((resolve, reject) => {
    const u = new URL(LOCAL_ORIGIN + url);
    const r = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers }, (res) => {
      const chunks = []; res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    r.on("error", reject); r.end();
  });
  const post = (url, body, init = {}) => request(url, { method: "POST", body: JSON.stringify(body), ...init });
  async function data(response, expected = 200) {
    const json = await response.json();
    assert.equal(response.status, expected, json.code || "HTTP 状态码");
    assert.equal(json.code, "200", json.msg);
    return json.data;
  }
  async function events(response) {
    assert.equal(response.status, 200);
    const sse = await response.text();
    assert.match(response.headers.get("content-type"), /^text\/event-stream/);
    return sse.trim().split("\n\n").map((e) => {
      const [type, payload] = e.split("\n");
      return { event: type.slice(7), data: JSON.parse(payload.slice(6)) };
    });
  }
  const done = (frames) => {
    assert.equal(frames.at(-1)?.event, "done", frames.at(-1)?.data.code || "没有正常结束");
    return frames.at(-1).data;
  };

  async function exam(unitId, wantedNumber, timer, extra = {}) {
    const base = "/api/practice/v1";
    const paper = await data(await request(`${base}/units/${unitId}/exam`));
    const part = paper.parts[0];
    const group = part.groups.find((g) => g.questions.some((q) => Number(q.qNumber) === wantedNumber));
    const q = group.questions.find((q) => Number(q.qNumber) === wantedNumber);
    const submitted = await data(await post(`${base}/attempts`, {
      unitId, channel: paper.channel, timer,
      parts: [{ id: part.id, groups: [{ id: group.id, questions: [{ ...q, userAnswer: "fixture response" }] }] }],
      ...extra
    }));
    const review = await data(await request(`${base}/results/${submitted.resultId}/review`));
    return { part, group, q, review, resultId: submitted.resultId };
  }

  try {
    assert.equal(backend.backend.db.prepare("SELECT name FROM sqlite_master WHERE name='ai_configs'").get(), undefined);
    for (const file of [legacyDbFile, legacyDbFile + "-wal"]) {
      assert.ok(!fs.existsSync(file) || !fs.readFileSync(file).includes(legacy));
    }
    const missing = await request("/ai/status");
    assert.equal(missing.status, 401);
    assert.equal((await missing.json()).code, "AI_LOGIN_REQUIRED");
    assert.equal((await post("/ai/chat", { messages: [{ role: "user", content: "offline" }] })).status, 401);
    assert.equal((await request("/ai/status", { headers: { Origin: "null" }, noToken: true })).status, 403);
    assert.equal((await request("/ai/status", { headers: { Origin: "http://127.0.0.1:12345" } })).status, 403);
    // localapp H2：本地后端所有接口都要 Host + Origin + 令牌
    const evil = { Origin: "https://evil.example" };
    for (const url of ["/api/local/packs", "/api/practice/v1/albums", "/media/x.mp3", "/__localapp/health"]) {
      assert.equal((await request(url, { noToken: true })).status, 403, url + " 无令牌");
      assert.equal((await request(url, { headers: evil })).status, 403, url + " 恶意 Origin");
    }
    const rebind = await rawRequest("GET", "/api/local/packs", { ...localAccessHeaders(), Host: "rebind.evil.example:" + new URL(LOCAL_ORIGIN).port });
    assert.equal(rebind.status, 403);
    const evilPreflight = await rawRequest("OPTIONS", "/api/practice/v1/albums", { ...evil, "Access-Control-Request-Method": "POST", "Access-Control-Request-Private-Network": "true" });
    assert.equal(evilPreflight.status, 403);
    assert.equal(evilPreflight.headers["access-control-allow-origin"], undefined);
    const appPreflight = await rawRequest("OPTIONS", "/api/practice/v1/albums", { Origin: "null", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" });
    assert.equal(appPreflight.status, 204);
    assert.equal(appPreflight.headers["access-control-allow-origin"], "null");
    assert.equal(appPreflight.headers["access-control-allow-private-network"], undefined);
    const okList = await request("/api/local/packs", { headers: { Origin: "null" } });
    assert.equal(okList.status, 200);
    assert.equal(okList.headers.get("access-control-allow-origin"), "null");
    assert.equal(JSON.stringify(await okList.json()).includes(temp), false, "响应不应带出本地路径");
    const picked = await post("/api/local/packs/import", { path: packs[0] || "/etc/hostname" });
    assert.equal((await picked.json()).code, "400", "未经文件对话框选择的路径不能导入");
    const health = await (await request("/__localapp/health")).json();
    assert.equal(JSON.stringify(health).includes(temp), false);
    saveBank(fakeOrigin, "wrong");
    const badCode = await request("/ai/status");
    assert.equal(badCode.status, 403);
    assert.equal((await badCode.json()).code, "ACCESS_CODE_INVALID");
    saveBank(fakeOrigin, "slow");
    const rate = await request("/ai/status");
    assert.equal(rate.status, 429);
    assert.equal(rate.headers.get("retry-after"), "22");
    const rateError = await rate.json();
    assert.equal(rateError.code, "AI_RATE_LIMITED");
    assert.equal(rateError.data.retryAfter, 22);
    saveBank("http://127.0.0.1:1", fixtureCode);
    const unavailable = await request("/ai/status");
    assert.equal(unavailable.status, 503);
    assert.equal((await unavailable.json()).code, "NETWORK");
    saveBank(fakeOrigin, fixtureCode);
    assert.deepEqual(await data(await request("/ai/status")), {
      provider: "builtin", status: "ready", capabilities: { chat: true, transcribe: true, vision: true }
    });
    assert.deepEqual((await data(await request("/ai/configs"))).configs, [{ id: "builtin", name: "内置 AI", model: "内置 AI" }]);
    assert.equal((await post("/ai/configs", {})).status, 404);
    assert.equal((await data(await post("/ai/configs/builtin/test", {}))).ok, true);

    const initial = await events(await post("/ai/chat", {
      system: "Tutor", scope: "question:fixture", messages: [{ role: "user", content: "first turn" }]
    }));
    const cid = done(initial).conversationId;
    assert.equal(initial.filter((e) => e.event === "delta").map((e) => e.data.text).join(""), "解析完成");
    assert.equal(done(initial).usage.totalTokens, 25);
    assert.equal(done(initial).usage.costEstimate, null);
    done(await events(await post("/ai/chat", { conversationId: cid, messages: [{ role: "user", content: "second turn" }] })));
    const sent = observed.chat.at(-1).messages;
    assert.deepEqual(sent.map((m) => m.content), ["Tutor", "first turn", "解析完成", "second turn"]);
    assert.equal((await data(await request("/ai/conversations?scope=question:fixture"))).conversations[0].id, cid);
    assert.equal((await data(await request("/ai/conversations/" + cid))).messages.length, 4);

    const echoed = await events(await post("/ai/chat", { messages: [{ role: "user", content: "echo test" }] }));
    assert.ok(!JSON.stringify(echoed).includes(fixtureCode));
    assert.match(echoed.filter((e) => e.event === "delta").map((e) => e.data.text).join(""), /\[REDACTED\]/);
    const retry = () => post("/ai/chat", { messages: [{ role: "user", content: "retry transient" }] });
    assert.equal((await events(await retry())).at(-1).data.code, "AI_UNAVAILABLE");
    done(await events(await retry()));
    assert.equal(observed.retryRequests, 2);

    const stop = new AbortController();
    const stopping = await post("/ai/chat", { conversationId: "cancel-fixture", messages: [{ role: "user", content: "cancel me" }] }, { signal: stop.signal });
    const reader = stopping.body.getReader();
    await reader.read();
    const waiting = abortTimeout();
    while (observed.chat.at(-1)?.messages.at(-1).content !== "cancel me") await delay(5, undefined, { signal: waiting });
    stop.abort();
    await Promise.race([cancelled, once(abortTimeout(), "abort").then(() => { throw new Error("上游未收到断开"); })]);
    assert.equal((await request("/ai/conversations/cancel-fixture")).status, 404);

    assert.ok(packs.length, "需要真实 .ieltspack 文件");
    for (const pack of packs) {
      rememberPickedPack(path.resolve(pack)); // 模拟经系统文件对话框选中
      const imported = await data(await post("/local/packs/import", { path: path.resolve(pack) }));
      assert.equal(imported.active.kind, "packs");
    }
    const reading = await exam("2016734588640526338", 1, {
      startedAt: new Date(Date.now() - 20_000).toISOString(), pauseCount: 1, pausedSeconds: 7
    });
    assert.ok([13, 14].includes(reading.review.attempt.elapsedSeconds));
    const raw = await exam("2016474115835789313", 1, {
      startedAt: new Date(Date.now() - 20_000).toISOString()
    }, { pauseCount: 2, pausedSeconds: 9 });
    assert.ok([11, 12].includes(raw.review.attempt.elapsedSeconds));
    const adjusted = await exam("2016474115835789313", 1, {
      startedAt: new Date(Date.now() - 13_000).toISOString(), pausedSeconds: 7, startedAtAdjusted: true
    });
    assert.ok([13, 14].includes(adjusted.review.attempt.elapsedSeconds));

    for (const { part, q, resultId, review } of [reading, raw]) {
      const explain = await events(await post("/ai/explain", { resultId, questionId: q.id }));
      done(explain);
      const c = explain[0].data.context;
      const evidenceSent = JSON.parse(observed.chat.at(-1).messages.at(-1).content.split("\n\n")[1]);
      assert.equal(observed.chat.at(-1).temperature, 0.3); // 讲题未传温度时用默认值
      assert.deepEqual(c, evidenceSent);
      assert.equal(c.userAnswer, "fixture response");
      assert.equal(c.correctAnswer, review.details.find((d) => d.questionId === q.id).rightAnswer);
      assert.ok(c.originalAnalysis.length && (c.options.length || c.groupOptions.length || c.groupMaterial.includes("[空格 1]")));
      const [a, b = a] = q.sentenceIndex.split("-").map(Number);
      const targets = c.sentences.filter((s) => s.isAnswerLocation);
      assert.deepEqual(targets.map((s) => s.sentenceIndex), Array.from({ length: b - a + 1 }, (_, i) => a + i));
      assert.equal(c.sentences[0].sentenceIndex, a - 2);
      assert.equal(c.sentences.at(-1).sentenceIndex, b + 2);
      const actual = JSON.parse(part.articleJson).segments.flatMap((seg) => seg.sentences);
      assert.ok(targets.every((s) => s.text === actual.find((x) => x.sentence_index === s.sentenceIndex).text.trim()));
      if (c.channel === "listening") assert.ok(targets.every((s) => s.startSeconds < s.endSeconds));
    }
    const summary = await events(await post("/ai/result-summary", { resultId: reading.resultId }));
    assert.equal(done(summary).usage.totalTokens > 0, true);
    assert.ok(summary[0].data.context.wrong.some((row) => row.userAnswer === "fixture response"));
    const collect = (frames) => frames.filter((row) => row.event === "delta").map((row) => row.data.text).join("");
    assert.match(collect(summary), /成绩概况[\s\S]*练习计划/);
    assert.equal(observed.summaries[0].max_tokens, 4000);
    assert.equal(observed.summaries[0].temperature, 0.35); // 总结未传温度时用默认值
    assert.equal(observed.summaries[1].max_tokens, 4000);
    assert.equal(observed.summaries[1].messages.at(-2).role, "assistant");
    const plain = await events(await post("/ai/result-summary", { resultId: reading.resultId, temperature: 0.7 }));
    assert.equal(done(plain).fallback, "text");
    assert.match(collect(plain), /^本次复盘应优先检查/);
    const fallback = await events(await post("/ai/result-summary", { resultId: reading.resultId, temperature: 0.8 }));
    assert.equal(done(fallback).fallback, "evidence");
    assert.match(collect(fallback), /成绩概况：答对[\s\S]*练习计划/);
    done(await events(await post("/ai/vocab/assist", { word: "cooperation", type: "story", words: ["cohesion"] })));
    assert.equal(observed.chat.at(-1).temperature, 0.5); // 词汇未传温度时用默认值
    assert.match(observed.chat.at(-1).messages[0].content, /首行固定为「\*\*word\*\* \/音标\/ 词性 中文释义」/);

    for (const url of ["/api/practice/v1/question-notes", `/api/practice/v1/results/${reading.resultId}/question-notes`]) {
      const save = (content, baseRevision) => post(url, { questionId: reading.q.id, content, baseRevision }, { method: "PUT" });
      assert.equal((await data(await save("first", 0))).revision, 1);
      const conflict = await save("stale", 0);
      assert.equal(conflict.status, 409);
      assert.equal((await conflict.json()).data.latest.content, "first");
      assert.equal((await data(await save("", 1))).revision, 2);
      assert.equal((await data(await request(url + "?questionIds=" + reading.q.id))).notes[0].revision, 2);
      assert.equal((await data(await save("again", 2))).revision, 3);
    }
    const scored = await data(await post("/ai/grade/writing", { task: "task2", question: "Discuss the benefits of sport.", answerText: gradeAnswer }));
    assert.equal(observed.scoringRequests, 2);
    assert.equal(scored.overallBand, 7.5);
    assert.equal(gradeAnswer.slice(scored.annotations[0].start, scored.annotations[0].end), "has");
    assert.equal(scored.annotations[1].start, gradeAnswer.indexOf("sports"));
    assert.equal(scored.droppedAnnotations, 1);
    assert.deepEqual(scored.scores, { taskResponse: 6, coherenceAndCohesion: 9, lexicalResource: null, grammaticalRangeAndAccuracy: null });
    assert.deepEqual(scored.scoreIssues, { taskResponse: "adjusted", coherenceAndCohesion: "adjusted", lexicalResource: "invalid", grammaticalRangeAndAccuracy: "missing" });
    assert.equal(scored.usage.totalTokens, 50);
    assert.match(scored.disclaimer, /仅供参考/);
    const task1 = await data(await post("/ai/grade/writing", { task: "task1", question: "Describe the changes.", answerText: gradeAnswer, chartDescription: "Totals went from 20 to 30." }));
    assert.equal(task1.scores.taskAchievement, 6);
    const speaking = await data(await post("/ai/grade/speaking", { transcript: gradeAnswer, question: "Tell me about sport." }));
    assert.equal(speaking.scores.pronunciation, null);
    assert.equal(speaking.scores.fluencyAndCoherence, 6);
    assert.equal(speaking.annotations.length, 1);
    assert.ok(speaking.limitations.length);
    const form = new FormData();
    form.append("file", new Blob(["RIFF"], { type: "audio/wav" }), "fixture.wav");
    form.append("language", "en");
    assert.equal((await data(await request("/ai/transcribe", { method: "POST", body: form }))).text, "A sample transcription.");
    const vision = await data(await post("/ai/vision-ocr", {
      imageBase64: Buffer.from("fixture").toString("base64"), mimeType: "image/png"
    }));
    assert.equal(vision.text, "I wrote this by hand.");
    assert.equal(vision.requiresConfirmation, true);
    const noVision = await request("/ai/vision-ocr", { method: "POST", body: Buffer.from("unavailable"), headers: { "Content-Type": "image/png" } });
    assert.equal(noVision.status, 503);
    assert.equal((await noVision.json()).code, "AI_CAPABILITY_UNAVAILABLE");
    const logged = await data(await request("/ai/logs"));
    assert.ok(logged.logs.some((entry) => entry.operation === "grade/writing" && entry.droppedAnnotations === 1));
    const logs = JSON.stringify(logged);
    assert.ok(!logs.includes(fixtureCode) && !logs.includes(gradeAnswer) && !logs.includes("first turn"));
    assert.ok(logs.includes("AI_CANCELLED"));
    await data(await request("/ai/logs", { method: "DELETE" }));
    assert.deepEqual((await data(await request("/ai/logs"))).logs, []);

    const old = path.join(temp, "xxgg-ielts-local"), next = path.join(temp, "ielts-trainer");
    fs.mkdirSync(old);
    fs.writeFileSync(path.join(old, "training-state"), "migration fixture");
    if (process.platform !== "win32") {
      fs.symlinkSync(`${os.hostname()}-${process.pid}`, path.join(old, "SingletonLock"));
      assert.equal(migrateUserData(temp, next), old);
      fs.unlinkSync(path.join(old, "SingletonLock"));
    }
    migrateUserData(temp, next);
    assert.equal(fs.readFileSync(path.join(next, "training-state"), "utf8"), "migration fixture");

    console.log("PASS AI 集成、访问码迁移、能力状态、错误字段、真实题包讲题、暂停扣时、复盘笔记");
    if (process.env.AI_TEST_BANK_CODE_FILE) await testLive([reading, raw]);
  } finally {
    backend.server.closeAllConnections();
    backend.server.close();
    backend.backend.db.close();
    upstream.closeAllConnections();
    upstream.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }

  async function testLive(results) {
    const code = fs.readFileSync(process.env.AI_TEST_BANK_CODE_FILE, "utf8").trim();
    assert.ok(code, "缺少真实访问码");
    saveBank(process.env.AI_TEST_BANK_URL || "https://ielts.deepresearcharena.com", code);
    assert.equal((await data(await request("/ai/status"))).status, "ready");
    const coach = new CoachService(backend.backend);
    const collect = (frames) => frames.filter((e) => e.event === "delta").map((e) => e.data.text).join("");
    const cases = [
      ["讲题", results, async ({ resultId, q }) => {
        const frames = await events(await post("/ai/explain", { resultId, questionId: q.id }));
        done(frames);
        assert.ok(collect(frames).length >= 30);
        return `chars=${collect(frames).length}`;
      }],
      ["写作", [writingSamples[0], writingSamples[2]], async (sample) => {
        const grade = await data(await post("/ai/grade/writing", sample));
        assert.ok(Number.isFinite(grade.overallBand) && grade.rewrite.length && grade.improvementChecklist.length);
        return `${sample.task} band=${grade.overallBand} annotations=${grade.annotations.length}`;
      }],
      ["口语", [
        { question: "Do you often visit libraries?", transcript: "I go to the library two or three times a week. I like the quiet there, so I can focus on my work. Last week I borrowed a book about plants, and I shared it with my sister because she loves gardening." },
        { question: "Describe a skill you recently learned.", transcript: "Last autumn my cousin taught me how to fix a flat tyre. At first I felt nervous because I did not know which tools I need. After we practised twice, I could remove and replace the tube on my own. Now I can ride further without worrying about getting stranded." }
      ], async (sample) => {
        const grade = await data(await post("/ai/grade/speaking", sample));
        assert.ok(Number.isFinite(grade.overallBand) && grade.rewrite.length && grade.scores.pronunciation === null);
        return `band=${grade.overallBand} annotations=${grade.annotations.length}`;
      }],
      ["教练聊天", ["给我一个今天能做完的雅思阅读练习。", "我经常写到一半就偏题，给我一个能当场自检的方法。"], async (prompt) => {
        let chunks = 0;
        const result = await coach.chatSend(prompt, () => chunks++);
        assert.ok(result.text.length >= 20 && chunks > 0);
        return `chars=${result.text.length} chunks=${chunks}`;
      }],
      ["整卷总结", [results[0]], async ({ resultId }) => {
        const frames = await events(await post("/ai/result-summary", { resultId }));
        const result = done(frames);
        assert.ok(collect(frames).length >= 60 && result.fallback !== "evidence");
        return `chars=${collect(frames).length} fallback=${result.fallback ?? "-"}`;
      }],
      ["教练每日消息", [null], async () => {
        coach.saveProfile({ targetBand: { overall: 7 }, prepWeeks: 4, dailyMinutes: 45, studyDays: [1, 2, 3, 4, 5] });
        await coach.generatePlan({ useAi: false });
        const result = await coach.dailyMessage({ force: true });
        assert.equal(result.source, "ai");
        return `chars=${result.text.length}`;
      }]
    ];
    let failed = 0;
    for (const [label, inputs, test] of cases) {
      for (const [index, input] of inputs.entries()) {
        try { console.log(`PASS 真实网关 ${label} ${index + 1} ${await test(input)}`); }
        catch (error) { failed++; console.error(`FAIL 真实网关 ${label} ${index + 1} ${error.message}`); }
      }
    }
    assert.equal(failed, 0, "真实网关验收失败");
  }
}
