// localapp: AI 使用下载中心当前保存在 Electron 用户目录下的来源与访问码。
// 访问码的加密/迁移由 bankConfigStore 负责；这里只读解密后的配置并校验来源地址。
import { getBankConfigStore, validateSourceUrl } from "../bankConfigStore.js";
import { AiError } from "./store.js";

const defaultSource = () => process.env.TRAINER_BANK_URL || "https://ielts.deepresearcharena.com";

export function readBankConfig() {
  try { return getBankConfigStore().read(); }
  catch { return { sourceUrl: defaultSource(), accessCode: "" }; }
}

export function bankSource(value) {
  // 非本机题库地址必须使用 HTTPS，登录和 AI 共用同一套来源校验。
  const checked = validateSourceUrl(value);
  if (!checked.ok) throw new AiError(503, "AI_UNAVAILABLE", checked.error);
  try {
    const url = new URL(checked.url);
    if (url.username || url.password || url.search || url.hash) throw Error();
    return url.href.replace(/\/+$/, "");
  } catch {
    throw new AiError(503, "AI_UNAVAILABLE", "请检查题库源地址");
  }
}

export function bankConnection(getConfig = readBankConfig) {
  const config = getConfig();
  return {
    source: bankSource(config?.sourceUrl),
    accessCode: typeof config?.accessCode === "string" ? config.accessCode.trim() : "",
    ...(config?.accessCodeUnreadable === true ? { accessCodeUnreadable: true } : {})
  };
}
