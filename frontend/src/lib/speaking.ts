// 口语题库：话题（Part 1 / Part 2&3，COMMON.md 格式）+ 老的“入门模考”整套（SSet）。
// 数据来源优先 window.trainer.speaking.topics()（口语题库任务新增的预加载接口）；
// 接口还没有时退回本地后端 /local/speaking/sets（它原样返回各包 content/speaking/*.json，topics.json 也在里面）。
import { reactive } from "vue";
import { api, mediaUrl } from "./api";
import { cloudSync } from "./cloudSync";
import { kvGet, kvSet } from "./kv";
import { lib } from "./library";
import { invalidateSpeakingRecordsCache, loadSpeakingRecords } from "./speakingRecords";
import {
  assertSpeakingContext,
  buildSpeakingGuardBody,
  buildSpeakingGuardQuery,
  captureSpeakingContext,
  enqueueSpeakingKvWrite,
  isSpeakingContextCurrent,
  isSpeakingOwnershipError,
  isUnsupportedSpeakingEndpointError,
  onSpeakingSessionReset,
  speakingSession,
  type DesktopKvMeta
} from "./speakingSession";

export interface SpkVocab { en: string; zh: string; note?: string }
export interface Sample { band?: string; text: string; audio?: string | null; vocab?: SpkVocab[]; tipsZh?: string }
export interface SpkQ { id: string; text: string; textZh?: string; audio?: string | null; sample?: Sample | null }
export interface CueCard { prompt: string; promptZh?: string; bullets: string[]; bulletsZh?: string[]; followUp?: string; sample?: Sample | null; audio?: string | null }
export interface Topic { id: string; part: 1 | 2; title: string; titleZh?: string; tags?: string[]; questions?: SpkQ[]; cueCard?: CueCard; part3?: SpkQ[]; packId?: string }
/** 老格式：入门模考里的一整套口语 */
export interface SSet { setId: string; packName: string; part1: { topic: string; topicZh: string; questions: string[] }[]; part2: { topic: string; topicZh: string; bullets: string[]; followUp?: string }; part3: { theme: string; themeZh: string; questions: string[] }[] }
/** 练习队列里的一题（两种来源统一成这个） */
export interface RunQ { key: string; part: 1 | 2 | 3; text: string; textZh?: string; audio?: string | null; sample?: Sample | null; topic: string; cue?: CueCard | null; topicId?: string; setId?: string; /** 英文话题名（复制给 ChatGPT 的资料全英文，topic 可能是中文） */ topicEn?: string }
export interface Practice { at: string; band?: number | null }

export const spk = reactive({ loaded: false, loading: false, source: "" as "" | "bridge" | "sets" | "none", topics: [] as Topic[], sets: [] as SSet[], practiced: {} as Record<string, Practice>, practicedErr: "" });

const fixMedia = (u?: string | null) => (u ? mediaUrl(u) : null);
function normSample(s?: Sample | null): Sample | null { return s && s.text ? { ...s, audio: fixMedia(s.audio), vocab: s.vocab || [] } : null; }
function normQ(q: SpkQ): SpkQ { return { ...q, audio: fixMedia(q.audio), sample: normSample(q.sample) }; }
export function normTopic(t: Topic, packId?: string): Topic {
  return {
    ...t, packId: t.packId || packId, part: Number(t.part) === 2 ? 2 : 1, tags: t.tags || [],
    questions: (t.questions || []).map(normQ), part3: (t.part3 || []).map(normQ),
    cueCard: t.cueCard ? { ...t.cueCard, bullets: t.cueCard.bullets || [], audio: fixMedia(t.cueCard.audio), sample: normSample(t.cueCard.sample) } : undefined
  };
}

// 题包没变就不用重拉题库，但账号或云同步版本变化时必须重拉当前账号的练习标记。
let loadedSig = "";
let practicedLoadedEpoch = -1;
let practicedLoadedDataVersion = -1;
let practicedReqSeq = 0;
let loading: Promise<void> | undefined;
const packSig = () => lib.packs.map((p) => `${p.packId}@${p.version}${p.enabled ? "+" : "-"}`).sort().join("|");

onSpeakingSessionReset(() => {
  spk.practiced = {};
  spk.practicedErr = "";
  progCache.clear();
  practicedLoadedEpoch = -1;
  practicedLoadedDataVersion = -1;
  practicedReqSeq += 1;
});

async function readPracticedStrict(ctx: ReturnType<typeof captureSpeakingContext>): Promise<{ practiced: Record<string, Practice>; meta: DesktopKvMeta | null }> {
  const query = buildSpeakingGuardQuery(ctx);
  let meta: DesktopKvMeta | null = null;
  const value = await kvGet<Record<string, Practice>>("speaking-practiced", {}, {
    strict: true,
    query: Object.keys(query).length ? query : undefined,
    onMeta: (m) => { meta = m; }
  });
  const map = value && typeof value === "object" && !Array.isArray(value) ? { ...value } : {};
  return { practiced: map, meta };
}

