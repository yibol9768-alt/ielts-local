// 新旧数据目录（briefs/gpt-1208/dual-dir-fix.md，主进程 main/profile.js、trainerBridge.js）：
// 新旧两个目录都有学习记录时，主进程不自动合并，trainer.info().legacyData 给出旧目录：
//   { path, active: "current" | "legacy", prompt }（prompt = 还没提示过 / 没点过「知道了」）
// 桥方法：switchDataProfile("legacy" | "current")（成功后主进程重启应用）、dismissLegacyDataNotice()。
// 桥里没有这些（旧外壳）时设置页什么都不显示。

export interface LegacyData { path: string; active: "current" | "legacy"; prompt: boolean }

/** 归一 info().legacyData；没有或形状不对返回 null */
export function normalizeLegacyData(info: unknown): LegacyData | null {
  const L = (info as any)?.legacyData;
  if (!L || typeof L !== "object" || typeof L.path !== "string" || !L.path) return null;
  return { path: L.path, active: L.active === "legacy" ? "legacy" : "current", prompt: L.prompt === true };
}

interface ProfileBridge {
  info(): Promise<unknown>;
  switchDataProfile(active: "legacy" | "current"): Promise<any>;
  dismissLegacyDataNotice?(): Promise<any>;
}
const bridge = (t: any): ProfileBridge | null => (t && typeof t.info === "function" && typeof t.switchDataProfile === "function" ? t : null);
const win = () => (typeof window !== "undefined" ? (window as any).trainer : undefined);

/** 读一次：桥上有切换方法且有旧数据时返回，否则 null（不抛） */
export async function readLegacyData(t: any = win()): Promise<LegacyData | null> {
  const b = bridge(t); if (!b) return null;
  try { return normalizeLegacyData(await b.info()); } catch { return null; }
}

/** 切换学习档案；成功后主进程会重启应用。失败返回中文原因 */
export async function switchDataProfile(active: "legacy" | "current", t: any = win()): Promise<{ ok: boolean; message?: string }> {
  const b = bridge(t); if (!b) return { ok: false, message: "当前版本不支持切换数据" };
  try {
    const r = await b.switchDataProfile(active);
    if (r && typeof r === "object" && r.ok === false) return { ok: false, message: String(r.error || r.message || "没能切换学习数据") };
    return { ok: true };
  } catch (e: any) { return { ok: false, message: e?.message || "没能切换学习数据" }; }
}

/** 「知道了」：主进程记住，不再提示（入口仍保留） */
export async function dismissLegacyNotice(t: any = win()): Promise<void> {
  try { await bridge(t)?.dismissLegacyDataNotice?.(); } catch { /* */ }
}
