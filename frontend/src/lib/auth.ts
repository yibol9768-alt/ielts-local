// 账号（0.3.0，LOGIN-UI-SPEC §2–§7）：状态集中在这里，所有网络调用都走 window.trainer.account.*（§8.2），前端不直接发 HTTP 到题库服务。
// 令牌只在主进程；这里只有 signedIn / user / quota / legacy。
//
// 模拟：只在「完全没有 window.trainer」（浏览器里调试、单测）且是开发构建或显式打开 localStorage["trainer.account.mock"] 时启用。
//   应用里（有 window.trainer）永远走真实桥；旧外壳没有 account 时 supported=false，界面退回旧访问码，不会冒充已登录。
//   localStorage["trainer.account.mock"] = guest | signedIn | expired | offline | legacy | exhausted（默认 guest）
import { reactive } from "vue";
import { quotaAfterExceeded } from "./quota";
import { toast } from "./overlay";
import { friendlyError } from "./errors";
import { SUPPORT_CONTACT } from "./support";
import { IS_WEB } from "../web/session";

export type AuthStatus = "checking" | TrainerAccountState["status"];
export type AuthMode = "login" | "register";
export const authState = reactive({
  /** 有账号桥（新外壳或模拟） */
  supported: false,
  mock: false,
  ready: false,
  status: "checking" as AuthStatus,
  user: null as TrainerAccountUser | null,
  quota: null as TrainerQuota | null,
  /** 额度来自缓存（离线、登录失效时灰显） */
  quotaStale: false,
  legacy: { has: false, bound: false, retired: false, until: null } as TrainerLegacyState,
  // 全局弹窗
  dialog: { open: false, mode: "login" as AuthMode, reason: "guest" as "guest" | "expired", phone: "" },
  forgot: false,
  password: false,
  bind: false,
  /** S10-02 封号说明 */
  disabled: false,
  /** 主进程 storageWarning：钥匙串不可用时记住登录降级为 0600 文件（设置页显示风险提示） */
  storageWarning: "" as string,
  /** 被动登出原因（TOKEN_INVALID / ACCOUNT_DISABLED） */
  code: "" as string
});

// ------------------------------------------------------------ 纯工具（单测覆盖）
/** 与 bankserver/accounts.mjs 的 normalizePhone 一致：只留数字，去掉 +86 / 0086 / 86 前缀；输入框里也用它 */
export function normalizePhone(raw: string): string {
  let d = String(raw || "").replace(/\D/g, "");
  if (d.length > 11 && d.startsWith("0086")) d = d.slice(4);
  else if (d.length > 11 && d.startsWith("86")) d = d.slice(2);
  return d.slice(0, 11);
}
export const isPhone = (p: string) => /^1[3-9]\d{9}$/.test(p);
/** 138****8000；不够 11 位时只露头尾 */
export function maskPhone(p?: string | null): string {
  const d = String(p || "");
  if (d.length === 11) return `${d.slice(0, 3)}****${d.slice(7)}`;
  return d.length > 4 ? `${d.slice(0, 2)}****${d.slice(-2)}` : d ? "****" : "";
}

