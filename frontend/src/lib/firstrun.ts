// 首次使用（/welcome）：进度状态、启动时的去向判断（PM-SPEC §1.3）、目标表单与 Profile 互转、访问码校验（与全局弹窗共用）。
// 状态存在本地后端 kv（/local/kv/firstrun.v1），不用 sessionStorage，关掉应用再打开也能续上。
import { kvGet, kvSet } from "./kv";
import { loadPacks } from "./library";
import { addDays, coach, dayKey, daysBetween, SKILLS, type Profile } from "./coach";
import { aiState, refreshAi } from "./ai";
import { fmtMinutes } from "./format";

// ------------------------------------------------------------ 状态
export type FirstRunStatus = "pending" | "skipped" | "done";
export interface GoalForm {
  overall: number; perSkill: boolean; target: Record<string, number>;
  undecided: boolean; examDate: string; weeks: number;
  minutes: number; days: number[]; cur: Record<string, number | null>;
  weak: string[]; remind: boolean; time: string; method: "auto" | "rule";
}
export interface FirstRunState {
  status: FirstRunStatus;
  /** 0 目标 · 1 时间 · 2 账号（登录/注册，0.3.0 前是访问码） · 3 推荐题包 · 4 生成 */
  step: number; maxStep: number;
  form: GoalForm | null;
  /** 首次使用里开始下载的题包 id（⑤ 等它们装好） */
  started: string[];
  updatedAt?: string;
}
const KEY = "firstrun.v1";
export const emptyState = (): FirstRunState => ({ status: "pending", step: 0, maxStep: 0, form: null, started: [] });
export async function loadFirstRun(): Promise<FirstRunState | null> {
  const v = await kvGet<FirstRunState | null>(KEY, null);
  return v && typeof v === "object" && v.status ? { ...emptyState(), ...v } : null;
}
export function saveFirstRun(s: FirstRunState) {
  return kvSet(KEY, JSON.parse(JSON.stringify({ ...s, updatedAt: new Date().toISOString() }))).catch(() => null);
}
/**
 * 进向导时从哪一屏开始。
 * - 中途退出（pending）：回到上次那一屏（/welcome?only=goal 时 ③④ 退回 ②）。
 * - 上次已走完（done / skipped）再进来就是「修改目标」：从 ① 重新开始，表单取当前档案。
 *   不能沿用上次停在 ⑤ 的进度——⑤ 一挂载就会拿旧表单覆盖目标、重新生成整份计划，再直接回今天页。
 */
export function resumeFirstRun(saved: FirstRunState | null, profileForm: GoalForm, only: boolean): FirstRunState {
  const st: FirstRunState = { ...emptyState(), ...(saved || {}) };
  if (saved && saved.status !== "pending") { st.step = 0; st.maxStep = 0; st.started = []; st.form = profileForm; }
  else if (!st.form) st.form = profileForm;
  if (only && st.step > 1 && st.step < 4) st.step = 1;
  st.status = "pending";
  return st;
}
export async function markFirstRun(status: FirstRunStatus) {
  const s = (await loadFirstRun().catch(() => null)) || emptyState();
  if (s.status === status) return;
  await saveFirstRun({ ...s, status });
}

// ------------------------------------------------------------ 启动去向（只在应用启动后第一次进 "/" 时判断一次）
/** 返回要去的路径；null = 照常去 /today */
export async function decideStart(): Promise<string | null> {
  const withTimeout = <T>(p: Promise<T>, d: T) => Promise.race([p.catch(() => d), new Promise<T>((r) => setTimeout(() => r(d), 4000))]);
  const [fr, packs, profile, plan] = await Promise.all([
    withTimeout(loadFirstRun(), null),
    withTimeout(loadPacks(), null as Awaited<ReturnType<typeof loadPacks>> | null),
    withTimeout(coach.getProfile(), null as Profile | null),
    withTimeout(coach.getPlan().then((p) => !!p), null as boolean | null)
  ]);
  // 读不到本地数据（服务没起来等）时不拦人
  if (packs === null || plan === null) return null;
  if (plan) { if (fr?.status !== "done") markFirstRun("done"); return null; }   // 已有计划：老用户，不弹引导
  if (fr?.status === "pending") return "/welcome";                              // 首次使用中途退出：回到上次那一屏
  if (fr) return null;                                                           // 选过“先随便看看”或已完成
  if (!packs.length && !profile) return "/welcome";                              // 全新
  return null;                                                                   // 其余老用户状态由「今天」页显示对应卡片
}

