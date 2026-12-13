// 网页版的 window.trainer：用同源 HTTPS 接口实现桌面 preload 暴露的桥（localapp/app/dist-electron/preload/index.cjs）。
// 页面代码照旧调 window.trainer.*；桌面专有能力（下载题包、文件夹、应用更新、菜单）在网页里没有或为空操作。
import { IS_WEB, WEB_API, WebHttpError, deviceId, deviceName, getExpectedAccountId, refreshSession, requestId, webFetch, webJson, webWrite } from "./session";
import { clearData, initPrefetch, takeEarlyTopics } from "./prefetch";

type State = TrainerAccountState;
const legacy: TrainerLegacyState = { has: false, bound: false, retired: false, until: null, active: null, prompt: false };
const SIGNED = "trainer.web.signedIn";
const subs = new Set<(s: State) => void>();
let last: State | null = null;
function emit(s: State) {
  last = s;
  // 被动过期（expired）不把 trainer.web.signedIn 置 0，以免误触发同账号其他标签页的 stale_tab 锁定
  if (s.status !== "expired") {
    try { localStorage.setItem(SIGNED, s.signedIn ? "1" : "0"); } catch { /* */ }
  }
  subs.forEach((f) => { try { f(JSON.parse(JSON.stringify(s))); } catch { /* */ } });
}
const guest = (): State => ({ signedIn: false, user: null, quota: null, status: "guest", legacy });
const wasSignedIn = () => { try { return localStorage.getItem(SIGNED) === "1"; } catch { return false; } };
const hasRememberedUid = () => { try { return Boolean(localStorage.getItem("trainer.web.uid")?.trim()); } catch { return false; } };

async function readState(opts?: { retryAuth?: boolean }): Promise<State> {
  try {
    const res = await webFetch("/v1/auth/me", {}, { timeout: 8000, ...(opts?.retryAuth === false ? { retryAuth: false } : {}) });
    const j = await res.json().catch(() => null);
    if (res.ok && j?.user) return { signedIn: true, status: "signedIn", user: j.user, quota: j.quota ?? null, legacy };
    if (res.status === 403 && j?.error === "ACCOUNT_DISABLED") return { ...guest(), status: "expired", code: "ACCOUNT_DISABLED" };
    if (res.status === 401 && (last?.signedIn || (wasSignedIn() && hasRememberedUid()))) {
      return { ...guest(), status: "expired", quota: last?.quota ?? null, code: String(j?.error || "TOKEN_EXPIRED") };
    }
    return guest();
  } catch {
    // 断网：之前登录过就按“离线”显示，联网后再确认
    return wasSignedIn() ? { signedIn: true, status: "offline", user: last?.user ?? { phone: "" }, quota: last?.quota ?? null, legacy } : guest();
  }
}

function failOf(e: any): { ok: false; code: string; error: string; retryAfterSeconds?: number } {
  if (e instanceof WebHttpError) {
    const b = e.body || {};
    return { ok: false, code: String(b.error || e.code), error: String(b.message || e.message), ...(b.retryAfterSeconds || e.retryAfter ? { retryAfterSeconds: Number(b.retryAfterSeconds || e.retryAfter) } : {}) };
  }
  return { ok: false, code: "NETWORK", error: "连不上服务器" };
}
/** 登录成功：记下账号；换了账号先同步更新 UID 立即通知其他标签页，再清上一个账号留在本机的数据快照（prefetch.ts） */
async function rememberUser(user: any) {
  const id = user?.id != null ? String(user.id) : "";
  try {
    const prev = localStorage.getItem("trainer.web.uid");
    if (prev && prev !== id) {
      if (id) localStorage.setItem("trainer.web.uid", id);
      else localStorage.removeItem("trainer.web.uid");
      await clearData({ keepUid: Boolean(id) });
      return;
    }
    if (id) localStorage.setItem("trainer.web.uid", id);
  } catch { /* */ }
}
async function authPost<T = any>(route: string, body: object): Promise<T> {
  return webJson<T>("/v1/auth/" + route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, { timeout: 20000 });
}

