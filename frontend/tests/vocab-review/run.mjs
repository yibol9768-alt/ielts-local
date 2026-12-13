// 一键复跑脚本：以单 worker 可控时序分别运行 Desktop 路径与 WebAPI 路径跨层词汇验收，并保存独立日志与 JSON 报告。
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const FRONTEND_DIR = resolve(new URL("../..", import.meta.url).pathname);
const WORK_ROOT = resolve(FRONTEND_DIR, "../..");
const TMP_DIR = process.env.TMPDIR || join(WORK_ROOT, "t46");
const EVIDENCE_DIR = process.env.VOCAB_EVIDENCE_DIR || join(WORK_ROOT, "jobs/46-vocab-review/evidence");

mkdirSync(TMP_DIR, { recursive: true });
mkdirSync(EVIDENCE_DIR, { recursive: true });

function runSuite(label, testFile, extraEnv = {}) {
  const jsonOut = join(EVIDENCE_DIR, `${label}-vitest.json`);
  const logOut = join(EVIDENCE_DIR, `${label}-vitest.log`);
  const args = [
    "vitest",
    "run",
    testFile,
    "--maxWorkers=1",
    "--minWorkers=1",
    "--fileParallelism=false",
    "--reporter=verbose",
    "--reporter=json",
    `--outputFile.json=${jsonOut}`
  ];
  const res = spawnSync("npx", args, {
    cwd: FRONTEND_DIR,
    env: { ...process.env, TMPDIR: TMP_DIR, VOCAB_EVIDENCE_DIR: EVIDENCE_DIR, ...extraEnv },
    encoding: "utf8"
  });
  const combined = `=== CMD ===\nnpx ${args.join(" ")}\n=== EXIT ${res.status} ===\n${res.stdout || ""}\n${res.stderr || ""}`;
  writeFileSync(logOut, combined);
  process.stdout.write(`\n[${label}] exit=${res.status}\n${res.stdout || ""}`);
  if (res.stderr) process.stderr.write(res.stderr);
  return { label, status: res.status ?? 1, jsonOut, logOut };
}

const desk = runSuite("desktop", "tests/vocab-review/desktop-vocab-review.test.ts");
const web = runSuite("web", "tests/vocab-review/web-vocab-review.test.ts", { VITE_WEB: "1" });

writeFileSync(
  join(EVIDENCE_DIR, "run-summary.json"),
  JSON.stringify({ ranAt: new Date().toISOString(), tmpDir: TMP_DIR, evidenceDir: EVIDENCE_DIR, suites: [desk, web] }, null, 2) + "\n"
);

process.exit(desk.status === 0 && web.status === 0 ? 0 : 1);
