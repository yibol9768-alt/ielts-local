import { IS_WEB } from "../web/session";
import { api, API_BASE } from "./api";
import { cloudSync } from "./cloudSync";
import type { Grade } from "./ai";
import type { RunQ, Practice } from "./speaking";
import type { SpkRec } from "./speakback";
import {
  assertSpeakingContext,
  buildSpeakingGuardBody,
  buildSpeakingGuardQuery,
  captureSpeakingContext,
  onSpeakingSessionReset,
  type DesktopKvMeta
} from "./speakingSession";

export interface SpeakingRecord extends SpkRec {
  id?: string;
  questionId?: string;
  topicId?: string;
  setId?: string;
  audioRef?: string;
  legacy?: boolean;
}

export interface SpeakingRecordsPayload {
  practiced: Record<string, Practice>;
  history: SpeakingRecord[];
}

export interface LoadSpeakingRecordsOpts {
  force?: boolean;
}

// 合并原 markersOnly=1 与全量 records 两次串行请求为单一请求，并按 (epoch, owner, dataVersion) + 短 TTL 去重缓存。
const RECORDS_TTL_MS = 10_000;
let recordsCache: { key: string; at: number; data: SpeakingRecordsPayload } | null = null;
let recordsInflight: { key: string; promise: Promise<SpeakingRecordsPayload> } | null = null;

function cacheKeyOf(ctx: ReturnType<typeof captureSpeakingContext>): string {
  return `${ctx.epoch}|${ctx.owner ?? ""}|${cloudSync.dataVersion}`;
}

export function invalidateSpeakingRecordsCache() {
  recordsCache = null;
  recordsInflight = null;
}

onSpeakingSessionReset(() => {
  invalidateSpeakingRecordsCache();
});

export async function loadSpeakingRecords(
  markersOnlyOrOpts?: boolean | LoadSpeakingRecordsOpts
): Promise<SpeakingRecordsPayload> {
  const ctx = captureSpeakingContext();
  const key = cacheKeyOf(ctx);
  const force = typeof markersOnlyOrOpts === "object" && markersOnlyOrOpts !== null && !!markersOnlyOrOpts.force;

  if (!force && recordsCache && recordsCache.key === key && Date.now() - recordsCache.at < RECORDS_TTL_MS) {
    assertSpeakingContext(ctx);
    return recordsCache.data;
  }
  if (!force && recordsInflight && recordsInflight.key === key) {
    const data = await recordsInflight.promise;
    assertSpeakingContext(ctx);
    return data;
  }

  const query = buildSpeakingGuardQuery(ctx);
  const hasQuery = Object.keys(query).length > 0;
  const req = (async (): Promise<SpeakingRecordsPayload> => {
    const res = await api.get<{ practiced?: Record<string, Practice>; history?: SpeakingRecord[]; _kvMeta?: DesktopKvMeta | null }>(
      "/local/speaking/records",
      hasQuery ? query : undefined
    );
    assertSpeakingContext(ctx, res?._kvMeta);
    const data: SpeakingRecordsPayload = {
      practiced: res?.practiced && typeof res.practiced === "object" ? res.practiced : {},
      history: Array.isArray(res?.history) ? res.history : []
    };
    if (cacheKeyOf(ctx) === key) {
      recordsCache = { key, at: Date.now(), data };
    }
    return data;
  })();

  const entry = { key, promise: req };
  recordsInflight = entry;
  try {
    return await req;
  } finally {
    if (recordsInflight === entry) recordsInflight = null;
  }
}

export function speakingAudioUrl(id: string) {
  return `${API_BASE}/local/speaking/audio/${encodeURIComponent(id)}`;
}

function encodeAudio(audio: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
    reader.readAsDataURL(audio);
  });
}

export async function saveSpeakingRecord(id: string, q: RunQ, transcript: string, audio?: Blob, grade?: Grade): Promise<SpeakingRecord | null> {
  const ctx = captureSpeakingContext();
  // 网页版：原始录音只在本机回放、转写时临时上传（服务端评完即清理），账号里只存文字和评分
  if (IS_WEB) { audio = undefined; if (!transcript.trim()) return null; }
  let encodedAudio: { mime: string; data: string } | undefined;
  if (audio) {
    const data = await encodeAudio(audio);
    assertSpeakingContext(ctx);
    encodedAudio = { mime: audio.type, data };
  }
  assertSpeakingContext(ctx);
  const saved = await api.put<SpeakingRecord>(`/local/speaking/answers/${id}`, {
    questionId: q.key, question: q.text, part: q.part, topicId: q.topicId, setId: q.setId, transcript, grade,
    audio: encodedAudio,
    ...buildSpeakingGuardBody(ctx)
  });
  assertSpeakingContext(ctx);
  invalidateSpeakingRecordsCache();
  return saved;
}
