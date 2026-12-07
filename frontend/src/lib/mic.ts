// 录音前的系统麦克风授权（主进程 window.trainer.speaking.requestMicrophoneAccess）。
// macOS 未决定时由主进程弹系统授权框并等待结果；已拒绝时返回 openSettings:true，页面显示引导卡。
// 调试：localStorage["trainer.mic.mock"] = "denied" | "restricted" 模拟被拒（截图用）。
export interface MicAccess { granted: boolean; status: "granted" | "denied" | "restricted" | "unknown" | "not-applicable" | "invalid-origin" | string; openSettings: boolean }

function mock(): MicAccess | null {
  try { const v = localStorage.getItem("trainer.mic.mock"); return v ? { granted: v === "granted", status: v, openSettings: v === "denied" } : null; } catch { return null; }
}
/** 没有这个接口（旧主进程/浏览器调试）时返回 null，调用方直接走 getUserMedia */
export async function requestMicAccess(): Promise<MicAccess | null> {
  const m = mock(); if (m) return m;
  const f = (window.trainer as any)?.speaking?.requestMicrophoneAccess;
  if (typeof f !== "function") return null;
  try { const r = await f(); return r && typeof r === "object" ? (r as MicAccess) : null; } catch { return null; }
}
export const isMac = /Mac/i.test(navigator.platform || navigator.userAgent || "");
/** 打开「系统设置 → 隐私与安全性 → 麦克风」。主进程有专门接口就用；否则用 macOS 的系统设置链接，交给系统打开 */
export function openMicSettings() {
  const t = window.trainer as any;
  const f = t?.speaking?.openMicrophoneSettings || t?.openMicrophoneSettings;
  if (typeof f === "function") { Promise.resolve(f()).catch(() => null); return; }
  const a = document.createElement("a");
  a.href = "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone";
  a.rel = "noopener"; a.click();
}