// ------------------------------------------------------------ 目标表单 ↔ Profile
export const DEFAULT_WEEKS = 8;
export function formFromProfile(p?: Profile | null): GoalForm {
  const t = p?.targetBand;
  const overall = t?.overall ?? 6.5;
  const per = !!(t && SKILLS.some((k) => t[k.key] != null));
  return {
    overall, perSkill: per,
    target: Object.fromEntries(SKILLS.map((k) => [k.key, (t?.[k.key] as number | null | undefined) ?? overall])),
    undecided: p ? !p.examDate : false,
    examDate: p?.examDate || addDays(dayKey(), DEFAULT_WEEKS * 7),
    weeks: p?.prepWeeks || DEFAULT_WEEKS,
    minutes: p?.dailyMinutes ?? 90,
    days: p?.studyDays?.length ? [...p.studyDays] : [1, 2, 3, 4, 5, 6],
    cur: Object.fromEntries(SKILLS.map((k) => [k.key, (p?.currentBand?.[k.key] as number | null | undefined) ?? null])),
    weak: [...(p?.weakAreas || [])],
    remind: p ? !!p.reminderTime : true,
    time: p?.reminderTime || "20:00",
    method: "auto"
  };
}
export function profileFromForm(f: GoalForm): Profile {
  const cur = SKILLS.map((k) => [k.key, f.cur[k.key]] as const).filter(([, v]) => v != null) as [string, number][];
  const avg = cur.length ? Math.round((cur.reduce((a, [, v]) => a + v, 0) / cur.length) * 2) / 2 : null;
  return {
    targetBand: { overall: f.overall, ...(f.perSkill ? Object.fromEntries(SKILLS.map((k) => [k.key, f.target[k.key] ?? f.overall])) : {}) },
    examDate: f.undecided ? null : f.examDate,
    prepWeeks: f.undecided ? f.weeks : null,
    currentBand: cur.length ? { ...Object.fromEntries(cur), overall: avg } : null,
    dailyMinutes: f.minutes,
    studyDays: [...f.days].sort((a, b) => a - b),
    weakAreas: [...f.weak],
    reminderTime: f.remind ? f.time : null
  };
}
/** 到考试还有几周（还没定时按准备周数） */
export function weeksLeft(f: GoalForm) { return f.undecided ? f.weeks : Math.max(1, Math.round(daysBetween(dayKey(), f.examDate) / 7)); }
/** “每周 6 天，约 9 小时；到考试共约 72 小时。” */
export function timeSummary(f: GoalForm) {
  if (!f.days.length) return "至少选一天";
  const wk = (f.minutes * f.days.length) / 60;
  const fmtH = (h: number) => (h >= 10 ? String(Math.round(h)) : String(Math.round(h * 2) / 2).replace(/\.0$/, ""));
  return `每周 ${f.days.length} 天，约 ${fmtH(wk)} 小时；${f.undecided ? `${f.weeks} 周` : "到考试"}共约 ${Math.round(wk * weeksLeft(f))} 小时。`;
}