export type ErrField = "phone" | "password" | "password2" | "current" | "code" | "form" | "modal" | "toast";
export interface AuthErr { code: string; text: string; field: ErrField; goLogin?: boolean; cooldown?: number; clearPassword?: boolean; offline?: boolean }
const NET = /^(NETWORK|NETWORK_ERROR|OFFLINE|TIMEOUT|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|FETCH_FAILED)$/;
/** §6.1 错误码 → 界面原文和位置。ctx 区分同码在不同弹窗里的说法（绑定旧码、改密码） */
export function authErrorText(code: string, message = "", retryAfterSeconds?: number, ctx: "auth" | "bind" | "password" = "auth"): AuthErr {
  const c = String(code || "");
  const mins = Math.max(1, Math.ceil((Number(retryAfterSeconds) || 900) / 60));
  if (NET.test(c)) return { code: c, field: "form", offline: true, text: "连不上服务器。已装题包的练习、单词和计划都能照常使用，联网后再登录。" };
  switch (c) {
    case "INVALID_PHONE": return { code: c, field: "phone", text: "请输入正确的 11 位中国大陆手机号。" };
    case "WEAK_PASSWORD": return { code: c, field: "password", text: friendlyError(message, "密码 8 位以上，不能全是数字，也不能包含手机号。") };
    case "PHONE_TAKEN": return { code: c, field: "form", goLogin: true, text: "该手机号已注册，请直接登录。" };
    case "INVALID_CREDENTIALS": return { code: c, field: "form", clearPassword: true, text: "手机号或密码不对。" };
    case "LOGIN_COOLDOWN": return { code: c, field: "form", cooldown: Number(retryAfterSeconds) || mins * 60, text: `密码错误次数过多，请 ${mins} 分钟后再试。` };
    case "REGISTER_LIMIT": return { code: c, field: "form", text: /设备/.test(message) ? "这台设备今天注册的账号太多了，请明天再试。" : "当前网络今天注册的账号太多了，请明天再试。" };
    case "TOO_MANY_REQUESTS": case "RATE_LIMITED": return { code: c, field: "form", text: ctx === "bind" ? "尝试次数太多，请过几分钟再试。" : "操作太频繁，请稍后再试。" };
    case "ACCOUNT_DISABLED": return { code: c, field: "modal", text: `该账号已被停用。如有疑问，请联系人工客服。
${SUPPORT_CONTACT}` };
    case "TOKEN_INVALID": case "TOKEN_EXPIRED": return { code: c, field: "form", text: "登录已失效，请重新登录。" };
    case "ACCOUNT_MISMATCH": return { code: c, field: "form", text: "当前登录账号已变更，请刷新页面后重试。" };
    case "LOGIN_REQUIRED": return { code: c, field: "form", text: "请先登录。" };
    case "WRONG_PASSWORD": return { code: c, field: "current", text: "当前密码不对。" };
    case "NOT_AVAILABLE": return { code: c, field: "form", text: `这个功能还没上线。如需重置密码，请联系人工客服。
${SUPPORT_CONTACT}` };
    case "ACCESS_CODE_RETIRED": return { code: c, field: ctx === "bind" ? "code" : "form", text: "旧访问码过渡期已经结束，无需再绑定，登录账号即可使用 AI。" };
    case "BAD_ACCESS_CODE": case "ACCESS_CODE_INVALID": return { code: c, field: "code", text: "访问码不对，请核对后再试。" };
    case "LEGACY_ALREADY_BOUND": case "ALREADY_BOUND": return { code: c, field: "code", text: "这个账号已经绑定过旧访问码了。" };
    case "INVALID_REQUEST": case "NOT_FOUND": case "METHOD_NOT_ALLOWED": case "BODY_TOO_LARGE": case "UNSUPPORTED_MEDIA_TYPE": case "UPLOAD_TIMEOUT":
      return { code: c, field: "toast", text: "请求没有成功，请稍后重试。" };
    default: return { code: c, field: "form", text: friendlyError(message, "服务器暂时没有响应，请稍后重试。") };
  }
}

// ------------------------------------------------------------ 桥（真实 / 模拟）
function mockAllowed(): boolean {
  if (typeof window === "undefined" || window.trainer) return false;
  let flag = "";
  try { flag = localStorage.getItem("trainer.account.mock") || ""; } catch { /* 无存储 */ }
  return !!flag || !!import.meta.env?.DEV;
}
let mockBridge: TrainerAccountBridge | null = null;
export function getBridge(): TrainerAccountBridge | null {
  const real = typeof window !== "undefined" ? window.trainer?.account : undefined;
  if (real) return real;
  if (!mockAllowed()) return null;
  return (mockBridge ||= makeMockBridge());
}
export const isMock = () => typeof window !== "undefined" && !window.trainer?.account && !!mockBridge;

