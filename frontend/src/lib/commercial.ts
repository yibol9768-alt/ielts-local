// 雅思训练 / IELTS Trainer 统一商业化数据层（Web 走同源 API / window.trainer.commercial，Desktop 走 window.trainer.commercial）。
// 核心原则：
// 1. 基础练习永久免费，仅 AI 算力计费；所有 C18 新增字段（aiCredits / creditCosts / creditPacks / referral）均优雅可选降级。
// 2. 监听 onAuthChange 与账号 ID 变更，切换/退出/失效时立即清空缓存并丢弃旧账号在途请求，严防跨账号串数据。
import { reactive, watch } from "vue";
import { authState, logout, onAuthChange, refreshAccount } from "./auth";
import { setKnownTier } from "./appShell";
import { friendlyError } from "./errors";
import { IS_WEB, getExpectedAccountId, requestId, webJson, WebHttpError } from "../web/session";

export type PlanId = "free" | "trial" | "pro" | "pro_plus" | "enterprise";
export type FeatureKey = "writing" | "chat" | "speaking" | "photo";
export type BillingCycle = "monthly" | "bimonthly" | "quarterly" | "yearly" | string;
export type FeedbackCategory = "bug" | "feature" | "billing" | "content" | "other";
export type FeedbackStatus = "open" | "in_progress" | "resolved" | "closed";

export interface DailyAiQuota {
  writing: number;
  chat: number;
  speaking: number;
  photo: number;
}

export interface PlanPriceOption {
  cycle: BillingCycle;
  label: string;
  durationDays: number;
  amountFen: number;
  currency: string;
  savingsLabel?: string;
}

export interface CreditPackSpec {
  id: string;
  name: string;
  credits: number;
  bonusCredits?: number;
  amountFen: number;
  formattedAmount?: string;
  currency?: string;
  neverExpires?: boolean;
  recommended?: boolean;
  savingsLabel?: string | null;
  badge?: string;
  description?: string;
  highlights?: string[];
}

export type CreditCosts = Partial<Record<FeatureKey, number>>;

export interface PlanCatalogItem {
  id: PlanId;
  tier: PlanId;
  name: string;
  badge: string;
  description: string;
  isPaid: boolean;
  isTrial: boolean;
  recommended: boolean;
  contactSales: boolean;
  rank: number;
  enabled?: boolean;
  defaultDurationDays?: number;
  dailyAiQuota: DailyAiQuota;
  entitlements: Record<string, boolean>;
  pricing: Record<string, PlanPriceOption>;
  highlights: string[];
}

export interface EntitlementSnapshot {
  plan: PlanId;
  tier: PlanId;
  planName: string;
  badge: string;
  isVip: boolean;
  isPaid: boolean;
  isTrial: boolean;
  status: "active" | "grace" | "expired";
  inGracePeriod: boolean;
  planStartedAt: string | null;
  planExpiresAt: string | null;
  graceUntil: string | null;
  expiredPlan: string | null;
  expiredAt: string | null;
  dailyAiQuota: DailyAiQuota;
  entitlements: Record<string, boolean>;
  quota: TrainerQuota | null;
  plans: PlanCatalogItem[];
  // C18 可选字段：永不过期 AI 算力点数与透明计价
  aiCredits?: number;
  creditBalance?: number;
  creditCosts?: CreditCosts;
  creditPacks?: CreditPackSpec[];
  billingModel?: string;
}

export interface UserProfile {
  nickname: string | null;
  targetBand: number | null;
  examDate: string | null;
  studyGoal: string | null;
}

export interface UserSessionItem {
  id: number;
  deviceName: string | null;
  createdAt: string | null;
  lastUsedAt: string | null;
  expiresAt: string | null;
  isCurrent: boolean;
}

export interface OrderItem {
  id: number;
  orderNo: string;
  kind?: "credits" | "plan" | string;
  packId?: string | null;
  plan: string | null;
  planName: string;
  cycle?: string | null;
  durationDays: number;
  credits?: number;
  amountFen: number;
  formattedAmount: string;
  currency: string;
  provider: string;
  status: string;
  note?: string | null;
  createdAt: string | null;
  paidAt: string | null;
  fulfilledAt: string | null;
  refundedAt: string | null;
  updatedAt?: string | null;
  metadata?: Record<string, unknown> | null;
}

export type CreateOrderInput =
  | {
      kind: "credits";
      packId: "pack_500" | "pack_1500" | "pack_4000" | string;
      note?: string;
      clientRequestId?: string;
    }
  | {
      kind: "plan";
      plan: "pro" | "pro_plus" | "enterprise" | string;
      cycle: "monthly" | "bimonthly" | "quarterly" | "yearly" | string;
      note?: string;
      clientRequestId?: string;
    };

export interface OrderPaymentHint {
  contact?: string;
  instructions?: string;
}

export interface CreateOrderResult {
  ok?: true;
  order: OrderItem;
  paymentHint?: OrderPaymentHint | null;
  idempotentReplay?: boolean;
}

export interface RedemptionEventItem {
  id: number;
  codePrefix: string;
  orderId?: number | null;
  plan: string;
  planName: string;
  durationDays: number;
  credits?: number;
  previousPlan?: string | null;
  previousExpiresAt?: string | null;
  newExpiresAt?: string | null;
  redeemedAt: string | null;
}

export interface ReferralHistoryItem {
  id?: number | string;
  inviteeMasked?: string;
  rewardDays?: number;
  rewardCredits?: number;
  createdAt?: string | null;
  status?: string;
}

export interface ReferralInfo {
  code: string;
  shareUrl?: string | null;
  rewardDays: number;
  rewardCredits?: number;
  invitedCount: number;
  rewardedCount: number;
  totalRewardDays: number;
  claimedCode: string | null;
  claimedByMe?: boolean;
  canClaim: boolean;
  history: ReferralHistoryItem[];
}

export interface BillingChannelInfo {
  id: string;
  name: string;
  type: string;
  configured: boolean;
  mode: string;
  sandboxOnly?: boolean;
  hint?: string;
}

export interface CheckoutPreviewResult {
  plan: string;
  planName: string;
  cycle?: string;
  durationDays?: number;
  credits?: number;
  amountFen: number;
  formattedAmount: string;
  currency: string;
  eligible?: boolean;
  transitionType?: string;
  upgradeCreditDays?: number;
  effectiveDurationDays?: number;
  projectedExpiresAt?: string | null;
  projectedGraceUntil?: string | null;
  channels: BillingChannelInfo[];
  cdkeyGuide?: string;
  sandboxEnabled?: boolean;
  providerConfigured?: boolean;
  actionRequired?: string;
  sandbox?: boolean;
  order?: OrderItem | null;
  entitlement?: EntitlementSnapshot | null;
  idempotentReplay?: boolean;
}

export interface FeedbackTicket {
  id: number;
  userId?: number;
  category: FeedbackCategory;
  subject: string;
  message: string;
  diagnostics: Record<string, unknown> | null;
  status: FeedbackStatus;
  replyText: string | null;
  repliedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface RedeemResult {
  ok: true;
  entitlement?: EntitlementSnapshot | null;
  quota?: TrainerQuota | null;
  user?: TrainerAccountUser | null;
  order?: OrderItem | null;
  aiCredits?: number;
  creditsAdded?: number;
  redemption?: {
    codePrefix?: string;
    plan?: string;
    planName?: string;
    durationDays?: number;
    effectiveDurationDays?: number;
    upgradeCreditDays?: number;
    transitionType?: string;
    newExpiresAt?: string | null;
    credits?: number;
    kind?: string;
  };
}

export type CommercialResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; error: string; retryAfterSeconds?: number; unsupported?: boolean };

