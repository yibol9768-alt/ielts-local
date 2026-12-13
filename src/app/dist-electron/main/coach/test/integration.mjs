import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import Module from "node:module";
import { app, BrowserWindow } from "electron";
import { CoachService } from "../service.js";
import { registerCoachBridge } from "../bridge.js";
import { addDays, adjustmentOptions, localDate, parseStrategy } from "../strategy.js";
import { loadCatalog } from "../catalog.js";
import { classifyQuestion, wrongCause } from "../questionTypes.js";
import { registerMicrophoneAccess } from "../../microphone.js";

const root = fileURLToPath(new URL("../../../../../../", import.meta.url));
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "ielts-coach-test-"));
const native = process.env.COACH_SQLITE_BINDING;
if (native) {
  const original = Module._extensions[".node"];
  Module._extensions[".node"] = (module, filename) =>
    original(module, filename.endsWith("/better-sqlite3-multiple-ciphers/build/Release/better_sqlite3.node") ? native : filename);
}
process.env.XXGG_LOCAL_PORT = "0";
process.env.XXGG_LOCAL_DATA_DIR = path.join(profileDir, "local-data");
app.setPath("userData", profileDir);
const { startLocalBackend } = await import("../../localBackend.js");
const { localAccessHeaders } = await import("../../localAccess.js"); // 本地后端要求每次启动的令牌
const { registerTrainerBridge } = await import("../../trainerBridge.js");

const baseProfile = {
  targetBand: { overall: 7, writing: 6.5 }, examDate: null, prepWeeks: 5,
  currentBand: null, dailyMinutes: 65, studyDays: [0, 1, 2, 3, 4, 5, 6], weakAreas: ["阅读判断题", "写作"], reminderTime: "20:00"
};
const aiSetupRequired = ({ code }) => ["AI_NOT_CONFIGURED", "AI_LOGIN_REQUIRED"].includes(code);
// bankserver/packs/<id>/<version>.ieltspack 的版本会随题库更新，这里自动取版本号最大的一个（COACH_TEST_FIXTURES 下同样处理）。
const packIds = ["starter-mock-1", "reading-nov-high", "speaking-part1", "speaking-part2-3", "vocab-ielts-core"];
const versionsIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
  .map((file) => /^(\d+)\.ieltspack$/.exec(file)).filter(Boolean).map((match) => Number(match[1]));
function resolvePack(id) {
  const publishedDir = path.join(root, "bankserver", "packs", id);
  const published = versionsIn(publishedDir);
  if (published.length) return path.join(publishedDir, `${Math.max(...published)}.ieltspack`);
  const fixtures = process.env.COACH_TEST_FIXTURES;
  if (fixtures) {
    const flat = path.join(fixtures, `${id}.ieltspack`);
    if (fs.existsSync(flat)) return flat;
    const fixtureDir = path.join(fixtures, id);
    const versions = versionsIn(fixtureDir);
    if (versions.length) return path.join(fixtureDir, `${Math.max(...versions)}.ieltspack`);
  }
  throw new Error(`找不到题包 ${id}：bankserver/packs/${id} 和 COACH_TEST_FIXTURES 下都没有 .ieltspack`);
}
const packFiles = packIds.map(resolvePack);
const nowOn = (day, hour, minute = 0) => new Date(2026, 10, day, hour, minute);
const taskKey = (task) => task.target.unitId ?? task.target.writingUnitId ?? task.target.speakingTopicId;
async function bounded(label, operation) {
  let timer;
  try {
    return await Promise.race([operation, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label + " 超时")), 15_000);
    })]);
  } finally { clearTimeout(timer); }
}