const account: TrainerAccountBridge = {
  async state() { const s = await readState(); last = s; return s; },
  async register(i) {
    try {
      const r = await authPost("register", { phone: i.phone, password: i.password, confirmPassword: i.password, deviceId: deviceId(), deviceName: deviceName() });
      await rememberUser(r.user); emit(await readState()); return { ok: true, user: r.user };
    } catch (e) { return failOf(e); }
  },
  async login(i) {
    try {
      const r = await authPost("login", { phone: i.phone, password: i.password, deviceId: deviceId(), deviceName: deviceName() });
      await rememberUser(r.user); emit(await readState()); return { ok: true, user: r.user };
    } catch (e) { return failOf(e); }
  },
  async logout() { try { await authPost("logout", {}); } catch { /* 本地也要退出 */ } await clearData(); emit(guest()); return { ok: true }; },
  async logoutAll() { try { const r = await authPost("logout-all", {}); await clearData(); emit(guest()); return { ok: true, revokedSessions: Number(r?.revokedSessions) || 0 }; } catch (e) { return failOf(e); } },
  async changePassword(i) { try { const r = await authPost("password", i); return { ok: true, revokedSessions: Number(r?.revokedSessions) || 0 }; } catch (e) { return failOf(e); } },
  async me() {
    try { const r = await webJson("/v1/auth/me"); return { ok: true, user: r.user, quota: r.quota }; }
    catch (e) { return failOf(e); }
  },
  async bindLegacy() { return { ok: false, code: "NOT_AVAILABLE", error: "网页版不需要绑定旧访问码。" }; },
  async deleteAccount(i) { try { await authPost("delete", i); await clearData(); emit(guest()); return { ok: true }; } catch (e) { return failOf(e); } },
  onChange(cb) { subs.add(cb); return () => subs.delete(cb); }
};

// ------------------------------------------------------------ 督学：/v1/coach/*（webapi/learning.mjs 的 coachRoutes）
async function coachCall(method: "GET" | "POST" | "PUT", endpoint: string, body?: unknown) {
  let status: number, j: any;
  if (method === "GET") {
    const res = await webFetch("/v1/coach/" + endpoint, {}, { timeout: 30000 });
    status = res.status; j = await res.json().catch(() => null);
  } else ({ status, body: j } = await webWrite(method, "/v1/coach/" + endpoint, body ?? {}));
  if (j && j.ok === false) return j;                        // 督学业务失败 {ok:false,code,error}
  if (j && String(j.code) === "200") return j.data;
  return { ok: false, code: String(j?.error || j?.code || status), error: String(j?.message || j?.msg || "督学服务暂时不可用") };
}
const noop = () => () => {};
const chatSubs = new Set<(c: string) => void>();
const planSubs = new Set<(c: string) => void>();
const listen = (set: Set<(c: string) => void>) => (cb: (c: string) => void) => { set.add(cb); return () => { set.delete(cb); }; };
const FRIENDLY: Record<string, string> = {
  AI_UNAVAILABLE: "AI 教练暂时不可用，请稍后再试", NETWORK: "连不上服务器，请检查网络后重试",
  AI_CONVERSATION_BUSY: "教练还在回复上一条消息", COACH_PLAN_BUSY: "正在生成学习计划，请等本次完成"
};
const RETRY = new Set(["AI_UNAVAILABLE", "NETWORK", "AI_UPSTREAM_ERROR", "502", "503", "504"]);
/**
 * 教练的 AI 操作（聊天、调整计划、AI 生成计划）：POST /v1/coach/stream/<op>，服务端流式返回（webapi/coach-stream.mjs）。
 * 还没开始出字就失败（服务暂时不可用、断网）时，用同一个请求 ID 自动重试一次：额度由 bankserver 按请求 ID 去重，不会重复扣。
 */
