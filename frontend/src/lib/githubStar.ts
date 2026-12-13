// 免费用户「求 GitHub Star」状态机、隐私隔离持久化与防打扰追踪引擎
// 设计原则：
// 1. 仅面向免费用户（free / 未付费），付费或试用层（pro / pro_plus / enterprise / trial）永不打扰。
// 2. 仅在空闲/浏览型页面弹出，严禁在做题、考试、写作、口语录音、登录与管理路径打断用户。
// 3. 本地持久化键按账号作用域做双种子 FNV-1a 哈希隔离，绝不写入明文手机号、邮箱或令牌。
// 4. 零外部依赖、纯函数可单测，所有 localStorage 访问静默容错。

export const DEFAULT_GITHUB_REPO_URL = "https://github.com/yibol9768-alt/ielts-local";

export const STAR_STORAGE_KEY_PREFIX = "ielts_star_v1_";
export const STAR_STATE_VERSION = 1 as const;

export const STAR_MIN_ACTIVE_DAYS = 2;
export const STAR_MIN_MINUTES_WITH_DAYS = 8;
export const STAR_MIN_MINUTES_ALONE = 20;
export const STAR_MIN_COMPLETED_SESSIONS = 3;
export const STAR_MAX_ACTIVE_DAYS_RETAINED = 30;

export const STAR_SNOOZE_DAYS = 14;
export const STAR_SOFT_DISMISS_DAYS = 7;
export const STAR_MAX_IMPRESSIONS = 3;

const DAY_MS = 86_400_000;

export type StarUserTier = "free" | "trial" | "pro" | "pro_plus" | "enterprise" | string | null | undefined;

export type StudyMilestoneKind = "exam" | "writing" | "speaking" | "vocab" | "mock" | "practice" | string;

export type StarPromptReason =
  | "days_and_minutes"
  | "active_minutes"
  | "completed_sessions"
  | "preview"
  | "paid_user"
  | "unsafe_route"
  | "already_starred"
  | "dismissed_forever"
  | "max_impressions"
  | "cooldown"
  | "insufficient_usage";

export interface GitHubStarState {
  version: typeof STAR_STATE_VERSION;
  /** 本地日期 YYYY-MM-DD（去重，仅保留最近 30 天） */
  activeDays: string[];
  /** 累计前台活跃时长（分钟） */
  activeMinutes: number;
  /** 累计完成的有效学习动作次数（提交练题/写作/口语/词汇复习等） */
  completedSessions: number;
  /** 历史展示弹窗总次数（全生命周期上限 3 次） */
  impressions: number;
  /** 最近一次展示时间戳 (ms) */
  lastPromptedAt: number | null;
  /** 冷却截止时间戳 (ms) */
  snoozedUntil: number | null;
  /** 用户点击去 GitHub 点 Star 的时间戳 (ms) */
  starredAt: number | null;
  /** 用户选择不再提示的时间戳 (ms) */
  dismissedForeverAt: number | null;
  /** 最近一次记录学习里程碑的时间戳 (ms) */
  lastMilestoneAt: number | null;
  /** 最后更新时间 (ms) */
  updatedAt: number;
}

export interface StarPromptContext {
  tier?: StarUserTier;
  routePath?: string | null;
  now?: number;
  /** 由 isStarPreviewRequested 计算后传入，用于研发/验收演示 */
  preview?: boolean;
}

export interface StarPromptDecision {
  eligible: boolean;
  reason: StarPromptReason;
  remainingImpressions: number;
  cooldownRemainingMs: number;
}

export interface StarUsageStats {
  activeDays: number;
  activeMinutes: number;
  completedSessions: number;
}

export interface StarPromptPayload {
  scopeKey: string;
  repoUrl: string;
  state: GitHubStarState;
  decision: StarPromptDecision;
  stats: StarUsageStats;
  statsText: string;
}