function practiceWriter(backend) {
  const examResponses = new Map();
  const attempt = backend.db.prepare(`INSERT INTO attempts
    (id, kind, unit_id, channel, created_at, correct, total, graded, payload, result) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const vocab = backend.db.prepare("INSERT INTO vocab_log(entry_id, book, at, kind) VALUES (?, ?, ?, ?)");
  function examResponse(id) {
    if (examResponses.has(id)) return examResponses.get(id);
    const answers = backend.getAnswers(id);
    let correct = 0, total = 0;
    const parts = (backend.getExam(id)?.parts || []).map((part) => ({
      id: part.id, groups: part.groups.map((group) => ({
        questions: group.questions.map((q) => {
          const expected = answers.byQuestionId[q.id]?.alternatives[0] ?? answers.byNumber[q.qNumber]?.alternatives[0];
          if (expected == null) return { qNumber: q.qNumber, userAnswer: "" };
          const sample = total++ % 5;
          if (sample < 3) correct++;
          return { qNumber: q.qNumber, userAnswer: sample < 3 ? expected : sample === 3 ? "" : "unrelated" };
        })
      }))
    }));
    const response = { correct, total, payload: { parts } };
    examResponses.set(id, response);
    return response;
  }
  return (task, at, fraction = 1) => {
    const target = task.target;
    const iso = at.toISOString();
    const channel = target.channel ?? task.kind;
    const insert = (kind, id, skill, result = {}) => {
      const resultId = randomUUID();
      const sample = kind === "exam" ? examResponse(id) : {};
      attempt.run(resultId, kind, id, skill, iso, sample.correct ?? null, sample.total ?? null, Number(sample.total > 0),
        JSON.stringify(sample.payload ?? {}), JSON.stringify(result));
      return resultId;
    };
    if (task.kind === "mock") {
      const skill = target.compose.channel;
      const children = target.unitIds.slice(0, Math.ceil(target.unitIds.length * fraction))
        .map((id) => ({ originalUnitId: id, resultId: insert("exam", id, skill) }));
      if (fraction === 1) insert("mixed", randomUUID(), skill, { children });
    } else if (task.kind === "speaking") {
      const logged = backend.kvGet("ui:speaking-practiced", {});
      for (const question of target.speakingQuestions.slice(0, Math.ceil(target.speakingQuestions.length * fraction))) {
        logged[question.key] = { at: iso };
      }
      backend.kvSet("ui:speaking-practiced", logged);
    } else if (task.kind === "vocab") {
      for (let i = 0; i < Math.ceil(target.newWords * fraction); i++) {
        vocab.run(`new-${task.id}-${i}`, target.vocabBook, iso, "new");
        vocab.run(`new-${task.id}-${i}`, target.vocabBook, iso, "new");
      }
      for (let i = 0; i < Math.ceil(target.reviewWords * fraction); i++) {
        vocab.run(`review-${task.id}-${i}`, target.vocabBook, iso, "review");
      }
    } else if (task.kind === "writing") insert("writing", target.writingUnitId, "writing");
    else insert("exam", target.unitId, channel);
  };
}

function validatePlan(plan, profile, catalog, { allowUnallocated = false } = {}) {
  assert.ok(plan.id && plan.strategy.summaryZh);
  assert.ok(plan.days.length && plan.strategy.milestones.length);
  assert.equal(plan.strategy.phases[0].from, plan.startDate);
  assert.equal(plan.strategy.phases.at(-1).to, plan.endDate);
  for (let i = 1; i < plan.strategy.phases.length; i++) {
    assert.equal(addDays(plan.strategy.phases[i - 1].to, 1), plan.strategy.phases[i].from);
  }
  for (const phase of plan.strategy.phases) {
    assert.ok(Math.abs(Object.values(phase.focus).reduce((sum, n) => sum + n, 0) - 1) < 1e-8);
  }
  const all = new Set(Object.values(catalog).flat().map((item) => item.id));
  for (const day of plan.days) {
    assert.ok(day.tasks.reduce((sum, { minutes }) => sum + minutes, 0) <= profile.dailyMinutes);
    if (!allowUnallocated) assert.equal(day.unallocatedMinutes, 0);
    for (const task of day.tasks) {
      for (const id of task.target.unitIds ?? [taskKey(task) ?? task.target.vocabBook]) assert.ok(all.has(id));
    }
  }
}

async function simulate(backend) {
  let now = nowOn(1, 8);
  const service = new CoachService(backend, { clock: () => now });
  const write = practiceWriter(backend);
  assert.equal(service.getPlan(), null);
  assert.equal(service.getProfile(), null);
  await assert.rejects(service.chatSend("今天做什么"), aiSetupRequired);
  assert.throws(() => service.saveProfile({ ...baseProfile, examDate: "2026-02-31" }), { code: "COACH_INVALID_PROFILE" });
  service.saveProfile(baseProfile);

  const noMaterials = await service.generatePlan({ useAi: false });
  assert.ok(noMaterials.days.every((day) => day.needsMaterials && !day.tasks.length));
  assert.equal(service.today().pace.status, "on_track");
  for (const file of packFiles) await backend.importPack(file);
  const catalog = loadCatalog(backend);
  assert.ok(Object.values(catalog).every((pool) => pool.length));
  const schedule = await service.generatePlan({ useAi: false });
  validatePlan(schedule, baseProfile, catalog);
  assert.equal(schedule.days.length, 35);
  const kinds = new Set(schedule.days.flatMap((day) => day.tasks.map((t) => t.kind)));
  for (const kind of ["reading", "listening", "writing", "speaking", "vocab", "mock"]) assert.ok(kinds.has(kind), kind);
  assert.ok(schedule.days.every((day) => day.tasks.every((task) => !task.titleZh.includes("重做"))));

  const observations = [];
  for (let day = 1; day <= 30; day++) {
    now = nowOn(day, 21);
    const today = service.today();
    const tasks = today.tasks.filter((task) => task.status !== "done");
    if (day === 1) {
      now = nowOn(day, 8);
      assert.deepEqual(service.today().pace, { status: "on_track", deltaDays: 0, expectedPct: 0, actualPct: 0 });
      backend.kvSet("coach:daily-message", { date: today.date, revision: schedule.revision, message: { text: "旧进度" } });
      assert.equal(service.today().message, null);
      assert.equal(service.today().stale, true);
      const morning = await service.dailyMessage();
      assert.equal(morning.stale, false);
      now = nowOn(day, 21);
      let reminders = 0;
      const notify = () => { reminders++; return true; };
      assert.equal(service.checkReminder(notify), true);
      assert.equal(service.checkReminder(notify), false);
      assert.equal(reminders, 1);
      const { upstream } = backend.ai;
      const originalConfig = upstream.getBankConfig;
      const originalChat = upstream.chat;
      let finish;
      upstream.getBankConfig = () => ({ sourceUrl: "http://127.0.0.1:18780", accessCode: "test-only" });
      upstream.chat = () => new Promise((resolve) => { finish = resolve; });
      const inFlight = service.dailyMessage({ force: true });
      upstream.getBankConfig = originalConfig;
      upstream.chat = originalChat;
      for (const task of tasks) write(task, nowOn(day, 20, 30));
      assert.equal(service.today().pace.status, "ahead");
      assert.equal(service.today().message, null);
      assert.equal(service.today().stale, true);
      const current = await service.dailyMessage();
      assert.match(current.text, /超前/);
      assert.equal(current.stale, false);
      finish({ text: "这段旧点评会说当前与计划进度一致，并推荐今天已经完成的任务。" });
      const obsolete = await inFlight;
      assert.equal(obsolete.stale, true);
      assert.equal(obsolete.source, "rules");
      assert.match(obsolete.text, /超前/);
      assert.deepEqual(service.today().message, current);
      const next = service.getPlan().days[1];
      const used = new Set(tasks.flatMap((task) => task.target.unitIds ?? [taskKey(task)]));
      for (const task of next.tasks) {
        if (task.kind !== "vocab" && (task.target.unitIds ?? [taskKey(task)]).every((id) => !used.has(id))) {
          write(task, nowOn(day, 20, 45));
        }
      }
      assert.equal(service.today().pace.status, "ahead");
    } else if (day === 2) {
      for (const task of tasks) write(task, nowOn(day, 20, 30));
      assert.equal(service.today().streak, 2);
      assert.equal(service.checkReminder(() => assert.fail("任务全做完时不应发提醒")), false);
    } else if (day === 3) {
      assert.equal(service.today().pace.status, "on_track");
    } else if (day === 4) {
      assert.equal(service.today().pace.status, "behind");
      assert.ok(service.today().pace.deltaDays < 0);
    } else if (day === 5) {
      const partial = tasks.find((task) => task.kind === "vocab" || (task.kind === "speaking" && task.target.speakingQuestions.length >= 2));
      assert.ok(partial);
      write(partial, nowOn(day, 20), .4);
      assert.equal(service.today().tasks.find((task) => task.id === partial.id).status, "partial");
      for (const task of tasks) write(task, nowOn(day, 20, 30));
      assert.equal(service.today().streak, 1);
    } else if (day === 11) {
      const done = tasks[0];
      assert.ok(done);
      write(done, nowOn(day, 20));
      const old = service.getPlan();
      const preview = await service.adjustPlan({ reasonZh: "这周忙，每天改成 35 分钟，加强写作" }, () => {}, true);
      assert.equal(service.getPlan().revision, old.revision);
      const edited = await service.adjustPlan({ reasonZh: "这周忙，每天改成 35 分钟，加强写作" });
      assert.equal(edited.id, old.id);
      assert.notEqual(edited.revision, old.revision);
      assert.deepEqual(edited.days.slice(0, 10), old.days.slice(0, 10));
      assert.deepEqual(edited.days[10].tasks.map((t) => t.titleZh), preview.days[10].tasks.map((t) => t.titleZh));
      assert.equal(edited.days[10].tasks.find((task) => task.id === done.id)?.status, "done");
      assert.equal(edited.days[11].budgetMinutes, 35);
      assert.equal(edited.days[15].budgetMinutes, 65);
      assert.ok(edited.days.slice(10).some((day) => day.tasks.some((task) => task.kind === "review" && task.target.reviewResultId)));
    } else {
      const mock = tasks.find((task) => task.kind === "mock");
      if (mock) {
        write(mock, nowOn(day, 20), .4);
        assert.equal(service.today().tasks.find((task) => task.id === mock.id)?.status, "partial");
      }
      for (const task of tasks) write(task, nowOn(day, 20, 30));
      assert.ok(service.today().tasks.every((task) => task.status === "done"));
    }
    const post = service.today();
    observations.push({ day, done: post.tasks.filter((task) => task.status === "done").length, pace: post.pace.status, streak: post.streak });
  }
  const message = await service.dailyMessage();
  assert.equal(message.source, "rules");
  assert.deepEqual(await service.dailyMessage(), message);
  const restarted = new CoachService(backend, { clock: () => now });
  assert.deepEqual(restarted.getPlan(), service.getPlan());
  assert.deepEqual(await restarted.dailyMessage(), message);
  assert.ok(observations.some((item) => item.pace === "ahead"));
  assert.ok(observations.some((item) => item.pace === "behind"));
  assert.ok(observations.some((item) => item.pace === "on_track"));
  assert.ok(Object.keys(service.getPlan().estimatedCurrentBand ?? {}).length === 0 || !baseProfile.currentBand);
  console.log("PASS 30 天模拟", JSON.stringify(observations.filter(({ day }) => [1, 2, 3, 5, 11, 30].includes(day))));
  return { write, catalog };
}

async function validateRetry(backend) {
  const initial = backend.ai.upstream.chat;
  const initialConfig = backend.ai.upstream.getBankConfig;
  const date = nowOn(1, 12);
  const coach = new CoachService(backend, { clock: () => date });
  backend.ai.upstream.getBankConfig = () => ({ sourceUrl: "http://127.0.0.1:18780", accessCode: "test-only" });
  let count = 0;
  backend.ai.upstream.chat = async (_config, options) => {
    count++;
    if (count === 1) return { text: '{"phases":[]}' };
    const { from, to } = JSON.parse(options.messages[1].content);
    const valid = { summaryZh: "围绕薄弱题型复盘", phases: [{ name: "专项", from, to, goalZh: "练习并复盘",
      focus: { reading: 20, listening: 20, writing: 30, speaking: 20, vocab: 10 } }],
      milestones: [{ date: to, titleZh: "检查练习日志" }] };
    return { text: "计划如下\n```json\n" + JSON.stringify(valid) + "\n```" };
  };
  try {
    assert.equal(adjustmentOptions("下周写作提至每天45分钟，总预算维持80分钟/天", "2026-12-11", 80).minutes, 80);
    assert.equal(adjustmentOptions("下周写作提至每天45分钟", "2026-12-11", 80).minutes, null);
    assert.equal(adjustmentOptions("2026-12-08 起连续 7 天每天仅 25 分钟", "2026-12-08", 55).end, "2026-12-14");
    assert.equal(adjustmentOptions("优先听力，每日时长从65分钟降为50分钟", "2026-12-14", 65).minutes, 50);
    assert.equal(parseStrategy('{"summaryZh":"错","phases": [],"milestones":[]}', { from: "2026-11-01", to: "2026-11-05" }), null);
    const recovered = await coach.generatePlan({ useAi: true });
    assert.equal(recovered.strategyAttempts, 2);
    assert.equal(recovered.strategySource, "ai");
    assert.equal(count, 2);
    count = 0;
    backend.ai.upstream.chat = async () => { count++; return { text: "{}" }; };
    const fallback = await coach.generatePlan({ useAi: true });
    assert.equal(fallback.strategySource, "rules");
    assert.equal(fallback.strategyFallbackCode, "COACH_INVALID_STRATEGY");
    assert.equal(count, 2);
  } finally {
    backend.ai.upstream.chat = initial;
    backend.ai.upstream.getBankConfig = initialConfig;
  }
  console.log("PASS 策略严格校验、围栏解析、一次重试和规则回退");
}

async function verifyDiagnosis(instance, { write, catalog }) {
  const { backend } = instance;
  const now = new Date(2026, 11, 2, 9);
  const coach = new CoachService(backend, { clock: () => now });
  const diag = coach.diagnostic;
  assert.equal(diag.startDiagnostic({ readOnly: true }), null);
  const session = diag.startDiagnostic();
  assert.equal(diag.startDiagnostic().id, session.id);
  assert.deepEqual(session.steps.map((s) => s.kind), ["listening", "reading", "writing", "speaking"]);
  const required = session.tasks.filter((t) => !t.optional);
  assert.deepEqual(required.map((t) => t.target.compose.selections.length), [4, 3]);
  const entry = (suffix, payload) => fetch(`http://127.0.0.1:${instance.server.address().port}/api/practice/v1/${suffix}`, {
    method: "POST", headers: { ...localAccessHeaders(), "Content-Type": "application/json" }, body: JSON.stringify(payload)
  }).then((r) => r.json()).then((r) => { assert.equal(String(r.code), "200"); return r.data; });
  const gradeAt = new Date(2026, 11, 2, 10);
  for (const task of required) {
    const { channel, selections } = task.target.compose;
    const comp = await entry("mixed-practice/manual-compositions", { channel, selections });
    const parts = task.target.unitIds.flatMap((id) => {
      const answers = backend.getAnswers(id);
      return backend.getExam(id).parts.map((part) => ({ id: part.id, groups: part.groups.map((group) => ({
        questions: group.questions.map((q, i) => ({ qNumber: q.qNumber, userAnswer: i % 3 ? "" :
          answers.byQuestionId[q.id]?.alternatives[0] ?? answers.byNumber[q.qNumber]?.alternatives[0] ?? "" }))
      })) }));
    });
    const completed = await entry(`mixed-practice/compositions/${comp.compositionId}/attempts`, { channel, parts });
    const touch = backend.db.prepare("UPDATE attempts SET created_at=?, elapsed_seconds=? WHERE id=?");
    touch.run(gradeAt.toISOString(), channel === "reading" ? 3800 : 1600, completed.attemptId);
    for (const child of completed.children) touch.run(gradeAt.toISOString(), 100, child.resultId);
  }
  const hasWriting = session.tasks.find((task) => task.kind === "writing");
  write(hasWriting, gradeAt);
  write(session.tasks.find((task) => task.kind === "speaking"), gradeAt);
  backend.kvSet("ui:writing-history", [{ at: gradeAt.toISOString(), attemptId: "fixture-writing", band: 6.5 }]);
  backend.kvSet("ui:writing-grade:fixture-writing", { overallBand: 6.5, scores: {
    taskResponse: 6, coherenceAndCohesion: 7, lexicalResource: 6.5, grammaticalRangeAndAccuracy: 6.5
  } });
  backend.kvSet("ui:speaking-history", [{ at: gradeAt.toISOString(), question: "Fixture", band: 6,
    grade: { overallBand: 6, scores: { pronunciation: null, lexicalResource: 6, fluencyAndCoherence: 5.5 } } }]);
  now.setHours(12);
  const stored = backend.kvGet("coach:diagnostic");
  const readOnly = diag.startDiagnostic({ readOnly: true, restart: true });
  assert.equal(readOnly.id, session.id);
  assert.equal(readOnly.status, "done");
  assert.deepEqual(backend.kvGet("coach:diagnostic"), stored);
  const analysis = diag.profileAnalysis();
  assert.equal(analysis.diagnostic.status, "done");
  assert.ok(analysis.diagnostic.steps.every((step) => step.done));
  assert.ok(analysis.questions >= 70 && analysis.bands.length === 4 && analysis.overall.band != null);
  assert.equal(analysis.bands.find((b) => b.skill === "writing").band, 6.5);
  assert.ok(analysis.criteria.some((row) => row.key === "taskResponse" && row.avg === 6));
  assert.ok(!analysis.criteria.some((row) => row.key === "pronunciation"));
  assert.ok(analysis.types.some((row) => row.key === "judgment_true_false_not_given" && row.wrongRefs.length));
  const wrongRefs = analysis.types.flatMap((row) => row.wrongRefs);
  assert.ok(wrongRefs.every((ref) => ref.title && ref.titleZh && ref.title !== ref.unitId));
  const catalogRefs = wrongRefs.filter((ref) => backend.unitMeta(ref.unitId)?.title);
  assert.ok(catalogRefs.length);
  for (const ref of catalogRefs) {
    const meta = backend.unitMeta(ref.unitId);
    assert.equal(ref.title, (backend.getExam(ref.unitId)?.title || meta.title).trim());
    if (/\p{Script=Han}/u.test(meta.titleZh ?? "")) assert.equal(ref.titleZh, meta.titleZh.trim());
  }
  assert.ok(analysis.causes.some((row) => row.key === "blank"));
  assert.ok(analysis.parts.some((row) => row.part === "Part 4" && row.channel === "listening"));
  assert.ok(analysis.timing.some((row) => row.channel === "reading" && row.overtime >= 1 && row.secPerQ > 0));
  const type = analysis.weaknesses.find((row) => row.practicable);
  const practice = diag.practiceByType({ questionType: type.questionType, count: 6 });
  assert.equal(practice.questions.length, 6);
  assert.ok(practice.questions.every((question) => question.questionType === type.questionType && question.questionId && question.href));
  assert.equal(new Set(practice.items.map((item) => item.unitId)).size, practice.items.length);
  assert.throws(() => diag.practiceByType({ questionType: "__proto__" }), { code: "COACH_INVALID_PRACTICE_TYPE" });

  assert.equal(classifyQuestion("reading", { type: "map" }), "information_matching");
  assert.equal(classifyQuestion("listening", { type: "fill-in-the-blank", title: "Complete the table" }), "table_completion");
  assert.equal(classifyQuestion("reading", { type: "single-choice", questionSubtype: "judgment_yes_no_not_given" }), "judgment_yes_no_not_given");
  const fill = (given, right, group = {}, part = {}) => wrongCause("sentence_completion", group,
    { userAnswer: given, rightAnswer: right, sentenceIndex: 1 }, part);
  assert.equal(fill("book", "books"), "word_form");
  assert.equal(fill("enviroment", "environment"), "spelling");
  assert.equal(fill("three small boxes", "boxes", { title: "NO MORE THAN TWO WORDS" }), "word_limit");
  assert.equal(fill("window", "chair", {}, { articleJson: { segments: [{ sentences: [{ sentence_index: 2, text: "There is a window." }] }] } }), "nearby_word");
  assert.equal(wrongCause("multiple-choice", { questions: [{ state: "1" }] }, { userAnswer: "A", rightAnswer: "B" }, {}), "multi_partial");

  const report = await diag.primeReport();
  assert.equal(report.source, "rule");
  assert.deepEqual(await diag.diagnosisReport(), report);
  const fresh = new Date(2026, 11, 2, 13);
  for (let n = 0; n < 3; n++) write(required[n % 2], fresh);
  now.setHours(14);
  const updated = diag.profileAnalysis();
  assert.notEqual(updated.revision, analysis.revision);
  assert.equal(updated.update.setsSince, 3);
  assert.equal(updated.update.due, true);
  const refresh = await diag.diagnosisReport();
  assert.notEqual(refresh.revision, report.revision);
  assert.equal(diag.profileAnalysis().update.due, false);
  const profile = coach.saveProfile({ ...baseProfile, weakAreas: [], currentBand: { listening: 8, reading: 8 } });
  const plan = await coach.generatePlan({ useAi: false });
  validatePlan(plan, profile, catalog);
  assert.ok(plan.weakAreas.length && plan.priorityTypes.length && coach.today().weeklyFocusZh);
  assert.ok(plan.days.some((day) => day.tasks.some((task) => task.target.questionType)));
  assert.equal(plan.estimatedCurrentBand.writing, 6.5);
  assert.notEqual(plan.estimatedCurrentBand.listening, 8);
  assert.notEqual(diag.startDiagnostic().id, session.id);
  console.log("PASS 诊断", JSON.stringify({ graded: analysis.questions, types: analysis.types.length, causes: analysis.causes.length,
    steps: analysis.diagnostic.steps.map(({ key, done }) => [key, done]), drillQuestions: practice.questions.length,
    priority: coach.today().weeklyFocusZh, updateAfterSets: updated.update.setsSince }));
}