/** 开发/单测用模拟账号（与 §8.2 同形状）。admin = 管理员四项不限；adminMixed = 管理员写作有限额、其余不限。密码 wrongpass1 → 密码错；cooldown11 → 冷却；手机号 13900139000 注册 → 已注册 */
export function makeMockBridge(initial?: string): TrainerAccountBridge {
  let mode = initial || "";
  if (!mode) { try { mode = localStorage.getItem("trainer.account.mock") || "guest"; } catch { mode = "guest"; } }
  const reset = () => { const d = new Date(); d.setUTCHours(16, 0, 0, 0); if (d.getTime() <= Date.now()) d.setUTCDate(d.getUTCDate() + 1); return d.toISOString(); };
  const quota = (w = 2): TrainerQuota => ({ resetAt: reset(), boost: 1, features: { writing: { limit: 5, used: w, remaining: 5 - w }, chat: { limit: 50, used: 9, remaining: 41 }, speaking: { limit: 20, used: 2, remaining: 18, feedbackCredits: 0 }, photo: { limit: 10, used: 1, remaining: 9 } } });
  const inf = (used: number): TrainerQuotaFeature => ({ limit: null, used, remaining: null, unlimited: true });
  const adminQuota = (mixed: boolean): TrainerQuota => ({ resetAt: reset(), boost: 1, features: { writing: mixed ? { limit: 1000, used: 6, remaining: 994 } : inf(6), chat: inf(37), speaking: inf(3), photo: inf(0) } });
  const admin = mode === "admin" || mode === "adminMixed";
  const user: TrainerAccountUser = { id: 1, phone: "13800138000", email: null, legacyCodeBound: false, activeSessions: 2, ...(admin ? { role: "admin" as const } : {}) };
  const legacy = { has: mode === "legacy", bound: false, retired: false, until: null };
  let st: TrainerAccountState =
    admin ? { signedIn: true, user, quota: adminQuota(mode === "adminMixed"), status: "signedIn", legacy }
    : mode === "signedIn" || mode === "exhausted" ? { signedIn: true, user, quota: quota(mode === "exhausted" ? 5 : 2), status: "signedIn", legacy }
    : mode === "expired" ? { signedIn: false, user: null, quota: quota(), status: "expired", legacy }
    : mode === "offline" ? { signedIn: true, user, quota: quota(), status: "offline", legacy }
    : { signedIn: false, user: null, quota: null, status: "guest", legacy };
  const subs = new Set<(s: TrainerAccountState) => void>();
  const emit = () => subs.forEach((f) => f(JSON.parse(JSON.stringify(st))));
  const wait = () => new Promise((r) => setTimeout(r, 200));
  const fail = (code: string, error: string, extra: object = {}) => ({ ok: false as const, code, error, ...extra });
  const signIn = (phone: string) => { st = { ...st, signedIn: true, status: "signedIn", user: { ...user, phone }, quota: quota(0) }; emit(); return { ok: true as const, user: st.user! }; };
  return {
    async state() { return JSON.parse(JSON.stringify(st)); },
    async login(i) { await wait(); if (i.password === "wrongpass1") return fail("INVALID_CREDENTIALS", "手机号或密码不对。"); if (i.password === "cooldown11") return fail("LOGIN_COOLDOWN", "", { retryAfterSeconds: 900 }); return signIn(i.phone); },
    async register(i) { await wait(); if (i.phone === "13900139000") return fail("PHONE_TAKEN", "该手机号已注册，请直接登录。"); if (/^\d+$/.test(i.password)) return fail("WEAK_PASSWORD", "密码不能全是数字。"); if (i.password.length < 8) return fail("WEAK_PASSWORD", "密码至少 8 位。"); return signIn(i.phone); },
    async logout() { st = { ...st, signedIn: false, status: "guest", user: null, quota: null }; emit(); return { ok: true }; },
    async logoutAll() { st = { ...st, signedIn: false, status: "guest", user: null, quota: null }; emit(); return { ok: true, revokedSessions: 1 }; },
    async changePassword(i) { await wait(); return i.currentPassword === "wrongpass1" ? fail("WRONG_PASSWORD", "当前密码不对。") : { ok: true, revokedSessions: 1 }; },
    async me() { return st.signedIn && st.user && st.quota ? { ok: true, user: st.user, quota: st.quota } : fail("LOGIN_REQUIRED", "请先登录。"); },
    async bindLegacy(i) { await wait(); if (!i?.code && !st.legacy.has) return fail("BAD_ACCESS_CODE", "本机没有保存旧访问码，请手动输入。"); if (i?.code && !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(i.code)) return fail("BAD_ACCESS_CODE", "访问码不对"); st = { ...st, legacy: { ...st.legacy, bound: true }, user: st.user && { ...st.user, legacyCodeBound: true } }; emit(); return { ok: true, legacyCodeBound: true }; },
    async deleteAccount() { await wait(); st = { ...st, signedIn: false, status: "guest", user: null, quota: null }; emit(); return { ok: true }; },
    onChange(cb) { subs.add(cb); return () => subs.delete(cb); }
  };
}

