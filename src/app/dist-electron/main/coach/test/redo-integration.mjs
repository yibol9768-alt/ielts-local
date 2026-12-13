// Run with Electron and a matching COACH_SQLITE_BINDING on Linux.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { app } from "electron";
import { CoachService } from "../service.js";
import { addDays, localDate } from "../strategy.js";

const native = process.env.COACH_SQLITE_BINDING;
if (native) {
  const original = Module._extensions[".node"];
  Module._extensions[".node"] = (module, filename) =>
    original(module, filename.endsWith("/better_sqlite3.node") ? native : filename);
}

function install(backend, id, units) {
  const dir = path.join(backend.packs.packsDir, id);
  const write = (rel, value) => {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value));
  };
  write("manifest.json", { name: id, counts: { units: units.length } });
  write(`content/catalog/album-units/${id}.json`, { albumId: id,
    units: units.map((unitId) => ({ id: unitId, title: unitId, channel: "reading", mixedSelectable: false })) });
  for (const unitId of units) {
    write(`content/units/${unitId}.json`, { id: unitId, channel: "reading",
      parts: [{ id: "p", groups: [{ id: "g", questions: [{ id: "q1", qNumber: "1" },
        { id: "q2", qNumber: "2" }] }] }] });
    write(`answers/${unitId}.json`, { questions: {
      q1: { qNumber: "1", rightAnswer: "A" }, q2: { qNumber: "2", rightAnswer: "A" }
    } });
  }
  const registry = backend.packs.readRegistry();
  registry.packs.push({ packId: id, version: "1", enabled: true });
  backend.packs.writeRegistry(registry);
  backend.packs.load();
  backend.resetIndexes();
}

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "coach-redo-test-"));
app.setPath("userData", userData);
process.env.XXGG_LOCAL_DATA_DIR = path.join(userData, "data");
let instance, bank;