async function verifyIpc(backend) {
  backend.kvSet("coach:profile", { ...backend.kvGet("coach:profile"), reminderTime: null });
  registerTrainerBridge();
  const win = new BrowserWindow({
    show: false, width: 864, height: 680, webPreferences: {
      contextIsolation: true, sandbox: false, offscreen: true, backgroundThrottling: false,
      preload: fileURLToPath(new URL("../../../preload/index.cjs", import.meta.url))
    }
  });
  try {
    const markup = '<meta charset="utf-8"><title>学习计划接口验证</title><style>body{background:#f5f4ed;color:#262624;font:18px system-ui;margin:36px}h1{font-size:27px}pre{padding:20px;background:white;white-space:pre-wrap;line-height:1.65}</style><h1>雅思训练 · 学习计划接口验证</h1><pre id="out"></pre>';
    const probe = path.join(profileDir, "coach-ipc.html");
    fs.writeFileSync(probe, markup);
    await bounded("加载 IPC 测试页", win.loadFile(probe));
    const actual = await bounded("执行 IPC 测试", win.webContents.executeJavaScript(`(async () => {
      const c = window.trainer.coach;
      const stages = [];
      const off = c.onPlanProgress(stage => stages.push(stage));
      const profile = await c.saveProfile(${JSON.stringify({ ...baseProfile, reminderTime: null })});
      const plan = await c.generatePlan({useAi:false});
      off();
      const today = await c.today();
      const message = await c.dailyMessage({});
      const error = await c.chat.send("测试");
      const analysis = await c.profileAnalysis();
      const history = await c.scoreHistory({from:"2026-12-02", to:"2026-12-02", bucket:"week"});
      const historyError = await c.scoreHistory({from:"2026-12-02", to:"2026-12-02", bucket:"day"});
      const diagnostic = await c.startDiagnostic({writing:false,speaking:false});
      const diagnosisReport = await c.diagnosisReport({force:true});
      const drill = await c.practiceByType({questionType:"reading:judgment_true_false_not_given", count:3});
      return { profile, plan, today, message, error, stages, analysis, history, historyError, diagnostic, diagnosisReport, drill, speaking: (await window.trainer.speaking.topics()).length };
    })()`));
    assert.equal(actual.profile.targetBand.overall, 7);
    assert.ok(actual.plan.days.length === 35 && actual.today.tasks.length > 0);
    assert.ok(actual.speaking > 0);
    assert.equal(actual.message.source, "rules");
    assert.ok(aiSetupRequired(actual.error), actual.error.code);
    assert.ok(actual.stages.length >= 3);
    assert.equal(actual.analysis.bands.length, 4);
    assert.equal(actual.history.weeks.length, 1);
    const [week] = actual.history.weeks;
    assert.equal(week.asOf, "2026-12-02");
    assert.equal(week.writing.band, 6.5);
    assert.equal(week.speaking.band, 6);
    assert.ok(week.listening.questions && week.reading.questions && week.overall != null);
    assert.equal(actual.historyError.code, "COACH_INVALID_SCORE_HISTORY");
    assert.equal(actual.historyError.status, 400);
    assert.equal(actual.diagnostic.steps.filter((step) => !step.optional).length, 2);
    assert.equal(actual.diagnosisReport.source, "rule");
    assert.equal(actual.drill.questions.length, 3);
    const mockApp = new EventEmitter();
    const handlers = new Map();
    let notification, destination, shown = 0, restored = 0;
    const fakeWin = {
      isMinimized: () => true, restore: () => restored++, show: () => {}, focus: () => {}, isDestroyed: () => false,
      webContents: { getURL: () => "file:///demo/index.html#/library", isLoadingMainFrame: () => false,
        loadURL: async (url) => { destination = url; } }
    };
    class FakeNotification extends EventEmitter {
      static isSupported() { return true; }
      show() { notification = this; shown++; }
    }
    const reminderBackend = Object.create(backend);
    reminderBackend.kvGet = (key, fallback) => key === "coach:profile"
      ? { ...actual.profile, reminderTime: "00:00" } : backend.kvGet(key, fallback);
    registerCoachBridge({
      app: mockApp, ipcMain: { handle: (key, handler) => handlers.set(key, handler) },
      BrowserWindow: { getAllWindows: () => [fakeWin], getFocusedWindow: () => fakeWin }, Notification: FakeNotification
    }, () => reminderBackend);
    mockApp.emit("browser-window-created");
    mockApp.emit("browser-window-created");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(shown, 1);
    notification.emit("click");
    assert.equal(new URL(destination).hash, "#/today");
    assert.equal(restored, 1);
    mockApp.emit("will-quit");

    if (process.env.COACH_TEST_SCREENSHOT) {
      const report = [
        "真实 Electron preload → 主进程 → 本地 SQLite", "",
        `生成 ${actual.plan.days.length} 天 · 今日 ${actual.today.tasks.length} 项 · 口语题库 ${actual.speaking} 个话题`,
        ...actual.stages.map((stage) => "✓ " + stage), "",
        `规则督学：${actual.message.text}`, "",
        `画像：${actual.analysis.questions} 道已判题 · ${actual.analysis.types.length} 类题型 · 专项返回 ${actual.drill.questions.length} 道题`,
        `未配置 AI：${actual.error.code}`,
        `模拟通知：同日只发一次，点击打开 ${new URL(destination).hash}`
      ].join("\n");
      await win.webContents.executeJavaScript(`document.getElementById("out").textContent = ${JSON.stringify(report)}`);
      await bounded("等待验证页绘制", win.webContents.executeJavaScript(
        "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))"
      ));
      await delay(250);
      const png = await bounded("采集 IPC 验证截图", win.webContents.capturePage());
      assert.ok(!png.isEmpty());
      fs.writeFileSync(process.env.COACH_TEST_SCREENSHOT, png.toPNG());
    }
  } finally { win.destroy(); }
  console.log("PASS Electron contextBridge、可取消订阅、规则消息、结构化错误和提醒跳转");
}

