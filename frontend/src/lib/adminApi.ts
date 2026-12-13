// 企业级运维管理台专用 API 封装（仅供懒加载 /admin 管理台使用，普通学习页面绝不引入）。
// 严格要求 role === "admin"；所有手机号展示仅来自后端脱敏 phoneMasked 字段。
import { IS_WEB, getExpectedAccountId, webJson, WebHttpError } from "../web/session";
import { friendlyError } from "./errors";
import type { FeedbackCategory, FeedbackStatus, PlanId } from "./commercial";

export interface AdminOverview {
  users: {
    total: number;
    active: number;
    banned: number;
    deleted: number;
    admins: number;
    registeredToday: number;
    registeredLast7Days: number;
  };
  sessions: { active: number };
  plans: Record<string, number>;
  aiUsageLast7Days: {
    total: number;
    byFeature: { writing: number; chat: number; speaking: number; photo: number };
    byDay: Array<{ day: string; total: number; writing: number; chat: number; speaking: number; photo: number }>;
  };
  orders: {
    total: number;
    pendingCount?: number;
    byStatus?: Record<string, number>;
    totalAmountFen?: number;
    fulfilledAmountFen?: number;
    last7Days?: number;
  };
  feedback: {
    open: number;
    inProgress: number;
    resolved: number;
    closed: number;
    unresolved: number;
    total: number;
  };
  credits?: {
    totalGranted?: number;
    totalRemaining?: number;
    holders?: number;
  };
  aiCredits?: {
    totalBalance?: number;
    totalEarned?: number;
    totalSpent?: number;
  };
  system: {
    schemaVersion: number;
    dbIntegrity: string;
    uptimeSeconds: number;
    serverTime: string;
    commercialQuotaEnforced: boolean;
    newUserTrialEnabled: boolean;
    billingSandboxEnabled: boolean;
  };
}

export interface AdminUserRow {
  id: number;
  phoneMasked: string;
  nickname: string | null;
  targetBand?: number | null;
  examDate?: string | null;
  role: "user" | "admin";
  status: "active" | "banned" | "deleted";
  statusReason: string | null;
  plan: PlanId;
  planName: string;
  planStatus?: string;
  planExpiresAt: string | null;
  graceUntil: string | null;
  isVip: boolean;
  aiCredits?: number | null;
  creditBalance?: number | null;
  createdAt: string | null;
  lastLoginAt: string | null;
  activeSessions: number;
}

export interface AdminCdkeyRow {
  id: number;
  codePrefix: string;
  plan: string;
  planName: string;
  kind?: "plan" | "credits";
  credits?: number | null;
  durationDays: number;
  maxUses: number;
  usedCount: number;
  status: "active" | "exhausted" | "expired" | "revoked";
  expiresAt: string | null;
  revokedAt: string | null;
  batchLabel: string | null;
  note: string | null;
  createdBy: number | null;
  createdAt: string | null;
}

export interface AdminCreatedCdkey {
  id: number;
  code: string;
  codePrefix: string;
  plan: string;
  planName?: string;
  kind?: "plan" | "credits";
  credits?: number | null;
  durationDays: number;
  maxUses: number;
  expiresAt: string | null;
  batchLabel?: string | null;
  note?: string | null;
}