// ------------------------------------------------------------ 状态同步
const listeners = new Set<(prev: AuthStatus) => void>();
const beforeLogoutHooks = new Set<() => void>();
let explicitLogoutDepth = 0;
/** 账号状态变化（登录、退出、失效、离线）时回调；lib/ai.ts 用它重新判断 AI 状态 */
export function onAuthChange(cb: (prev: AuthStatus) => void) { listeners.add(cb); return () => listeners.delete(cb); }
/** 主动退出/注销前回调（用于在发退出请求前立即中止待同步草稿队列） */
export function registerBeforeLogout(cb: () => void) { beforeLogoutHooks.add(cb); return () => beforeLogoutHooks.delete(cb); }
/** 当前是否正处于用户主动退出/注销流程中 */
export const isExplicitLogout = () => explicitLogoutDepth > 0;
function runBeforeLogoutHooks() { beforeLogoutHooks.forEach((f) => { try { f(); } catch { /* 忽略 */ } }); }

export function applyState(s: TrainerAccountState | null | undefined) {
  if (!s || typeof s !== "object") return;
  const prev = authState.status;
  let status = (["guest", "signedIn", "expired", "offline"].includes(s.status) ? s.status : s.signedIn ? "signedIn" : "guest") as AuthStatus;
  // 网页版被动 401 失效时 web/bridge.ts 会返回 guest 且不删 trainer.web.uid；区别于主动退出，转为 expired 以免误删未同步草稿
  if (IS_WEB && status === "guest" && !isExplicitLogout()) {
    try {
      const uid = localStorage.getItem("trainer.web.uid");
      const owner = localStorage.getItem("trainer.draft.owner.v1");
      const wasSigned = prev === "signedIn" || prev === "offline";
      if (uid && uid.trim() && (wasSigned || (prev === "checking" && owner === `acct:${uid.trim()}`))) {
        status = "expired";
      }
    } catch { /* 存储不可读时不改写状态 */ }
  }
  authState.status = status;
  authState.user = s.user || null;
  // 失效 / 离线时保留上次额度（灰显）；退出到 guest 清掉
  if (s.quota) authState.quota = s.quota;
  else if (status === "guest") authState.quota = null;
  authState.quotaStale = status === "expired" || status === "offline";
  authState.legacy = { has: !!s.legacy?.has, bound: !!(s.legacy?.bound || s.user?.legacyCodeBound), retired: !!s.legacy?.retired || s.legacy?.active === false, until: s.legacy?.until ?? null, active: s.legacy?.active ?? null, prompt: !!s.legacy?.prompt };
  authState.storageWarning = typeof s.storageWarning === "string" ? s.storageWarning : "";
  authState.code = String(s.code || "");
  const wasIn = prev === "signedIn" || prev === "offline";
  // 被动登出（S10）：封号弹说明；令牌失效/被踢给一次可点的提示。学习数据不动、不跳页
  if (status === "expired" && prev !== "expired") {
    if (authState.code === "ACCOUNT_DISABLED") authState.disabled = true;
    else if (wasIn) toast("登录已失效，请重新登录后继续使用 AI。", "info", { ms: 8000, action: { label: "重新登录", run: () => openAuth("login") } });
  }
  // 旧码绑定提示（主进程 legacy.prompt）：同一次登录只弹一次
  if (s.legacy?.prompt && (status === "signedIn" || status === "offline") && shouldPromptBind()) authState.bind = true;
  authState.ready = true;
  if (prev !== status) listeners.forEach((f) => { try { f(prev); } catch { /* 忽略 */ } });
}

