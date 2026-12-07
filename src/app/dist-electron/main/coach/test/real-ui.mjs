// 在独立网络命名空间中运行已构建的 Vue 界面，只转发真实题库网关。
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { backup, DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { connect } from "../../../../../../frontend/tools/cdp.mjs";

const root = fileURLToPath(new URL("../../../../../../", import.meta.url));
const forward = path.join(root, "frontend/tools/ns-forward.mjs");
const quickfix = process.env.COACH_TEST_QUICKFIX === "1";
const output = process.env.COACH_TEST_SCREENSHOTS ?? path.join(root, "frontend/screens");
const port = 18780;
const cdpPort = quickfix ? 39481 : 29481;
const localPort = 28080;

async function exercise() {
  const c = await connect(cdpPort);
  const wait = (expression) => c.waitFor(expression, 160_000);
  const evaluate = (expression) => c.eval(expression);
  const api = (expression) => evaluate(`window.trainer.coach.${expression}`);
  const text = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.innerText || ""`);
  const nav = (route) => evaluate(`location.hash = ${JSON.stringify(`/${route}`)}`);
  const screenshot = (name, round) => c.shot(path.join(output, `coach-realai-${name}-${round}.png`));
  const han = (value) => value?.match(/\p{Script=Han}/gu)?.length ?? 0;
  const assertChinese = (value, count) => assert.ok(han(value) >= count, "返回正文中缺少足够的中文");
  try {
    await c.viewport(1440, 900);
    await wait("!!document.querySelector('.wz-foot')");
    assert.equal(await evaluate("location.protocol"), "file:");
    assert.ok((await evaluate("location.pathname")).endsWith("/ui/index.html"));
    assert.equal(await evaluate("localStorage.getItem('trainer.coach.mock') || localStorage.getItem('trainer.ai.mock')"), null);
    const status = await evaluate(`fetch(window.trainer.apiBase + '/ai/status').then(r => r.json())`);
    assert.equal(status.data.status, "ready");
    if (quickfix) {
      const profile = { targetBand: { overall: 7 }, prepWeeks: 4, dailyMinutes: 120,
        studyDays: [0, 1, 2, 3, 4, 5, 6], weakAreas: ["写作", "口语"] };
      await api(`saveProfile(${JSON.stringify(profile)})`);
      const plan = await api("generatePlan({useAi:false})");
      assert.equal(plan.startDate, "2026-12-07");
      const inside = (day) => day.date >= "2026-12-14" && day.date <= "2026-12-20";
      const affectedTasks = plan.days.filter(inside).flatMap((day) => day.tasks);
      for (const kind of ["writing", "speaking"]) assert.ok(affectedTasks.some((task) => task.kind === kind));
      await nav("plan");
      await wait("!!document.querySelector('.pl-summary')");
      await nav("coach");
      await wait("!!document.querySelector('.composer textarea')");
      await c.click(".composer textarea");
      await c.type("下周很忙，暂停写作口语");
      await c.click(".composer .send");
      await wait("!!document.querySelector('.msg.ai:last-child .proposal button') || !!document.querySelector('.msg.ai:last-child .err')");
      const reply = (await api("chat.history()")).at(-1);
      assert.equal(reply?.role, "assistant");
      assert.match(reply.proposal?.reasonZh, /2026-12-14 至 2026-12-20/);
      assert.match(reply.text, /12[^\d]{0,4}14/);
      assert.match(reply.text, /12[^\d]{0,4}20/);
      await screenshot("chat", "quickfix");

      function check(adjusted) {
        assert.equal(adjusted.adjustment?.start, "2026-12-14");
        assert.equal(adjusted.adjustment.end, "2026-12-20");
        assert.deepEqual(adjusted.adjustment.pausedSkills, ["writing", "speaking"]);
        assert.equal(adjusted.days.filter(inside).length, 7);
        for (const day of adjusted.days.filter(inside)) {
          assert.ok(day.adjusted && day.tasks.length);
          assert.ok(day.tasks.every((task) => task.status === "done" || !["writing", "speaking"].includes(task.kind)));
        }
        assert.deepEqual(adjusted.days.filter((day) => !inside(day)), plan.days.filter((day) => !inside(day)));
      }

      await c.click(".msg.ai:last-child .proposal button");
      await wait("!!document.querySelector('.diff-sum') || !!document.querySelector('.modal .err-t')");
      assert.equal(await text(".modal .err-t"), "");
      assert.match(await text(".adj-scope"), /12\/14.*12\/20/);
      assert.equal((await api("getPlan()")).revision, plan.revision);
      const reasonZh = `${reply.proposal.summaryZh}（${reply.proposal.reasonZh}）`;
      const preview = await api(`previewAdjust(${JSON.stringify({ reasonZh })})`);
      check(preview);
      await screenshot("preview", "quickfix");
      await c.clickText("确认调整", ".modal-foot button");
      await wait("document.querySelector('.modal-head h3')?.innerText.includes('已调整')");
      const applied = await api("getPlan()");
      check(applied);
      assert.notEqual(applied.revision, plan.revision);
      assert.equal((await api("chat.history()")).at(-1).applied, true);
      assert.deepEqual(applied.days.filter(inside).map((day) => day.tasks.map(({ id, plannedAt, ...task }) => task)),
        preview.days.filter(inside).map((day) => day.tasks.map(({ id, plannedAt, ...task }) => task)));
      await screenshot("applied", "quickfix");
      const { data: { logs } } = await evaluate("fetch(window.trainer.apiBase + '/ai/logs').then(r => r.json())");
      const calls = logs.filter((row) => row.operation.startsWith("coach:"));
      assert.equal(calls.filter((row) => row.operation === "coach:chat" && row.status === "OK").length, 1);
      assert.ok(calls.some((row) => row.operation === "coach:strategy" && row.status === "OK"));
      console.log("PASS 真实内置 AI 聊天、预览及确认：12/14–12/20，暂停写作与口语，范围外逐日一致");
      console.log("AI", JSON.stringify(calls.map(({ operation, status, elapsedMs }) => ({ operation, status, elapsedMs }))));
      return;
    }
    await c.clickText("下一步");
    await c.clickText("下一步");
    await c.clickText("不清楚", ".opt-card");
    await c.clickText("下一步");
    await c.clickText("1 小时", ".chip");
    while (await evaluate("!!document.querySelector('.days-pick button:not(.on)')")) await c.click(".days-pick button:not(.on)");
    await c.clickText("下一步");
    await c.clickText("阅读判断题", ".chip");
    await c.clickText("下一步");
    await c.click(".wz-card .switch.on");
    await c.clickText("生成学习计划");

    const prompts = [
      "接下来七天工作很忙，从今天起每天只能学习 25 分钟。请安排听力填空和词汇，给一个我可以点按钮应用的计划调整建议。",
      "接下来七天从今天开始每天能学习 45 分钟。我想把写作 Task 2 放在首位，请给一个我可以点按钮应用的计划调整建议。"
    ];
    for (const [i, prompt] of prompts.entries()) {
      const round = i + 1;
      if (i > 0) {
        await nav("plan");
        await wait("!!document.querySelector('.pl-summary')");
        await c.clickText("重新生成", ".toolbar button");
        await c.clickText("AI 教练制定", ".modal .opt-card");
        await c.clickText("重新生成", ".modal-foot button");
        await wait("!document.querySelector('.modal')");
      }
      await nav("today");
      await wait("!!document.querySelector('.tasks-card') && !!document.querySelector('.msg-body') && !document.querySelector('.msg-head button[disabled]')");
      const plan = await api("getPlan()");
      assert.equal(plan.strategySource, "ai", `计划回退 ${plan.strategyFallbackCode ?? ""}`);
      assert.ok(plan.days.some((day) => day.tasks.length));
      assertChinese(plan.strategy.summaryZh, 12);
      const today = await api("today()");
      assert.ok(today.tasks.some((task) => task.status !== "done"));
      const daily = today.message;
      assert.equal(daily?.source, "ai");
      assert.equal(daily.stale, false);
      assertChinese(daily.text, 35);
      assertChinese(await text(".msg-body"), 35);
      console.log(`PASS 第 ${round} 轮计划（JSON 尝试 ${plan.strategyAttempts} 次） ${plan.strategy.summaryZh}`);
      console.log(`PASS 第 ${round} 轮督学 ${daily.text}`);
      await screenshot("today", round);
      await nav("plan");
      await wait("!!document.querySelector('.pl-summary')");
      assertChinese(await text(".pl-summary"), 15);
      await screenshot("plan", round);

      await nav("coach");
      await wait("!!document.querySelector('.composer textarea')");
      await c.click(".composer textarea");
      await c.type(prompt);
      await c.click(".composer .send");
      await wait("!!document.querySelector('.msg.ai:last-child .proposal button') || !!document.querySelector('.msg.ai:last-child .err')");
      const reply = (await api("chat.history()")).at(-1);
      assert.equal(reply?.role, "assistant");
      assertChinese(reply.text, 45);
      assert.ok(!reply.text.includes("<PLAN_ADJUSTMENT>"));
      assertChinese(reply.proposal?.reasonZh, 8);
      assertChinese(reply.proposal?.summaryZh, 4);
      await screenshot("chat", round);
      await c.click(".msg.ai:last-child .proposal button");
      await wait("!!document.querySelector('.diff-sum') || !!document.querySelector('.modal .err-t')");
      assert.equal(await text(".modal .err-t"), "");
      assert.equal((await api("getPlan()")).revision, plan.revision);
      await screenshot("preview", round);
      await c.clickText("确认调整", ".modal-foot button");
      await wait("document.querySelector('.modal-head h3')?.innerText.includes('已调整')");
      const adjusted = await api("getPlan()");
      assert.equal(adjusted.id, plan.id);
      assert.notEqual(adjusted.revision, plan.revision);
      assert.equal(adjusted.strategySource, "ai", `调整回退 ${adjusted.strategyFallbackCode ?? ""}`);
      assert.ok(adjusted.days.slice(0, 7).every((day) => day.budgetMinutes === [25, 45][i]));
      assert.equal(adjusted.days[7].budgetMinutes, 60);
      assert.equal((await api("chat.history()")).at(-1).applied, true);
      console.log(`PASS 第 ${round} 轮聊天及应用（调整 JSON 尝试 ${adjusted.strategyAttempts} 次） ${JSON.stringify(reply.proposal)}`);
      console.log(`CHAT ${reply.text}`);
      await screenshot("applied", round);
      await c.clickText("好的", ".modal-foot button");

      await nav("diagnosis");
      await wait("!!document.querySelector('.dx-md') && !document.querySelector('.dx-report button[disabled]')");
      if (i > 0) {
        const before = await api("diagnosisReport()");
        await c.clickText("重新解读", ".dx-report button");
        await wait(`(async () => !document.querySelector('.dx-report button[disabled]') && (await window.trainer.coach.diagnosisReport()).generatedAt !== ${JSON.stringify(before.generatedAt)})()`);
      }
      const report = await api("diagnosisReport()");
      assert.equal(report.source, "ai");
      assertChinese(report.text, 120);
      assertChinese(await text(".dx-md"), 120);
      assert.ok(report.practice.some((row) => row.items.length));
      console.log(`PASS 第 ${round} 轮 AI 诊断 ${report.text}`);
      await evaluate("document.querySelector('.dx-report').scrollIntoView({block:'start'})");
      await screenshot("diagnosis", round);
    }

    const { data: { logs } } = await evaluate("fetch(window.trainer.apiBase + '/ai/logs').then(r => r.json())");
    const calls = Object.groupBy(logs.filter((row) => row.operation.startsWith("coach:")), (row) => row.operation);
    console.log("网关调用日志", JSON.stringify(Object.fromEntries(Object.entries(calls).map(([op, rows]) =>
      [op, rows.map(({ status, elapsedMs }) => ({ status, elapsedMs }))]))));
    assert.ok(["strategy", "daily", "chat", "diagnosis"].every((op) => calls[`coach:${op}`]?.filter((row) => row.status === "OK").length >= 2));
    console.log("PASS 两轮真实内置 AI 界面验收");
  } finally {
    c.close();
  }
}

async function runInNamespace(tmp) {
  execFileSync("ip", ["link", "set", "lo", "up"]);
  const proxy = spawn(process.execPath, [forward, "ns", path.join(tmp, "bank.sock"), String(port)], { stdio: "inherit" });
  const app = spawn(path.join(root, "linux-run/node_modules/electron/dist/electron"), ["--no-sandbox", "--ozone-platform=headless", "--disable-gpu", path.join(tmp, "app")], {
    env: { ...process.env, XDG_CONFIG_HOME: path.join(tmp, "config"), XXGG_LOCAL_PORT: String(localPort),
      XXGG_REMOTE_DEBUGGING_PORT: String(cdpPort), ...(quickfix ? { TZ: "Asia/Singapore" } : {}), XXGG_UI: "new", TRAINER_BANK_URL: `http://127.0.0.1:${port}` },
    stdio: ["ignore", "ignore", "inherit"]
  });
  const exited = once(app, "exit");
  try {
    await Promise.race([exercise(), exited.then(([code]) => { throw new Error(`Electron 提前退出，状态 ${code}`); })]);
  } finally {
    app.kill();
    proxy.kill();
    await exited;
  }
}

