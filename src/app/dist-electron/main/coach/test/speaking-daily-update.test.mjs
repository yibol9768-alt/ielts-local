import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { initLearningDb, LearningCore } from "../../learningCore.js";
import { PackStore } from "../../pack/store.js";
import { initSpeakingDb, saveSpeakingAnswer, writeSpeakingKv } from "../../speakingStore.js";
import { initVocabDb } from "../../vocabStore.js";
import { allowedFile } from "../../backend/package.js";
import { CoachService } from "../service.js";
import { addDays, localDate } from "../strategy.js";

const DAY1 = "2026-12-07";
const DAY2 = "2026-12-08";
const DAY3 = "2026-12-09";
const at = (day, hour = "10") => new Date(`${day}T${hour}:00:00`).toISOString();
const uuid = (n) => `aaaaaaaa-bbbb-4ccc-8ddd-${String(n).padStart(12, "0")}`;

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

function makeStarterPack(packsDir) {
  const dir = path.join(packsDir, "starter-mock-1");
  writeJson(path.join(dir, "manifest.json"), { packId: "starter-mock-1", name: "入门模考 · 第 1 套", version: "4" });
  writeJson(path.join(dir, "content/speaking/set-1.json"), {
    part1: [
      { topic: "Your home", topicZh: "你的住所", questions: ["Where do you live?", "What do you like about your home?"] },
      { topic: "Daily routines", topicZh: "日常作息", questions: ["What part of your day do you enjoy?", "Do you have a fixed routine?"] }
    ],
    part2: {
      topic: "Describe a useful skill you learned",
      topicZh: "描述你学到的一项实用技能",
      bullets: ["You should say:", "what the skill is", "when you learned it"],
      followUp: "Would you teach it to others?"
    },
    part3: [
      { theme: "Community skills", themeZh: "社区技能", questions: ["Why learn from neighbours?", "Should schools teach practical skills?"] }
    ]
  });
  writeJson(path.join(dir, "content/catalog/album-units/r.json"), {
    albumId: "r",
    units: [1, 2, 3].map((i) => ({ id: `r-${i}`, title: `Reading ${i}`, channel: "reading", mixedSlot: `P${i}`, partId: `rp-${i}`, mixedSelectable: true }))
  });
  writeJson(path.join(dir, "content/catalog/album-units/l.json"), {
    albumId: "l",
    units: [1, 2, 3, 4].map((i) => ({ id: `l-${i}`, title: `Listening ${i}`, channel: "listening", mixedSlot: `P${i}`, partId: `lp-${i}`, mixedSelectable: true }))
  });
  for (const id of ["r-1", "r-2", "r-3", "l-1", "l-2", "l-3", "l-4"]) {
    writeJson(path.join(dir, `content/units/${id}.json`), { id, channel: id.startsWith("r") ? "reading" : "listening", parts: [] });
  }
  writeJson(path.join(dir, "content/writing/album-units/w.json"), {
    albumId: "w",
    units: [1, 2].map((i) => ({ id: `w-${i}`, title: `Writing ${i}`, channel: "writing", writingTaskType: i === 1 ? "task1_line" : "task2_opinion" }))
  });
  for (const id of ["w-1", "w-2"]) {
    writeJson(path.join(dir, `content/writing/units/${id}.json`), { id, title: id });
  }
}

function makeTopicPacks(packsDir, countPerPart = 12) {
  const p1Dir = path.join(packsDir, "speaking-part1");
  writeJson(path.join(p1Dir, "manifest.json"), { packId: "speaking-part1", name: "口语 · Part 1 话题", version: "8" });
  writeJson(path.join(p1Dir, "content/speaking/topics.json"), {
    topics: Array.from({ length: countPerPart }, (_, i) => ({
      id: `p1-topic-${String(i + 1).padStart(2, "0")}`,
      part: 1,
      title: `Topic ${i + 1}`,
      titleZh: `Part 1 话题 ${i + 1}`,
      questions: [
        { id: `p1-${i + 1}-q1`, text: `Question 1 for topic ${i + 1}?` },
        { id: `p1-${i + 1}-q2`, text: `Question 2 for topic ${i + 1}?` }
      ]
    }))
  });

  const p2Dir = path.join(packsDir, "speaking-part2-3");
  writeJson(path.join(p2Dir, "manifest.json"), { packId: "speaking-part2-3", name: "口语 · Part 2 与 Part 3 题卡", version: "9" });
  writeJson(path.join(p2Dir, "content/speaking/topics.json"), {
    topics: Array.from({ length: countPerPart }, (_, i) => ({
      id: `p2-card-${String(i + 1).padStart(2, "0")}`,
      part: 2,
      title: `Card ${i + 1}`,
      titleZh: `Part 2 题卡 ${i + 1}`,
      cueCard: { prompt: `Describe experience ${i + 1}`, bullets: ["You should say:", "what it was"] },
      part3: [
        { id: `p3-${i + 1}-q1`, text: `Discussion 1 for card ${i + 1}?` },
        { id: `p3-${i + 1}-q2`, text: `Discussion 2 for card ${i + 1}?` }
      ]
    }))
  });
}

