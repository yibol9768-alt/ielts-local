/// <reference types="vite/client" />
declare module "*.vue" {
  import type { DefineComponent } from "vue";
  const c: DefineComponent<object, object, any>;
  export default c;
}
interface BankJob { id: string; version: string; state: "queued" | "downloading" | "paused" | "verifying" | "installing" | "done" | "error" | "cancelled"; received: number; total: number; speed: number; error: string | null; name?: string }
interface BankPack { id: string; name: string; description?: string; category?: string; version: string; sizeBytes: number; sha256: string | null; unitCount?: number | null; updatedAt?: string; access?: "public" | "code"; locked?: boolean; counts?: Record<string, number> }
/** 题库三档（docs/BUNDLES.md）：packIds 只列本档新增，includes 指向上一档 */
interface BankBundleStatus { id: string; state: "idle" | "queued" | "downloading" | "verifying" | "installing" | "paused" | "error" | "done"; installedPacks: number; totalPacks: number; received: number; total: number; speed: number; error: string | null }
interface BankBundleInfo { id: string; name: string; summary?: string; includes: string | null; packIds: string[]; totalPacks?: number; totalBytes?: number }
/** 账号桥（docs/LOGIN-UI-SPEC.md §8.2，主进程实现）。令牌只在主进程，渲染层只拿 signedIn / user / quota */
interface TrainerAccountUser { id?: number; phone: string; /** 服务端角色；旧服务可缺省（按普通用户） */ role?: "user" | "admin"; email?: string | null; emailVerified?: boolean; createdAt?: string; legacyCodeBound?: boolean; activeSessions?: number }
/** 不限额项：unlimited:true，limit / remaining 为 null，used 仍是实际用量（docs/LOGIN-BRIDGE-CHANGES.md） */
interface TrainerQuotaFeature { name?: string; limit: number | null; used: number; remaining: number | null; unlimited?: boolean; feedbackCredits?: number }
interface TrainerQuota { day?: string; timezone?: string; resetAt: string; resetInSeconds?: number; boost?: number; features: Partial<Record<"writing" | "chat" | "speaking" | "photo", TrainerQuotaFeature>> }
interface TrainerLegacyState { has: boolean; bound: boolean; retired: boolean; /** 服务端给的过渡期截止（ISO），null = 尚未确认 */ until?: string | null; /** 过渡期是否仍有效，null = 尚未确认 */ active?: boolean | null; /** 该题库源与账号首次登录且本机有未绑定旧码：界面提示一次绑定 */ prompt?: boolean }
interface TrainerAccountState { signedIn: boolean; user: TrainerAccountUser | null; quota: TrainerQuota | null; status: "guest" | "signedIn" | "expired" | "offline"; legacy: TrainerLegacyState;
  /** 系统钥匙串不可用（记住登录降级为 0600 文件）或本地登录信息读写失败时的中文提示 */ storageWarning?: string | null;
  /** 被动登出（status=expired）的原因：TOKEN_INVALID / ACCOUNT_DISABLED */ code?: string }
