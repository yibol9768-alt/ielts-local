// localapp: AI 使用下载中心当前保存在 Electron 用户目录下的来源与访问码。
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { AiError } from "./store.js";

const require = createRequire(import.meta.url);
const defaultSource = () => process.env.TRAINER_BANK_URL || "https://ielts.deepresearcharena.com";

export function readBankConfig() {
  let saved;
  try {
    const { app } = require("electron");
    saved = JSON.parse(readFileSync(join(app.getPath("userData"), "trainer-bank.json"), "utf8"));
  } catch {}
  return { sourceUrl: defaultSource(), accessCode: "", ...saved };
}

export function bankConnection(getConfig = readBankConfig) {
  const config = getConfig();
  const accessCode = typeof config?.accessCode === "string" ? config.accessCode.trim() : "";
  if (!accessCode) throw new AiError(401, "AI_NEEDS_ACCESS_CODE", "请先在题库设置中填写访问码");
  try {
    const url = new URL(config.sourceUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error();
    return { base: url.href.replace(/\/+$/, "") + "/v1/ai", accessCode };
  } catch {
    throw new AiError(503, "AI_UNAVAILABLE", "请检查题库源地址");
  }
}
