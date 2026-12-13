// 单元测试：src/lib/html.ts 的 cleanHtml —— 外链/脚本/内联数据地址清洗（安全 M5 前端部分）
//
// cleanHtml 依赖真实 DOMParser，Node 里没有 DOM，所以用本机 Electron（Chromium）当运行环境：
// esbuild 把 html.ts 打成浏览器 IIFE，塞进隐藏窗口跑一遍，结果回传 Node 断言。
// 用法：cd frontend && node --test tests/html-clean.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "..", "src", "lib", "html.ts");

/** 找 Electron 可执行文件：环境变量 → 本机常用路径 → PATH */
function electronBin() {
  const cands = [
    process.env.ELECTRON_BIN,
    "/home/liuyibo/re/jfxz/linux-run/node_modules/electron/dist/electron",
    "/home/liuyibo/re/jfxz/localapp/app/node_modules/electron/dist/electron",
  ].filter(Boolean);
  for (const c of cands) if (existsSync(c)) return c;
  try {
    return execFileSync("which", ["electron"]).toString().trim();
  } catch {
    throw new Error("找不到 Electron 可执行文件，请设置 ELECTRON_BIN");
  }
}

const MAIN_CJS = `const { app, BrowserWindow } = require("electron");
const { readFileSync } = require("fs");
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  // 无显卡/无显示环境必须开 offscreen，否则 Chromium 合成器直接段错误
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true, contextIsolation: false, nodeIntegration: false, sandbox: false } });
  await win.loadURL("data:text/html,<html><body></body></html>");
  const payload = readFileSync(PAYLOAD_PATH, "utf8");
  const script = readFileSync(BUNDLE_PATH, "utf8") + "\\n" +
    "(() => { const p = " + payload + ";" +
    " return { outs: p.cases.map(c => ({ name: c.name, out: __html.cleanHtml(c.html) }))," +
    "          safe: p.urls.map(u => ({ u: u, ok: __html.safeUrl(u) })) }; })()";
  let res;
  try {
    res = await win.webContents.executeJavaScript(script);
  } catch (e) {
    console.error("RENDERER_ERROR " + ((e && e.stack) || e));
    app.exit(2);
    return;
  }
  console.log("TEST_RESULT_JSON " + JSON.stringify(res));
  app.exit(0);
});
`;