async function verifyMicrophone() {
  const ui = new URL("../../../../ui/index.html#/speaking", import.meta.url).href;
  const frame = { url: ui };
  const event = { senderFrame: frame, sender: { mainFrame: frame } };
  const opened = [];
  const setup = (platform, systemPreferences) => {
    const handlers = {};
    let media, check;
    registerMicrophoneAccess({ ipcMain: { handle: (channel, handler) => { handlers[channel] = handler; } },
      session: { defaultSession: { setPermissionRequestHandler: (handler) => { media = handler; },
        setPermissionCheckHandler: (handler) => { check = handler; } } }, systemPreferences,
      shell: { openExternal: async (url) => { opened.push(url); } } }, platform);
    return { invoke: handlers["trainer:speaking-request-microphone-access"], settings: handlers["trainer:speaking-open-microphone-settings"], media, check };
  };
  const linux = setup("linux", {});
  assert.equal((await linux.invoke(event)).status, "not-applicable");
  assert.equal((await linux.settings(event)).status, "unsupported");
  assert.equal(linux.media, undefined);
  let status = "not-determined";
  let calls = 0;
  let settle;
  const mac = setup("darwin", {
    getMediaAccessStatus: () => status,
    askForMediaAccess: (kind) => {
      assert.equal(kind, "microphone");
      calls++;
      return new Promise((resolve) => { settle = resolve; });
    }
  });
  const details = { isMainFrame: true, requestingUrl: ui, mediaTypes: ["audio"] };
  const permission = (data) => new Promise((resolve) => mac.media(null, "media", resolve, data));
  assert.equal(mac.check(null, "media", "file://", { ...details, mediaType: "audio" }), false);
  assert.equal(await permission({ ...details, isMainFrame: false }), false);
  assert.equal(await permission({ ...details, mediaTypes: ["audio", "video"] }), false);
  assert.equal(await permission({ ...details, requestingUrl: "file:///other/ui/index.html" }), false);
  assert.equal((await mac.invoke({ ...event, senderFrame: { url: ui } })).status, "invalid-origin");
  const invoke = mac.invoke(event);
  const media = permission(details);
  assert.equal(calls, 1);
  status = "denied";
  settle(false);
  assert.deepEqual(await invoke, { granted: false, status: "denied", openSettings: true });
  assert.equal(await media, false);
  assert.equal((await mac.invoke(event)).status, "denied");
  status = "restricted";
  assert.deepEqual(await mac.invoke(event), { granted: false, status: "restricted", openSettings: false });
  status = "granted";
  assert.equal(mac.check(null, "media", "file://", { ...details, mediaType: "audio" }), true);
  assert.equal(mac.check(null, "media", "file://", { ...details, mediaType: "video" }), false);
  assert.equal(await permission(details), true);
  assert.equal(calls, 1);
  assert.equal((await mac.settings({ ...event, senderFrame: { url: ui } })).status, "invalid-origin");
  assert.deepEqual(await mac.settings(event), { ok: true, status: "opened" });
  assert.equal(opened.length, 1);
  assert.match(opened[0], /^x-apple\.systempreferences:.*Privacy_Microphone$/);
  console.log("PASS 麦克风系统授权、并发合并、拒绝状态、来源限制、打开系统设置和 Linux 行为");
}

