// localapp: 通过 Electron 主进程运行的 AI HTTP 集成测试。用法见 ../API.md。
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { startLocalBackend, LOCAL_ORIGIN } from "../../localBackend.js";
import { migrateUserData } from "../../profile.js";
import { writingSamples } from "./writing-samples.mjs";

const { app, safeStorage } = createRequire(import.meta.url)("electron");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ielts-ai-"));
const pack = process.argv.find((arg) => arg.endsWith(".ieltspack"));
app.setPath("userData", temp);
app.whenReady().then(main).then(() => app.exit(0), (error) => {
  console.error(error.stack);
  app.exit(1);
});

async function main() {
  const fakeKey = "local-fixture-only-private-key";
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
      if (req.url === "/whisper/audio/transcriptions") {
        const form = await new Response(bytes, { headers: req.headers }).formData();
        assert.equal(form.get("model"), "whisper-test");
        assert.equal(form.get("language"), "en");
        assert.equal(form.get("response_format"), "json");
        assert.equal(form.get("file").name, "fixture.wav");
        assert.equal(form.get("file").size, 4);
        return send(res, { text: "A sample transcription." });
      }
      assert.equal(req.url, "/v1/chat/completions");
      assert.ok(req.headers.authorization === `Bearer ${fakeKey}`, "上游未收到正确的认证头");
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
          delta(fakeKey.slice(0, 9));
          delta(fakeKey.slice(9));
        }
        delta("完成");
        frame(res, { choices: [{ delta: {}, finish_reason: "stop" }] });
        frame(res, { choices: [], usage: counters });
        return res.end("data: [DONE]\r\n\r\n");
      }
      if (Array.isArray(last)) {
        assert.equal(body.model, "vision-test");
        assert.ok(last[1].image_url.url.startsWith("data:image/png;base64,"));
        return reply(res, "I wrote this by hand.");
      }
      if (body.messages[0].content.includes("turn") || last === "Reply OK.") return reply(res, "OK");
      if (last.includes('"task":"speaking"')) {
        return reply(res, JSON.stringify({
          ...gradeSample, annotations: [],
          scores: { fluencyAndCoherence: 6, lexicalResource: 6.5, grammaticalRangeAndAccuracy: 6, pronunciation: null }
        }));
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
  const backend = await startLocalBackend({ app, safeStorage });
  if (!backend.ok) throw new Error("本地后端启动失败");

  const request = (url, { body, headers, ...init } = {}) => fetch(LOCAL_ORIGIN + url, {
    ...init, headers: { ...(body && typeof body === "string" ? { "Content-Type": "application/json" } : {}), ...headers }, body
  });
  const post = (url, body, init = {}) => request(url, { method: "POST", body: JSON.stringify(body), ...init });
  async function data(response, expected = 200) {
    assert.equal(response.status, expected, "HTTP 状态码");
    const json = await response.json();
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
    for (const route of ["/ai/configs", "/api/ai/conversations", "/ai/nonexistent"]) {
      const res = await request(route);
      assert.equal(res.status, 409);
      assert.equal((await res.json()).code, "AI_NOT_CONFIGURED");
    }
    const unavailable = await post("/ai/chat", { messages: [{ role: "user", content: "offline" }] });
    assert.equal(unavailable.status, 409);
    assert.equal((await unavailable.json()).code, "AI_NOT_CONFIGURED");
    assert.equal((await request("/ai/configs", { headers: { Origin: "null" } })).status, 403);
    assert.equal((await request("/ai/configs", { headers: { Origin: "http://127.0.0.1:12345" } })).status, 403);

    const linuxBackend = safeStorage.getSelectedStorageBackend?.();
    assert.ok(safeStorage.isEncryptionAvailable() && linuxBackend !== "basic_text", "测试需要可用系统钥匙串");
    const created = await data(await post("/ai/configs", {
      id: "fake", name: "Local fixture", baseUrl: fakeOrigin + "/v1", model: "dummy",
      apiKey: fakeKey, visionModel: "vision-test",
      transcriptionUrl: fakeOrigin + "/whisper/audio/transcriptions", transcriptionModel: "whisper-test",
      inputPricePerMillion: 1, outputPricePerMillion: 2
    }), 201);
    assert.equal(created.apiKey, "••••••••");
    assert.ok(!JSON.stringify(created).includes(fakeKey));
    const stored = JSON.parse(backend.backend.db.prepare("SELECT value FROM ai_configs WHERE id='fake'").get().value);
    assert.ok(stored.apiKey && stored.apiKey !== fakeKey);
    assert.ok(safeStorage.decryptString(Buffer.from(stored.apiKey, "base64")) === fakeKey);
    const updated = await data(await request("/ai/configs/fake", {
      method: "PUT", body: JSON.stringify({ name: "Updated", apiKey: created.apiKey })
    }));
    assert.equal(updated.name, "Updated");
    assert.equal((await data(await request("/ai/configs"))).configs[0].name, "Updated");
    assert.equal((await data(await request("/ai/configs/fake"))).apiKey, created.apiKey);
    assert.equal((await request("/ai/configs/fake", {
      method: "PUT", body: JSON.stringify({ baseUrl: "http://127.0.0.1:1/v1" })
    })).status, 400);
    assert.equal((await data(await post("/ai/configs/fake/test", {}))).ok, true);

    const initial = await events(await post("/ai/chat", {
      system: "Tutor", scope: "question:fixture", messages: [{ role: "user", content: "first turn" }]
    }));
    const cid = done(initial).conversationId;
    assert.equal(initial.filter((e) => e.event === "delta").map((e) => e.data.text).join(""), "解析完成");
    assert.equal(done(initial).usage.totalTokens, 25);
    assert.equal(done(initial).usage.costEstimate.amount, 0.00003);
    done(await events(await post("/ai/chat", { conversationId: cid, messages: [{ role: "user", content: "second turn" }] })));
    const sent = observed.chat.at(-1).messages;
    assert.deepEqual(sent.map((m) => m.content), ["Tutor", "first turn", "解析完成", "second turn"]);
    assert.equal((await data(await request("/ai/conversations?scope=question:fixture"))).conversations[0].id, cid);
    assert.equal((await data(await request("/ai/conversations/" + cid))).messages.length, 4);

    const echoed = await events(await post("/ai/chat", { messages: [{ role: "user", content: "echo test" }] }));
    assert.ok(!JSON.stringify(echoed).includes(fakeKey));
    assert.match(echoed.filter((e) => e.event === "delta").map((e) => e.data.text).join(""), /\[REDACTED\]/);
    done(await events(await post("/ai/chat", { messages: [{ role: "user", content: "retry transient" }] })));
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

    assert.ok(pack, "需要真实 .ieltspack 文件");
    const imported = await data(await post("/local/packs/import", { path: path.resolve(pack) }));
    assert.equal(imported.active.kind, "packs");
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
    assert.equal(observed.summaries[0].max_tokens, 8192);
    assert.equal(observed.summaries[1].max_tokens, 16384);
    assert.equal(observed.summaries[1].messages.at(-2).role, "assistant");
    const plain = await events(await post("/ai/result-summary", { resultId: reading.resultId, temperature: 0.7 }));
    assert.equal(done(plain).fallback, "text");
    assert.match(collect(plain), /^本次复盘应优先检查/);
    const fallback = await events(await post("/ai/result-summary", { resultId: reading.resultId, temperature: 0.8 }));
    assert.equal(done(fallback).fallback, "evidence");
    assert.match(collect(fallback), /成绩概况：答对[\s\S]*练习计划/);
    done(await events(await post("/ai/vocab/assist", { word: "cooperation", type: "story", words: ["cohesion"] })));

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
    const logged = await data(await request("/ai/logs"));
    assert.ok(logged.logs.some((entry) => entry.operation === "grade/writing" && entry.droppedAnnotations === 1));
    const logs = JSON.stringify(logged);
    assert.ok(!logs.includes(fakeKey) && !logs.includes(gradeAnswer) && !logs.includes("first turn"));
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

    const live = process.env.AI_TEST_DEEPSEEK;
    if (live === "1" || live === "summary") {
      // localapp: 三次真实交卷覆盖三份不同题面。
      const listening = await exam("2017124496773320706", 15, { startedAt: new Date().toISOString() });
      await testDeepSeek([reading, raw, listening], live === "summary");
    }
    await data(await request("/ai/configs/fake", { method: "DELETE" }));
    assert.equal((await request("/ai/configs")).status, 409);
    console.log("PASS AI 集成、真实题包讲题、暂停扣时、复盘笔记与迁移");
  } finally {
    backend.server.closeAllConnections();
    backend.server.close();
    backend.backend.db.close();
    upstream.closeAllConnections();
    upstream.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }

  async function testDeepSeek(results, summaryOnly) {
    const file = path.join(os.homedir(), ".config/opencode/opencode.json");
    const reference = JSON.parse(fs.readFileSync(file, "utf8")).provider.h20.options.apiKey;
    const named = /^\{file:([^}]+)\}$/.exec(reference)?.[1];
    assert.ok(named, "OpenCode 的 h20 配置必须引用密钥文件");
    const keyPath = named.startsWith("~/") ? path.join(os.homedir(), named.slice(2)) : path.resolve(path.dirname(file), named);
    const apiKey = fs.readFileSync(keyPath, "utf8").trim();
    const cfg = await data(await post("/ai/configs", {
      id: "deepseek-live", name: "DeepSeek live",
      baseUrl: "http://127.0.0.1:18003/v1", model: "deepseek-v4.1-flash", apiKey
    }), 201);
    assert.ok(cfg.apiKey === "••••••••" && !JSON.stringify(cfg).includes(apiKey));
    try {
      // localapp: 两个串行测试流，上游最多同时处理两条请求。输出只含验收统计。
      async function runCases(cases, label, test) {
        let passed = 0;
        for (const [index, item] of cases.entries()) {
          try {
            const detail = await test(item);
            passed++;
            console.log(`PASS DeepSeek ${label} ${index + 1} ${detail}`);
          } catch (error) {
            console.log(`FAIL DeepSeek ${label} ${index + 1} ${error.code ?? "验收失败"}`);
          }
        }
        console.log(`DeepSeek ${label} ${passed}/${cases.length}`);
        return passed;
      }
      const grades = summaryOnly ? Promise.resolve(0) : runCases(writingSamples, "写作", async (sample) => {
        const response = await post("/ai/grade/writing", { configId: cfg.id, ...sample });
        const body = await response.json();
        if (body.code !== "200") throw Object.assign(new Error(), { code: body.code });
        const grade = body.data;
        assert.ok(Number.isFinite(grade.overallBand) && grade.rewrite.length && grade.improvementChecklist.length);
        return `${sample.task} band=${grade.overallBand} annotations=${grade.annotations.length} dropped=${grade.droppedAnnotations} scoreIssues=${Object.keys(grade.scoreIssues).length}`;
      });
      const summaries = runCases(results, "整卷总结", async ({ resultId, review }) => {
        const frames = await events(await post("/ai/result-summary", { configId: cfg.id, resultId }));
        if (frames.at(-1).event === "error") throw Object.assign(new Error(), { code: frames.at(-1).data.code });
        const finish = done(frames);
        const chars = frames.filter((frame) => frame.event === "delta").reduce((sum, frame) => sum + frame.data.text.length, 0);
        assert.ok(chars >= 100 && finish.fallback !== "evidence");
        return `${review.attempt.channel} chars=${chars} finish=${finish.finishReason} fallback=${finish.fallback ?? "-"}`;
      });
      assert.deepEqual(await Promise.all([grades, summaries]), [summaryOnly ? 0 : 5, 3]);
    } finally {
      await data(await request("/ai/configs/deepseek-live", { method: "DELETE" }));
    }
  }
}