/** 在 Electron 隐藏窗口里跑 cleanHtml / safeUrl，返回结果 */
async function runInChromium(payload) {
  const bundle = await build({
    entryPoints: [SRC],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "__html",
    platform: "browser",
    loader: { ".ts": "ts" },
  });
  const dir = mkdtempSync(join(tmpdir(), "jfxz-html-test-"));
  const main = join(dir, "main.cjs");
  writeFileSync(join(dir, "bundle.js"), bundle.outputFiles[0].text);
  writeFileSync(join(dir, "payload.json"), JSON.stringify(payload));
  writeFileSync(
    main,
    MAIN_CJS.replace("BUNDLE_PATH", JSON.stringify(join(dir, "bundle.js"))).replace(
      "PAYLOAD_PATH",
      JSON.stringify(join(dir, "payload.json"))
    )
  );
  try {
    const stdout = execFileSync(
      electronBin(),
      ["--no-sandbox", "--ozone-platform=headless", "--disable-gpu", `--user-data-dir=${join(dir, "cfg")}`, main],
      { encoding: "utf8", timeout: 120000, stdio: ["ignore", "pipe", "pipe"] }
    );
    const line = stdout.split("\n").find((l) => l.startsWith("TEST_RESULT_JSON "));
    if (!line) throw new Error("Electron 没有返回结果：\n" + stdout.slice(-2000));
    return JSON.parse(line.slice("TEST_RESULT_JSON ".length));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 每条用例：input（脏 HTML）+ check（对清洗结果断言） */
const CASES = [
  // ---- 链接 ----
  {
    name: "a/javascript: 伪协议拆成纯文字",
    html: '<p>请<a href="javascript:alert(1)">点这里</a>继续</p>',
    check: (o) => {
      assert.ok(!/<a\b/i.test(o), o);
      assert.match(o, /点这里/);
      assert.match(o, /继续/);
    },
  },
  {
    name: "a/大小写混写 JaVaScRiPt: 也拆掉",
    html: '<a href="JaVaScRiPt:alert(1)">点我</a>',
    check: (o) => {
      assert.ok(!/<a\b/i.test(o), o);
      assert.match(o, /点我/);
    },
  },
  {
    name: "a/tab 混进协议名 java<tab>script: 也拆掉",
    html: '<a href="java\tscript:alert(1)">点我</a>',
    check: (o) => {
      assert.ok(!/<a\b/i.test(o), o);
      assert.ok(!/javascript/i.test(o), o);
      assert.match(o, /点我/);
    },
  },
  {
    name: "a/实体编码 &#106;avascript: 解码后仍拆掉",
    html: '<a href="&#106;avascript:alert(1)">点我</a>',
    check: (o) => {
      assert.ok(!/<a\b/i.test(o), o);
      assert.match(o, /点我/);
    },
  },
  {
    name: "a/data: URL 拆掉",
    html: '<a href="data:text/html,<script>alert(1)</script>">恶意</a>',
    check: (o) => {
      assert.ok(!/<a\b/i.test(o), o);
      assert.ok(!/data:/i.test(o), o);
    },
  },
  {
    name: "a/外链 https 拆成文字、子元素保留",
    html: '<p>访问<a href="https://evil.example/x"><b>官网</b></a>了解</p>',
    check: (o) => {
      assert.ok(!/<a\b/i.test(o), o);
      assert.ok(!/https?:\/\//i.test(o), o);
      assert.ok(/<b[^>]*>官网<\/b>/.test(o), o);
    },
  },
  {
    name: "a/协议相对地址 //host 拆掉",
    html: '<a href="//evil.example/x">跳</a>',
    check: (o) => {
      assert.ok(!/<a\b/i.test(o), o);
      assert.match(o, /跳/);
    },
  },
  {
    name: "a/页内锚点 #… 保留，target/rel 去掉",
    html: '<a href="#q-3" target="_blank" rel="opener">第 3 题</a>',
    check: (o) => {
      assert.match(o, /<a\b[^>]*href="#q-3"/, o);
      assert.ok(!/target=/i.test(o), o);
      assert.ok(!/rel=/i.test(o), o);
      assert.match(o, /第 3 题/);
    },
  },
  {
    name: "a/前导空格外链也拆掉",
    html: '<a href="   https://evil.example/">空格外链</a>',
    check: (o) => assert.ok(!/<a\b/i.test(o), o),
  },
  // ---- 图片 ----
  {
    name: "img/远程 http 图整张去掉",
    html: '<p>题图<img src="https://evil.example/p.png" alt="x"></p>',
    check: (o) => assert.ok(!/<img\b/i.test(o), o),
  },
  {
    name: "img/data: 内联图去掉",
    html: '<img src="data:image/png;base64,iVBORw0KGgo=">',
    check: (o) => assert.ok(!/<img\b/i.test(o), o),
  },
  {
    name: "img/javascript: 伪协议图去掉",
    html: '<img src="javascript:alert(1)">',
    check: (o) => assert.ok(!/<img\b/i.test(o), o),
  },
  {
    name: "img/协议相对地址图去掉",
    html: '<img src="//evil.example/x.png">',
    check: (o) => assert.ok(!/<img\b/i.test(o), o),
  },
  {
    name: "img/media: 图保留，srcset/onerror 去掉",
    html: '<img src="media:reading/x.png" srcset="javascript:alert(1) 1x" onerror="alert(1)" alt="示意图">',
    check: (o) => {
      assert.match(o, /<img\b[^>]*src="media:reading\/x\.png"/, o);
      assert.ok(!/srcset=/i.test(o), o);
      assert.ok(!/onerror=/i.test(o), o);
      assert.match(o, /alt="示意图"/);
    },
  },
  {
    name: "img/相对路径图保留",
    html: '<img src="../assets/x.png"><img src="x.png">',
    check: (o) => {
      assert.match(o, /src="\.\.\/assets\/x\.png"/, o);
      assert.match(o, /src="x\.png"/, o);
    },
  },
  // ---- 其他脚本/外壳 ----
  {
    name: "div/事件属性全部去掉",
    html: '<div onclick="alert(1)" onmouseover="x()" onerror="y()">文字</div>',
    check: (o) => {
      assert.ok(!/\son[a-z]+=/i.test(o), o);
      assert.match(o, /文字/);
    },
  },
  {
    name: "script/标签与内容都去掉",
    html: '<p>正文</p><script>alert(1)</script><script src="https://evil.example/x.js"></script>',
    check: (o) => {
      assert.ok(!/script/i.test(o), o);
      assert.match(o, /正文/);
    },
  },
  {
    name: "iframe/远程框架去掉",
    html: '<p>前</p><iframe src="https://evil.example/"></iframe><p>后</p>',
    check: (o) => {
      assert.ok(!/iframe/i.test(o), o);
      assert.ok(!/evil\.example/.test(o), o);
    },
  },
  {
    name: "base/href 改写相对地址的 base 去掉",
    html: '<base href="https://evil.example/"><img src="x.png">',
    check: (o) => {
      assert.ok(!/<base\b/i.test(o), o);
      assert.ok(!/evil\.example/.test(o), o);
    },
  },
  {
    name: "form/action 与 formaction 去掉",
    html: '<form action="https://evil.example/"><button formaction="javascript:alert(1)">提交</button>文字</form>',
    check: (o) => {
      assert.ok(!/action=/i.test(o), o);
      assert.ok(!/javascript:/i.test(o), o);
      assert.match(o, /文字/);
    },
  },
  {
    name: "svg/onload 事件属性去掉",
    html: '<svg onload="alert(1)"><circle r="1"></circle></svg>',
    check: (o) => assert.ok(!/onload=/i.test(o), o),
  },
  {
    name: "style/url(javascript:) 不会漏进来",
    html: '<p style="background:url(javascript:alert(1));text-align:center">居中</p>',
    check: (o) => {
      assert.ok(!/javascript:/i.test(o), o);
      assert.match(o, /text-align:\s*center/);
    },
  },
  {
    name: "video/audio/外部媒体地址去掉，media: 保留",
    html: '<video src="https://evil.example/x.mp4" poster="https://evil.example/p.jpg"></video><audio src="media:speaking/a.mp3"></audio>',
    check: (o) => {
      assert.ok(!/evil\.example/i.test(o), o);
      assert.ok(!/<video[^>]*src=/i.test(o), o);
      assert.match(o, /<audio[^>]*src="media:speaking\/a\.mp3"/, o);
    },
  },
  {
    name: "svg/image 外部引用去掉",
    html: '<svg><image href="https://evil.example/x.png"></image><use xlink:href="https://evil.example/s.svg#a"></use></svg>',
    check: (o) => {
      assert.ok(!/evil\.example/i.test(o), o);
      assert.ok(!/href=/i.test(o), o);
    },
  },
  // ---- 既有行为回归 ----
  {
    name: "回归/data-q 保留（填空定位依赖），class/id 去掉",
    html: '<span data-q="3" class="blank" id="z" data-x="1">填空</span>',
    check: (o) => {
      assert.match(o, /data-q="3"/, o);
      assert.ok(!/class=/i.test(o), o);
      assert.ok(!/id=/i.test(o), o);
      assert.ok(!/data-x=/i.test(o), o);
    },
  },
  {
    name: "回归/style 只留排版，颜色去掉",
    html: '<p style="color:red;text-align:center;font-weight:700">x</p>',
    check: (o) => {
      assert.ok(!/color:\s*red/i.test(o), o);
      assert.match(o, /text-align:\s*center/);
      assert.match(o, /font-weight:\s*700/);
    },
  },
  { name: "回归/空输入返回空串", html: "", check: (o) => assert.equal(o, "") },
  {
    name: "回归/纯文本表格不被破坏",
    html: "<table><tr><td>a</td></tr></table>",
    check: (o) => assert.match(o, /<table><tbody><tr><td>a<\/td><\/tr><\/tbody><\/table>/, o),
  },
];

const URLS = [
  ["media:reading/a.png", true],
  ["a.png", true],
  ["./a/b.png", true],
  ["../a.png", true],
  ["/abs/a.png", true],
  ["https://x/a.png", false],
  ["//x/a.png", false],
  ["javascript:alert(1)", false],
  ["DATA:image/png;base64,AA", false],
  ["java\tscript:1", false],
  ["", false],
];

test("cleanHtml 外链/脚本清洗", async (t) => {
  const res = await runInChromium({
    cases: CASES.map((c) => ({ name: c.name, html: c.html })),
    urls: URLS.map(([u]) => u),
  });
  assert.equal(res.outs.length, CASES.length);
  let failed = 0;
  for (let i = 0; i < CASES.length; i++) {
    const c = CASES[i];
    await t.test(c.name, () => {
      try {
        c.check(res.outs[i].out);
      } catch (e) {
        failed++;
        throw new Error(`输入：${c.html}\n输出：${res.outs[i].out}\n${e.message}`);
      }
    });
  }
  const malicious = CASES.filter((c) => !c.name.startsWith("回归")).length;
  console.log(`\ncleanHtml：共 ${CASES.length} 条（恶意输入 ${malicious} 条），失败 ${failed} 条`);
  assert.equal(failed, 0);

  for (const [u, want] of URLS) {
    const got = res.safe.find((s) => s.u === u);
    await t.test(`safeUrl(${JSON.stringify(u)}) → ${want}`, () => assert.equal(got?.ok, want));
  }
});