let initing: Promise<void> | null = null;
let offChange: (() => void) | undefined;
const timeout = <T>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
/** 启动时读一次账号状态并订阅变化。§2.2：≤4 秒，超时按未登录处理，不能卡启动 */
export function initAuth(): Promise<void> {
  if (initing) return initing;
  initing = (async () => {
    const b = getBridge();
    authState.supported = !!b; authState.mock = isMock();
    if (!b) { authState.status = "guest"; authState.ready = true; return; }
    if (!offChange) { try { offChange = b.onChange((s) => applyState(s)); } catch { /* 旧桥 */ } }
    try { applyState(await timeout(b.state(), 4000)); }
    catch { if (authState.status === "checking") { authState.status = "guest"; authState.ready = true; } }
  })();
  return initing;
}
/** 拉一次 me 更新用户和额度（设置页打开、AI 调用后、跨 0 点） */
export async function refreshAccount(): Promise<void> {
  const b = getBridge(); if (!b) return;
  await initAuth();
  if (authState.status !== "signedIn" && authState.status !== "offline") return;
  try {
    const r = await b.me();
    if (r.ok) {
      authState.user = r.user; authState.quota = r.quota; authState.quotaStale = false;
      if (authState.status === "offline") { const p = authState.status; authState.status = "signedIn"; toast("已重新连上，AI 可以用了。", "ok"); listeners.forEach((f) => f(p)); }
    }
    else if (NET.test(r.code)) { if (authState.status !== "offline") { const p = authState.status; authState.status = "offline"; authState.quotaStale = true; listeners.forEach((f) => f(p)); } }
    else if (/TOKEN_INVALID|LOGIN_REQUIRED/.test(r.code)) applyState({ ...(await b.state()) });
  } catch { /* 静默 */ }
}
/** 跨 0 点后第一次用 AI 前刷新一次（§S7 规则） */
export function quotaMaybeStale(now = Date.now()) { const t = Date.parse(authState.quota?.resetAt || ""); return Number.isFinite(t) && t <= now; }
/** AI 调用收到 AI_QUOTA_EXCEEDED：本地把该 feature 置 0 */
export function noteQuotaExceeded(e: { feature?: string; limit?: number; used?: number; resetAt?: string }) {
  authState.quota = quotaAfterExceeded(authState.quota, e);
}
/** AI 响应里带了最新额度就用它 */
export function noteQuota(q: TrainerQuota | null | undefined) { if (q && typeof q === "object" && q.features) { authState.quota = q; authState.quotaStale = false; } }