export interface AdminFeedbackRow {
  id: number;
  userId: number;
  userPhoneMasked: string;
  userNickname: string | null;
  category: FeedbackCategory;
  subject: string;
  message: string;
  diagnostics: Record<string, unknown> | null;
  status: FeedbackStatus;
  replyText: string | null;
  repliedBy?: number | null;
  repliedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface AdminAuditRow {
  id: number;
  createdAt: string | null;
  actorType: string;
  actorId: number | string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  outcome: string;
  ipHash: string | null;
  detail: Record<string, unknown> | null;
}

export interface AdminOrderRow {
  id: number;
  orderNo: string;
  userId: number;
  userPhoneMasked?: string | null;
  phoneMasked?: string | null;
  userNickname?: string | null;
  nickname?: string | null;
  kind?: "credits" | "plan" | string;
  packId?: string | null;
  credits?: number | null;
  plan: string | null;
  planName: string;
  cycle?: string | null;
  durationDays: number;
  amountFen: number;
  formattedAmount: string;
  currency?: string;
  provider: string;
  status: string;
  note?: string | null;
  buyerNote?: string | null;
  adminNote?: string | null;
  fulfillNote?: string | null;
  rejectReason?: string | null;
  createdAt: string | null;
  paidAt?: string | null;
  fulfilledAt?: string | null;
  refundedAt?: string | null;
  updatedAt?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface AdminOrdersPage {
  items: AdminOrderRow[];
  total: number;
  pendingCount: number;
  limit?: number;
  offset?: number;
}

export interface PagedResult<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export type AdminResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; error: string; status?: number; forbidden?: boolean; unsupported?: boolean };

export interface TrainerAdminBridge {
  overview(): Promise<any>;
  orders?(query?: Record<string, any>): Promise<any>;
  listOrders?(query?: Record<string, any>): Promise<any>;
  fulfillOrder?(orderNo: string, body?: { note?: string }): Promise<any>;
  rejectOrder?(orderNo: string, body?: { reason?: string }): Promise<any>;
  listUsers(query?: Record<string, any>): Promise<any>;
  setUserPlan(userId: number | string, body: Record<string, any>): Promise<any>;
  setUserStatus(userId: number | string, body: Record<string, any>): Promise<any>;
  grantUserCredits?(userId: number | string, body: Record<string, any>): Promise<any>;
  listCdkeys(query?: Record<string, any>): Promise<any>;
  createCdkeys(body: Record<string, any>): Promise<any>;
  revokeCdkey(id: number | string): Promise<any>;
  listFeedback(query?: Record<string, any>): Promise<any>;
  updateFeedback(id: number | string, body: Record<string, any>): Promise<any>;
  listAudit(query?: Record<string, any>): Promise<any>;
}

function getAdminBridge(): TrainerAdminBridge | null {
  if (typeof window === "undefined") return null;
  const a = (window.trainer as any)?.admin;
  return a && typeof a === "object" ? (a as TrainerAdminBridge) : null;
}

function toQuery(params?: Record<string, string | number | null | undefined>): string {
  if (!params) return "";
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v).trim() !== "") sp.set(k, String(v).trim());
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

function mapAdminError(code: string, message = "", status?: number): { code: string; error: string; forbidden?: boolean; unsupported?: boolean } {
  const c = String(code || "").toUpperCase();
  if (status === 403 || c === "FORBIDDEN") {
    return { code: "FORBIDDEN", error: friendlyError(message, "需要管理员权限才能访问此操作。"), forbidden: true };
  }
  if (status === 401 || c === "LOGIN_REQUIRED" || c === "TOKEN_INVALID" || c === "TOKEN_EXPIRED") {
    return { code: c || "LOGIN_REQUIRED", error: "登录已失效，请重新登录管理员账号。" };
  }
  if (c === "CANNOT_MODIFY_SELF") {
    return { code: c, error: "不能修改当前管理员自身状态。" };
  }
  if (c === "ACCOUNT_DELETED") {
    return { code: c, error: "已注销账号不能修改方案或状态。" };
  }
  if (c === "ORDER_NOT_FOUND") {
    return { code: c, error: "未找到该订单，可能单号有误或已不存在。" };
  }
  if (c === "ORDER_NOT_PENDING" || c === "INVALID_ORDER_TRANSITION") {
    return { code: c, error: friendlyError(message, "该订单当前不是待支付状态，请刷新后查看。") };
  }
  if (c === "ORDER_ALREADY_FULFILLED") {
    return { code: c, error: "该订单已完成发货，请勿重复操作。" };
  }
  if (status === 404 || c === "NOT_FOUND" || c === "UNSUPPORTED") {
    return { code: c || "NOT_FOUND", error: friendlyError(message, "当前服务端版本暂未启用该运维接口。"), unsupported: true };
  }
  if (c === "NETWORK" || c === "TIMEOUT") {
    return { code: c, error: "暂时连不上运维接口，请检查网络后重试。" };
  }
  return { code: c || "ERROR", error: friendlyError(message, "操作没有成功，请稍后重试。") };
}

function unwrapAdmin<T>(raw: any): AdminResult<T> {
  if (raw && typeof raw === "object" && raw.ok === false) {
    const mapped = mapAdminError(String(raw.code || raw.error || "ERROR"), String(raw.error || raw.message || ""), raw.status);
    return { ok: false, ...mapped, ...(raw.status ? { status: Number(raw.status) } : {}) };
  }
  if (raw && typeof raw === "object" && "data" in raw && raw.ok === true && Object.keys(raw).length <= 2) {
    return { ok: true, data: raw.data as T };
  }
  return { ok: true, data: raw as T };
}

function catchAdmin<T>(e: any): AdminResult<T> {
  if (e instanceof WebHttpError) {
    const b = e.body || {};
    const mapped = mapAdminError(String(b.error || e.code || e.status), String(b.message || e.message || ""), e.status);
    return { ok: false, ...mapped, status: e.status };
  }
  const mapped = mapAdminError(String(e?.code || "NETWORK"), String(e?.message || ""));
  return { ok: false, ...mapped };
}