async function live(backend, { write, catalog }) {
  if (process.env.COACH_TEST_DEEPSEEK !== "1") return;
  const previousConfig = backend.ai.upstream.getBankConfig;
  const accessCode = fs.readFileSync(path.join(os.homedir(), ".config/jfxz/bank-access-code"), "utf8").trim();
  assert.ok(accessCode, "题库访问码文件必须有内容");
  backend.ai.upstream.getBankConfig = () => ({ sourceUrl: "http://127.0.0.1:18780", accessCode });
  assert.equal((await backend.ai.upstream.status()).status, "ready");
  const results = [];
  try {
    async function retryTransient(label, run) {
      try { return await run(); } catch (error) {
        if (!["AI_UNAVAILABLE", "AI_UPSTREAM_NETWORK", "AI_TIMEOUT", "AI_RATE_LIMITED"].includes(error.code)) throw error;
        console.log("LIVE RETRY", label, error.code);
        await delay(Math.min(10, Math.max(2, error.data?.retryAfter || 2)) * 1000);
        return run();
      }
    }
    const scenarios = [
      { profile: { dailyMinutes: 55, prepWeeks: 4, weakAreas: ["阅读判断题", "口语流利度"] },
        chat: "这周工作忙，接下来每天只有 25 分钟。请给一个计划调整建议，让我可以点按钮应用。" },
      { profile: { dailyMinutes: 80, prepWeeks: 3, weakAreas: ["写作 Task 2 议论文"] },
        chat: "我下周想加强写作 Task 2，每天安排 45 分钟，给一个明确的调整方案。" },
      { profile: { dailyMinutes: 65, prepWeeks: 5, weakAreas: ["听力地图题", "词汇量"] },
        chat: "我最近总错听力地图题，希望剩余备考优先训练听力和复盘，每天 50 分钟，请建议调整计划。" }
    ];
    for (const [i, scenario] of scenarios.entries()) {
      if (process.env.COACH_TEST_CASE && Number(process.env.COACH_TEST_CASE) !== i + 1) continue;
      const day = 7 + 3 * i;
      const when = (offset, hour) => new Date(2026, 11, day + offset, hour);
      let now = when(0, 21);
      const coach = new CoachService(backend, { clock: () => now });
      const profile = coach.saveProfile({ ...baseProfile, ...scenario.profile });
      const plan = await coach.generatePlan({ useAi: true });
      validatePlan(plan, profile, catalog);
      console.log("LIVE PLAN", i + 1, plan.strategySource, plan.strategyAttempts, plan.strategyFallbackCode ?? "", plan.strategy.summaryZh);
      const yesterday = plan.days[0];
      for (const task of yesterday.tasks.slice(0, 2)) write(task, when(0, 20));
      coach.today();
      now = when(1, 21);
      let streamedDaily = "";
      const daily = await coach.dailyMessage({ force: true }, (chunk) => { streamedDaily += chunk; });
      assert.deepEqual(await coach.dailyMessage(), daily);
      assert.ok(daily.source !== "ai" || streamedDaily.trim() === daily.text);
      console.log("LIVE DAILY", i + 1, daily.source, daily.text);
      coach.chatClear();
      let streamedChat = "";
      const reply = await retryTransient(`chat ${i + 1}`, () => {
        streamedChat = "";
        return coach.chatSend(scenario.chat, (chunk) => { streamedChat += chunk; });
      });
      assert.equal(streamedChat.trim(), reply.text);
      assert.ok(!streamedChat.includes("<PLAN_ADJUSTMENT>"));
      assert.ok(/\p{Script=Han}/u.test(reply.text));
      assert.deepEqual(new CoachService(backend, { clock: () => now }).chatHistory().at(-1), reply);
      console.log("LIVE CHAT", i + 1, reply.text, JSON.stringify(reply.proposal ?? null));
      let adjusted = false;
      if (reply.proposal) {
        if (i === 1 && process.env.COACH_TEST_CASE === "2") {
          const check = adjustmentOptions(reply.proposal.reasonZh, localDate(now), profile.dailyMinutes);
          assert.ok(check.minutes == null || check.minutes <= profile.dailyMinutes, "只加强写作时，日总时长不得增加");
        }
        const prev = coach.getPlan();
        const preview = await coach.adjustPlan(reply.proposal, () => {}, true);
        assert.equal(coach.getPlan().revision, prev.revision);
        const updated = await coach.adjustPlan(reply.proposal);
        assert.equal(updated.id, prev.id);
        assert.deepEqual(updated.days[0], prev.days[0]);
        assert.equal(updated.strategy.summaryZh, preview.strategy.summaryZh);
        assert.equal(coach.chatHistory().at(-1).applied, true);
        adjusted = true;
        console.log("LIVE APPLY", i + 1, updated.strategySource, updated.strategyAttempts, "保留历史且已应用建议");
      }
      results.push({ aiPlan: plan.strategySource === "ai", first: plan.strategyAttempts === 1 && plan.strategySource === "ai",
        aiDaily: daily.source === "ai", proposal: !!reply.proposal, adjusted });
    }
    console.log("LIVE TOTAL", JSON.stringify(results));
    assert.equal(results.length, process.env.COACH_TEST_CASE ? 1 : 3);
    assert.ok(results.every((r) => r.aiPlan && r.aiDaily && r.proposal && r.adjusted));
    if (process.env.COACH_TEST_CASE) return;
    const coach = new CoachService(backend, { clock: () => new Date(2026, 11, 15, 21) });
    let streamedDiagnosis = "";
    let report = await coach.diagnostic.diagnosisReport({ force: true }, (chunk) => { streamedDiagnosis += chunk; });
    if (report.source !== "ai") {
      console.log("LIVE RETRY diagnosis", "规则回退");
      await delay(2000);
      streamedDiagnosis = "";
      report = await coach.diagnostic.diagnosisReport({ force: true }, (chunk) => { streamedDiagnosis += chunk; });
    }
    assert.equal(report.source, "ai");
    assert.equal(streamedDiagnosis.trim(), report.text);
    assert.deepEqual(await coach.diagnostic.diagnosisReport(), report);
    assert.ok(report.practice.some((row) => row.items.length));
    console.log("LIVE DIAGNOSIS", report.source, report.text);
  } finally {
    backend.ai.upstream.getBankConfig = previousConfig;
  }
}

app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  let instance;
  try {
    instance = await startLocalBackend({ app });
    assert.ok(instance.ok);
    const fixture = await simulate(instance.backend);
    await validateRetry(instance.backend);
    await verifyDiagnosis(instance, fixture);
    await verifyIpc(instance.backend);
    await verifyMicrophone();
    await live(instance.backend, fixture);
    console.log("PASS coach backend");
  } catch (error) {
    console.error("FAIL coach backend", error.stack);
    process.exitCode = 1;
  } finally {
    if (instance) {
      instance.server.closeAllConnections();
      await new Promise((resolve) => instance.server.close(resolve));
      instance.backend.db.close();
    }
    fs.rmSync(profileDir, { recursive: true, force: true });
    app.exit(process.exitCode ?? 0);
  }
});