// ------------------------------------------------------------ 动作
export type Outcome = { ok: true } | ({ ok: false } & AuthErr);
const toErr = (r: { code?: string; error?: string; retryAfterSeconds?: number }, ctx?: "auth" | "bind" | "password"): Outcome => ({ ok: false, ...authErrorText(String(r?.code || ""), String(r?.error || ""), r?.retryAfterSeconds, ctx) });
const noBridge = (): Outcome => ({ ok: false, code: "UNSUPPORTED", field: "form", text: "当前版本还不支持账号登录，请先更新应用。" });
async function run<T extends { ok: boolean }>(f: () => Promise<T>, ctx?: "auth" | "bind" | "password"): Promise<{ r: T | null; out: Outcome }> {
  try { const r = await f(); return { r, out: r.ok ? { ok: true } : toErr(r as any, ctx) }; }
  catch (e: any) { return { r: null, out: toErr({ code: e?.code || "NETWORK", error: e?.message }, ctx) }; }
}
async function afterSignIn() {
  const b = getBridge(); if (!b) return;
  try { applyState(await b.state()); } catch { /* */ }
  await refreshAccount();
}
export async function login(phone: string, password: string, remember: boolean): Promise<Outcome> {
  const b = getBridge(); if (!b) return noBridge();
  const { out } = await run(() => b.login({ phone: normalizePhone(phone), password, remember }));
  if (out.ok) await afterSignIn(); else if (out.field === "modal") authState.disabled = true;
  return out;
}
export async function register(phone: string, password: string): Promise<Outcome> {
  const b = getBridge(); if (!b) return noBridge();
  const { out } = await run(() => b.register({ phone: normalizePhone(phone), password }));
  if (out.ok) await afterSignIn(); else if (out.field === "modal") authState.disabled = true;
  return out;
}
/** §S5：先本地清令牌再尽力通知服务端（主进程负责）；不清旧访问码（主会话 §9-1） */
export async function logout(): Promise<void> {
  const b = getBridge(); if (!b) return;
  runBeforeLogoutHooks();
  explicitLogoutDepth++;
  try {
    try { await b.logout(); } catch { /* 本地退出不受服务端影响 */ }
    try { applyState(await b.state()); } catch { applyState({ signedIn: false, user: null, quota: null, status: "guest", legacy: authState.legacy }); }
  } finally {
    explicitLogoutDepth = Math.max(0, explicitLogoutDepth - 1);
  }
}
export async function logoutAll(): Promise<Outcome> {
  const b = getBridge(); if (!b) return noBridge();
  runBeforeLogoutHooks();
  explicitLogoutDepth++;
  try {
    const { out } = await run(() => b.logoutAll());
    if (out.ok) { try { applyState(await b.state()); } catch { /* */ } }
    return out;
  } finally {
    explicitLogoutDepth = Math.max(0, explicitLogoutDepth - 1);
  }
}
export async function changePassword(currentPassword: string, newPassword: string): Promise<Outcome> {
  const b = getBridge(); if (!b) return noBridge();
  return (await run(() => b.changePassword({ currentPassword, newPassword }), "password")).out;
}
/** code 为空：让主进程直接用本机保存的旧码绑定（LOGIN-BRIDGE-CHANGES）；手输时传入 code */
export async function bindLegacy(code = ""): Promise<Outcome> {
  const b = getBridge(); if (!b) return noBridge();
  const c = code.trim();
  const { out } = await run(() => b.bindLegacy(c ? { code: c } : {}), "bind");
  if (out.ok) { authState.legacy = { ...authState.legacy, bound: true }; if (authState.user) authState.user = { ...authState.user, legacyCodeBound: true }; }
  else if (out.code === "ACCESS_CODE_RETIRED") authState.legacy = { ...authState.legacy, retired: true };
  return out;
}
export const canDeleteAccount = () => typeof getBridge()?.deleteAccount === "function";
export async function deleteAccount(password: string): Promise<Outcome> {
  const b = getBridge(); if (!b?.deleteAccount) return { ok: false, code: "NOT_AVAILABLE", field: "form", text: `暂时无法自助注销账号，请联系人工客服。
${SUPPORT_CONTACT}` };
  const del = b.deleteAccount.bind(b);
  runBeforeLogoutHooks();
  explicitLogoutDepth++;
  try {
    const { out } = await run(() => del({ password }), "password");
    if (out.ok) { try { applyState(await b.state()); } catch { /* */ } }
    return out;
  } finally {
    explicitLogoutDepth = Math.max(0, explicitLogoutDepth - 1);
  }
}

// ------------------------------------------------------------ 弹窗入口
/** 所有 AI 引导统一从这里进（替换旧的 openAccessCode）。expired 时默认登录 tab */
export function openAuth(mode: AuthMode = "login", phone = "") {
  authState.dialog = { open: true, mode: authState.status === "expired" ? "login" : mode, reason: authState.status === "expired" ? "expired" : "guest", phone };
}
export function closeAuth() { authState.dialog.open = false; }
export function openForgot() { authState.forgot = true; }
export function openPassword() { authState.password = true; }
export function openBind() { authState.bind = true; }

/** 登录成功后的旧码绑定提示：每个账号只提示一次（主进程 trainer-account.json 的 legacyPromptedFor 没暴露给渲染层，这里用本地存储兜底） */
const promptedThisRun = new Set<string>();
export function shouldPromptBind(): boolean {
  if (!authState.legacy.has || authState.legacy.bound || authState.legacy.retired || !authState.user) return false;
  const id = String(authState.user.id ?? maskPhone(authState.user.phone));
  // 新主进程给 legacy.prompt：以它为准（它按题库源+账号记了“只提示一次”），本次运行内去重
  if (authState.legacy.prompt) { if (promptedThisRun.has(id)) return false; promptedThisRun.add(id); return true; }
  const key = `trainer.account.legacyPrompted.${id}`;
  try { if (localStorage.getItem(key)) return false; localStorage.setItem(key, "1"); } catch { /* 无存储：照样提示一次 */ }
  return true;
}

if (typeof window !== "undefined") (window as any).__openAuth = openAuth; // 截图脚本 / 调试用