async function exercise() {
  const { startLocalBackend } = await import("../../localBackend.js");
  const { localAccessHeaders } = await import("../../localAccess.js");
  instance = await startLocalBackend({ app });
  const { backend, port } = instance;
  backend.ai.store.hasConfigs = () => false;
  bank = http.createServer((_req, res) => res.end(JSON.stringify({ packs: [
    { id: "remote", category: "阅读", unitCount: 12, sha256: "a".repeat(64) },
    { id: "local", category: "阅读", unitCount: 6, sha256: "a".repeat(64) },
    { id: "locked", category: "阅读", unitCount: 99, locked: true, sha256: "a".repeat(64) },
    { id: "no-checksum", category: "阅读", unitCount: 99 },
    { id: "vocab", category: "词表", unitCount: 99, sha256: "a".repeat(64) }
  ] })));
  await new Promise((resolve) => bank.listen(0, "127.0.0.1", resolve));
  const wire = async (route, body) => (await fetch(`http://127.0.0.1:${port}${route}`, {
    method: body === undefined ? "GET" : "PUT",
    headers: { ...localAccessHeaders(), "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  })).json();
  const clock = () => new Date();
  const today = localDate(clock());
  const service = new CoachService(backend, { clock, getDownloadPacks: async () =>
    (await (await fetch(`http://127.0.0.1:${bank.address().port}/v1/catalog`)).json()).packs });
  service.saveProfile({ targetBand: { overall: 7 }, currentBand: { overall: 6 }, prepWeeks: 1,
    dailyMinutes: 60, studyDays: [0, 1, 2, 3, 4, 5, 6] });
  install(backend, "local", ["perfect", "retried", "noted", "opened", "blank"]);

  function practice(id, unit, correct, answers, daysAgo = 3) {
    const parts = [{ groups: [{ questions: answers.map((userAnswer, i) => ({ qNumber: String(i + 1), userAnswer })) }] }];
    const at = new Date(clock().getTime() - daysAgo * 86_400_000).toISOString();
    backend.db.prepare(`INSERT INTO attempts (id,kind,unit_id,channel,created_at,correct,total,graded,payload,result)
      VALUES (?, 'exam', ?, 'reading', ?, ?, 2, 1, ?, '{}')`).run(id, unit, at, correct, JSON.stringify({ parts }));
  }
  practice("perfect-1", "perfect", 2, ["A", "A"], 20);
  practice("retried-1", "retried", 1, ["A", "B"], 4);
  practice("retried-2", "retried", 1, ["B", "A"]);
  practice("noted-1", "noted", 0, ["B", "B"]);
  practice("opened-1", "opened", 1, ["A", "B"], 4);
  practice("opened-blank", "opened", 0, ["", ""]);
  practice("blank-1", "blank", 0, ["", ""]);

  assert.equal((await wire("/practice/v1/results/opened-1/review")).code, "200");
  assert.equal((await wire("/local/coach/exam-reviews/opened-1")).data.reviewedAt, null);
  assert.equal((await wire("/local/coach/exam-reviews/unknown", {})).code, "40404");
  assert.equal((await wire("/local/coach/exam-reviews/blank-1", {})).code, "409");
  assert.equal((await wire("/local/coach/exam-reviews/perfect-1", {})).code, "409");
  assert.equal((await wire("/practice/v1/results/noted-1/question-notes", { questionId: "q1", content: "第一题错因" })).code, "200");
  assert.ok(service.snapshot().records.pendingReviews.has("noted"));
  assert.equal((await wire("/practice/v1/results/noted-1/question-notes", { questionId: "q2", content: "第二题错因" })).code, "200");

  const plan = await service.generatePlan();
  assert.deepEqual(plan.days[0].tasks.map(({ target }) => target.unitId), ["opened"]);
  assert.equal(plan.days[0].tasks[0].target.reviewResultId, "opened-1");
  const mark = await wire("/local/coach/exam-reviews/opened-1", {});
  assert.equal(mark.code, "200");
  assert.ok(mark.data.reviewedAt);
  assert.deepEqual((await wire("/local/coach/exam-reviews/opened-1", {})).data, mark.data);

  // Simulate an old saved task that keeps referring to a perfect score.
  const legacy = backend.kvGet("coach:plan");
  legacy.days[0].tasks.push({ id: "old-redo", kind: "reading", titleZh: "重做 · perfect",
    minutes: 20, target: { unitId: "perfect", channel: "reading" }, status: "todo" });
  backend.kvSet("coach:plan", legacy);
  const response = await service.refreshToday();
  assert.deepEqual(response.tasks, []);
  assert.deepEqual(service.getPlan().days[0].tasks.map(({ target, status }) => [target.unitId, status]), [["opened", "done"]]);
  assert.equal(response.downloadableExamCount, 12);
  assert.match(response.materialNoticeZh, /「题包」页还有约 12 篇/);
  assert.match((await service.dailyMessage()).text, /「题包」页还有约 12 篇/);
  assert.equal(service.getPlan().days.find(({ date }) => date === addDays(today, 1)).tasks.length, 0);

  install(backend, "remote", ["new-reading"]);
  service.refillMaterials();
  const refilled = await service.refreshToday();
  assert.deepEqual(refilled.tasks.map(({ target, status }) => [target.unitId, status]), [["new-reading", "todo"]]);
  assert.equal(refilled.downloadableExamCount, undefined);

  install(backend, "legacy", ["legacy-review"]);
  practice("legacy-1", "legacy-review", 1, ["A", "B"]);
  const yesterday = addDays(today, -1);
  const doneAt = new Date(Date.now() - 86_400_000).toISOString();
  const old = backend.kvGet("coach:plan");
  old.days.unshift({ date: yesterday, tasks: [{ id: "legacy-done", kind: "review", titleZh: "错题复盘并重做",
    status: "done", minutes: 20, doneAt, plannedAt: doneAt, manual: { status: "done", at: doneAt },
    target: { unitId: "legacy-review", channel: "reading", reviewResultId: "legacy-1" } }] });
  backend.kvSet("coach:plan", old);
  await service.generatePlan();
  assert.equal(service.snapshot().records.pendingReviews.has("legacy-review"), false);
  assert.equal((await wire("/local/coach/exam-reviews/legacy-1")).data.reviewedAt, doneAt);
}

app.whenReady().then(async () => {
  try {
    await exercise();
    console.log("PASS 本地用户库、解析标记、旧计划和下载中心联动");
  } catch (error) {
    console.error(error.stack);
    process.exitCode = 1;
  } finally {
    for (const server of [bank, instance?.server].filter(Boolean)) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    instance?.backend.db.close();
    fs.rmSync(userData, { recursive: true, force: true });
    app.exit(process.exitCode ?? 0);
  }
});