// ------------------------------------------------------------ 访问码：先验证、后保存（首次使用 ③、全局弹窗、设置页共用）
// 题包全部公开（GitHub Releases），访问码只用于 AI；题包目录一律不带访问码拉取（主进程已不再发送）。
// 验证用 trainer.ai.probe(code)：拿给定的码查 AI 状态、不读写配置；码对了才保存，失败时已保存的码不动。
// 切换点：老外壳没有 ai.probe 时退回旧做法——带码试连目录，保存后看 AI 状态，判定无效再改回原码。
export type CodeCheck = { ok: true; packs: BankPack[]; jobs: BankJob[] } | { ok: false; error: string; offline?: boolean };
const BAD_CODE = "访问码不正确，请核对后再试（注意大小写和连字符）。";
export function explainBankError(err?: string | null, code?: string | null, offline?: boolean) {
  if (offline || code === "NETWORK") return "连不上题库服务，请检查网络后重试。";
  if (code === "ACCESS_CODE_INVALID" || /403/.test(err || "")) return BAD_CODE;
  if (code === "RATE_LIMITED" || /429/.test(err || "")) return "尝试次数太多，请过几分钟再试。";
  return err || "题库服务出错了";
}
/** ai.probe 的失败 → 给用户的话；offline=true 表示“没法验证”（网络、超时、服务暂不可用），不是码错 */
function explainProbe(code?: string, err?: string): { error: string; offline: boolean } {
  if (code === "ACCESS_CODE_INVALID" || code === "AI_ACCESS_CODE_INVALID" || code === "AI_NEEDS_ACCESS_CODE") return { error: BAD_CODE, offline: false };
  if (code === "AI_RATE_LIMITED" || code === "RATE_LIMITED") return { error: "尝试次数太多，请过几分钟再试。", offline: true };
  if (code === "AI_TIMEOUT") return { error: "连接内置 AI 超时，访问码还没有保存，请稍后重试。", offline: true };
  return { error: `暂时连不上内置 AI，访问码还没有保存，请检查网络后重试。${err && !/访问码/.test(err) ? `（${err}）` : ""}`, offline: true };
}
/** 题包目录（不带访问码）：给调用方刷新题包列表用，失败不影响访问码结果 */
async function publicCatalog(): Promise<{ packs: BankPack[]; bundles?: BankBundleInfo[]; jobs: BankJob[]; ok: boolean; offline: boolean; error?: string; code?: string | null }> {
  try { const r = await window.trainer!.bank.catalog(); return { packs: r.packs || [], bundles: r.bundles || [], jobs: r.jobs || [], ok: r.ok, offline: !r.ok && (!!r.offline || r.code === "NETWORK"), error: r.error, code: r.code }; }
  catch { return { packs: [], jobs: [], ok: false, offline: true }; }
}
export async function verifyAndSaveCode(raw: string): Promise<CodeCheck> {
  const bridge = window.trainer?.bank;
  const code = raw.trim();
  if (!code) return { ok: false, error: "请输入访问码" };
  if (!bridge) return { ok: false, error: "当前环境不能保存访问码（需要在应用里打开）" };
  const probe = window.trainer?.ai?.probe;
  if (probe) {
    let p: Awaited<ReturnType<typeof probe>>;
    try { p = await probe(code); } catch (e: any) { return { ok: false, ...explainProbe("AI_UNAVAILABLE", e?.message) }; }
    if (!p.ok) return { ok: false, ...explainProbe(p.code, p.error) };
    const saved: any = await bridge.setConfig({ accessCode: code }).catch((e: any) => ({ ok: false, error: e?.message }));
    if (saved && saved.ok === false) return { ok: false, error: `访问码没有保存：${saved.error || saved.code || "未知原因"}` };
    await refreshAi();
    const c = await publicCatalog();
    return { ok: true, packs: c.packs, jobs: c.jobs };
  }
  // ---- 旧外壳（没有 ai.probe）：带码试连目录 → 保存 → AI 判定无效就回滚
  let r: Awaited<ReturnType<typeof bridge.catalog>>;
  try { r = await bridge.catalog({ accessCode: code }); } catch (e: any) { return { ok: false, error: e?.message || "连不上题库服务，请检查网络后重试。", offline: true }; }
  if (!r.ok) return { ok: false, error: explainBankError(r.error, r.code, r.offline), offline: !!r.offline || r.code === "NETWORK" };
  let prev: string | null = null;
  try { const cfg: any = await bridge.getConfig(); prev = typeof cfg?.accessCode === "string" ? cfg.accessCode : null; } catch { /* 新版主进程不回传明文 */ }
  const saved: any = await bridge.setConfig({ accessCode: code }).catch((e: any) => ({ ok: false, error: e?.message }));
  if (saved && saved.ok === false) return { ok: false, error: `访问码没有保存：${saved.error || saved.code || "未知原因"}` };
  await refreshAi();
  if (aiState.status === "invalid_code") {
    if (prev !== null) { await bridge.setConfig({ accessCode: prev }).catch(() => null); await refreshAi(); }
    return { ok: false, error: BAD_CODE };
  }
  return { ok: true, packs: r.packs || [], jobs: r.jobs || [] };
}
/** 已保存的访问码是否有效（重装、迁移时 ③ 自动跳过）。不返回、不显示访问码本身。
 *  有效性看 AI 状态（访问码只用于 AI）；题包目录不带码，只用来列题包和判断是否联网。 */
export async function savedCodeValid(): Promise<{ has: boolean; valid: boolean; packs: BankPack[]; bundles?: BankBundleInfo[]; jobs: BankJob[]; offline: boolean }> {
  const bridge = window.trainer?.bank;
  if (!bridge) return { has: false, valid: false, packs: [], jobs: [], offline: true };
  let has = false;
  try { const cfg: any = await bridge.getConfig(); has = !!(cfg?.hasAccessCode ?? cfg?.accessCode); } catch { /* */ }
  const [c] = await Promise.all([publicCatalog(), has ? refreshAi().catch(() => null) : null]);
  // AI 明确说“访问码无效”才算无效；AI 暂时连不上时不冤枉已保存的码
  const valid = has && aiState.status !== "invalid_code" && aiState.status !== "needs_code";
  return { has, valid, packs: c.packs, bundles: c.bundles, jobs: c.jobs, offline: c.offline };
}

/** “1 小时 30 分”“2 小时”“45 分钟” */
export function durText(m: number) { return fmtMinutes(m); }