async function coachStream(op: string, body: unknown, subs: Set<(c: string) => void>): Promise<any> {
  const id = requestId();
  let fail: any = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    let started = false;
    try {
      const res = await webFetch("/v1/coach/stream/" + op, { method: "POST", headers: { "Content-Type": "application/json", "X-AI-Request-Id": id }, body: JSON.stringify(body ?? {}) }, { timeout: 60000 });
      if (!res.ok || !(res.headers.get("content-type") || "").includes("event-stream")) {
        const j = await res.json().catch(() => null);
        const code = String(j?.error || j?.code || res.status);
        fail = { ok: false, code, error: FRIENDLY[code] || String(j?.message || j?.msg || "") || "暂时没能完成，请稍后重试", ...(j?.data ? { data: j.data } : {}) };
        if (attempt === 0 && RETRY.has(code)) { await new Promise((r) => setTimeout(r, 800)); continue; }
        return fail;
      }
      const reader = res.body!.getReader(); const dec = new TextDecoder(); let buf = "";
      fail = null;
      read: for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const frame = buf.slice(0, i); buf = buf.slice(i + 2);
          let ev = "message"; const data: string[] = [];
          for (const line of frame.split("\n")) { if (line.startsWith("event:")) ev = line.slice(6).trim(); else if (line.startsWith("data:")) data.push(line.slice(5).trim()); }
          if (!data.length) continue;
          const d = JSON.parse(data.join("\n"));
          if (ev === "chunk" || ev === "progress") { if (ev === "chunk") started = true; subs.forEach((f) => { try { f(String(d?.text ?? "")); } catch { /* */ } }); }
          else if (ev === "done") return d;
          else if (ev === "error") {
            const code = String(d?.code || "COACH_ERROR");
            fail = { ok: false, code, error: FRIENDLY[code] || String(d?.msg || "") || "暂时没能完成，请稍后重试", ...(d?.data ? { data: d.data } : {}) };
            if (attempt === 0 && !started && RETRY.has(code)) { await reader.cancel().catch(() => null); break read; }
            return fail;
          }
        }
      }
      // 流在 done 之前断了（或第一次就遇到可重试的错误）：还没出字就用同一个请求 ID 再试一次
      fail ??= { ok: false, code: "NETWORK", error: FRIENDLY.NETWORK };
      if (attempt === 0 && !started) { await new Promise((r) => setTimeout(r, 800)); continue; }
      return fail;
    } catch (e: any) {
      fail = { ok: false, code: e?.code === "ABORTED" ? "ABORTED" : "NETWORK", error: e?.code === "ABORTED" ? "已停止" : FRIENDLY.NETWORK };
      if (attempt === 0 && !started && e?.code !== "ABORTED") { await new Promise((r) => setTimeout(r, 800)); continue; }
      return fail;
    }
  }
  return fail;
}
const coach = {
  getProfile: () => coachCall("GET", "profile"),
  saveProfile: (p: unknown) => coachCall("PUT", "profile", p),
  generatePlan: (o: any) => (o?.useAi === true ? coachStream("generate-plan", { useAi: true }, planSubs) : coachCall("POST", "generate-plan", o ?? {})),
  onPlanProgress: listen(planSubs),
  getPlan: () => coachCall("GET", "plan"),
  today: () => coachCall("GET", "today"),
  dailyMessage: (o: unknown) => coachCall("POST", "daily-message", o ?? {}),
  onMessageChunk: noop,
  adjustPlan: (o: unknown) => coachStream("adjust-plan", o, planSubs),
  previewAdjust: (o: unknown) => coachStream("preview-adjust", o, planSubs),
  refillMaterials: () => coachCall("POST", "refill-materials", {}),
  setTaskStatus: (o: unknown) => coachCall("PUT", "task-status", o),
  checkin: () => coachCall("POST", "checkin", {}),
  profileAnalysis: () => coachCall("GET", "profile-analysis"),
  diagnosisReport: (o: unknown) => coachCall("POST", "diagnosis-report", o ?? {}),
  onDiagnosisChunk: noop,
  startDiagnostic: (o: unknown) => coachCall("POST", "start-diagnostic", o ?? {}),
  practiceByType: (o: unknown) => coachCall("POST", "practice-by-type", o ?? {}),
  chat: {
    history: () => coachCall("GET", "chat-history"),
    send: (text: string) => coachStream("chat-send", { text }, chatSubs),
    clear: () => coachCall("POST", "chat-clear", {}),
    onChunk: listen(chatSubs)
  }
};

// ------------------------------------------------------------ 题库目录：网页里题目都在服务器上，“已安装”=服务器已上线
async function catalog() {
  try {
    const r = await webJson<{ packs: any[] }>("/v1/catalog");
    const packs: BankPack[] = (r.packs || []).map((p) => ({ id: p.packId || p.id, name: p.name, version: String(p.version), sizeBytes: 0, sha256: p.sha256 ?? null, access: "public", counts: p.counts }));
    return { ok: true, packs, bundles: [], jobs: [] as BankJob[] };
  } catch (e: any) { return { ok: false, packs: [], bundles: [], jobs: [], error: e?.message, code: e?.code === "NETWORK" ? "NETWORK" : String(e?.code || ""), offline: e?.code === "NETWORK" }; }
}