async function run(seedProfile) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "coach-realai-"));
  let proxy;
  try {
    const source = process.env.COACH_TEST_APP ?? path.join(root, "localapp/app");
    fs.mkdirSync(output, { recursive: true });
    const app = path.join(tmp, "app");
    fs.mkdirSync(app);
    fs.cpSync(path.join(source, "dist-electron"), path.join(app, "dist-electron"), { recursive: true });
    if (quickfix) fs.cpSync(fileURLToPath(new URL("../", import.meta.url)),
      path.join(app, "dist-electron/main/coach"), { recursive: true });
    fs.copyFileSync(path.join(source, "package.json"), path.join(app, "package.json"));
    fs.symlinkSync(path.join(source, "ui"), path.join(app, "ui"));
    fs.mkdirSync(path.join(app, "node_modules"));
    for (const name of fs.readdirSync(path.join(source, "node_modules"))) {
      const modules = name === "better-sqlite3-multiple-ciphers" ? path.join(root, "linux-run/native/node_modules") : path.join(source, "node_modules");
      fs.symlinkSync(path.join(modules, name), path.join(app, "node_modules", name));
    }
    const profile = path.join(tmp, "config/ielts-trainer");
    fs.mkdirSync(profile, { recursive: true });
    execFileSync("cp", ["-a", "--reflink=auto", path.join(seedProfile, "packs"), profile]);
    const seed = new DatabaseSync(path.join(seedProfile, "localapp-user.db"), { readOnly: true });
    const database = path.join(profile, "localapp-user.db");
    try { await backup(seed, database); } finally { seed.close(); }
    const db = new DatabaseSync(database);
    db.exec(`DELETE FROM kv WHERE k LIKE 'coach:%'; DELETE FROM ai_usage_log;
      UPDATE attempts SET created_at=strftime('%Y-%m-%dT%H:%M:%fZ', 'now', CASE WHEN rowid % 3 = 0 THEN '-2 day' ELSE '-1 day' END, '-1 minute');`);
    db.close();
    const code = fs.readFileSync(path.join(os.homedir(), ".config/jfxz/bank-access-code"), "utf8").trim();
    assert.ok(code, "缺少题库访问码");
    fs.writeFileSync(path.join(profile, "trainer-bank.json"), JSON.stringify({ sourceUrl: `http://127.0.0.1:${port}`, accessCode: code }), { mode: 0o600 });
    proxy = spawn(process.execPath, [forward, "host", path.join(tmp, "bank.sock"), String(port)], { stdio: "inherit" });
    for (let i = 0; !fs.existsSync(path.join(tmp, "bank.sock")) && i < 40; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(fs.existsSync(path.join(tmp, "bank.sock")));
    const proc = spawn("unshare", ["-rn", process.execPath, fileURLToPath(import.meta.url), "--in-namespace", tmp], { stdio: "inherit" });
    const [codeExit] = await once(proc, "exit");
    assert.equal(codeExit, 0, "真实界面验收失败");
  } finally {
    proxy?.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[2] === "--in-namespace") await runInNamespace(process.argv[3]);
else await run(process.argv[2] ?? path.join(root, "frontend/.work/cfg-coach/ielts-trainer"));
