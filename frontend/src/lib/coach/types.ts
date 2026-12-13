// AI 学习计划与督学：接口类型（与 briefs/coach.md 约定一致；后端可补字段，不改名）
export type Skill = "listening" | "reading" | "writing" | "speaking";
export interface Bands { overall?: number | null; listening?: number | null; reading?: number | null; writing?: number | null; speaking?: number | null }
export interface Profile {
  targetBand: Bands & { overall: number };
  examDate: string | null;
  prepWeeks: number | null;
  currentBand: Bands | null;
  dailyMinutes: number;
  studyDays: number[];
  weakAreas: string[];
  reminderTime: string | null;
}
export type TaskKind = "reading" | "listening" | "writing" | "speaking" | "vocab" | "review" | "mock";
export interface TaskTarget {
  unitId?: string; unitIds?: string[]; albumId?: string; writingUnitId?: string; speakingTopicId?: string;
  vocabBook?: string; newWords?: number; reviewWords?: number; compose?: { channel: "reading" | "listening"; parts?: number | string[] };
  resultId?: string; mode?: string;
  /** 错题复盘任务：原交卷 ID，打开 /review/:id */
  reviewResultId?: string;
  /** 口语 / 写作复盘待办（主进程 review-main-followup）：要打开并标记的原记录（写作交卷 attemptId / 口语 history[].id） */
  reviewRecordId?: string;
  [k: string]: unknown;
}
/** 主进程记下的「计入这项任务的那次记录」（review-main-followup）。旧任务、手动打勾等为 null，旧后台没有这个字段 */
export type DoneRef =
  | { kind: "exam"; resultId: string }
  | { kind: "writing"; attemptId: string }
  | { kind: "speaking"; recordIds: string[] }
  | { kind: "mock"; compositionId: string; attemptId: string; resultIds?: string[] };
export interface Task {
  id: string; kind: TaskKind; titleZh: string; minutes: number; target: TaskTarget;
  status: "todo" | "done" | "partial"; doneAt?: string | null;
  detailZh?: string; progress?: { done: number; total: number } | null;
  doneRef?: DoneRef | null;
}
export interface Phase { id: string; name: string; from: string; to: string; goalZh: string; focus: { listening: number; reading: number; writing: number; speaking: number; vocab: number } }
export interface Plan {
  id: string; createdAt: string; startDate: string; endDate: string;
  strategy: { summaryZh: string; phases: Phase[]; milestones: { date: string; titleZh: string }[]; source?: "ai" | "rule" };
  days: { date: string; tasks: Task[]; budgetMinutes?: number; adjusted?: boolean; overBudgetZh?: string; pausedTransfer?: boolean }[];
  /** 最近一次调整的适用范围（end 为空 = 从 start 起一直生效）；minutes 为空表示没改每天时长 */
  adjustment?: { start: string; end: string | null; minutes: number | null; boost: string[]; pausedSkills?: string[] };
}
export interface Pace { expectedPct: number; actualPct: number; status: "ahead" | "on_track" | "behind"; deltaDays: number }
/** stale：生成过程中进度又变了，这段是按最新数据写的规则点评，下次调用可重新生成 AI 点评 */
export interface Message { text: string; generatedAt: string; source?: string; stale?: boolean }
/** 可选的教练日历元数据（由 webapi GET /v1/coach/today 向后兼容返回；桌面本地与旧服务端可省略） */
export interface TodayCalendar {
  date: string;
  now?: string;
  nextDayAt?: string;
  utcOffsetMinutes?: number;
  timeZone?: string;
}
/** stale：旧点评已因进度变化失效（此时 message 为 null），应重新调 dailyMessage() */
/** needsMaterials / materialNoticeZh / downloadableExamCount：主进程（redo-tasks）给的补题提示，文案已带「约」；旧主进程没有这些字段 */
export interface Today { date: string; tasks: Task[]; pace: Pace; streak: number; message: Message | null; stale?: boolean; needsMaterials?: boolean; materialNoticeZh?: string | null; downloadableExamCount?: number | null; calendar?: TodayCalendar | null }
export interface Proposal { reasonZh: string; summaryZh: string }
export interface ChatMsg { role: "user" | "assistant"; content: string; at?: string; proposal?: Proposal | null; applied?: boolean }
export interface ChatReply { text: string; proposal: Proposal | null }

export interface CoachApi {
  getProfile(): Promise<Profile | null>;
  saveProfile(p: Profile): Promise<Profile>;
  generatePlan(o: { useAi: boolean }): Promise<Plan>;
  onPlanProgress(cb: (stage: string) => void): () => void;
  getPlan(): Promise<Plan | null>;
  today(): Promise<Today>;
  dailyMessage(o: { force?: boolean }, onChunk?: (t: string) => void): Promise<Message>;
  adjustPlan(o: { reasonZh: string }): Promise<Plan>;
  /** 非约定：只算不存。后端没有时前端只显示建议文字 */
  previewAdjust?: (o: { reasonZh: string }) => Promise<Plan>;
  /** 非约定（PM-SPEC §6，后端待补）：题包装好后只给今天及以后缺内容的任务补题 */
  refillMaterials?: () => Promise<Plan>;
  /** 非约定（PM-SPEC §6，后端待补）：手动给任务打勾（口语在外部 App 练，应用拿不到记录） */
  setTaskStatus?: (o: { id: string; status: Task["status"] }) => Promise<unknown>;
  chat: {
    history(): Promise<ChatMsg[]>;
    send(text: string, onChunk?: (t: string) => void): Promise<ChatReply>;
    clear(): Promise<void>;
  };
}

export class CoachError extends Error { constructor(msg: string, public code: string) { super(msg); } }