async function micAccess() {
  if (!navigator.mediaDevices?.getUserMedia) return { granted: false, status: "unsupported", openSettings: false };
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((t) => t.stop());
    return { granted: true, status: "granted", openSettings: false };
  } catch (e: any) {
    const denied = e?.name === "NotAllowedError" || e?.name === "SecurityError";
    return { granted: false, status: denied ? "denied" : "unknown", openSettings: denied };
  }
}

// ------------------------------------------------------------ 商业化与运维透传（C19）
function toQS(params?: Record<string, unknown>): string {
  if (!params) return "";
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v).trim() !== "") sp.set(k, String(v).trim());
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}
function authWriteOpts() {
  const expectedAccountId = getExpectedAccountId();
  return expectedAccountId ? { timeout: 20000, expectedAccountId } : { timeout: 20000 };
}
async function bridgeCall<T = any>(fn: () => Promise<T>) {
  try {
    const r: any = await fn();
    if (r && typeof r === "object" && !Array.isArray(r)) return { ok: true, ...r };
    return { ok: true, data: r };
  } catch (e) {
    return failOf(e);
  }
}

const commercial = {
  entitlement: () => bridgeCall(() => webJson("/v1/auth/entitlement")),
  redeem: (input: { code: string }) => bridgeCall(() => webJson("/v1/auth/redeem", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input ?? {}) }, authWriteOpts())),
  orders: (query?: { limit?: number; offset?: number }) => bridgeCall(() => webJson(`/v1/auth/orders${toQS(query)}`)),
  createOrder: (body: Record<string, unknown>) => bridgeCall(() => webJson("/v1/billing/orders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) }, authWriteOpts())),
  cancelOrder: (orderNo: string) => bridgeCall(() => webJson(`/v1/billing/orders/${encodeURIComponent(String(orderNo))}/cancel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }, authWriteOpts())),
  getProfile: () => bridgeCall(() => webJson("/v1/auth/profile")),
  updateProfile: (patch: Record<string, unknown>) => bridgeCall(() => webJson("/v1/auth/profile", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch ?? {}) }, authWriteOpts())),
  sessions: () => bridgeCall(() => webJson("/v1/auth/sessions")),
  async revokeSession(sessionId: number | string) {
    try {
      const r: any = await webJson(`/v1/auth/sessions/${encodeURIComponent(String(sessionId))}`, { method: "DELETE" }, authWriteOpts());
      if (r?.isCurrent) { await clearData(); emit(guest()); }
      return { ok: true, ...r };
    } catch (e) { return failOf(e); }
  },
  referral: () => bridgeCall(() => webJson("/v1/auth/referral")),
  claimReferral: (input: { code: string }) => bridgeCall(() => webJson("/v1/auth/referral/claim", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input ?? {}) }, authWriteOpts())),
  checkoutPreview: (body: Record<string, unknown>) => bridgeCall(() => webJson("/v1/billing/checkout-preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) }, authWriteOpts())),
  listFeedback: (query?: { limit?: number; offset?: number }) => bridgeCall(() => webJson(`/v1/support/feedback${toQS(query)}`)),
  submitFeedback: (body: Record<string, unknown>) => bridgeCall(() => webJson("/v1/support/feedback", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) }, authWriteOpts()))
};

const admin = {
  overview: () => bridgeCall(() => webJson("/v1/admin/overview")),
  orders: (query?: Record<string, unknown>) => bridgeCall(() => webJson(`/v1/admin/orders${toQS(query)}`)),
  fulfillOrder: (orderNo: string, body?: Record<string, unknown>) => bridgeCall(() => webJson(`/v1/admin/orders/${encodeURIComponent(String(orderNo))}/fulfill`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) }, authWriteOpts())),
  rejectOrder: (orderNo: string, body?: Record<string, unknown>) => bridgeCall(() => webJson(`/v1/admin/orders/${encodeURIComponent(String(orderNo))}/reject`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) }, authWriteOpts())),
  listUsers: (query?: Record<string, unknown>) => bridgeCall(() => webJson(`/v1/admin/users${toQS(query)}`)),
  setUserPlan: (userId: number | string, body: Record<string, unknown>) => bridgeCall(() => webJson(`/v1/admin/users/${encodeURIComponent(String(userId))}/plan`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) }, authWriteOpts())),
  setUserStatus: (userId: number | string, body: Record<string, unknown>) => bridgeCall(() => webJson(`/v1/admin/users/${encodeURIComponent(String(userId))}/status`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) }, authWriteOpts())),
  grantUserCredits: (userId: number | string, body: Record<string, unknown>) => bridgeCall(() => webJson(`/v1/admin/users/${encodeURIComponent(String(userId))}/credits`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) }, authWriteOpts())),
  listCdkeys: (query?: Record<string, unknown>) => bridgeCall(() => webJson(`/v1/admin/cdkeys${toQS(query)}`)),
  createCdkeys: (body: Record<string, unknown>) => bridgeCall(() => webJson("/v1/admin/cdkeys", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) }, authWriteOpts())),
  revokeCdkey: (id: number | string) => bridgeCall(() => webJson(`/v1/admin/cdkeys/${encodeURIComponent(String(id))}/revoke`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }, authWriteOpts())),
  listFeedback: (query?: Record<string, unknown>) => bridgeCall(() => webJson(`/v1/admin/feedback${toQS(query)}`)),
  updateFeedback: (id: number | string, body: Record<string, unknown>) => bridgeCall(() => webJson(`/v1/admin/feedback/${encodeURIComponent(String(id))}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) }, authWriteOpts())),
  listAudit: (query?: Record<string, unknown>) => bridgeCall(() => webJson(`/v1/admin/audit${toQS(query)}`))
};