export interface TrainerCommercialBridge {
  entitlement(): Promise<any>;
  redeem(input: { code: string }): Promise<any>;
  orders(query?: { limit?: number; offset?: number }): Promise<any>;
  createOrder?(input: CreateOrderInput): Promise<any>;
  cancelOrder?(orderNo: string): Promise<any>;
  getProfile(): Promise<any>;
  updateProfile(patch: Partial<UserProfile>): Promise<any>;
  sessions(): Promise<any>;
  revokeSession(sessionId: number | string): Promise<any>;
  referral?(): Promise<any>;
  claimReferral?(input: { code: string }): Promise<any>;
  checkoutPreview(body: Record<string, unknown>): Promise<any>;
  listFeedback(query?: { limit?: number; offset?: number }): Promise<any>;
  submitFeedback(body: { category: FeedbackCategory; subject: string; message: string; diagnostics?: Record<string, unknown> | null }): Promise<any>;
}

// ------------------------------------------------------------ 透明默认规格（与 bankserver/entitlements.mjs 100% 同步的离线降级）
const ALWAYS_FREE_ENTITLEMENTS: Record<string, boolean> = {
  offlinePractice: true,
  fullBasicBank: true,
  basicReport: true,
  cloudSync: true,
  priorityCloudSync: true,
  fullMockTranscriptExport: true,
  ankiMarkdownExport: true,
  unlimitedWrongRetry: true,
  intensiveExport: true,
  sentenceLevelWritingUpgrade: true,
  fullSpeakingMockExam: true
};

export const DEFAULT_REFERRAL_FALLBACK_CREDITS = 300;

export const DEFAULT_CREDIT_COSTS: Record<FeatureKey, number> = {
  writing: 5,
  speaking: 2,
  photo: 2,
  chat: 1
};

export const DEFAULT_CREDIT_PACKS: CreditPackSpec[] = [
  {
    id: "pack_500",
    name: "500 点 AI 算力加油包",
    credits: 500,
    amountFen: 990,
    formattedAmount: "¥9.90",
    currency: "CNY",
    neverExpires: true,
    recommended: false,
    savingsLabel: null,
    badge: "成本尝鲜",
    description: "永不过期，按 DeepSeek 成本价直供，当日免费/套餐额度用完后自动按量扣点（约 100 篇写作精批或 250 次口语点评或 500 次 AI 教练）。",
    highlights: ["约 100 篇写作精批，或 250 次口语点评，或 500 次 AI 教练", "按 DeepSeek API 成本价直供，每日免费 / 套餐额度用完后自动接续扣点", "永不过期；基础刷题、真机考、精读与导出一律 0 消耗"]
  },
  {
    id: "pack_1500",
    name: "1500 点 AI 算力加油包",
    credits: 1500,
    amountFen: 2500,
    formattedAmount: "¥25.00",
    currency: "CNY",
    neverExpires: true,
    recommended: true,
    savingsLabel: "立省 16%",
    badge: "主力推荐",
    description: "永不过期，适合整个备考季按需使用与冲刺复盘（约 300 篇写作精批或 750 次口语点评或 1500 次 AI 教练）。",
    highlights: ["约 300 篇写作精批，或 750 次口语点评，或 1500 次 AI 教练（立省 16%）", "按 DeepSeek API 成本价直供，永不过期，不用担心月卡浪费，二战可继续使用", "支持兑换码一键累加至账户余额"]
  },
  {
    id: "pack_4000",
    name: "4000 点 AI 算力加油包",
    credits: 4000,
    amountFen: 5900,
    formattedAmount: "¥59.00",
    currency: "CNY",
    neverExpires: true,
    recommended: false,
    savingsLabel: "立省 25%",
    badge: "超值囤点",
    description: "永不过期，长线备考或高强度密集改稿囤点首选（约 800 篇写作精批或 2000 次口语点评或 4000 次 AI 教练）。",
    highlights: ["约 800 篇写作精批，或 2000 次口语点评，或 4000 次 AI 教练（立省 25%）", "永不过期，手机电脑跨端共享余额", "可与每日免费 / 套餐 AI 额度自动叠加"]
  }
];

export const DEFAULT_PLANS_CATALOG: PlanCatalogItem[] = [
  {
    id: "free",
    tier: "free",
    name: "永久免费版",
    badge: "永久免费",
    description: "全部离线刷题、精读导出、Anki 导出、全真模考、错题重刷与跨端云同步永久免费；每日赠送基础 AI 算力体验额度。",
    isPaid: false,
    isTrial: false,
    recommended: false,
    contactSales: false,
    rank: 0,
    dailyAiQuota: { writing: 3, chat: 50, speaking: 10, photo: 5 },
    entitlements: { ...ALWAYS_FREE_ENTITLEMENTS, teamAdminConsole: false, customQuota: false },
    pricing: {},
    highlights: [
      "全套刷题、精读导出、Anki 导出、全真模考成绩单与跨端云同步永久免费",
      "每日赠送基础 AI 算力额度（写作 3 / 聊天 50 / 口语 10 / 识题 5）",
      "可随时搭配永不过期 AI 算力加油包按量兜底，不用 AI 永远 ¥0"
    ]
  },
  {
    id: "trial",
    tier: "trial",
    name: "7 天 AI 算力体验",
    badge: "7天AI体验",
    description: "面向新用户、老带新邀请与活动用户的 7 天 Pro 级 AI 算力体验，到期后所有练习功能仍永久免费。",
    isPaid: false,
    isTrial: true,
    recommended: false,
    contactSales: false,
    rank: 1,
    enabled: false,
    defaultDurationDays: 7,
    dailyAiQuota: { writing: 20, chat: 200, speaking: 60, photo: 30 },
    entitlements: { ...ALWAYS_FREE_ENTITLEMENTS, teamAdminConsole: false, customQuota: false },
    pricing: {},
    highlights: [
      "7 天 Pro 级每日 AI 算力配额（写作 20 / 聊天 200 / 口语 60 / 识题 30）",
      "含全套永久免费离线刷题、模考、导出与跨端同步",
      "到期平稳回落永久免费版，历史记录与加油包点数永久保留"
    ]
  },
  {
    id: "pro",
    tier: "pro",
    name: "AI 冲刺畅享卡",
    badge: "AI冲刺卡",
    description: "适合考前 1–3 个月高频写作校准批改、口语点评与 AI 教练冲刺提分，享受 Pro 级高额每日 AI 算力配额。",
    isPaid: true,
    isTrial: false,
    recommended: true,
    contactSales: false,
    rank: 2,
    dailyAiQuota: { writing: 20, chat: 200, speaking: 60, photo: 30 },
    entitlements: { ...ALWAYS_FREE_ENTITLEMENTS, teamAdminConsole: false, customQuota: false },
    pricing: {
      monthly: { cycle: "monthly", label: "30 天冲刺卡", durationDays: 30, amountFen: 1900, currency: "CNY" },
      bimonthly: { cycle: "bimonthly", label: "60 天冲刺卡", durationDays: 60, amountFen: 3500, currency: "CNY", savingsLabel: "立省 ¥3" },
      quarterly: { cycle: "quarterly", label: "90 天备考季卡", durationDays: 90, amountFen: 4900, currency: "CNY", savingsLabel: "立省 14%" }
    },
    highlights: [
      "Pro 级每日 AI 算力配额（写作 20 / 聊天 200 / 口语 60 / 识题 30）",
      "5 步校准写作批改、口语转写点评、AI 教练动态调计划与拍照识题",
      "所有基础刷题、模考、导出与云同步本来就永久免费，绝不自动续费"
    ]
  },
  {
    id: "pro_plus",
    tier: "pro_plus",
    name: "AI 旗舰畅享卡",
    badge: "AI旗舰卡",
    description: "适合冲刺 7.5+ 及二战密集改稿考生，提供 2.5 倍于 Pro 的旗舰每日 AI 算力配额。",
    isPaid: true,
    isTrial: false,
    recommended: false,
    contactSales: false,
    rank: 3,
    dailyAiQuota: { writing: 50, chat: 500, speaking: 150, photo: 80 },
    entitlements: { ...ALWAYS_FREE_ENTITLEMENTS, teamAdminConsole: false, customQuota: false },
    pricing: {
      monthly: { cycle: "monthly", label: "30 天旗舰卡", durationDays: 30, amountFen: 3900, currency: "CNY" },
      quarterly: { cycle: "quarterly", label: "90 天旗舰季卡", durationDays: 90, amountFen: 9900, currency: "CNY", savingsLabel: "立省 15%" }
    },
    highlights: [
      "旗舰每日 AI 算力配额（写作 50 / 聊天 500 / 口语 150 / 识题 80）",
      "覆盖考前同题多轮深度改写与全真口语高频复盘",
      "支持 Pro 剩余天数按价自动折算升级，加油包点数永久叠加保留"
    ]
  },
  {
    id: "enterprise",
    tier: "enterprise",
    name: "机构 AI 算力席位",
    badge: "机构席位",
    description: "面向语培机构、独立雅思教师与高校国际部，提供高额/定制 AI 算力配额、批量发码与专属管理台。",
    isPaid: true,
    isTrial: false,
    recommended: false,
    contactSales: true,
    rank: 4,
    dailyAiQuota: { writing: 200, chat: 2000, speaking: 500, photo: 300 },
    entitlements: { ...ALWAYS_FREE_ENTITLEMENTS, teamAdminConsole: true, customQuota: true },
    pricing: {
      yearly: { cycle: "yearly", label: "年度机构席位（365 天）", durationDays: 365, amountFen: 59900, currency: "CNY" }
    },
    highlights: [
      "机构高额与定制每日 AI 算力配额（默认写作 200 / 聊天 2000 / 口语 500 / 识题 300，可按席位定制）",
      "专属运维管理台、批量算力兑换码发放与渠道核销追踪",
      "全班基础机考、精读导出与跨端同步零成本免费引入"
    ]
  }
];