export async function refreshSpeakingPracticed(): Promise<boolean> {
  let ctx: ReturnType<typeof captureSpeakingContext>;
  try {
    ctx = captureSpeakingContext();
  } catch {
    return false;
  }
  const myReq = ++practicedReqSeq;
  try {
    const { practiced } = await loadSpeakingRecords();
    if (myReq !== practicedReqSeq || !isSpeakingContextCurrent(ctx)) return false;
    spk.practiced = practiced;
    spk.practicedErr = "";
    progCache.clear();
    practicedLoadedEpoch = ctx.epoch;
    practicedLoadedDataVersion = cloudSync.dataVersion;
    return true;
  } catch (err) {
    if (myReq !== practicedReqSeq || !isSpeakingContextCurrent(ctx)) return false;
    if (isSpeakingOwnershipError(err)) {
      spk.practicedErr = "当前账号状态正在切换或已变更，暂未刷新口语练习标记。";
      return false;
    }
    if (isUnsupportedSpeakingEndpointError(err)) {
      try {
        const { practiced, meta } = await readPracticedStrict(ctx);
        assertSpeakingContext(ctx, meta);
        if (myReq !== practicedReqSeq) return false;
        spk.practiced = practiced;
        spk.practicedErr = "";
        progCache.clear();
        practicedLoadedEpoch = ctx.epoch;
        practicedLoadedDataVersion = cloudSync.dataVersion;
        return true;
      } catch {
        // 保留当前同号已有 practiced，不误清为空
      }
    }
    // 读取失败时保留同号已有 spk.practiced，避免把已练记录误清为空
    spk.practicedErr = (err as any)?.message || "暂时无法刷新口语练习标记";
    return false;
  }
}

export async function loadSpeaking(force = false) {
  if (loading) return loading;
  const sig = lib.packs.length ? packSig() : "?";
  const needPacks = !spk.loaded || sig !== loadedSig || (force && sig === "?");
  const needPracticed = force || practicedLoadedEpoch !== speakingSession.epoch || practicedLoadedDataVersion !== cloudSync.dataVersion || !!spk.practicedErr;
  if (!needPacks && !needPracticed) return;
  spk.loading = true;
  loading = (needPacks ? fetchSpeaking(sig) : refreshSpeakingPracticed().then(() => undefined))
    .finally(() => { spk.loading = false; loading = undefined; });
  return loading;
}

async function fetchSpeaking(sig: string) {
  const topics: Topic[] = []; const sets: SSet[] = [];
  let raw: any[] = [];
  try { raw = (await api.get<{ sets: any[] }>("/local/speaking/sets")).sets || []; } catch { /* 后端没有这个接口就当没有 */ }
  for (const r of raw) {
    if (Array.isArray(r.part1) && r.part2) sets.push(r as SSet);
  }
  const bridge = (window.trainer as any)?.speaking?.topics;
  if (typeof bridge === "function") {
    try {
      const r = await bridge();
      const list: Topic[] = Array.isArray(r) ? r : r?.topics || [];
      for (const t of list) topics.push(normTopic(t));
      spk.source = "bridge";
    } catch { spk.source = "none"; }
  }
  if (!topics.length) {
    for (const r of raw) if (Array.isArray(r.topics)) for (const t of r.topics) topics.push(normTopic(t, r.packId));
    spk.source = topics.length ? "sets" : spk.source || "none";
  }
  // 同一 id 只留第一个（多包重复时先装的优先，和题包规则一致）
  const seen = new Set<string>();
  spk.topics = topics.filter((t) => (seen.has(t.id) ? false : (seen.add(t.id), true)));
  spk.sets = sets;
  await refreshSpeakingPracticed();
  progCache.clear();
  spk.loaded = true;
  loadedSig = sig;
}

export function applySpeakingRecord(key: string, practice: Practice, expectedEpoch?: number) {
  if (expectedEpoch !== undefined && expectedEpoch !== speakingSession.epoch) return;
  invalidateSpeakingRecordsCache();
  if (!spk.practiced[key] || spk.practiced[key].at <= practice.at) {
    spk.practiced[key] = { at: practice.at, band: practice.band ?? spk.practiced[key]?.band ?? null };
    progCache.clear();
  }
}

/** 一次记多题练过（贴回 ChatGPT 反馈时）：不覆盖已有的单题分，等写入完成后再返回 */
export async function markPracticedMany(keys: string[], at = new Date()) {
  if (!keys.length) return;
  const ctx = captureSpeakingContext();
  const iso = at.toISOString();
  await enqueueSpeakingKvWrite(async () => {
    assertSpeakingContext(ctx);
    const { practiced: stored, meta } = await readPracticedStrict(ctx);
    assertSpeakingContext(ctx, meta);
    const next: Record<string, Practice> = { ...stored };
    for (const k of keys) {
      const prev = next[k] ?? spk.practiced[k];
      if (!prev || prev.at <= iso) {
        next[k] = { at: iso, band: prev?.band ?? null };
      }
    }
    assertSpeakingContext(ctx, meta);
    const guard = buildSpeakingGuardBody(ctx, meta);
    await (Object.keys(guard).length ? kvSet("speaking-practiced", next, guard) : kvSet("speaking-practiced", next));
    assertSpeakingContext(ctx, meta);
    for (const k of keys) {
      if (!spk.practiced[k] || spk.practiced[k].at <= iso) {
        spk.practiced[k] = { at: iso, band: next[k]?.band ?? spk.practiced[k]?.band ?? null };
      }
    }
    invalidateSpeakingRecordsCache();
    progCache.clear();
  });
}