export function makeWebTrainer(): TrainerBridge {
  const dark = () => typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
  const t: any = {
    apiBase: WEB_API,
    web: true,
    info: async () => ({ version: __APP_VERSION__, uiVersion: __APP_VERSION__, platform: "web", fakeMac: false, electron: "", userData: "" }),
    setTheme: async (source: string) => ({ dark: source === "dark" || (source === "system" && dark()) }),
    setOverlayColor: async () => null,
    pickPackFile: async () => null,
    onMenu: noop,
    speaking: {
      // 题库约 1.4 MB：走浏览器缓存 + ETag 再验证，再次打开只回 304
      // 口语题库：公开地址，Cloudflare 边缘和 Service Worker 都缓存；口语页打开时 early.js 已提前请求
      topics: async () => {
        let r: any = await (takeEarlyTopics() ?? Promise.resolve(null));
        if (!r) r = await fetch(location.origin + "/web/data/speaking-topics.js", { credentials: "same-origin" }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
        if (!r) r = await webJson("/v1/speaking/topics", { cache: "no-cache" });
        return r?.data?.topics ?? r?.topics ?? [];
      },
      requestMicrophoneAccess: micAccess,
      // 网页打不开系统设置：点了给出浏览器里的打开方法（不做成没反应的按钮）
      openMicrophoneSettings: async () => {
        const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
        const tip = ios ? "在 iPhone「设置 → Safari 浏览器 → 麦克风」选「询问」或「允许」，回到这里点「再试一次」。"
          : "点地址栏左侧的锁形图标，把「麦克风」改成「允许」，再点「再试一次」。";
        const { toast } = await import("../lib/overlay");
        toast(tip, "info");
        return null;
      }
    },
    coach,
    account,
    commercial,
    admin,
    bank: {
      getConfig: async () => ({ sourceUrl: "", accessCode: "", hasAccessCode: false }),
      setConfig: async () => ({ ok: false, error: "网页版不需要设置题库源" }),
      catalog,
      jobs: async () => [],
      download: async () => ({ ok: false, error: "网页版不需要下载题包，题目都在服务器上。" }),
      pause: async () => false,
      cancel: async () => false,
      onProgress: noop,
      bundleStatus: async () => ({ ok: true, bundles: [] }),
      onBundleProgress: noop
    }
  };
  return t as TrainerBridge;
}

export function installWebTrainer() {
  if (!IS_WEB || typeof window === "undefined") return;
  initPrefetch();
  window.trainer = makeWebTrainer();
  // 接口返回 401 且刷新失败：同步一次登录状态（免重复刷 refresh）
  window.addEventListener("trainer-web-auth", () => { void readState({ retryAuth: false }).then((s) => { if (s.status !== last?.status) emit(s); }); });
  // 页面回到前台时确认一次登录状态（iPhone 切后台很久回来，Cookie 可能已过期）
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || !last?.signedIn) return;
    void (async () => {
      const s = await readState();
      if (!s.signedIn && await refreshSession()) emit(await readState());
      else if (s.status !== last?.status) emit(s);
    })();
  });
}