export interface StarUsageTrackerOptions {
  getScopeKey: () => string | null | undefined;
  getTier: () => StarUserTier;
  getRoutePath: () => string;
  onPromptReady: (payload: StarPromptPayload) => void;
  /** 心跳周期（毫秒），默认 60_000（1 分钟） */
  intervalMs?: number;
  /** 可选获取 URL 查询串用于验收预览 */
  getSearch?: () => string;
  /** 是否允许生产环境通过 previewStar=1 触发预览（默认 false） */
  allowPreviewInProd?: boolean;
  /** 是否处于开发环境（缺省自动读取 import.meta.env?.DEV） */
  isDev?: boolean;
  /** 自定义前台可见性判断（缺省检测 !document.hidden 且窗口处于焦点） */
  isForeground?: () => boolean;
  /** 自定义时钟函数，便于单测 */
  now?: () => number;
  /** 自定义存储实现，缺省使用 localStorage */
  storage?: Storage | null;
  /** 可选仓库地址覆写 */
  repoUrl?: string | null;
}

export interface StarUsageTracker {
  start: () => void;
  stop: () => void;
  recordMilestone: (kind?: StudyMilestoneKind) => GitHubStarState;
  evaluateNow: () => StarPromptDecision;
  getState: () => GitHubStarState;
  resetSessionGate: () => void;
}

// ------------------------------------------------------------ 路由白名单与禁用段

const SAFE_STAR_ROUTES = new Set<string>([
  "/",
  "/today",
  "/plan",
  "/library",
  "/stats",
  "/vocab",
  "/vocab/words",
  "/writing",
  "/speaking",
  "/mock",
  "/settings",
  "/downloads",
  "/packs"
]);

const UNSAFE_ROUTE_PREFIXES = [
  "/exam",
  "/write",
  "/practice",
  "/run",
  "/drill",
  "/record",
  "/recording",
  "/review",
  "/intensive",
  "/login",
  "/welcome",
  "/admin",
  "/auth",
  "/onboarding",
  "/vocab/study",
  "/speaking/practice"
];

const UNSAFE_ROUTE_SEGMENTS = new Set<string>([
  "exam",
  "practice",
  "run",
  "drill",
  "record",
  "recording",
  "study",
  "login",
  "welcome",
  "admin"
]);

/** 归一化路由路径（兼容 hash 路由、query 参数、/web 前缀） */
export function normalizeRoutePath(rawPath?: string | null): string {
  if (typeof rawPath !== "string") return "";
  let s = rawPath.trim();
  if (!s) return "";
  const hashIdx = s.indexOf("#");
  if (hashIdx >= 0) {
    const afterHash = s.slice(hashIdx + 1);
    if (afterHash.startsWith("/")) s = afterHash;
    else s = s.slice(0, hashIdx);
  }
  const queryIdx = s.indexOf("?");
  if (queryIdx >= 0) s = s.slice(0, queryIdx);
  s = s.replace(/\/{2,}/g, "/");
  if (!s.startsWith("/")) s = `/${s}`;
  if (s === "/web" || s === "/web/") s = "/";
  else if (s.startsWith("/web/")) s = s.slice(4);
  if (s.length > 1 && s.endsWith("/")) s = s.slice(0, -1);
  return s.toLowerCase();
}

/** 仅空闲/浏览型页面返回 true；做题/考试/录音/写作考试/登录/管理路径一律返回 false */
export function isSafeStarPromptRoute(routePath?: string | null): boolean {
  const path = normalizeRoutePath(routePath);
  if (!path) return false;
  if (!SAFE_STAR_ROUTES.has(path)) return false;

  for (const prefix of UNSAFE_ROUTE_PREFIXES) {
    if (path === prefix || path.startsWith(`${prefix}/`)) return false;
  }
  const segments = path.split("/").filter(Boolean);
  for (const seg of segments) {
    if (UNSAFE_ROUTE_SEGMENTS.has(seg)) return false;
  }
  return true;
}

// ------------------------------------------------------------ GitHub URL 白名单解析

const GITHUB_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;

