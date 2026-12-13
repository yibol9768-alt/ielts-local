// Electron smoke test. Use a temporary OS profile and run in a loopback-only network namespace.
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { app } from "electron";
import { initLearningDb } from "../../learningCore.js";

const native = process.env.COACH_SQLITE_BINDING;
if (native) {
  const original = Module._extensions[".node"];
  Module._extensions[".node"] = (module, filename) =>
    original(module, filename.endsWith("/better_sqlite3.node") ? native : filename);
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "coach-mistakes-test-"));
const profile = path.join(root, "ielts-trainer");
const database = path.join(profile, "localapp-user.db");
const legacyReceipt = "2025-01-02T00:00:00.000Z";
fs.mkdirSync(profile);
const legacy = new DatabaseSync(database);
initLearningDb(legacy);
legacy.exec(`INSERT INTO attempts (id, kind, unit_id, channel, created_at, correct, total, graded, payload, result)
  VALUES ('legacy-result', 'exam', 'legacy-article', 'reading', '2025-01-01T00:00:00.000Z', 0, 1, 1, '{}', '{}')`);
legacy.prepare("INSERT INTO kv (k,v,updated_at) VALUES ('coach:exam-reviews',?,?)")
  .run(JSON.stringify({ "legacy-result": legacyReceipt }), legacyReceipt);
const legacyAttempt = { ...legacy.prepare("SELECT * FROM attempts WHERE id='legacy-result'").get() };
legacy.close();
app.setPath("appData", root);
process.env.XXGG_LOCAL_DATA_DIR = path.join(root, "data");
const windowCreated = once(app, "browser-window-created", { signal: AbortSignal.timeout(20_000) });
const localBackend = await import("../../localBackend.js");
const { localAccessHeaders } = await import("../../localAccess.js");
await import("../../index.js");
const choice = [["single-choice", 5, 0]];
const older = (days) => new Date(Date.now() - days * 86_400_000).toISOString();

function install(backend, id, units) {
  const dir = path.join(backend.packs.packsDir, id);
  const write = (rel, value) => {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value));
  };
  write("manifest.json", { name: id, counts: { units: units.length } });
  write(`content/catalog/album-units/${id}.json`, { albumId: id,
    units: units.map(({ unitId, title, titleZh, channel }) =>
      ({ id: unitId, title, titleZh, channel, mixedSelectable: false })) });
  for (const { unitId, title, channel, groups } of units) {
    write(`content/units/${unitId}.json`, { id: unitId, title, channel, parts: [{ id: "p", groups }] });
    write(`answers/${unitId}.json`, { questions: Object.fromEntries(groups.flatMap(({ questions }) =>
      questions.map(({ id, qNumber }) => [id, { qNumber, rightAnswer: "A" }]))) });
  }
  const registry = backend.packs.readRegistry();
  registry.packs.push({ packId: id, version: "1", enabled: true });
  backend.packs.writeRegistry(registry);
  backend.packs.load();
  backend.resetIndexes();
}

function fixture(unitId, titleZh, types, channel = "reading") {
  let n = 0;
  const groups = types.map(([questionSubtype, total, correct], index) => ({
    id: `g${index}`, questionSubtype, questions: Array.from({ length: total }, (_, i) => {
      const qNumber = String(++n);
      return { id: `q${qNumber}`, qNumber, userAnswer: i < correct ? "A" : "B" };
    })
  }));
  return { unitId, title: `Test article ${unitId}`, titleZh, channel, groups };
}