async function callAdmin<T>(
  method: keyof TrainerAdminBridge,
  args: any[],
  webFallback: () => Promise<any>
): Promise<AdminResult<T>> {
  const b = getAdminBridge();
  const fn = b?.[method] as ((...a: any[]) => Promise<any>) | undefined;
  if (typeof fn === "function") {
    try {
      return unwrapAdmin<T>(await fn.apply(b, args));
    } catch (e) {
      return catchAdmin<T>(e);
    }
  }
  if (IS_WEB) {
    try {
      return unwrapAdmin<T>(await webFallback());
    } catch (e) {
      return catchAdmin<T>(e);
    }
  }
  return {
    ok: false,
    code: "UNSUPPORTED",
    error: "当前客户端版本暂不支持运维管理台，请使用网页版或升级桌面客户端。",
    unsupported: true
  };
}

function writeOpts() {
  const expectedAccountId = getExpectedAccountId();
  return expectedAccountId ? { timeout: 20000, expectedAccountId } : { timeout: 20000 };
}

export async function listAdminOrders(query: {
  status?: string;
  q?: string;
  limit?: number;
  offset?: number;
} = {}): Promise<AdminResult<AdminOrdersPage>> {
  const params = {
    ...(query.status ? { status: query.status } : {}),
    ...(query.q && query.q.trim() ? { q: query.q.trim() } : {}),
    limit: query.limit ?? 50,
    offset: query.offset ?? 0
  };
  const b = getAdminBridge();
  const method: keyof TrainerAdminBridge =
    b && typeof b.orders !== "function" && typeof b.listOrders === "function" ? "listOrders" : "orders";
  const res = await callAdmin<any>(method, [params], () => webJson(`/v1/admin/orders${toQuery(params)}`));
  if (!res.ok) return res;
  const items: AdminOrderRow[] = Array.isArray(res.data?.items) ? res.data.items : [];
  const total = Number(res.data?.total ?? items.length) || 0;
  const pendingCount = Number(res.data?.pendingCount ?? 0) || 0;
  return {
    ok: true,
    data: {
      items,
      total,
      pendingCount,
      limit: Number(res.data?.limit ?? params.limit) || params.limit,
      offset: Number(res.data?.offset ?? params.offset) || params.offset
    }
  };
}

export function fulfillAdminOrder(
  orderNo: string,
  note?: string
): Promise<AdminResult<{ ok?: true; order: AdminOrderRow; entitlement?: any }>> {
  const no = String(orderNo || "").trim();
  const trimmed = typeof note === "string" ? note.trim() : "";
  const body = trimmed ? { note: trimmed } : {};
  return callAdmin(
    "fulfillOrder",
    [no, body],
    () =>
      webJson(
        `/v1/admin/orders/${encodeURIComponent(no)}/fulfill`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
        writeOpts()
      )
  );
}

export function rejectAdminOrder(
  orderNo: string,
  reason?: string
): Promise<AdminResult<{ ok?: true; order: AdminOrderRow }>> {
  const no = String(orderNo || "").trim();
  const trimmed = typeof reason === "string" ? reason.trim() : "";
  const body = trimmed ? { reason: trimmed } : {};
  return callAdmin(
    "rejectOrder",
    [no, body],
    () =>
      webJson(
        `/v1/admin/orders/${encodeURIComponent(no)}/reject`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
        writeOpts()
      )
  );
}