/** 白名单校验：只允许 https://github.com/<owner>/<repo>[/...] 合法地址 */
export function isValidGitHubRepoUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 300) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return false;
    if (parsed.hostname.toLowerCase() !== "github.com") return false;
    if (parsed.username || parsed.password || parsed.port) return false;
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length < 2) return false;
    for (const seg of segments) {
      if (seg === "." || seg === ".." || !GITHUB_SEGMENT_RE.test(seg)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function readEnvRepoUrl(): unknown {
  try {
    const meta = import.meta as unknown as { env?: Record<string, unknown> };
    return meta?.env?.VITE_GITHUB_REPO_URL;
  } catch {
    return undefined;
  }
}

function readGlobalRepoUrl(): unknown {
  try {
    return (globalThis as { __TRAINER_GITHUB_REPO__?: unknown }).__TRAINER_GITHUB_REPO__;
  } catch {
    return undefined;
  }
}

function isDevEnvironment(): boolean {
  try {
    const meta = import.meta as unknown as { env?: Record<string, unknown> };
    if (meta?.env && typeof meta.env.DEV === "boolean") return meta.env.DEV;
    if (meta?.env && typeof meta.env.MODE === "string") return meta.env.MODE !== "production";
  } catch {
    /* ignore */
  }
  return false;
}

/** 解析最终 GitHub 仓库 URL（显式传参 > 全局运行时覆写 > 环境变量 > 默认值），严格白名单校验 */
export function getGitHubRepoUrl(overrideUrl?: string | null): string {
  const candidates: unknown[] = [overrideUrl, readGlobalRepoUrl(), readEnvRepoUrl()];
  for (const cand of candidates) {
    if (isValidGitHubRepoUrl(cand)) {
      return cand.trim().replace(/\/+$/, "");
    }
  }
  return DEFAULT_GITHUB_REPO_URL;
}

// ------------------------------------------------------------ 权益层级判定

/** 仅当 tier 为空或 free 时返回 true；pro / pro_plus / enterprise / trial 等一律为 false */
export function isFreeTier(tier: StarUserTier): boolean {
  if (tier == null) return true;
  const normalized = String(tier).trim().toLowerCase();
  return normalized === "" || normalized === "free";
}

// ------------------------------------------------------------ 账号隔离哈希键（绝不暴露明文 PII）

function fnv1a32(str: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function hashScopeKey(scopeKey: string): string {
  const a = fnv1a32(scopeKey, 0x811c9dc5).toString(16).padStart(8, "0");
  const b = fnv1a32(`${scopeKey}#ielts-star-v1`, 0x9e3779b9).toString(16).padStart(8, "0");
  return `${a}${b}`;
}

export function normalizeStarScopeKey(scopeKey?: string | null): string {
  if (typeof scopeKey !== "string") return "guest";
  const trimmed = scopeKey.trim();
  return trimmed || "guest";
}

/** 生成非明文账号隔离存储键：ielts_star_v1_<16位十六进制哈希> */
export function starStorageKeyForScope(scopeKey?: string | null): string {
  const normalized = normalizeStarScopeKey(scopeKey);
  return `${STAR_STORAGE_KEY_PREFIX}${hashScopeKey(normalized)}`;
}

// ------------------------------------------------------------ 日期与状态归一化

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function formatLocalDateKey(now = Date.now()): string {
  const d = new Date(now);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function createInitialStarState(now = Date.now()): GitHubStarState {
  return {
    version: STAR_STATE_VERSION,
    activeDays: [],
    activeMinutes: 0,
    completedSessions: 0,
    impressions: 0,
    lastPromptedAt: null,
    snoozedUntil: null,
    starredAt: null,
    dismissedForeverAt: null,
    lastMilestoneAt: null,
    updatedAt: now
  };
}

function toFiniteNonNeg(v: unknown, fallback = 0): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function toNullableTimestamp(v: unknown): number | null {
  if (v == null) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function sanitizeActiveDays(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const uniq = new Set<string>();
  for (const item of raw) {
    if (typeof item === "string" && ISO_DATE_RE.test(item)) uniq.add(item);
  }
  return [...uniq].sort().slice(-STAR_MAX_ACTIVE_DAYS_RETAINED);
}

function sanitizeStarState(raw: unknown, now = Date.now()): GitHubStarState {
  if (!raw || typeof raw !== "object") return createInitialStarState(now);
  const o = raw as Record<string, unknown>;
  return {
    version: STAR_STATE_VERSION,
    activeDays: sanitizeActiveDays(o.activeDays),
    activeMinutes: Math.round(toFiniteNonNeg(o.activeMinutes, 0) * 100) / 100,
    completedSessions: Math.floor(toFiniteNonNeg(o.completedSessions, 0)),
    impressions: Math.floor(toFiniteNonNeg(o.impressions, 0)),
    lastPromptedAt: toNullableTimestamp(o.lastPromptedAt),
    snoozedUntil: toNullableTimestamp(o.snoozedUntil),
    starredAt: toNullableTimestamp(o.starredAt),
    dismissedForeverAt: toNullableTimestamp(o.dismissedForeverAt),
    lastMilestoneAt: toNullableTimestamp(o.lastMilestoneAt),
    updatedAt: toNullableTimestamp(o.updatedAt) ?? now
  };
}

function resolveStorage(override?: Storage | null): Storage | null {
  if (override !== undefined) return override;
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

export function loadStarState(scopeKey?: string | null, storage?: Storage | null, now = Date.now()): GitHubStarState {
  const store = resolveStorage(storage);
  if (!store) return createInitialStarState(now);
  const key = starStorageKeyForScope(scopeKey);
  try {
    const raw = store.getItem(key);
    if (!raw) return createInitialStarState(now);
    const parsed = JSON.parse(raw);
    return sanitizeStarState(parsed, now);
  } catch {
    try {
      store.removeItem(key);
    } catch {
      /* ignore */
    }
    return createInitialStarState(now);
  }
}

export function saveStarState(scopeKey: string | null | undefined, state: GitHubStarState, storage?: Storage | null): void {
  const store = resolveStorage(storage);
  if (!store) return;
  const key = starStorageKeyForScope(scopeKey);
  try {
    // 严格只序列化白名单字段，确保绝不混入账号明文或外部字段
    const clean = sanitizeStarState(state, state.updatedAt || Date.now());
    store.setItem(key, JSON.stringify(clean));
  } catch {
    /* 存储不可用或配额满时静默降级 */
  }
}

// ------------------------------------------------------------ 预览模式判定

export interface StarPreviewOptions {
  isDev?: boolean;
  allowInProd?: boolean;
}

/** 校验 URL query 中是否请求 previewStar=1（默认仅在非生产环境或显式启用时生效） */
export function isStarPreviewRequested(search?: string | null, options: StarPreviewOptions = {}): boolean {
  const allowed = options.allowInProd === true || (options.isDev ?? isDevEnvironment());
  if (!allowed) return false;

  let raw = search;
  if (raw == null && typeof window !== "undefined") {
    raw = window.location?.search || window.location?.hash || "";
  }
  if (typeof raw !== "string" || !raw.trim()) return false;

  const qIdx = raw.indexOf("?");
  const queryPart = qIdx >= 0 ? raw.slice(qIdx + 1) : raw.replace(/^#/, "");
  const cleanQuery = queryPart.split("#")[0];
  try {
    const params = new URLSearchParams(cleanQuery);
    const val = (params.get("previewStar") || "").trim().toLowerCase();
    return val === "1" || val === "true";
  } catch {
    return /(?:^|&)previewStar=(?:1|true)(?:&|$)/i.test(cleanQuery);
  }
}

// ------------------------------------------------------------ 核心纯函数：弹出资格判定

export function shouldShowStarPrompt(state: GitHubStarState, ctx: StarPromptContext = {}): StarPromptDecision {
  const now = typeof ctx.now === "number" && Number.isFinite(ctx.now) ? ctx.now : Date.now();
  const remainingImpressions = Math.max(0, STAR_MAX_IMPRESSIONS - Math.max(0, state.impressions));
  const cooldownRemainingMs = state.snoozedUntil && state.snoozedUntil > now ? state.snoozedUntil - now : 0;

  if (ctx.preview === true) {
    return {
      eligible: true,
      reason: "preview",
      remainingImpressions,
      cooldownRemainingMs: 0
    };
  }

  if (!isFreeTier(ctx.tier)) {
    return {
      eligible: false,
      reason: "paid_user",
      remainingImpressions,
      cooldownRemainingMs
    };
  }

  if (!isSafeStarPromptRoute(ctx.routePath)) {
    return {
      eligible: false,
      reason: "unsafe_route",
      remainingImpressions,
      cooldownRemainingMs
    };
  }

  if (state.starredAt != null) {
    return {
      eligible: false,
      reason: "already_starred",
      remainingImpressions: 0,
      cooldownRemainingMs: 0
    };
  }

  if (state.dismissedForeverAt != null) {
    return {
      eligible: false,
      reason: "dismissed_forever",
      remainingImpressions: 0,
      cooldownRemainingMs: 0
    };
  }

  if (state.impressions >= STAR_MAX_IMPRESSIONS) {
    return {
      eligible: false,
      reason: "max_impressions",
      remainingImpressions: 0,
      cooldownRemainingMs
    };
  }

  if (cooldownRemainingMs > 0) {
    return {
      eligible: false,
      reason: "cooldown",
      remainingImpressions,
      cooldownRemainingMs
    };
  }

  if (state.activeDays.length >= STAR_MIN_ACTIVE_DAYS && state.activeMinutes >= STAR_MIN_MINUTES_WITH_DAYS) {
    return {
      eligible: true,
      reason: "days_and_minutes",
      remainingImpressions,
      cooldownRemainingMs: 0
    };
  }

  if (state.activeMinutes >= STAR_MIN_MINUTES_ALONE) {
    return {
      eligible: true,
      reason: "active_minutes",
      remainingImpressions,
      cooldownRemainingMs: 0
    };
  }

  if (state.completedSessions >= STAR_MIN_COMPLETED_SESSIONS) {
    return {
      eligible: true,
      reason: "completed_sessions",
      remainingImpressions,
      cooldownRemainingMs: 0
    };
  }

  return {
    eligible: false,
    reason: "insufficient_usage",
    remainingImpressions,
    cooldownRemainingMs: 0
  };
}

// ------------------------------------------------------------ 状态迁移函数

function appendToday(activeDays: string[], now: number): string[] {
  const today = formatLocalDateKey(now);
  if (activeDays.includes(today)) return activeDays.slice(-STAR_MAX_ACTIVE_DAYS_RETAINED);
  return [...activeDays, today].sort().slice(-STAR_MAX_ACTIVE_DAYS_RETAINED);
}

/** 累加一次前台活跃心跳（deltaMinutes > 0）并记录当天本地日期 */
export function recordActiveHeartbeat(
  scopeKey: string | null | undefined,
  deltaMinutes = 1,
  options: { now?: number; storage?: Storage | null } = {}
): GitHubStarState {
  const now = options.now ?? Date.now();
  const state = loadStarState(scopeKey, options.storage, now);
  const safeDelta = Number.isFinite(deltaMinutes) && deltaMinutes > 0 ? Math.min(deltaMinutes, 30) : 0;
  const next: GitHubStarState = {
    ...state,
    activeDays: appendToday(state.activeDays, now),
    activeMinutes: Math.round((state.activeMinutes + safeDelta) * 100) / 100,
    updatedAt: now
  };
  saveStarState(scopeKey, next, options.storage);
  return next;
}

/** 记录一次有效学习动作完成（提交练题 / 写作 / 口语 / 词汇复习轮次等） */
export function recordStudyMilestone(
  scopeKey: string | null | undefined,
  _kind: StudyMilestoneKind = "practice",
  options: { now?: number; storage?: Storage | null } = {}
): GitHubStarState {
  const now = options.now ?? Date.now();
  const state = loadStarState(scopeKey, options.storage, now);
  const next: GitHubStarState = {
    ...state,
    activeDays: appendToday(state.activeDays, now),
    completedSessions: state.completedSessions + 1,
    lastMilestoneAt: now,
    updatedAt: now
  };
  saveStarState(scopeKey, next, options.storage);
  return next;
}

/** 记录弹窗展示一次（累加全生命周期展示计数） */
export function markStarPromptShown(
  scopeKey: string | null | undefined,
  options: { now?: number; storage?: Storage | null } = {}
): GitHubStarState {
  const now = options.now ?? Date.now();
  const state = loadStarState(scopeKey, options.storage, now);
  const next: GitHubStarState = {
    ...state,
    impressions: state.impressions + 1,
    lastPromptedAt: now,
    updatedAt: now
  };
  saveStarState(scopeKey, next, options.storage);
  return next;
}

export interface MarkStarredOptions {
  now?: number;
  storage?: Storage | null;
  repoUrl?: string | null;
  openUrl?: boolean;
  openExternal?: (url: string) => void;
}

/** 打开外部 GitHub 链接（兼容桌面自定义桥接与浏览器安全新窗口） */
export function openGitHubRepoExternal(url: string, openExternal?: (url: string) => void): void {
  const safeUrl = getGitHubRepoUrl(url);
  if (typeof openExternal === "function") {
    openExternal(safeUrl);
    return;
  }
  try {
    if (typeof window !== "undefined" && typeof window.open === "function") {
      window.open(safeUrl, "_blank", "noopener,noreferrer");
    }
  } catch {
    /* ignore */
  }
}

/** 用户点击「去 GitHub 点颗 Star」：永久静默并可选打开 GitHub 仓库 */
export function markStarred(
  scopeKey: string | null | undefined,
  options: MarkStarredOptions = {}
): { state: GitHubStarState; url: string } {
  const now = options.now ?? Date.now();
  const url = getGitHubRepoUrl(options.repoUrl);
  const state = loadStarState(scopeKey, options.storage, now);
  const next: GitHubStarState = {
    ...state,
    starredAt: now,
    snoozedUntil: null,
    updatedAt: now
  };
  saveStarState(scopeKey, next, options.storage);
  if (options.openUrl !== false) {
    openGitHubRepoExternal(url, options.openExternal);
  }
  return { state: next, url };
}

/** 用户点击「稍后再说」：冷却 14 天（支持自定义天数） */
export function snoozeStarPrompt(
  scopeKey: string | null | undefined,
  options: { days?: number; now?: number; storage?: Storage | null } = {}
): GitHubStarState {
  const now = options.now ?? Date.now();
  const days = typeof options.days === "number" && Number.isFinite(options.days) && options.days > 0 ? options.days : STAR_SNOOZE_DAYS;
  const state = loadStarState(scopeKey, options.storage, now);
  const next: GitHubStarState = {
    ...state,
    snoozedUntil: now + Math.round(days * DAY_MS),
    updatedAt: now
  };
  saveStarState(scopeKey, next, options.storage);
  return next;
}

/** 用户按 Esc / 点遮罩 / 点关闭按钮：温和延后 7 天，绝不强锁屏幕 */
export function softDismissStarPrompt(
  scopeKey: string | null | undefined,
  options: { now?: number; storage?: Storage | null } = {}
): GitHubStarState {
  return snoozeStarPrompt(scopeKey, {
    days: STAR_SOFT_DISMISS_DAYS,
    now: options.now,
    storage: options.storage
  });
}

/** 用户点击「不再提示」：永久不再弹出 */
export function dismissStarPromptForever(
  scopeKey: string | null | undefined,
  options: { now?: number; storage?: Storage | null } = {}
): GitHubStarState {
  const now = options.now ?? Date.now();
  const state = loadStarState(scopeKey, options.storage, now);
  const next: GitHubStarState = {
    ...state,
    dismissedForeverAt: now,
    snoozedUntil: null,
    updatedAt: now
  };
  saveStarState(scopeKey, next, options.storage);
  return next;
}

// ------------------------------------------------------------ 真实成就回显文案

export function extractStarUsageStats(state: Pick<GitHubStarState, "activeDays" | "activeMinutes" | "completedSessions">): StarUsageStats {
  return {
    activeDays: Array.isArray(state.activeDays) ? state.activeDays.length : 0,
    activeMinutes: Math.max(0, Math.floor(Number(state.activeMinutes) || 0)),
    completedSessions: Math.max(0, Math.floor(Number(state.completedSessions) || 0))
  };
}

/** 仅依据真实统计生成克制回显文案；无真实记录时返回空字符串，严禁虚构数字 */
export function formatStarUsageStats(stats?: Partial<StarUsageStats> | null): string {
  if (!stats) return "";
  const days = Math.max(0, Math.floor(Number(stats.activeDays) || 0));
  const mins = Math.max(0, Math.floor(Number(stats.activeMinutes) || 0));
  const sessions = Math.max(0, Math.floor(Number(stats.completedSessions) || 0));

  const parts: string[] = [];
  if (days >= 1) parts.push(`已陪伴你学习 ${days} 天`);
  if (mins >= 1) parts.push(parts.length ? `累计 ${mins} 分钟` : `已累计学习 ${mins} 分钟`);
  if (sessions >= 1 && parts.length < 2) {
    parts.push(parts.length ? `完成 ${sessions} 轮训练` : `已完成 ${sessions} 轮训练`);
  }
  return parts.join(" · ");
}

// ------------------------------------------------------------ 宿主挂载 Helper

function defaultIsForeground(): boolean {
  if (typeof document === "undefined") return false;
  if (document.hidden) return false;
  if (typeof document.hasFocus === "function") {
    try {
      return document.hasFocus();
    } catch {
      return true;
    }
  }
  return true;
}

/** 宿主（App.vue）零侵入挂载控制器：自动心跳、前景校验、安全路由判定与一次性唤醒回调 */
export function createStarUsageTracker(options: StarUsageTrackerOptions): StarUsageTracker {
  const intervalMs =
    typeof options.intervalMs === "number" && Number.isFinite(options.intervalMs) && options.intervalMs >= 1000
      ? options.intervalMs
      : 60_000;
  const getNow = options.now ?? (() => Date.now());
  const checkForeground = options.isForeground ?? defaultIsForeground;

  let timerId: ReturnType<typeof setInterval> | null = null;
  let promptedInCycle = false;
  let lastScopeKey = "";

  const currentScope = () => normalizeStarScopeKey(options.getScopeKey());

  const getState = (): GitHubStarState => loadStarState(currentScope(), options.storage, getNow());

  const evaluateNow = (): StarPromptDecision => {
    const scopeKey = currentScope();
    if (scopeKey !== lastScopeKey) {
      lastScopeKey = scopeKey;
      promptedInCycle = false;
    }
    const now = getNow();
    const state = loadStarState(scopeKey, options.storage, now);
    const search = typeof options.getSearch === "function" ? options.getSearch() : undefined;
    const preview = isStarPreviewRequested(search, {
      isDev: options.isDev,
      allowInProd: options.allowPreviewInProd
    });
    const decision = shouldShowStarPrompt(state, {
      tier: options.getTier(),
      routePath: options.getRoutePath(),
      now,
      preview
    });

    if (decision.eligible && !promptedInCycle) {
      promptedInCycle = true;
      const stats = extractStarUsageStats(state);
      options.onPromptReady({
        scopeKey,
        repoUrl: getGitHubRepoUrl(options.repoUrl),
        state,
        decision,
        stats,
        statsText: formatStarUsageStats(stats)
      });
    }
    return decision;
  };

  const onTick = () => {
    if (!checkForeground()) return;
    const scopeKey = currentScope();
    const deltaMinutes = intervalMs / 60_000;
    recordActiveHeartbeat(scopeKey, deltaMinutes, {
      now: getNow(),
      storage: options.storage
    });
    evaluateNow();
  };

  const start = () => {
    if (timerId != null) return;
    timerId = setInterval(onTick, intervalMs);
    evaluateNow();
  };

  const stop = () => {
    if (timerId != null) {
      clearInterval(timerId);
      timerId = null;
    }
  };

  const recordMilestone = (kind: StudyMilestoneKind = "practice"): GitHubStarState => {
    const next = recordStudyMilestone(currentScope(), kind, {
      now: getNow(),
      storage: options.storage
    });
    evaluateNow();
    return next;
  };

  const resetSessionGate = () => {
    promptedInCycle = false;
  };

  return {
    start,
    stop,
    recordMilestone,
    evaluateNow,
    getState,
    resetSessionGate
  };
}