async function verify() {
  const [, win] = await windowCreated;
  // The normal desktop entry sets up the backend and registers the packaged preload.
  for (let i = 0; i < 100 && win.webContents.isLoadingMainFrame(); i++) await delay(20);
  const backend = localBackend.getLocalBackend();
  assert.ok(backend);
  assert.equal(app.getPath("userData"), profile);
  const ipc = (method, data) => win.webContents.executeJavaScript(`window.trainer.coach[${JSON.stringify(method)}](${JSON.stringify(data)})`);
  const wire = async (method, route, body, code = "200") => {
    const res = await fetch(`http://127.0.0.1:${localBackend.LOCAL_PORT}${route}`, {
      method, headers: { ...localAccessHeaders(), "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const value = await res.json();
    assert.equal(value.code, code, `${method} ${route}: ${value.msg ?? ""}`);
    return value.data;
  };
  const retime = backend.db.prepare("UPDATE attempts SET created_at=? WHERE id=?");
  async function submit(unit, at, answer) {
    const groups = unit.groups.map(({ questions }) => ({
      questions: questions.map((q) => ({ ...q, userAnswer: answer ?? q.userAnswer }))
    }));
    const data = await wire("POST", "/practice/v1/attempts", { unitId: unit.unitId, channel: unit.channel, parts: [{ groups }] });
    // 计划从次日开始复盘。把真实交卷设为历史交卷，其他字段来自正常判分流程。
    retime.run(at, data.attemptId);
    return data.attemptId;
  }
  const marks = (id) => `/local/coach/exam-reviews/${id}`;
  const list = async () => (await wire("GET", "/local/coach/mistakes")).list;
  const today = async () => (await ipc("today")).tasks.map(({ id, status, target }) => [id, status, target.reviewResultId]);
  const opened = fixture("opened", "盐的历史", choice);
  install(backend, "main-test", [opened]);
  const openedAt = older(3);
  const id = await submit(opened, openedAt);
  const originalAttempt = backend.db.prepare("SELECT * FROM attempts WHERE id=?").get(id);
  const schema = () => backend.db.prepare("SELECT name, sql FROM sqlite_schema ORDER BY name").all();
  const originalSchema = schema();
  await ipc("saveProfile", { targetBand: { overall: 7 }, currentBand: { overall: 6 }, prepWeeks: 1,
    dailyMinutes: 40, studyDays: [0, 1, 2, 3, 4, 5, 6], reminderTime: null });
  const plan = await ipc("generatePlan", { useAi: false });
  assert.ok(plan.days, plan.error ?? "没有返回计划日期");
  const task = plan.days[0].tasks[0];
  assert.equal(task.kind, "review");
  const beforeTasks = await today();
  assert.deepEqual(beforeTasks, [[task.id, "todo", id]]);

  const first = await wire("PUT", marks(id), {});
  assert.ok(first.reviewedAt);
  assert.deepEqual(await wire("PUT", marks(id), {}), first);
  const markedTasks = await today();
  assert.deepEqual(markedTasks, []);
  const notePath = `/practice/v1/results/${id}/question-notes`;
  for (const q of opened.groups[0].questions) await wire("PUT", notePath, { questionId: q.id, content: "保留的复盘笔记" });
  await wire("DELETE", marks("missing"), undefined, "40404");
  const deleted = { attemptId: id, reviewedAt: null };
  assert.deepEqual(await wire("DELETE", marks(id)), deleted);
  assert.deepEqual(await wire("DELETE", marks(id)), deleted);
  const restoredTasks = await today();
  assert.deepEqual(restoredTasks, beforeTasks);
  assert.deepEqual(await wire("GET", marks(id)), deleted);
  assert.equal((await wire("GET", notePath)).notes.length, 5);
  assert.deepEqual(backend.db.prepare("SELECT * FROM attempts WHERE id=?").get(id), originalAttempt);
  assert.deepEqual(schema(), originalSchema);
  console.log("PASS 实际桌面入口 HTTP 交卷、标记、撤销与「今天」IPC", JSON.stringify({
    attemptId: id, submittedAt: openedAt, correct: originalAttempt.correct, total: originalAttempt.total,
    before: beforeTasks, put: first, marked: markedTasks, delete: deleted, restored: restoredTasks, notes: 5
  }));

  const fallback = fixture("fallback", "备用篇", [["single-choice", 3, 0]]);
  const secondary = fixture("secondary", null, [
    ["matching", 5, 1], ["short_answer", 5, 2], ["table_completion", 5, 3],
    ["multiple-choice", 4, 1], ["flowchart_fill", 4, 0], ["note_completion", 1, 1]
  ]);
  const listening = fixture("listening", "听力样题", [["map", 1, 0]], "listening");
  install(backend, "additional-test", [fallback, secondary, listening]);
  const fallbackAt = older(4);
  const fallbackId = await submit(fallback, fallbackAt);
  await submit(secondary, older(5));
  await submit(listening, older(6));
  const findType = (a) => a.types.find(({ key }) => key === "single-choice");
  const before = await ipc("profileAnalysis");
  assert.deepEqual(findType(before).wrongRefs.map(({ resultId }) => resultId), [id, id, id]);
  const second = await wire("PUT", marks(id), {});
  const marked = await ipc("profileAnalysis");
  assert.notEqual(marked.revision, before.revision);
  const examples = findType(marked).wrongRefs;
  assert.deepEqual(examples.map(({ resultId }) => resultId), [fallbackId, fallbackId, fallbackId]);
  const choiceWeak = marked.weaknesses.find(({ questionType }) => questionType === "reading:single-choice");
  assert.deepEqual(choiceWeak.refs, examples);
  assert.ok(examples.every(({ title, titleZh }) => title === fallback.title && titleZh === fallback.titleZh));
  assert.deepEqual(marked.weak.map(({ type }) => type), ["single-choice", "matching", "short_answer"]);
  assert.deepEqual(marked.thinTypes.map(({ key, n }) => [key, n]), [
    ["reading:flowchart_fill", 4], ["reading:multiple-choice", 4], ["listening:map", 1], ["reading:note_completion", 1]
  ]);
  const stats = (a) => a.types.map(({ key, n, correct, acc, lowSample }) => [key, n, correct, acc, lowSample]);
  assert.deepEqual(stats(marked), stats(before));
  assert.deepEqual(marked.causes, before.causes);

  const book = await list();
  assert.equal(book.length, 4);
  const row = book.find(({ resultId }) => resultId === id);
  assert.deepEqual([row.titleZh, row.at, row.reviewedAt, row.attempts], [opened.titleZh, openedAt, second.reviewedAt, 1]);
  assert.deepEqual(row.wrong.map(({ qNumber, questionType }) => [qNumber, questionType]),
    ["1", "2", "3", "4", "5"].map((num) => [num, "single-choice"]));
  assert.equal(book.find(({ unitId }) => unitId === secondary.unitId).titleZh, secondary.title);
  await wire("DELETE", marks(id));
  const unmarked = await ipc("profileAnalysis");
  assert.deepEqual(findType(unmarked).wrongRefs.map(({ resultId }) => resultId), [id, id, id]);
  assert.equal((await list()).find(({ resultId }) => resultId === id).reviewedAt, null);
  await submit(fallback, fallbackAt, "A");
  assert.ok(!(await list()).some(({ unitId }) => unitId === fallback.unitId));
  const listeningRedo = await submit(listening, older(2));
  const retried = (await list()).find(({ unitId }) => unitId === listening.unitId);
  assert.deepEqual([retried.resultId, retried.attempts], [listeningRedo, 2]);
  console.log("PASS 典型错题在筛选后补足、弱项中文篇名、小样本与正确率", JSON.stringify({
    exampleIds: examples.map(({ resultId }) => resultId), titleZh: examples[0].titleZh,
    weak: marked.weak.map(({ type }) => type), thin: marked.thinTypes.map(({ key, n }) => [key, n]), accuracyUnchanged: true
  }));

  const bulk = Array.from({ length: 301 }, (_, i) => fixture(`bulk-${i}`, null, [["single-choice", 1, 0]]));
  install(backend, "bulk-test", bulk);
  const insert = backend.db.prepare(`INSERT INTO attempts
    (id,kind,unit_id,channel,created_at,correct,total,graded,payload,result)
    VALUES (?, 'exam', ?, 'reading', ?, 0, 1, 1, ?, '{}')`);
  backend.db.transaction(() => {
    for (const { unitId, groups } of bulk) insert.run(unitId, unitId, older(10), JSON.stringify({ parts: [{ groups }] }));
  })();
  assert.equal((await list()).length, 304);
  console.log("PASS 一次返回整本错题，304 篇含阅读和听力，重做全对的篇目已移出");

  assert.deepEqual(await wire("GET", marks("legacy-result")), { attemptId: "legacy-result", reviewedAt: legacyReceipt });
  const reader = new DatabaseSync(database, { readOnly: true });
  try {
    assert.deepEqual({ ...reader.prepare("SELECT * FROM attempts WHERE id='legacy-result'").get() }, legacyAttempt);
    assert.equal(JSON.parse(reader.prepare("SELECT v FROM kv WHERE k='coach:exam-reviews'").get().v)["legacy-result"], legacyReceipt);
  } finally {
    reader.close();
  }
  console.log("PASS 旧版表结构的用户库可直接启动，原始交卷与旧复盘时间仍可用原有查询读回");
}

app.once("will-quit", () => fs.rmSync(root, { recursive: true, force: true }));
verify().then(() => app.quit(), (error) => {
  console.error(error.stack);
  fs.rmSync(root, { recursive: true, force: true });
  app.exit(1);
});