/** 话题下所有可练的题（Part 2 题卡算一题） */
export function topicQs(t: Topic): RunQ[] {
  const out: RunQ[] = [];
  const name = t.titleZh || t.title;
  if (t.part === 1) for (const q of t.questions || []) out.push({ key: q.id, part: 1, text: q.text, textZh: q.textZh, audio: q.audio, sample: q.sample, topic: name, topicId: t.id, topicEn: t.title });
  else {
    if (t.cueCard) out.push({ key: `${t.id}:cue`, part: 2, text: t.cueCard.prompt, audio: t.cueCard.audio, sample: t.cueCard.sample, topic: name, cue: t.cueCard, topicId: t.id, topicEn: t.title });
    for (const q of t.part3 || []) out.push({ key: q.id, part: 3, text: q.text, textZh: q.textZh, audio: q.audio, sample: q.sample, topic: `${name} · Part 3`, topicId: t.id, topicEn: t.title });
  }
  return out;
}
// 列表每行会读两次进度：缓存一次，避免每行都重建 topicQs（60 行 × 5 题 × 2 次）
const progCache = new Map<string, { done: number; total: number }>();
export function topicProgress(t: Topic) {
  let v = progCache.get(t.id);
  if (!v) { const qs = topicQs(t); v = { done: qs.filter((q) => spk.practiced[q.key]).length, total: qs.length }; progCache.set(t.id, v); }
  return v;
}

/** 老套题 → 队列；part=0 为整套模考 */
export function setQueue(st: SSet, part: 0 | 1 | 2 | 3): RunQ[] {
  const qs: RunQ[] = []; const k = (s: string) => `${st.setId}:${s}`;
  if (part === 0 || part === 1) for (const t of st.part1.slice(0, part === 0 ? 2 : 3)) for (const x of t.questions.slice(0, part === 0 ? 2 : 4)) qs.push({ key: k(x), setId: st.setId, part: 1, text: x, topic: t.topicZh, topicEn: t.topic });
  if (part === 0 || part === 2) {
    const cue: CueCard = { prompt: st.part2.topic, bullets: st.part2.bullets };
    qs.push({ key: k(st.part2.topic), setId: st.setId, part: 2, text: st.part2.topic, topic: st.part2.topicZh, cue, topicEn: st.part2.topic });
    if (st.part2.followUp) qs.push({ key: k(st.part2.followUp), setId: st.setId, part: 2, text: st.part2.followUp, topic: "Part 2 追问", topicEn: st.part2.topic });
  }
  if (part === 0 || part === 3) for (const t of st.part3) for (const x of t.questions.slice(0, part === 0 ? 2 : 3)) qs.push({ key: k(x), setId: st.setId, part: 3, text: x, topic: t.themeZh, topicEn: t.theme });
  return qs;
}
/** 话题库里随机抽一套模考：Part 1 两个话题各 3 题 + 一张题卡 + 它的 Part 3 */
export function randomMock(): RunQ[] {
  const pick = <T>(a: T[], n: number) => [...a].sort(() => Math.random() - 0.5).slice(0, n);
  const p1 = pick(spk.topics.filter((t) => t.part === 1), 2).flatMap((t) => topicQs(t).slice(0, 3));
  const p2 = pick(spk.topics.filter((t) => t.part === 2), 1).flatMap((t) => topicQs(t).slice(0, 4));
  return [...p1, ...p2];
}

/** 题卡要点：bullets 第一项可能是 “You should say:” 引导语，也可能直接是要点（两种写法都兼容） */
export function cueLines(c: CueCard) {
  const lead = /^\s*you should say/i.test(c.bullets[0] || "");
  const items = lead ? c.bullets.slice(1) : c.bullets;
  const zh = c.bulletsZh ? (c.bulletsZh.length === c.bullets.length && lead ? c.bulletsZh.slice(1) : c.bulletsZh) : [];
  return { say: lead ? c.bullets[0] : "You should say:", items, zh };
}
export const TAGS_ZH: Record<string, string> = {
  objects: "物品", education: "教育", people: "人物", place: "地点", object: "物品", experience: "经历", event: "事件", media: "媒体", hobby: "爱好", daily: "日常", nature: "自然",
  study: "学习", work: "工作", technology: "科技", art: "艺术", travel: "旅行", food: "饮食", sport: "运动", society: "社会", health: "健康", culture: "文化", shopping: "购物", city: "城市", transport: "交通", family: "家庭", environment: "环境", music: "音乐", future: "未来", childhood: "童年"
};
export const tagZh = (t: string) => TAGS_ZH[t] || t;