export const adminApi = {
  overview(): Promise<AdminResult<AdminOverview>> {
    return callAdmin("overview", [], () => webJson("/v1/admin/overview"));
  },
  listOrders: listAdminOrders,
  fulfillOrder: fulfillAdminOrder,
  rejectOrder: rejectAdminOrder,
  listUsers(query: { q?: string; plan?: string; status?: string; role?: string; page?: number; limit?: number } = {}): Promise<AdminResult<PagedResult<AdminUserRow>>> {
    return callAdmin("listUsers", [query], () => webJson(`/v1/admin/users${toQuery(query)}`));
  },
  setUserPlan(
    userId: number,
    body: {
      plan: PlanId;
      durationDays?: number | null;
      expiresAt?: string | null;
      mode?: "auto" | "set" | "extend";
      reason?: string;
      customQuota?: Partial<Record<"writing" | "chat" | "speaking" | "photo", number>> | null;
    }
  ): Promise<AdminResult<any>> {
    return callAdmin(
      "setUserPlan",
      [userId, body],
      () => webJson(`/v1/admin/users/${encodeURIComponent(String(userId))}/plan`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, writeOpts())
    );
  },
  setUserStatus(userId: number, body: { status: "active" | "banned"; reason?: string }): Promise<AdminResult<{ ok: true; userId: number; status: string; reason: string | null; revokedSessions: number }>> {
    return callAdmin(
      "setUserStatus",
      [userId, body],
      () => webJson(`/v1/admin/users/${encodeURIComponent(String(userId))}/status`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, writeOpts())
    );
  },
  grantUserCredits(userId: number, body: { amount: number; delta?: number; reason?: string }): Promise<AdminResult<any>> {
    const payload = { amount: body.amount, delta: body.delta ?? body.amount, reason: body.reason || "admin_grant" };
    return callAdmin(
      "grantUserCredits",
      [userId, payload],
      () => webJson(`/v1/admin/users/${encodeURIComponent(String(userId))}/credits`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }, writeOpts())
    );
  },
  listCdkeys(query: { plan?: string; batchLabel?: string; status?: string; kind?: string; page?: number; limit?: number } = {}): Promise<AdminResult<PagedResult<AdminCdkeyRow>>> {
    return callAdmin("listCdkeys", [query], () => webJson(`/v1/admin/cdkeys${toQuery(query)}`));
  },
  createCdkeys(body: {
    kind?: "plan" | "credits";
    plan?: string;
    durationDays?: number;
    credits?: number;
    count?: number;
    maxUses?: number;
    expiresAt?: string | null;
    batchLabel?: string | null;
    note?: string | null;
  }): Promise<AdminResult<{ count: number; batchLabel: string | null; items: AdminCreatedCdkey[] }>> {
    return callAdmin(
      "createCdkeys",
      [body],
      () => webJson("/v1/admin/cdkeys", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, writeOpts())
    );
  },
  revokeCdkey(id: number): Promise<AdminResult<{ ok: true; id: number; revoked: boolean; revokedAt: string | null; cdkey: AdminCdkeyRow }>> {
    return callAdmin(
      "revokeCdkey",
      [id],
      () => webJson(`/v1/admin/cdkeys/${encodeURIComponent(String(id))}/revoke`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }, writeOpts())
    );
  },
  listFeedback(query: { status?: string; category?: string; userId?: string | number; page?: number; limit?: number } = {}): Promise<AdminResult<PagedResult<AdminFeedbackRow>>> {
    return callAdmin("listFeedback", [query], () => webJson(`/v1/admin/feedback${toQuery(query)}`));
  },
  updateFeedback(id: number, body: { status?: FeedbackStatus; replyText?: string | null }): Promise<AdminResult<{ ok: true; ticket: AdminFeedbackRow }>> {
    return callAdmin(
      "updateFeedback",
      [id, body],
      () => webJson(`/v1/admin/feedback/${encodeURIComponent(String(id))}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, writeOpts())
    );
  },
  listAudit(query: {
    action?: string;
    actorId?: string | number;
    actorType?: string;
    outcome?: string;
    targetType?: string;
    targetId?: string;
    since?: string;
    until?: string;
    page?: number;
    limit?: number;
  } = {}): Promise<AdminResult<PagedResult<AdminAuditRow>>> {
    return callAdmin("listAudit", [query], () => webJson(`/v1/admin/audit${toQuery(query)}`));
  }
};

// ------------------------------------------------------------ CSV 安全导出工具（防表格公式注入）
function csvCell(val: unknown): string {
  const s = val == null ? "" : String(val);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function buildCdkeysCsv(items: AdminCreatedCdkey[]): string {
  const header = ["ID", "兑换码", "类型/方案", "天数", "算力点数", "最大次数", "批次标签", "截止时间", "备注"];
  const rows = items.map((it) => [
    it.id,
    it.code,
    it.planName || it.plan || (it.kind === "credits" ? "AI 算力包" : ""),
    it.durationDays ?? 0,
    it.credits ?? 0,
    it.maxUses ?? 1,
    it.batchLabel ?? "",
    it.expiresAt ?? "",
    it.note ?? ""
  ]);
  return "\uFEFF" + [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\n");
}

export function downloadTextFile(filename: string, content: string, mime = "text/csv;charset=utf-8"): boolean {
  if (typeof document === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return false;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return true;
}

export function formatUptime(seconds: number): string {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d} 天 ${h} 小时`;
  if (h > 0) return `${h} 小时 ${m} 分`;
  return `${m} 分钟`;
}
