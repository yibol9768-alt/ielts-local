#!/usr/bin/env node
/**
 * 38-speaking-pack 可复跑合成验收入口：
 * 1) 在独立临时目录生成原创合成 Part 1 / Part 2-3 口语题包
 * 2) 仅在本次子进程命令中设置 SPEAK_PACKS 与 SPEAK2_OUT，原样执行 src/lib/speakpack.test.ts（全部 5 项）
 * 3) 执行专属边界与导出校验测试 tests/speaking-pack/speaking-pack.test.ts
 * 4) 可选通过 --evidence-dir <目录> 保存三份导出 markdown 与汇总 JSON
 *
 * 注意：本脚本使用原创合成题包，通过结果仅证明 speakpack 逻辑与原测试执行链路，
 * 不能计作真实商业题库验收通过。
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeSyntheticSpeakingPacks } from "./generate-synthetic-packs.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = resolve(__dirname, "../..");
const VITEST_BIN = resolve(FRONTEND_DIR, "node_modules", ".bin", "vitest");

function parseArgs(argv) {
  let evidenceDir = "";
  let keepTmp = false;
  let tmpBase = process.env.TMPDIR || os.tmpdir();
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--evidence-dir" && argv[i + 1]) {
      evidenceDir = resolve(argv[++i]);
    } else if (a.startsWith("--evidence-dir=")) {
      evidenceDir = resolve(a.slice("--evidence-dir=".length));
    } else if (a === "--tmp-base" && argv[i + 1]) {
      tmpBase = resolve(argv[++i]);
    } else if (a.startsWith("--tmp-base=")) {
      tmpBase = resolve(a.slice("--tmp-base=".length));
    } else if (a === "--keep-tmp") {
      keepTmp = true;
    } else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: node tests/speaking-pack/run.mjs [--evidence-dir <dir>] [--tmp-base <dir>] [--keep-tmp]\n" +
          "Runs original src/lib/speakpack.test.ts + dedicated tests/speaking-pack/speaking-pack.test.ts\n" +
          "against an isolated synthetic SPEAK_PACKS / SPEAK2_OUT directory."
      );
      process.exit(0);
    }
  }
  return { evidenceDir, keepTmp, tmpBase };
}

function countWords(s) {
  return (s.match(/[A-Za-z0-9’'-]+|[一-鿿]/g) || []).length;
}

function runVitest(args, env) {
  const res = spawnSync(VITEST_BIN, ["run", "--maxWorkers=2", "--minWorkers=1", ...args], {
    cwd: FRONTEND_DIR,
    env,
    encoding: "utf8"
  });
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  return {
    status: res.status ?? 1,
    stdout: res.stdout || "",
    stderr: res.stderr || ""
  };
}

const { evidenceDir, keepTmp, tmpBase } = parseArgs(process.argv.slice(2));
mkdirSync(tmpBase, { recursive: true });
const runDir = mkdtempSync(join(tmpBase, "spk38-"));
const packsDir = join(runDir, "packs");
const outDir = join(runDir, "out");

let exitCode = 0;
try {
  const gen = writeSyntheticSpeakingPacks(packsDir);
  mkdirSync(outDir, { recursive: true });

  const childEnv = {
    ...process.env,
    TMPDIR: runDir,
    SPEAK_PACKS: packsDir,
    SPEAK2_OUT: outDir
  };

  console.log(`[speaking-pack] Synthetic packs generated (NON-COMMERCIAL): ${packsDir}`);
  console.log(`[speaking-pack] Step 1/2: Running untouched src/lib/speakpack.test.ts with SPEAK_PACKS & SPEAK2_OUT...`);
  const origRun = runVitest(["src/lib/speakpack.test.ts"], childEnv);

  console.log(`[speaking-pack] Step 2/2: Running dedicated tests/speaking-pack/speaking-pack.test.ts...`);
  const specRun = runVitest(["tests/speaking-pack/speaking-pack.test.ts"], {
    ...childEnv,
    SPEAKPACK_REQUIRE_PREWRITTEN: "1"
  });

  const exportedFiles = ["full-test.md", "part1-topic.md", "part2-3-card.md"].map((name) => {
    const p = join(outDir, name);
    if (!existsSync(p)) return { name, exists: false };
    const content = readFileSync(p, "utf8");
    const promptIdx = content.indexOf("\n# IELTS Speaking practice (voice)");
    const promptBody = promptIdx > 0 ? content.slice(promptIdx + 1) : content;
    return {
      name,
      exists: true,
      bytes: Buffer.byteLength(content, "utf8"),
      lines: content.split("\n").length,
      promptWords: countWords(promptBody),
      promptHasCjk: /[一-鿿]/.test(promptBody),
      hasExaminerNotes: promptBody.includes("## Examiner notes — DO NOT read aloud")
    };
  });

  const summary = {
    syntheticOnly: true,
    note: "Synthetic speaking pack verification only; NOT real commercial question bank acceptance.",
    generatedAt: new Date().toISOString(),
    packsMetadata: gen.metadata,
    originalSpeakpackExitCode: origRun.status,
    dedicatedSuiteExitCode: specRun.status,
    exportedFiles
  };

  if (evidenceDir) {
    mkdirSync(evidenceDir, { recursive: true });
    for (const f of exportedFiles) {
      if (f.exists) copyFileSync(join(outDir, f.name), join(evidenceDir, f.name));
    }
    copyFileSync(gen.markerPath, join(evidenceDir, "SYNTHETIC-PACK.json"));
    writeFileSync(join(evidenceDir, "summary.json"), JSON.stringify(summary, null, 2) + "\n", "utf8");
    writeFileSync(join(evidenceDir, "original-speakpack.log"), origRun.stdout + (origRun.stderr ? `\n--- STDERR ---\n${origRun.stderr}` : ""), "utf8");
    writeFileSync(join(evidenceDir, "dedicated-speaking-pack.log"), specRun.stdout + (specRun.stderr ? `\n--- STDERR ---\n${specRun.stderr}` : ""), "utf8");
    console.log(`[speaking-pack] Evidence written to: ${evidenceDir}`);
  }

  if (origRun.status !== 0 || specRun.status !== 0) {
    console.error(`[speaking-pack] FAILED (orig=${origRun.status}, dedicated=${specRun.status})`);
    exitCode = 1;
  } else {
    console.log(
      `[speaking-pack] PASS (synthetic-only): orig=0, dedicated=0, exports=${exportedFiles.map((f) => `${f.name}(${f.promptWords}w)`).join(", ")}`
    );
  }
} finally {
  if (!keepTmp) {
    rmSync(runDir, { recursive: true, force: true });
  } else {
    console.log(`[speaking-pack] Preserved temp dir: ${runDir}`);
  }
}
if (exitCode !== 0) process.exit(exitCode);