type TrainerResult<T> = ({ ok: true } & T) | { ok: false; code: string; error: string; retryAfterSeconds?: number };
interface TrainerAccountBridge {
  state(): Promise<TrainerAccountState>;
  register(input: { phone: string; password: string }): Promise<TrainerResult<{ user: TrainerAccountUser }>>;
  login(input: { phone: string; password: string; remember: boolean }): Promise<TrainerResult<{ user: TrainerAccountUser }>>;
  logout(): Promise<{ ok: true }>;
  logoutAll(): Promise<TrainerResult<{ revokedSessions: number }>>;
  changePassword(input: { currentPassword: string; newPassword: string }): Promise<TrainerResult<{ revokedSessions: number }>>;
  me(): Promise<TrainerResult<{ user: TrainerAccountUser; quota: TrainerQuota }>>;
  /** 不传 code：主进程用本机保存的旧码绑定；没保存时返回 BAD_ACCESS_CODE */
  bindLegacy(input: { code?: string }): Promise<TrainerResult<{ legacyCodeBound: true }>>;
  onChange(cb: (state: TrainerAccountState) => void): () => void;
  /** 规格 §8.2 没有的接口（注销账号）：主进程没实现时界面会说“还没上线” */
  deleteAccount?(input: { password: string }): Promise<TrainerResult<object>>;
}
interface TrainerBridge {
  apiBase: string;
  platform?: string;
  openExternal?(url: string): Promise<unknown> | void;
  info(): Promise<{ version: string; /** 新更新机制（UPDATE-BRIDGE.md）：三层版本；旧外壳没有 */ shellVersion?: string; backendVersion?: string; uiVersion?: string; platform: string; fakeMac: boolean; electron: string; userData: string; /** 新旧两个数据目录都有学习记录时的旧目录（dual-dir-fix）；旧外壳没有 */ legacyData?: { path: string; active: "current" | "legacy"; prompt: boolean } | null }>;
  /** 切换学习档案（成功后主进程重启应用）；旧外壳没有 */
  switchDataProfile?(active: "legacy" | "current"): Promise<{ ok: true } | { ok: false; code: string; error: string }>;
  /** 旧版本数据提示「知道了」；旧外壳没有 */
  dismissLegacyDataNotice?(): Promise<{ ok: true } | { ok: false; code: string; error: string }>;
  setTheme(source: "system" | "light" | "dark"): Promise<{ dark: boolean }>;
  setOverlayColor(color: string, symbolColor: string): Promise<unknown>;
  pickPackFile(): Promise<string | null>;
  /** 设置 → 导出学习档案（0.3.3 起的外壳才有） */
  exportLearning?(renderer: Record<string, string>): Promise<{ ok: boolean; code?: string; error?: string; file?: string; bytes?: number; counts?: Record<string, number> }>;
  showFile?(file: string): Promise<void>;
  /** 保存前用给定访问码试 AI，不写配置（main/ai/API.md）。旧版主进程没有这个接口 */
  ai?: { probe(accessCode: string): Promise<{ ok: true; status: "ready" | "unavailable"; capabilities: { chat: boolean; transcribe: boolean; vision: boolean } } | { ok: false; code: string; message: string; /** 同 message，兼容旧调用方 */ error: string }> };
  /** 题包页：题包目录所在磁盘的剩余空间、在文件管理器中显示题包文件夹（main/ai/API.md「题包目录」）。旧版主进程没有 */
  disk?: {
    free(): Promise<{ ok: true; path: string; freeBytes: number; totalBytes: number } | { ok: false; code: string; error: string }>;
    showPacksFolder(packId?: string): Promise<{ ok: true; path: string } | { ok: false; code: string; error: string }>;
  };
  bank: {
    getConfig(): Promise<{ sourceUrl: string; accessCode: string }>;
    setConfig(c: { sourceUrl?: string; accessCode?: string }): Promise<{ sourceUrl: string; accessCode: string }>;
    catalog(probe?: { sourceUrl?: string; accessCode?: string }): Promise<{ ok: boolean; packs?: BankPack[]; bundles?: BankBundleInfo[]; jobs?: BankJob[]; error?: string; code?: string | null; offline?: boolean; sourceUrl?: string | null }>;
    jobs(): Promise<BankJob[]>;
    download(p: BankPack): Promise<{ ok: boolean; job?: BankJob; error?: string }>;
    pause(id: string): Promise<boolean>;
    cancel(id: string): Promise<boolean>;
    onProgress(f: (j: BankJob) => void): () => void;
    /** 题库三档（docs/BUNDLES.md「桥接口」）；旧主进程没有，界面退回逐包下载 */
    installBundle?(id: string): Promise<{ ok: true; bundle?: BankBundleStatus } | { ok: false; code?: string; error: string }>;
    bundleStatus?(): Promise<{ ok: true; bundles: BankBundleStatus[] } | { ok: false; code?: string; error: string }>;
    onBundleProgress?(f: (b: BankBundleStatus) => void): () => void;
  };
  onMenu(f: (cmd: string) => void): () => void;
  /** 0.3.0 账号（旧外壳没有） */
  account?: TrainerAccountBridge;
}
interface Window { trainer?: TrainerBridge; AndroidShell?: { setSystemBars(color: string, dark: boolean): void } }
declare const __APP_VERSION__: string;