function createFixture(t, { withTopics = true, initialDay = DAY1, downloadPacks = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jfxz-spk-daily-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const packsDir = path.join(dir, "packs");
  makeStarterPack(packsDir);
  const reg = [{ packId: "starter-mock-1", name: "入门模考 · 第 1 套", version: "4", enabled: true }];
  if (withTopics) {
    makeTopicPacks(packsDir, 15);
    reg.push(
      { packId: "speaking-part1", name: "口语 · Part 1 话题", version: "8", enabled: true },
      { packId: "speaking-part2-3", name: "口语 · Part 2 与 Part 3 题卡", version: "9", enabled: true }
    );
  }
  writeJson(path.join(packsDir, "registry.json"), { version: 1, packs: reg });

  const backend = new LearningCore("test");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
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

  let now = new Date(at(initialDay, "09"));
  const coach = new CoachService(backend, {
    clock: () => new Date(now),
    getDownloadPacks: downloadPacks ? async () => downloadPacks : undefined
  });
  coach.saveProfile({
    targetBand: { overall: 7 }, currentBand: { overall: 6 },
    prepWeeks: 2, dailyMinutes: 90, studyDays: [0, 1, 2, 3, 4, 5, 6]
  });

  function installTopicPacks() {
    makeTopicPacks(packsDir, 15);
    const cur = backend.packs.readRegistry();
    cur.packs.push(
      { packId: "speaking-part1", name: "口语 · Part 1 话题", version: "8", enabled: true },
      { packId: "speaking-part2-3", name: "口语 · Part 2 与 Part 3 题卡", version: "9", enabled: true }
    );
    backend.packs.writeRegistry(cur);
    backend.packs.load();
  }

  return {
    backend,
    coach,
    setClock: (day, hour = "09") => { now = new Date(at(day, hour)); },
    installTopicPacks
  };
}

test("热更新白名单包含所有改动的 coach 模块", () => {
  for (const file of ["coach/progress.js", "coach/schedule.js", "coach/service.js"]) {
    assert.equal(allowedFile(file), true, `${file} must be allowed in backend hot-update zip`);
  }
});

test("装完整口语话题包时，连续 14 天排课口语任务每天不重样且结构完整", async (t) => {
  const { coach } = createFixture(t, { withTopics: true });
  const plan = await coach.generatePlan({ useAi: false });
  assert.equal(plan.days.length, 14);
  const speakingTasks = plan.days.flatMap((d) => d.tasks.filter((task) => task.kind === "speaking").map((task) => ({ date: d.date, task })));
  assert.ok(speakingTasks.length >= 10, `expected >=10 speaking tasks over 14 days, got ${speakingTasks.length}`);
  const ids = speakingTasks.map(({ task }) => task.target.speakingSetId ?? task.target.speakingTopicId);
  assert.equal(new Set(ids).size, ids.length, `speaking tasks must not repeat across 14 days: ${ids.join(", ")}`);
  assert.ok(ids.some((id) => id.startsWith("p1-")), "should schedule Part 1 topics");
  assert.ok(ids.some((id) => id.startsWith("p2-")), "should schedule Part 2&3 cue cards");
  for (const { task } of speakingTasks) {
    assert.ok(Array.isArray(task.target.speakingQuestions) && task.target.speakingQuestions.length > 0);
  }
});

test("仅装入门包时，连续 14 天排课不会每天重复排 starter-mock-1:set-1，并提示可装口语题包", async (t) => {
  const downloadPacks = [
    { id: "speaking-part1", category: "口语", unitCount: 85, sha256: "a".repeat(64) },
    { id: "speaking-part2-3", category: "口语", unitCount: 105, sha256: "b".repeat(64) }
  ];
  const { coach, setClock, installTopicPacks } = createFixture(t, { withTopics: false, downloadPacks });
  const plan = await coach.generatePlan({ useAi: false });
  const speakingTasks = plan.days.flatMap((d) => d.tasks.filter((task) => task.kind === "speaking"));
  assert.equal(speakingTasks.length, 1, "starter set should be scheduled at most once across 14 days");
  assert.equal(speakingTasks[0].target.speakingSetId, "starter-mock-1:set-1");

  // 切到第 2 天：不会重复排入门套题，并且提示题包页还有 190 篇可装
  setClock(DAY2, "10");
  const day2 = await coach.refreshToday();
  assert.ok(day2.tasks.every((task) => task.target?.speakingSetId !== "starter-mock-1:set-1"));
  assert.equal(day2.downloadableExamCount, 190);
  assert.match(day2.materialNoticeZh, /190 篇/);

  // 装好口语话题包后：自动/补题后第 2 天立刻出现新的口语话题（todo 状态）
  installTopicPacks();
  const afterInstall = coach.today();
  const day2Speaking = afterInstall.tasks.find((task) => task.kind === "speaking");
  assert.ok(day2Speaking, "installing topic packs should populate a speaking task on day 2");
  assert.equal(day2Speaking.status, "todo");
  assert.notEqual(day2Speaking.target.speakingSetId, "starter-mock-1:set-1");
});

test("第 1 天完成口语（应用内作答 / 贴回 ChatGPT / 手动打勾）后，切到第 2 天是全新未完成口语题且不误标绿勾", async (t) => {
  for (const mode of ["inapp", "chatgpt", "manual"]) {
    const { backend, coach, setClock } = createFixture(t, { withTopics: true });
    await coach.generatePlan({ useAi: false });
    const day1Speaking = coach.today().tasks.find((task) => task.kind === "speaking");
    assert.ok(day1Speaking, `mode=${mode}: day 1 should have a speaking task`);
    const day1Id = day1Speaking.target.speakingSetId ?? day1Speaking.target.speakingTopicId;

    setClock(DAY1, "15");
    if (mode === "inapp") {
      day1Speaking.target.speakingQuestions.forEach((q, idx) => {
        assert.ok(saveSpeakingAnswer(backend, {
          id: uuid(idx + 1), questionId: q.key, question: q.text, part: q.part || 1,
          topicId: day1Speaking.target.speakingSetId ? undefined : day1Speaking.target.speakingTopicId,
          setId: day1Speaking.target.speakingSetId,
          transcript: "This is my detailed spoken answer."
        }, new Date(at(DAY1, "15"))));
      });
    } else if (mode === "chatgpt") {
      const keys = day1Speaking.target.speakingQuestions.map((q) => q.key);
      const stamp = at(DAY1, "15");
      writeSpeakingKv(backend, "ui:speaking-history", [{
        at: stamp, part: 0, question: day1Speaking.titleZh, transcript: "", band: 6.5, source: "chatgpt",
        scope: { taskId: day1Speaking.id, topicId: day1Speaking.target.speakingTopicId, keys }
      }]);
      writeSpeakingKv(backend, "ui:speaking-practiced", Object.fromEntries(keys.map((k) => [k, { at: stamp, band: 6.5 }])));
    } else {
      coach.setTaskStatus({ id: day1Speaking.id, status: "done" });
    }

    assert.equal(coach.today().tasks.find((x) => x.id === day1Speaking.id).status, "done", `mode=${mode}: day 1 done`);

    setClock(DAY2, "09");
    const day2 = coach.today();
    const day2Speaking = day2.tasks.find((task) => task.kind === "speaking");
    assert.ok(day2Speaking, `mode=${mode}: day 2 should have a speaking task`);
    const day2Id = day2Speaking.target.speakingSetId ?? day2Speaking.target.speakingTopicId;
    assert.notEqual(day2Id, day1Id, `mode=${mode}: day 2 must not repeat day 1 speaking item`);
    assert.equal(day2Speaking.status, "todo", `mode=${mode}: day 2 must be fresh todo`);
    assert.equal(day2Speaking.doneRef, null);
  }
});

test("存量旧计划自愈：第 1 天与第 2/3 天都排了入门模考第 1 套且第 2 天被误标绿勾，进第 2 天保留历史、自动换新题且幂等", (t) => {
  const { backend, coach, setClock } = createFixture(t, { withTopics: true, initialDay: DAY2 });
  const setId = "starter-mock-1:set-1";
  const setQuestions = [
    { key: `${setId}:Where do you live?`, text: "Where do you live?", part: 1 },
    { key: `${setId}:Describe a useful skill you learned`, text: "Describe a useful skill you learned", part: 2 }
  ];
  const day1DoneAt = at(DAY1, "19");
  const oldPlan = {
    id: "legacy-plan-1",
    createdAt: at(DAY1, "08"),
    startDate: DAY1,
    endDate: addDays(DAY1, 6),
    revision: "old-rev-1",
    strategy: {
      summaryZh: "基础阶段推进。",
      phases: [{
        id: "p1", name: "基础", from: DAY1, to: addDays(DAY1, 6), goalZh: "打基础",
        focus: { listening: .25, reading: .25, writing: .25, speaking: .25, vocab: 0 }
      }],
      milestones: []
    },
    days: [
      {
        date: DAY1,
        budgetMinutes: 90,
        tasks: [
          {
            id: "d1-spk", kind: "speaking", titleZh: "入门模考 · 第 1 套 · 口语整套练习", minutes: 18,
            status: "done", plannedAt: at(DAY1, "08"), doneAt: day1DoneAt,
            doneRef: { kind: "speaking", recordIds: [uuid(101), uuid(102)] },
            target: { speakingTopicId: setId, speakingSetId: setId, speakingQuestions: setQuestions }
          },
          {
            id: "d1-r1", kind: "reading", titleZh: "Reading 1", minutes: 20, status: "done",
            plannedAt: at(DAY1, "08"), doneAt: day1DoneAt,
            target: { unitId: "r-1", albumId: "r", channel: "reading" }
          }
        ]
      },
      {
        date: DAY2,
        budgetMinutes: 90,
        tasks: [
          {
            // 模拟线上截图：第 2 天不仅重复排了入门第 1 套，还被第 1 天跨天误标成了 done
            id: "d2-spk-dup", kind: "speaking", titleZh: "入门模考 · 第 1 套 · 口语整套练习", minutes: 18,
            status: "done", plannedAt: at(DAY1, "08"), doneAt: day1DoneAt,
            doneRef: { kind: "speaking", recordIds: [uuid(101), uuid(102)] },
            target: { speakingTopicId: setId, speakingSetId: setId, speakingQuestions: setQuestions }
          },
          {
            id: "d2-l2", kind: "listening", titleZh: "Listening 2", minutes: 12, status: "todo",
            plannedAt: at(DAY1, "08"), target: { unitId: "l-2", albumId: "l", channel: "listening" }
          },
          {
            id: "d2-r3", kind: "reading", titleZh: "Reading 3", minutes: 20, status: "todo",
            plannedAt: at(DAY1, "08"), target: { unitId: "r-3", albumId: "r", channel: "reading" }
          },
          {
            id: "d2-w2", kind: "writing", titleZh: "Writing 2", minutes: 40, status: "todo",
            plannedAt: at(DAY1, "08"), target: { writingUnitId: "w-2", albumId: "w" }
          }
        ]
      },
      {
        date: DAY3,
        budgetMinutes: 90,
        tasks: [
          {
            id: "d3-spk-dup", kind: "speaking", titleZh: "入门模考 · 第 1 套 · 口语整套练习", minutes: 18,
            status: "todo", plannedAt: at(DAY1, "08"),
            target: { speakingTopicId: setId, speakingSetId: setId, speakingQuestions: setQuestions }
          },
          {
            id: "d3-l3", kind: "listening", titleZh: "Listening 3", minutes: 12, status: "todo",
            plannedAt: at(DAY1, "08"), target: { unitId: "l-3", albumId: "l", channel: "listening" }
          }
        ]
      }
    ]
  };
  backend.kvSet("coach:plan", oldPlan);
  setQuestions.forEach((q, idx) => {
    saveSpeakingAnswer(backend, {
      id: uuid(101 + idx), questionId: q.key, question: q.text, part: q.part, setId,
      transcript: "My day 1 answer."
    }, new Date(day1DoneAt));
  });

  setClock(DAY2, "10");
  const today = coach.today();
  const repairedPlan = coach.getPlan();

  // 1) 第 1 天历史记录原样保留，绝不篡改
  const day1Tasks = repairedPlan.days.find((d) => d.date === DAY1).tasks;
  assert.deepEqual(day1Tasks.map((x) => [x.id, x.status, x.doneAt]), [
    ["d1-spk", "done", day1DoneAt],
    ["d1-r1", "done", day1DoneAt]
  ]);

  // 2) 第 2 天口语任务已自动替换成未做过的新话题，且为 todo（开始状态）
  const d2Spk = today.tasks.find((x) => x.kind === "speaking");
  assert.ok(d2Spk, "day 2 must have a replacement speaking task");
  assert.notEqual(d2Spk.id, "d2-spk-dup");
  assert.notEqual(d2Spk.target.speakingSetId, setId);
  assert.notEqual(d2Spk.target.speakingTopicId, setId);
  assert.equal(d2Spk.status, "todo");
  assert.equal(d2Spk.doneRef, null);
  assert.ok(d2Spk.target.speakingQuestions.length > 0);
  // 第 2 天原本的其他学科任务保留
  assert.ok(today.tasks.some((x) => x.id === "d2-l2"));
  assert.ok(today.tasks.some((x) => x.id === "d2-r3"));
  assert.ok(today.tasks.some((x) => x.id === "d2-w2"));

  // 3) 第 3 天重复的 starter-mock-1:set-1 也同步换成新话题，且和第 2 天不同
  const d3Spk = repairedPlan.days.find((d) => d.date === DAY3).tasks.find((x) => x.kind === "speaking");
  assert.ok(d3Spk, "day 3 must have a replacement speaking task");
  assert.notEqual(d3Spk.target.speakingTopicId, setId);
  assert.notEqual(d3Spk.target.speakingTopicId, d2Spk.target.speakingTopicId);
  assert.equal(d3Spk.status, "todo");

  // 4) 幂等性：再次调用 today() 不再改 revision，也不再替换任务
  const revAfterFirstHeal = backend.kvGet("coach:plan").revision;
  assert.notEqual(revAfterFirstHeal, "old-rev-1");
  assert.ok(backend.kvGet("coach:plan").updatedAt);
  const todayAgain = coach.today();
  assert.equal(backend.kvGet("coach:plan").revision, revAfterFirstHeal);
  assert.deepEqual(todayAgain.tasks.map((x) => x.id), today.tasks.map((x) => x.id));
});

test("第 1 天手动打勾或取消勾选口语任务，不会把第 1 天口语记录串天归给第 2 天重复任务", (t) => {
  const { backend, coach, setClock } = createFixture(t, { withTopics: true, initialDay: DAY1 });
  const setId = "starter-mock-1:set-1";
  const qs = [{ key: `${setId}:Where do you live?`, text: "Where do you live?", part: 1 }];
  backend.kvSet("coach:plan", {
    id: "dup-plan",
    createdAt: at(DAY1, "08"),
    startDate: DAY1,
    endDate: DAY2,
    revision: "rev-0",
    strategy: {
      summaryZh: "基础",
      phases: [{ id: "p1", name: "基础", from: DAY1, to: DAY2, goalZh: "打基础", focus: { listening: 0, reading: 0, writing: 0, speaking: 1, vocab: 0 } }],
      milestones: []
    },
    days: [
      { date: DAY1, budgetMinutes: 18, tasks: [{ id: "t1", kind: "speaking", titleZh: "入门模考 · 第 1 套 · 口语整套练习", minutes: 18, status: "todo", plannedAt: at(DAY1, "08"), target: { speakingTopicId: setId, speakingSetId: setId, speakingQuestions: qs } }] },
      { date: DAY2, budgetMinutes: 18, tasks: [{ id: "t2", kind: "speaking", titleZh: "入门模考 · 第 1 套 · 口语整套练习", minutes: 18, status: "todo", plannedAt: at(DAY1, "08"), target: { speakingTopicId: setId, speakingSetId: setId, speakingQuestions: qs } }] }
    ]
  });

  // 先手动打勾第 1 天，再写入第 1 天应用内作答
  setClock(DAY1, "12");
  coach.setTaskStatus({ id: "t1", status: "done" });
  saveSpeakingAnswer(backend, { id: uuid(201), questionId: qs[0].key, question: qs[0].text, part: 1, setId, transcript: "I live in Beijing." }, new Date(at(DAY1, "13")));

  const planOnDay1 = coach.getPlan();
  const d2Task = planOnDay1.days.find((d) => d.date === DAY2).tasks[0];
  assert.equal(d2Task.status, "todo", "day 2 must never be marked done by day 1 activity");
  assert.notEqual(d2Task.target.speakingTopicId, setId, "day 2 duplicate speaking task should already be healed to a fresh topic");
});