export const FEEDBACK_CATEGORIES: { key: FeedbackCategory; label: string; hint: string }[] = [
  { key: "bug", label: "问题反馈", hint: "页面报错、同步异常、音频/录音问题等" },
  { key: "feature", label: "功能建议", hint: "希望新增或改进的练习与 AI 体验" },
  { key: "billing", label: "算力与兑换", hint: "兑换码激活、算力点数、好友邀请奖励" },
  { key: "content", label: "题库内容", hint: "题干勘误、解析建议、词书纠错" },
  { key: "other", label: "其他咨询", hint: "合作洽谈或其他任何想法" }
];

// ------------------------------------------------------------ 纯格式化 & 校验工具
export function formatCny(amountFen: number | null | undefined): string {
  const fen = Number(amountFen) || 0;
  const yuan = fen / 100;
  return fen % 100 === 0 ? `¥${yuan.toFixed(0)}` : fen % 10 === 0 ? `¥${yuan.toFixed(1)}` : `¥${yuan.toFixed(2)}`;
}

export function formatDateCn(iso: string | number | null | undefined, withTime = false): string {
  if (iso == null || iso === "") return "—";
  const ms = typeof iso === "number" ? iso : Date.parse(String(iso));
  if (!Number.isFinite(ms)) return "—";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  if (!withTime) return date;
  return `${date} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function daysRemaining(iso: string | number | null | undefined, now = Date.now()): number | null {
  if (iso == null || iso === "") return null;
  const ms = typeof iso === "number" ? iso : Date.parse(String(iso));
  if (!Number.isFinite(ms)) return null;
  const diff = ms - now;
  if (diff <= 0) return 0;
  return Math.ceil(diff / 86_400_000);
}

export function normalizeCdkeyInput(raw: string): string {
  return String(raw || "").trim().toUpperCase().replace(/\s+/g, "");
}

export function planDisplayName(plan?: string | null, fallbackName?: string | null): string {
  if (fallbackName && fallbackName.trim()) return fallbackName.trim();
  switch (plan) {
    case "trial": return "AI 体验版";
    case "pro": return "AI 冲刺畅享卡";
    case "pro_plus": return "AI 旗舰畅享卡";
    case "enterprise": return "机构 / 团队版";
    case "credits": return "AI 算力加油包";
    case "free":
    default: return "永久免费版";
  }
}

export function providerLabel(provider?: string | null): string {
  switch (provider) {
    case "cdkey": return "兑换码";
    case "referral": return "好友邀请";
    case "manual_grant": return "人工开通";
    case "manual_transfer":
    case "manual":
    case "manual_order":
    case "self_order": return "自助下单";
    case "wechat_pay": return "微信支付";
    case "alipay": return "支付宝";
    case "stripe": return "Stripe";
    case "sandbox_mock": return "沙箱模拟";
    default: return provider || "系统";
  }
}

export function orderStatusLabel(status?: string | null): { text: string; tone: "ok" | "warn" | "bad" | "neutral" } {
  switch (status) {
    case "fulfilled": return { text: "已完成", tone: "ok" };
    case "paid": return { text: "已支付", tone: "ok" };
    case "pending": return { text: "待支付", tone: "warn" };
    case "refunded": return { text: "已退款", tone: "bad" };
    case "expired":
    case "cancelled":
    case "canceled":
    case "rejected":
    case "closed": return { text: "已关闭", tone: "neutral" };
    default: return { text: status || "未知", tone: "neutral" };
  }
}

export function isCreditsOrder(o: { kind?: string | null; plan?: string | null; credits?: number | null; durationDays?: number | null; metadata?: Record<string, unknown> | null } | null | undefined): boolean {
  if (!o) return false;
  if (o.kind === "credits") return true;
  if (o.metadata && (o.metadata as Record<string, unknown>).kind === "credits") return true;
  const credits = Number(o.credits ?? (o.metadata as Record<string, unknown> | null)?.credits ?? 0);
  const days = Number(o.durationDays ?? 0);
  return credits > 0 && (!o.plan || o.plan === "credits" || days <= 0);
}

export function orderCreditsOf(o: { credits?: number | null; metadata?: Record<string, unknown> | null } | null | undefined): number {
  if (!o) return 0;
  const raw = o.credits ?? (o.metadata as Record<string, unknown> | null)?.credits ?? 0;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function orderNoteOf(o: { note?: string | null; buyerNote?: string | null; metadata?: Record<string, unknown> | null } | null | undefined): string {
  if (!o) return "";
  const m = o.metadata as Record<string, unknown> | null | undefined;
  const v = o.note ?? o.buyerNote ?? m?.note ?? m?.buyerNote ?? "";
  return typeof v === "string" ? v.trim() : "";
}

export function orderItemTitle(o: { kind?: string | null; plan?: string | null; planName?: string | null; credits?: number | null; durationDays?: number | null; metadata?: Record<string, unknown> | null } | null | undefined): string {
  if (!o) return "AI 算力订单";
  if (isCreditsOrder(o)) {
    const credits = orderCreditsOf(o);
    const metaPackName = typeof (o.metadata as Record<string, unknown> | null)?.packName === "string" ? String((o.metadata as Record<string, unknown>).packName).trim() : "";
    if (o.planName && o.planName.trim()) return o.planName.trim();
    if (metaPackName) return metaPackName;
    return credits > 0 ? `${credits} 点 AI 算力加油包` : "AI 算力加油包";
  }
  return planDisplayName(o.plan, o.planName);
}

export function orderItemQuantity(o: { kind?: string | null; plan?: string | null; credits?: number | null; durationDays?: number | null; metadata?: Record<string, unknown> | null } | null | undefined): string {
  if (!o) return "—";
  if (isCreditsOrder(o)) {
    const credits = orderCreditsOf(o);
    return credits > 0 ? `+${credits} 点` : "算力点数";
  }
  const days = Math.max(0, Math.floor(Number(o.durationDays) || 0));
  return days > 0 ? `+${days} 天` : "—";
}

export function feedbackStatusLabel(status?: string | null): { text: string; tone: "ok" | "warn" | "note" | "neutral" } {
  switch (status) {
    case "open": return { text: "待处理", tone: "warn" };
    case "in_progress": return { text: "处理中", tone: "note" };
    case "resolved": return { text: "已解决", tone: "ok" };
    case "closed": return { text: "已关闭", tone: "neutral" };
    default: return { text: status || "待处理", tone: "neutral" };
  }
}

export function feedbackCategoryLabel(category?: string | null): string {
  return FEEDBACK_CATEGORIES.find((c) => c.key === category)?.label || "其他";
}

export function aiCreditsOf(ent?: EntitlementSnapshot | null): number {
  const raw = ent?.aiCredits ?? ent?.creditBalance ?? (authState.user as any)?.aiCredits ?? (authState.user as any)?.creditBalance ?? 0;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function creditCostsOf(ent?: EntitlementSnapshot | null): Record<FeatureKey, number> {
  const c = ent?.creditCosts;
  return {
    writing: Number.isFinite(Number(c?.writing)) && Number(c?.writing) > 0 ? Number(c?.writing) : DEFAULT_CREDIT_COSTS.writing,
    speaking: Number.isFinite(Number(c?.speaking)) && Number(c?.speaking) > 0 ? Number(c?.speaking) : DEFAULT_CREDIT_COSTS.speaking,
    chat: Number.isFinite(Number(c?.chat)) && Number(c?.chat) > 0 ? Number(c?.chat) : DEFAULT_CREDIT_COSTS.chat,
    photo: Number.isFinite(Number(c?.photo)) && Number(c?.photo) > 0 ? Number(c?.photo) : DEFAULT_CREDIT_COSTS.photo
  };
}

export function creditPacksOf(ent?: EntitlementSnapshot | null): CreditPackSpec[] {
  if (Array.isArray(ent?.creditPacks) && ent!.creditPacks!.length > 0) {
    return ent!.creditPacks!.map((p, idx) => {
      const id = String(p.id || `pack_${idx}`);
      const fallback = DEFAULT_CREDIT_PACKS.find((d) => d.id === id);
      return {
        id,
        name: String(p.name || `AI 算力包 ${p.credits} 点`),
        credits: Math.max(0, Number(p.credits) || 0),
        bonusCredits: Number(p.bonusCredits) > 0 ? Number(p.bonusCredits) : undefined,
        amountFen: Math.max(0, Number(p.amountFen) || 0),
        formattedAmount: p.formattedAmount || formatCny(p.amountFen),
        currency: p.currency || "CNY",
        neverExpires: p.neverExpires ?? true,
        recommended: Boolean(p.recommended),
        savingsLabel: p.savingsLabel ?? null,
        badge: p.badge ?? fallback?.badge,
        description: p.description ?? fallback?.description,
        highlights: Array.isArray(p.highlights) ? p.highlights : fallback?.highlights
      };
    });
  }
  return DEFAULT_CREDIT_PACKS;
}

export function commercialErrorText(code: string, message = "", retryAfterSeconds?: number): string {
  const c = String(code || "").toUpperCase();
  const mins = Math.max(1, Math.ceil((Number(retryAfterSeconds) || 900) / 60));
  switch (c) {
    case "INVALID_CDKEY": return "激活码格式不对，请输入类似 IELTS-XXXX-XXXX-XXXX 的兑换码。";
    case "CDKEY_INVALID": return "兑换码不存在或拼写有误，请核对后再试。";
    case "CDKEY_USED": return "这个兑换码已被使用完。";
    case "CDKEY_ALREADY_REDEEMED": return "当前账号已经兑换过这个兑换码了。";
    case "CDKEY_REVOKED": return "这个兑换码已作废，如有疑问请联系客服。";
    case "CDKEY_EXPIRED": return "这个兑换码已过有效期。";
    case "PLAN_ALREADY_HIGHER": return "当前已是更高等级 AI 方案，无需使用体验码。";
    case "PLAN_DOWNGRADE_NOT_ALLOWED": return friendlyError(message, "当前处于更高等级有效期内，暂不支持兑换低级套餐码，可待到期后再兑换。");
    case "REDEEM_COOLDOWN": return `兑换码输入错误次数过多，请 ${mins} 分钟后再试。`;
    case "INVALID_REFERRAL":
    case "INVALID_REFERRAL_CODE":
    case "REFERRAL_INVALID":
    case "REFERRAL_NOT_FOUND":
    case "REFERRAL_CODE_NOT_FOUND": return friendlyError(message, "好友邀请码无效，请核对后再试。");
    case "REFERRAL_SELF":
    case "SELF_REFERRAL_FORBIDDEN":
    case "CANNOT_REFER_SELF": return "不能填写自己的邀请码，分享给备考好友即可双方各得奖励。";
    case "REFERRAL_ALREADY_CLAIMED": return "你已经领取过好友邀请奖励，每个账号仅限领取一次。";
    case "INSUFFICIENT_CREDITS": return "永不过期 AI 算力余额不足，可兑换算力加油包或等待每日免费额度重置。";
    case "INVALID_PLAN": return "所选 AI 方案暂不可用，请刷新页面后重试。";
    case "INVALID_CREDIT_PACK": return "所选 AI 算力加油包暂不可用，请刷新页面后重试。";
    case "INVALID_CYCLE":
    case "INVALID_ORDER": return friendlyError(message, "下单参数有误，请刷新页面后重试。");
    case "ORDER_NOT_FOUND": return "未找到该订单，可能已被移除或单号有误。";
    case "ORDER_NOT_PENDING":
    case "ORDER_ALREADY_CLOSED":
    case "INVALID_ORDER_TRANSITION": return friendlyError(message, "该订单当前状态已变更，请刷新列表后查看。");
    case "ORDER_ALREADY_FULFILLED": return "该订单已完成发货，无需重复操作。";
    case "TOO_MANY_PENDING_ORDERS":
    case "ORDER_RATE_LIMITED": return friendlyError(message, "待支付订单较多或提交过快，请先处理已有订单或稍后再试。");
    case "BAD_ORIGIN": return "请求来源校验未通过，请刷新页面后重试。";
    case "FEEDBACK_RATE_LIMITED": return friendlyError(message, "提交过于频繁，请稍后再试。");
    case "INVALID_FEEDBACK": return friendlyError(message, "请补充完整的反馈标题（2–120 字）与正文（5–4000 字）。");
    case "INVALID_PROFILE": return friendlyError(message, "资料格式有误，请检查后重新保存。");
    case "SESSION_NOT_FOUND": return "未找到该设备会话，可能已失效或已下线。";
    case "ACCOUNT_MISMATCH": return "当前登录账号已变更，请刷新页面后重试。";
    case "LOGIN_REQUIRED":
    case "TOKEN_INVALID":
    case "TOKEN_EXPIRED": return "登录状态已失效，请重新登录后再试。";
    case "NOT_AVAILABLE":
    case "NOT_FOUND":
    case "UNSUPPORTED": return friendlyError(message, "当前版本暂不支持该功能。");
    case "PARSE_ERROR": return "服务返回了异常数据，请稍后重试。";
    case "NETWORK":
    case "TIMEOUT": return "暂时连不上服务器，请检查网络后重试。";
    default: return friendlyError(message, "操作暂时没能完成，请稍后重试。");
  }
}

export async function copyTextSafe(text: string): Promise<boolean> {
  const val = String(text || "");
  if (!val) return false;
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(val);
      return true;
    }
  } catch { /* 回退到 execCommand */ }
  try {
    if (typeof document === "undefined") return false;
    const ta = document.createElement("textarea");
    ta.value = val;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------ 响应式状态 & 严格跨账号隔离
export const commercialState = reactive({
  ownerId: "" as string,
  supported: true,
  loading: false,
  entitlement: null as EntitlementSnapshot | null,
  profile: null as UserProfile | null,
  sessions: [] as UserSessionItem[],
  currentSessionId: null as number | null,
  orders: [] as OrderItem[],
  redemptions: [] as RedemptionEventItem[],
  ordersTotal: 0,
  referral: null as ReferralInfo | null,
  referralSupported: true,
  tickets: [] as FeedbackTicket[],
  ticketsTotal: 0,
  lastLoadedAt: 0,
  error: ""
});

let stateGen = 0;

function currentOwnerKey(): string {
  if (authState.status !== "signedIn" && authState.status !== "offline") return "";
  const u = authState.user;
  if (!u) return "";
  if (u.id != null) return `id:${String(u.id)}`;
  if (u.phone) return `p:${u.phone}`;
  return "";
}

export function resetCommercialState() {
  stateGen += 1;
  commercialState.ownerId = "";
  commercialState.loading = false;
  commercialState.entitlement = null;
  setKnownTier(null);
  commercialState.profile = null;
  commercialState.sessions = [];
  commercialState.currentSessionId = null;
  commercialState.orders = [];
  commercialState.redemptions = [];
  commercialState.ordersTotal = 0;
  commercialState.referral = null;
  commercialState.referralSupported = true;
  commercialState.tickets = [];
  commercialState.ticketsTotal = 0;
  commercialState.lastLoadedAt = 0;
  commercialState.error = "";
}

function syncOwnerBoundary() {
  const next = currentOwnerKey();
  if (!next) {
    if (commercialState.ownerId || commercialState.entitlement || commercialState.profile || commercialState.orders.length || commercialState.sessions.length || commercialState.tickets.length || commercialState.referral) {
      resetCommercialState();
    }
    return;
  }
  if (commercialState.ownerId && commercialState.ownerId !== next) {
    resetCommercialState();
  }
  commercialState.ownerId = next;
}

onAuthChange(() => {
  syncOwnerBoundary();
});

watch(
  [() => authState.status, () => authState.user?.id ?? null, () => authState.user?.phone ?? ""],
  () => {
    syncOwnerBoundary();
  },
  { flush: "sync" }
);

// ------------------------------------------------------------ 传输层封装（Web 同源 + Desktop bridge 统一归一化）
function getCommercialBridge(): TrainerCommercialBridge | null {
  if (typeof window === "undefined") return null;
  const c = (window.trainer as any)?.commercial;
  return c && typeof c === "object" ? (c as TrainerCommercialBridge) : null;
}

export function isCommercialSupported(): boolean {
  return Boolean(getCommercialBridge()) || IS_WEB;
}

function toQuery(params?: Record<string, string | number | null | undefined>): string {
  if (!params) return "";
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v) !== "") sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

function unwrapResponse<T>(raw: any): CommercialResult<T> {
  if (raw && typeof raw === "object" && raw.ok === false) {
    const code = String(raw.code || raw.error || "ERROR");
    const msg = commercialErrorText(code, String(raw.error || raw.message || ""), raw.retryAfterSeconds);
    return {
      ok: false,
      code,
      error: msg,
      ...(raw.retryAfterSeconds ? { retryAfterSeconds: Number(raw.retryAfterSeconds) } : {}),
      ...(code === "UNSUPPORTED" || code === "NOT_AVAILABLE" || code === "NOT_FOUND" ? { unsupported: true } : {})
    };
  }
  if (raw && typeof raw === "object" && "data" in raw && raw.ok === true && Object.keys(raw).length <= 2) {
    return { ok: true, data: raw.data as T };
  }
  return { ok: true, data: raw as T };
}

function catchError<T>(e: any): CommercialResult<T> {
  if (e instanceof WebHttpError) {
    const b = e.body || {};
    const code = String(b.error || e.code || e.status || "ERROR");
    const retry = Number(b.retryAfterSeconds || e.retryAfter) || undefined;
    return {
      ok: false,
      code,
      error: commercialErrorText(code, String(b.message || e.message || ""), retry),
      ...(retry ? { retryAfterSeconds: retry } : {}),
      ...(e.status === 404 || code === "NOT_FOUND" || code === "NOT_AVAILABLE" ? { unsupported: true } : {})
    };
  }
  const rawMsg = String(e?.message || "");
  if (e instanceof SyntaxError || /\b(?:Unexpected token|Unexpected end of JSON|JSON\.parse)\b/i.test(rawMsg)) {
    return { ok: false, code: "PARSE_ERROR", error: friendlyError(e, "服务返回了异常数据，请稍后重试。") };
  }
  const code = String(e?.code || "NETWORK");
  return { ok: false, code, error: commercialErrorText(code, rawMsg) };
}

async function callCommercial<T>(
  bridgeMethod: keyof TrainerCommercialBridge,
  bridgeArgs: any[],
  webFallback: () => Promise<any>
): Promise<CommercialResult<T>> {
  const b = getCommercialBridge();
  const fn = b?.[bridgeMethod] as ((...args: any[]) => Promise<any>) | undefined;
  if (typeof fn === "function") {
    commercialState.supported = true;
    try {
      return unwrapResponse<T>(await fn.apply(b, bridgeArgs));
    } catch (e) {
      return catchError<T>(e);
    }
  }
  if (IS_WEB) {
    commercialState.supported = true;
    try {
      return unwrapResponse<T>(await webFallback());
    } catch (e) {
      return catchError<T>(e);
    }
  }
  commercialState.supported = false;
  return {
    ok: false,
    code: "UNSUPPORTED",
    error: "当前客户端版本暂不支持此功能，请升级至最新版本或使用网页版。",
    unsupported: true
  };
}

function webAuthWriteOpts() {
  const expectedAccountId = getExpectedAccountId();
  return expectedAccountId ? { timeout: 20000, expectedAccountId } : { timeout: 20000 };
}

// ------------------------------------------------------------ 数据归一化
export function normalizeEntitlement(raw: any): EntitlementSnapshot {
  const plan = (raw?.plan || raw?.tier || "free") as PlanId;
  const tier = (raw?.tier || plan) as PlanId;
  const plans: PlanCatalogItem[] = Array.isArray(raw?.plans) && raw.plans.length ? raw.plans : DEFAULT_PLANS_CATALOG;
  const creditsRaw = raw?.aiCredits ?? raw?.creditBalance ?? raw?.credits;
  const aiCredits = Number.isFinite(Number(creditsRaw)) ? Math.max(0, Math.floor(Number(creditsRaw))) : undefined;
  return {
    plan,
    tier,
    planName: planDisplayName(plan, raw?.planName),
    badge: String(raw?.badge || planDisplayName(plan)),
    isVip: raw?.isVip != null ? Boolean(raw.isVip) : tier !== "free",
    isPaid: Boolean(raw?.isPaid ?? (tier === "pro" || tier === "pro_plus" || tier === "enterprise")),
    isTrial: Boolean(raw?.isTrial ?? tier === "trial"),
    status: raw?.status === "grace" || raw?.status === "expired" ? raw.status : "active",
    inGracePeriod: Boolean(raw?.inGracePeriod || raw?.status === "grace"),
    planStartedAt: raw?.planStartedAt ?? null,
    planExpiresAt: raw?.planExpiresAt ?? null,
    graceUntil: raw?.graceUntil ?? null,
    expiredPlan: raw?.expiredPlan ?? null,
    expiredAt: raw?.expiredAt ?? null,
    dailyAiQuota: raw?.dailyAiQuota ?? { writing: 3, chat: 50, speaking: 10, photo: 5 },
    entitlements: raw?.entitlements ?? {},
    quota: raw?.quota ?? null,
    plans,
    ...(aiCredits !== undefined ? { aiCredits, creditBalance: aiCredits } : {}),
    ...(raw?.creditCosts ? { creditCosts: raw.creditCosts } : {}),
    ...(Array.isArray(raw?.creditPacks) ? { creditPacks: raw.creditPacks } : {}),
    ...(raw?.billingModel ? { billingModel: String(raw.billingModel) } : {})
  };
}

function normalizeProfile(raw: any): UserProfile {
  const p = raw?.profile ?? raw ?? {};
  const band = p?.targetBand != null && p?.targetBand !== "" ? Number(p.targetBand) : null;
  return {
    nickname: typeof p?.nickname === "string" && p.nickname.trim() ? p.nickname.trim() : null,
    targetBand: band !== null && Number.isFinite(band) ? band : null,
    examDate: typeof p?.examDate === "string" && p.examDate.trim() ? p.examDate.trim() : null,
    studyGoal: typeof p?.studyGoal === "string" && p.studyGoal.trim() ? p.studyGoal.trim() : null
  };
}

function normalizeReferral(raw: any): ReferralInfo {
  const d = raw?.referral ?? raw ?? {};
  const code = String(d.code || d.inviteCode || d.myCode || "").trim();
  const claimed = d.claimedCode ?? d.claimedByCode ?? d.referredByCode ?? (typeof d.claimedByMe === "string" ? d.claimedByMe : null);
  const claimedByMe = Boolean(d.claimedByMe || claimed);
  const rewardDays = Math.max(1, Number(d.rewardDays ?? d.bonusDays ?? 7) || 7);
  const rawRewardCredits = d.rewardCredits ?? d.referralRewardCredits ?? d.fallbackCreditsForHigherTier;
  const invitedCount = Math.max(0, Number(d.invitedCount ?? d.totalInvited ?? (Array.isArray(d.history) ? d.history.length : 0)) || 0);
  const rewardedCount = Math.max(0, Number(d.rewardedCount ?? invitedCount) || 0);
  return {
    code,
    shareUrl: d.shareUrl ?? null,
    rewardDays,
    ...(Number(rawRewardCredits) > 0 ? { rewardCredits: Math.floor(Number(rawRewardCredits)) } : {}),
    invitedCount,
    rewardedCount,
    totalRewardDays: Math.max(0, Number(d.totalRewardDays ?? rewardedCount * rewardDays) || 0),
    claimedCode: claimed ? String(claimed) : null,
    claimedByMe,
    canClaim: d.canClaim != null ? Boolean(d.canClaim) : !claimedByMe,
    history: Array.isArray(d.history) ? d.history : Array.isArray(d.items) ? d.items : []
  };
}

export function extractUserProfile(): UserProfile {
  if (commercialState.profile) return commercialState.profile;
  const u: any = authState.user;
  if (u?.profile) return normalizeProfile(u.profile);
  return {
    nickname: typeof u?.nickname === "string" ? u.nickname : null,
    targetBand: typeof u?.targetBand === "number" ? u.targetBand : null,
    examDate: typeof u?.examDate === "string" ? u.examDate : null,
    studyGoal: typeof u?.studyGoal === "string" ? u.studyGoal : null
  };
}

// ------------------------------------------------------------ 核心业务动作（均带 gen + ownerId 防串号守卫）
export async function loadEntitlement(force = false): Promise<CommercialResult<EntitlementSnapshot>> {
  syncOwnerBoundary();
  const owner = currentOwnerKey();
  if (!owner) return { ok: false, code: "LOGIN_REQUIRED", error: commercialErrorText("LOGIN_REQUIRED") };
  if (!force && commercialState.entitlement && commercialState.ownerId === owner && Date.now() - commercialState.lastLoadedAt < 10_000) {
    return { ok: true, data: commercialState.entitlement };
  }
  const gen = stateGen;
  commercialState.loading = true;
  commercialState.error = "";
  try {
    const res = await callCommercial<any>("entitlement", [], () => webJson("/v1/auth/entitlement"));
    if (gen !== stateGen || currentOwnerKey() !== owner) {
      return { ok: false, code: "ACCOUNT_MISMATCH", error: commercialErrorText("ACCOUNT_MISMATCH") };
    }
    if (!res.ok) {
      commercialState.error = res.error;
      return res;
    }
    const ent = normalizeEntitlement(res.data);
    commercialState.entitlement = ent;
    setKnownTier(ent.tier || ent.plan);
    commercialState.ownerId = owner;
    commercialState.lastLoadedAt = Date.now();
    if (ent.quota && ent.quota.features) {
      authState.quota = ent.quota;
      authState.quotaStale = false;
    }
    return { ok: true, data: ent };
  } finally {
    if (gen === stateGen) commercialState.loading = false;
  }
}

export async function redeemCode(rawCode: string): Promise<CommercialResult<RedeemResult>> {
  syncOwnerBoundary();
  const owner = currentOwnerKey();
  if (!owner) return { ok: false, code: "LOGIN_REQUIRED", error: commercialErrorText("LOGIN_REQUIRED") };
  const code = normalizeCdkeyInput(rawCode);
  if (!code) return { ok: false, code: "INVALID_CDKEY", error: commercialErrorText("INVALID_CDKEY") };
  const gen = stateGen;
  const res = await callCommercial<any>(
    "redeem",
    [{ code }],
    () => webJson("/v1/auth/redeem", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) }, webAuthWriteOpts())
  );
  if (gen !== stateGen || currentOwnerKey() !== owner) {
    return { ok: false, code: "ACCOUNT_MISMATCH", error: commercialErrorText("ACCOUNT_MISMATCH") };
  }
  if (!res.ok) return res;
  const data = res.data as RedeemResult;
  if (data.entitlement) {
    const prevPlans = commercialState.entitlement?.plans ?? DEFAULT_PLANS_CATALOG;
    const prevPacks = commercialState.entitlement?.creditPacks;
    const prevCosts = commercialState.entitlement?.creditCosts;
    const nextEnt = normalizeEntitlement({
      ...data.entitlement,
      plans: data.entitlement.plans?.length ? data.entitlement.plans : prevPlans,
      ...(data.entitlement.creditPacks ? {} : prevPacks ? { creditPacks: prevPacks } : {}),
      ...(data.entitlement.creditCosts ? {} : prevCosts ? { creditCosts: prevCosts } : {}),
      ...(data.aiCredits != null ? { aiCredits: data.aiCredits } : {}),
      quota: data.quota ?? data.entitlement.quota ?? authState.quota
    });
    commercialState.entitlement = nextEnt;
    setKnownTier(nextEnt.tier || nextEnt.plan);
    commercialState.lastLoadedAt = Date.now();
  } else if (data.aiCredits != null && commercialState.entitlement) {
    commercialState.entitlement = { ...commercialState.entitlement, aiCredits: data.aiCredits, creditBalance: data.aiCredits };
  }
  if (data.quota && data.quota.features) {
    authState.quota = data.quota;
    authState.quotaStale = false;
  }
  if (data.user) {
    authState.user = { ...(authState.user || { phone: "" }), ...data.user };
  }
  void refreshAccount().catch(() => null);
  void loadEntitlement(true).catch(() => null);
  void loadOrders().catch(() => null);
  return { ok: true, data };
}

export async function loadOrders(opts: { limit?: number; offset?: number } = {}): Promise<CommercialResult<{ items: OrderItem[]; redemptions: RedemptionEventItem[]; total: number }>> {
  syncOwnerBoundary();
  const owner = currentOwnerKey();
  if (!owner) return { ok: false, code: "LOGIN_REQUIRED", error: commercialErrorText("LOGIN_REQUIRED") };
  const gen = stateGen;
  const limit = opts.limit ?? 20;
  const offset = opts.offset ?? 0;
  const res = await callCommercial<any>(
    "orders",
    [{ limit, offset }],
    () => webJson(`/v1/auth/orders${toQuery({ limit, offset })}`)
  );
  if (gen !== stateGen || currentOwnerKey() !== owner) {
    return { ok: false, code: "ACCOUNT_MISMATCH", error: commercialErrorText("ACCOUNT_MISMATCH") };
  }
  if (!res.ok) return res;
  const items: OrderItem[] = Array.isArray(res.data?.items) ? res.data.items : [];
  const redemptions: RedemptionEventItem[] = Array.isArray(res.data?.redemptions) ? res.data.redemptions : [];
  const total = Number(res.data?.total ?? items.length) || 0;
  commercialState.orders = items;
  commercialState.redemptions = redemptions;
  commercialState.ordersTotal = total;
  return { ok: true, data: { items, redemptions, total } };
}

export function makeOrderRequestId(): string {
  try {
    return `ord-${requestId()}`;
  } catch {
    return `ord-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

export async function createOrder(input: CreateOrderInput): Promise<CommercialResult<CreateOrderResult>> {
  syncOwnerBoundary();
  const owner = currentOwnerKey();
  if (!owner) return { ok: false, code: "LOGIN_REQUIRED", error: commercialErrorText("LOGIN_REQUIRED") };
  const gen = stateGen;
  const b = getCommercialBridge();
  if (b && typeof b.createOrder !== "function" && !IS_WEB) {
    return { ok: false, code: "UNSUPPORTED", error: "当前客户端版本暂不支持在线提交订单，请升级或使用网页版。", unsupported: true };
  }
  const trimmedNote = typeof input.note === "string" ? input.note.trim() : "";
  const clientRequestId = typeof input.clientRequestId === "string" && input.clientRequestId.trim()
    ? input.clientRequestId.trim()
    : makeOrderRequestId();
  const payload: CreateOrderInput = input.kind === "credits"
    ? {
        kind: "credits",
        packId: input.packId,
        ...(trimmedNote ? { note: trimmedNote } : {}),
        clientRequestId
      }
    : {
        kind: "plan",
        plan: input.plan,
        cycle: input.cycle,
        ...(trimmedNote ? { note: trimmedNote } : {}),
        clientRequestId
      };

  const res = await callCommercial<any>(
    "createOrder",
    [payload],
    () => webJson("/v1/billing/orders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }, webAuthWriteOpts())
  );
  if (gen !== stateGen || currentOwnerKey() !== owner) {
    return { ok: false, code: "ACCOUNT_MISMATCH", error: commercialErrorText("ACCOUNT_MISMATCH") };
  }
  if (!res.ok) return res;
  const order = (res.data?.order ?? res.data) as OrderItem;
  const paymentHint: OrderPaymentHint | null = res.data?.paymentHint ?? null;
  if (order && order.orderNo) {
    commercialState.orders = [order, ...commercialState.orders.filter((x) => x.orderNo !== order.orderNo && x.id !== order.id)];
    commercialState.ordersTotal = Math.max(commercialState.orders.length, commercialState.ordersTotal + 1);
  }
  void loadOrders().catch(() => null);
  return {
    ok: true,
    data: {
      ok: true,
      order,
      paymentHint,
      ...(res.data?.idempotentReplay ? { idempotentReplay: true } : {})
    }
  };
}

export async function cancelOrder(orderNo: string): Promise<CommercialResult<{ order: OrderItem }>> {
  syncOwnerBoundary();
  const owner = currentOwnerKey();
  if (!owner) return { ok: false, code: "LOGIN_REQUIRED", error: commercialErrorText("LOGIN_REQUIRED") };
  const no = String(orderNo || "").trim();
  if (!no) return { ok: false, code: "INVALID_ORDER", error: commercialErrorText("INVALID_ORDER") };
  const gen = stateGen;
  const b = getCommercialBridge();
  if (b && typeof b.cancelOrder !== "function" && !IS_WEB) {
    return { ok: false, code: "UNSUPPORTED", error: "当前客户端版本暂不支持取消订单，请升级或使用网页版。", unsupported: true };
  }
  const res = await callCommercial<any>(
    "cancelOrder",
    [no],
    () => webJson(`/v1/billing/orders/${encodeURIComponent(no)}/cancel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }, webAuthWriteOpts())
  );
  if (gen !== stateGen || currentOwnerKey() !== owner) {
    return { ok: false, code: "ACCOUNT_MISMATCH", error: commercialErrorText("ACCOUNT_MISMATCH") };
  }
  if (!res.ok) return res;
  const order = (res.data?.order ?? res.data) as OrderItem;
  if (order && order.orderNo) {
    const idx = commercialState.orders.findIndex((x) => x.orderNo === order.orderNo || x.id === order.id);
    if (idx >= 0) {
      commercialState.orders = commercialState.orders.map((x, i) => (i === idx ? { ...x, ...order } : x));
    }
  }
  void loadOrders().catch(() => null);
  return { ok: true, data: { order } };
}

export async function loadProfile(): Promise<CommercialResult<UserProfile>> {
  syncOwnerBoundary();
  const owner = currentOwnerKey();
  if (!owner) return { ok: false, code: "LOGIN_REQUIRED", error: commercialErrorText("LOGIN_REQUIRED") };
  const gen = stateGen;
  const res = await callCommercial<any>("getProfile", [], () => webJson("/v1/auth/profile"));
  if (gen !== stateGen || currentOwnerKey() !== owner) {
    return { ok: false, code: "ACCOUNT_MISMATCH", error: commercialErrorText("ACCOUNT_MISMATCH") };
  }
  if (!res.ok) return res;
  const profile = normalizeProfile(res.data);
  commercialState.profile = profile;
  return { ok: true, data: profile };
}

export async function saveProfile(patch: Partial<UserProfile>): Promise<CommercialResult<UserProfile>> {
  syncOwnerBoundary();
  const owner = currentOwnerKey();
  if (!owner) return { ok: false, code: "LOGIN_REQUIRED", error: commercialErrorText("LOGIN_REQUIRED") };
  const gen = stateGen;
  const res = await callCommercial<any>(
    "updateProfile",
    [patch],
    () => webJson("/v1/auth/profile", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) }, webAuthWriteOpts())
  );
  if (gen !== stateGen || currentOwnerKey() !== owner) {
    return { ok: false, code: "ACCOUNT_MISMATCH", error: commercialErrorText("ACCOUNT_MISMATCH") };
  }
  if (!res.ok) return res;
  const profile = normalizeProfile(res.data);
  commercialState.profile = profile;
  if (res.data?.user && authState.user) {
    authState.user = { ...authState.user, ...res.data.user };
  } else if (authState.user) {
    authState.user = { ...authState.user, ...( { profile } as any ) };
  }
  return { ok: true, data: profile };
}

export async function loadSessions(): Promise<CommercialResult<{ currentSessionId: number | null; sessions: UserSessionItem[] }>> {
  syncOwnerBoundary();
  const owner = currentOwnerKey();
  if (!owner) return { ok: false, code: "LOGIN_REQUIRED", error: commercialErrorText("LOGIN_REQUIRED") };
  const gen = stateGen;
  const res = await callCommercial<any>("sessions", [], () => webJson("/v1/auth/sessions"));
  if (gen !== stateGen || currentOwnerKey() !== owner) {
    return { ok: false, code: "ACCOUNT_MISMATCH", error: commercialErrorText("ACCOUNT_MISMATCH") };
  }
  if (!res.ok) return res;
  const sessions: UserSessionItem[] = Array.isArray(res.data?.sessions) ? res.data.sessions : [];
  const currentSessionId = res.data?.currentSessionId != null ? Number(res.data.currentSessionId) : null;
  commercialState.sessions = sessions;
  commercialState.currentSessionId = currentSessionId;
  if (authState.user && sessions.length > 0 && authState.user.activeSessions !== sessions.length) {
    authState.user.activeSessions = sessions.length;
  }
  return { ok: true, data: { currentSessionId, sessions } };
}

export async function revokeSession(sessionId: number): Promise<CommercialResult<{ sessionId: number; revoked: boolean; isCurrent: boolean }>> {
  syncOwnerBoundary();
  const owner = currentOwnerKey();
  if (!owner) return { ok: false, code: "LOGIN_REQUIRED", error: commercialErrorText("LOGIN_REQUIRED") };
  const gen = stateGen;
  const res = await callCommercial<any>(
    "revokeSession",
    [sessionId],
    () => webJson(`/v1/auth/sessions/${encodeURIComponent(String(sessionId))}`, { method: "DELETE" }, webAuthWriteOpts())
  );
  if (gen !== stateGen || currentOwnerKey() !== owner) {
    return { ok: false, code: "ACCOUNT_MISMATCH", error: commercialErrorText("ACCOUNT_MISMATCH") };
  }
  if (!res.ok) return res;
  const out = {
    sessionId: Number(res.data?.sessionId ?? sessionId),
    revoked: Boolean(res.data?.revoked ?? true),
    isCurrent: Boolean(res.data?.isCurrent)
  };
  commercialState.sessions = commercialState.sessions.filter((s) => s.id !== out.sessionId);
  if (authState.user) {
    const nextCount = Math.max(1, commercialState.sessions.length);
    if (authState.user.activeSessions !== nextCount) authState.user.activeSessions = nextCount;
  }
  if (out.isCurrent) {
    await logout();
  }
  return { ok: true, data: out };
}

export async function loadReferral(): Promise<CommercialResult<ReferralInfo>> {
  syncOwnerBoundary();
  const owner = currentOwnerKey();
  if (!owner) return { ok: false, code: "LOGIN_REQUIRED", error: commercialErrorText("LOGIN_REQUIRED") };
  const gen = stateGen;
  const b = getCommercialBridge();
  if (b && typeof b.referral !== "function" && !IS_WEB) {
    commercialState.referralSupported = false;
    return { ok: false, code: "NOT_AVAILABLE", error: "当前客户端版本暂未开启好友邀请功能。", unsupported: true };
  }
  const res = await callCommercial<any>("referral", [], () => webJson("/v1/auth/referral"));
  if (gen !== stateGen || currentOwnerKey() !== owner) {
    return { ok: false, code: "ACCOUNT_MISMATCH", error: commercialErrorText("ACCOUNT_MISMATCH") };
  }
  if (!res.ok) {
    if (res.unsupported || res.code === "NOT_FOUND" || res.code === "NOT_AVAILABLE") {
      commercialState.referralSupported = false;
    }
    return res;
  }
  commercialState.referralSupported = true;
  const info = normalizeReferral(res.data);
  commercialState.referral = info;
  return { ok: true, data: info };
}

export async function claimReferralCode(rawCode: string): Promise<CommercialResult<{ rewardDays: number; rewardCredits?: number; entitlement?: EntitlementSnapshot | null; referral?: ReferralInfo | null }>> {
  syncOwnerBoundary();
  const owner = currentOwnerKey();
  if (!owner) return { ok: false, code: "LOGIN_REQUIRED", error: commercialErrorText("LOGIN_REQUIRED") };
  const code = normalizeCdkeyInput(rawCode);
  if (!code || code.length < 4) {
    return { ok: false, code: "INVALID_REFERRAL", error: commercialErrorText("INVALID_REFERRAL") };
  }
  const gen = stateGen;
  const b = getCommercialBridge();
  if (b && typeof b.claimReferral !== "function" && !IS_WEB) {
    commercialState.referralSupported = false;
    return { ok: false, code: "NOT_AVAILABLE", error: "当前客户端版本暂未开启好友邀请功能。", unsupported: true };
  }
  const res = await callCommercial<any>(
    "claimReferral",
    [{ code }],
    () => webJson("/v1/auth/referral/claim", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) }, webAuthWriteOpts())
  );
  if (gen !== stateGen || currentOwnerKey() !== owner) {
    return { ok: false, code: "ACCOUNT_MISMATCH", error: commercialErrorText("ACCOUNT_MISMATCH") };
  }
  if (!res.ok) {
    if (res.unsupported || res.code === "NOT_FOUND" || res.code === "NOT_AVAILABLE") {
      commercialState.referralSupported = false;
    }
    return res;
  }
  const rewardDays = Math.max(1, Number(res.data?.rewardDays ?? res.data?.inviteeReward?.days ?? res.data?.inviteeReward?.rewardDays ?? commercialState.referral?.rewardDays ?? 7) || 7);
  const rawCredits =
    res.data?.rewardCredits ??
    res.data?.inviteeReward?.creditsGranted ??
    (res.data?.inviteeReward?.kind === "credits" ? res.data?.inviteeReward?.credits : undefined);
  const rewardCredits = Number(rawCredits) > 0 ? Math.floor(Number(rawCredits)) : undefined;
  if (commercialState.referral) {
    commercialState.referral = { ...commercialState.referral, claimedCode: code, claimedByMe: true, canClaim: false };
  }
  void loadEntitlement(true).catch(() => null);
  void loadReferral().catch(() => null);
  void refreshAccount().catch(() => null);
  return {
    ok: true,
    data: {
      rewardDays,
      ...(rewardCredits ? { rewardCredits } : {}),
      entitlement: res.data?.entitlement ? normalizeEntitlement(res.data.entitlement) : null,
      referral: res.data?.referral ? normalizeReferral(res.data.referral) : commercialState.referral
    }
  };
}

export async function previewCheckout(body: {
  plan: string;
  cycle?: string;
  durationDays?: number;
  provider?: string;
  simulateSandbox?: boolean;
  sandboxAction?: "create" | "pay" | "fulfill" | "refund" | "expire";
  orderNo?: string;
  idempotencyKey?: string;
}): Promise<CommercialResult<CheckoutPreviewResult>> {
  syncOwnerBoundary();
  const owner = currentOwnerKey();
  if (!owner) return { ok: false, code: "LOGIN_REQUIRED", error: commercialErrorText("LOGIN_REQUIRED") };
  const res = await callCommercial<any>(
    "checkoutPreview",
    [body],
    () => webJson("/v1/billing/checkout-preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, webAuthWriteOpts())
  );
  if (!res.ok) return res;
  if (res.data?.entitlement) {
    void loadEntitlement(true).catch(() => null);
    void loadOrders().catch(() => null);
  }
  return { ok: true, data: res.data as CheckoutPreviewResult };
}

export async function loadFeedbackTickets(opts: { limit?: number; offset?: number } = {}): Promise<CommercialResult<{ items: FeedbackTicket[]; total: number }>> {
  syncOwnerBoundary();
  const owner = currentOwnerKey();
  if (!owner) return { ok: false, code: "LOGIN_REQUIRED", error: commercialErrorText("LOGIN_REQUIRED") };
  const gen = stateGen;
  const limit = opts.limit ?? 20;
  const offset = opts.offset ?? 0;
  const res = await callCommercial<any>(
    "listFeedback",
    [{ limit, offset }],
    () => webJson(`/v1/support/feedback${toQuery({ limit, offset })}`)
  );
  if (gen !== stateGen || currentOwnerKey() !== owner) {
    return { ok: false, code: "ACCOUNT_MISMATCH", error: commercialErrorText("ACCOUNT_MISMATCH") };
  }
  if (!res.ok) return res;
  const items: FeedbackTicket[] = Array.isArray(res.data?.items) ? res.data.items : [];
  const total = Number(res.data?.total ?? items.length) || 0;
  commercialState.tickets = items;
  commercialState.ticketsTotal = total;
  return { ok: true, data: { items, total } };
}

export async function submitFeedbackTicket(body: {
  category: FeedbackCategory;
  subject: string;
  message: string;
  diagnostics?: Record<string, unknown> | null;
}): Promise<CommercialResult<FeedbackTicket>> {
  syncOwnerBoundary();
  const owner = currentOwnerKey();
  if (!owner) return { ok: false, code: "LOGIN_REQUIRED", error: commercialErrorText("LOGIN_REQUIRED") };
  const gen = stateGen;
  const res = await callCommercial<any>(
    "submitFeedback",
    [body],
    () => webJson("/v1/support/feedback", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, webAuthWriteOpts())
  );
  if (gen !== stateGen || currentOwnerKey() !== owner) {
    return { ok: false, code: "ACCOUNT_MISMATCH", error: commercialErrorText("ACCOUNT_MISMATCH") };
  }
  if (!res.ok) return res;
  const ticket = (res.data?.ticket ?? res.data) as FeedbackTicket;
  if (ticket && ticket.id != null) {
    commercialState.tickets = [ticket, ...commercialState.tickets.filter((x) => x.id !== ticket.id)];
    commercialState.ticketsTotal = Math.max(commercialState.tickets.length, commercialState.ticketsTotal + 1);
  }
  return { ok: true, data: ticket };
}

/** 收集严格脱敏的非 PII 诊断信息（绝不含手机号、令牌、密码、作答正文） */
export function collectSafeDiagnostics(routePath?: string): Record<string, string | number | boolean> {
  const version = typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.3.3";
  const theme = typeof document !== "undefined" ? document.documentElement.getAttribute("data-theme") || "system" : "unknown";
  const viewport = typeof window !== "undefined" ? `${window.innerWidth}x${window.innerHeight}` : "unknown";
  const online = typeof navigator !== "undefined" ? navigator.onLine !== false : true;
  const rawRoute = routePath || (typeof window !== "undefined" ? window.location.hash || window.location.pathname || "/" : "/");
  const route = String(rawRoute).split("?")[0];
  return {
    appVersion: version,
    runtime: IS_WEB ? "web" : "desktop",
    route: String(route).slice(0, 80),
    theme,
    viewport,
    online,
    plan: commercialState.entitlement?.plan || (authState.user as any)?.plan || "free",
    capturedAt: new Date().toISOString().slice(0, 19) + "Z"
  };
}
