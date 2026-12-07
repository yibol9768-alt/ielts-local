// 背单词：词书、学习卡片、日志、设置与打卡（存本地后端 /local/vocab/*）
import { reactive } from "vue";
import { api } from "../api";
import { newCard, review, isMastered, type Card, type Rating } from "./fsrs";

export interface Sense { partOfSpeech: string; zh: string; ieltsCommon?: boolean }
export interface Example { id: string; en: string; zh: string; senseIndex?: number; matchedForm?: string; audio?: Record<string, { url: string }> }
export interface WordRef { word: string; zh?: string; partOfSpeech?: string; differenceZh?: string }
export interface Entry {
  id: string; headword: string; lemma?: string; phonetic?: string | null; partOfSpeech?: string[]; senses: Sense[]; examples?: Example[];
  audio?: Record<string, { url: string; durationMs?: number }>; forms?: Record<string, string>; topicIds?: string[]; collinsStars?: number | null; oxford3000?: boolean | null;
  ielts?: { rank: number; level: string }; lists?: Record<string, { rank: number }>;
  collocations?: { en: string; zh: string }[]; synonyms?: WordRef[]; near?: WordRef[]; antonyms?: WordRef[]; derivatives?: WordRef[];
  morphology?: { segment: string; zh: string }[]; mnemonic?: { text: string } | null; confusables?: WordRef[];
  distractors?: { senseIndex: number; meaningsZh: string[]; lookalikes: string[] }[]; imageRef?: { url: string; senseIndex?: number; sourceId?: string; assetId?: string } | null;
}
export interface Book { packId: string; version: string; enabled: boolean; vocabVersion: number; book: { id: string; title: string; description?: string; kind?: string; level?: string; entryCount: number; topics?: Record<string, string> } }
export interface Settings { book: string; newPerDay: number; reviewCap: number; accent: "en-GB" | "en-US"; autoPlay: boolean }
export interface LogEvent { id: string; book?: string | null; at: string; kind: "new" | "review" | "test" | "kill"; mode?: string; rating?: number | null; correct?: boolean | null; ms?: number | null }
export interface Star { at: string; word: string; source?: { title?: string; unitId?: string; text?: string } }

export const vs = reactive({
  loaded: false, loading: false, error: "",
  books: [] as Book[],
  entries: {} as Record<string, Entry[]>,
  byId: {} as Record<string, Entry>,
  cards: {} as Record<string, Card>,
  log: [] as LogEvent[],
  settings: { book: "", newPerDay: 20, reviewCap: 200, accent: "en-GB", autoPlay: true } as Settings,
  checkins: [] as string[],
  stars: {} as Record<string, Star>,
  stamp: 0
});
const lookupIx = new Map<string, string>(); // 词面/词元/屈折形 → entryId

export const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const activeBooks = () => vs.books.filter((b) => b.enabled);
export const currentBook = () => activeBooks().find((b) => b.packId === vs.settings.book) || activeBooks()[0];

async function kv<T>(key: string, d: T): Promise<T> { try { const r = await api.get<{ value: T | null }>(`/local/vocab/kv/${key}`); return (r.value ?? d) as T; } catch { return d; } }
function putKv(key: string, value: unknown) { return api.put(`/local/vocab/kv/${key}`, { value }).catch(() => null); }

let inflight: Promise<void> | null = null;
export function loadVocab(force = false) {
  if (inflight) return inflight;
  if (vs.loaded && !force) return Promise.resolve();
  inflight = (async () => {
    vs.loading = true; vs.error = "";
    try {
      const [b, c, l, st, ck, stars] = await Promise.all([
        api.get<{ books: Book[] }>("/local/vocab/books"), api.get<{ cards: Card[] }>("/local/vocab/cards"),
        api.get<{ events: LogEvent[] }>("/local/vocab/log", { since: "1970-01-01" }), kv<Partial<Settings>>("settings", {}), kv<string[]>("checkins", []), kv<Record<string, Star>>("stars", {})
      ]);
      vs.books = b.books || [];
      vs.cards = Object.fromEntries((c.cards || []).map((x) => [x.id, x]));
      vs.log = l.events || [];
      Object.assign(vs.settings, st);
      if (!activeBooks().some((x) => x.packId === vs.settings.book)) vs.settings.book = activeBooks()[0]?.packId || "";
      vs.checkins = ck; vs.stars = stars;
      await Promise.all(activeBooks().map((x) => loadBook(x.packId)));
      vs.loaded = true; vs.stamp++;
    } catch (e: any) { vs.error = e?.message || "词书加载失败"; }
    finally { vs.loading = false; inflight = null; }
  })();
  return inflight;
}
export async function loadBook(id: string) {
  if (vs.entries[id]) return vs.entries[id];
  const r = await api.get<{ entries: Entry[] }>(`/local/vocab/books/${encodeURIComponent(id)}/entries`);
  const list = r.entries || [];
  vs.entries[id] = list;
  for (const e of list) {
    const prev = vs.byId[e.id];
    if (!prev) vs.byId[e.id] = e;
    // 同一词条在多本词书里：配图可能只在其中一本（如只有核心册做了配图），合并到共用词条上
    else if (!prev.imageRef && e.imageRef) prev.imageRef = e.imageRef;
    if (!e.imageRef && vs.byId[e.id].imageRef) e.imageRef = vs.byId[e.id].imageRef;
    for (const k of [e.headword, e.lemma, ...Object.entries(e.forms || {}).filter(([f]) => !["0", "1"].includes(f)).map(([, v]) => v)]) {
      const key = String(k || "").toLowerCase().trim();
      if (key && !lookupIx.has(key)) lookupIx.set(key, e.id);
    }
  }
  return list;
}
export function lookupWord(word: string): Entry | null {
  const w = word.toLowerCase().replace(/[^a-z'-]/g, "");
  if (!w) return null;
  const id = lookupIx.get(w) || lookupIx.get(w.replace(/(ies)$/, "y")) || lookupIx.get(w.replace(/(es|s|ed|ing|ly)$/, ""));
  return id ? vs.byId[id] : null;
}
export function searchWords(q: string, limit = 60): Entry[] {
  const s = q.trim().toLowerCase(); if (!s) return [];
  const all = Object.values(vs.byId);
  const zh = /[一-龥]/.test(s);
  const hits = all.filter((e) => zh ? e.senses.some((x) => x.zh.includes(s)) : e.headword.toLowerCase().startsWith(s) || (lookupIx.get(s) === e.id));
  hits.sort((a, b) => (a.headword.toLowerCase() === s ? -1 : 0) - (b.headword.toLowerCase() === s ? -1 : 0) || a.headword.length - b.headword.length);
  if (!zh && hits.length < limit) for (const e of all) if (!hits.includes(e) && e.headword.toLowerCase().includes(s)) { hits.push(e); if (hits.length >= limit) break; }
  return hits.slice(0, limit);
}

// ---------------------------------------------------------------- 保存（合并写，避免频繁请求）
const dirty = new Map<string, Card>(); const pendingLog: LogEvent[] = []; let flushT = 0;
function schedule() { clearTimeout(flushT); flushT = window.setTimeout(flush, 600); }
export async function flush() {
  clearTimeout(flushT);
  const cards = [...dirty.values()]; dirty.clear();
  const events = pendingLog.splice(0);
  try {
    if (cards.length) await api.put("/local/vocab/cards", { cards });
    if (events.length) await api.post("/local/vocab/log", { events });
  } catch { for (const c of cards) dirty.set(c.id, c); pendingLog.unshift(...events); schedule(); }
}
window.addEventListener("beforeunload", () => { flush(); });
export function putCard(c: Card) { vs.cards[c.id] = c; dirty.set(c.id, c); schedule(); }
export function logEvent(e: Omit<LogEvent, "at">) { const ev = { ...e, at: new Date().toISOString() }; vs.log.push(ev); pendingLog.push(ev); schedule(); }
// wrong：本次客观答错次数（进错词本）；unsure：本次自评“不认识”（单独标注，不算答错）
export function rate(entryId: string, g: Rating, meta: { kind: LogEvent["kind"]; mode?: string; correct?: boolean | null; ms?: number; wrong?: number; unsure?: boolean }) {
  const book = vs.cards[entryId]?.book || currentBook()?.packId || "";
  const c = review(vs.cards[entryId] || newCard(entryId, book), g);
  if (meta.wrong) c.wrong = (c.wrong || 0) + meta.wrong;
  if (meta.unsure) c.unsure = (c.unsure || 0) + 1;
  putCard(c);
  logEvent({ id: entryId, book, kind: meta.kind, mode: meta.mode, rating: g, correct: meta.correct ?? null, ms: meta.ms ?? null });
  return c;
}
export function kill(entryId: string) {
  const book = vs.cards[entryId]?.book || currentBook()?.packId || "";
  const c = { ...(vs.cards[entryId] || newCard(entryId, book)), mastered: true, state: 2 as const, s: Math.max(vs.cards[entryId]?.s || 0, 365), due: new Date(Date.now() + 365 * 86400000).toISOString(), last: new Date().toISOString(), learnedAt: vs.cards[entryId]?.learnedAt || new Date().toISOString() };
  putCard(c); logEvent({ id: entryId, book, kind: "kill" });
}
export function unkill(entryId: string) { const c = vs.cards[entryId]; if (c) putCard({ ...c, mastered: false, s: Math.min(c.s, 5), due: new Date().toISOString() }); }
export function saveSettings() { putKv("settings", { ...vs.settings }); }
export function toggleStar(word: string, entry?: Entry | null, source?: Star["source"]) {
  const key = entry?.id || `w:${word.toLowerCase()}`;
  if (vs.stars[key]) delete vs.stars[key]; else vs.stars[key] = { at: new Date().toISOString(), word: entry?.headword || word, source };
  putKv("stars", { ...vs.stars });
  // 生词进复习队列：没有卡片的建一张新卡（到期 = 现在）
  if (entry && vs.stars[key] && !vs.cards[entry.id]) putCard(newCard(entry.id, currentBook()?.packId || ""));
  return !!vs.stars[key];
}
export const isStarred = (entry?: Entry | null, word?: string) => !!vs.stars[entry?.id || `w:${String(word || "").toLowerCase()}`];

// ---------------------------------------------------------------- 今日计划
export function todayEvents() { const d = dayKey(); return vs.log.filter((e) => dayKey(new Date(e.at)) === d); }
export function newLearnedToday() { return new Set(todayEvents().filter((e) => e.kind === "new" || e.kind === "kill").map((e) => e.id)).size; }
export function reviewedToday() { return new Set(todayEvents().filter((e) => e.kind === "review").map((e) => e.id)).size; }
export function dueCards(now = Date.now()) {
  return Object.values(vs.cards).filter((c) => !c.mastered && c.state !== 0 && Date.parse(c.due) <= now && vs.byId[c.id]).sort((a, b) => a.due.localeCompare(b.due));
}
export function starredNew() { return Object.keys(vs.stars).filter((k) => vs.cards[k] && vs.cards[k].state === 0 && vs.byId[k]); }
export function newQueue(n: number, bookId = currentBook()?.packId) {
  const out: Entry[] = [];
  for (const id of starredNew()) { if (out.length >= n) break; out.push(vs.byId[id]); }
  for (const e of (bookId && vs.entries[bookId]) || []) {
    if (out.length >= n) break;
    const c = vs.cards[e.id];
    if ((!c || c.state === 0) && !c?.mastered && !out.includes(e)) out.push(e);
  }
  return out;
}
export function bookProgress(bookId: string) {
  const list = vs.entries[bookId] || [];
  let learned = 0, mastered = 0;
  for (const e of list) { const c = vs.cards[e.id]; if (c && c.state !== 0) learned++; if (isMastered(c)) mastered++; }
  return { total: list.length, learned, mastered };
}
export function plan() {
  const learned = newLearnedToday();
  const remainingInBook = (() => { const b = currentBook(); if (!b) return 0; const p = bookProgress(b.packId); return p.total - p.learned; })();
  const newLeft = Math.max(0, Math.min(vs.settings.newPerDay - learned, remainingInBook + starredNew().length));
  const due = dueCards().length;
  const reviewLeft = Math.max(0, Math.min(due, vs.settings.reviewCap - reviewedToday()));
  const minutes = Math.ceil(newLeft * 0.9 + reviewLeft * 0.25);
  const done = newLeft === 0 && reviewLeft === 0 && learned + reviewedToday() > 0;
  return { learned, newLeft, due, reviewLeft, reviewed: reviewedToday(), minutes, done };
}
export function checkinIfDone() {
  const d = dayKey();
  if (plan().done && !vs.checkins.includes(d)) { vs.checkins = [...vs.checkins, d]; putKv("checkins", vs.checkins); return true; }
  return false;
}
export function streak() {
  const set = new Set(vs.checkins); let n = 0; const d = new Date();
  if (!set.has(dayKey(d))) d.setDate(d.getDate() - 1);
  while (set.has(dayKey(d))) { n++; d.setDate(d.getDate() - 1); }
  return n;
}
// 错词本：客观答错过的词在前（按错的次数），只是自评“不认识”的词排在后面
export function wrongIds() {
  return Object.values(vs.cards).filter((c) => ((c.wrong || 0) > 0 || (c.unsure || 0) > 0) && !c.mastered && vs.byId[c.id])
    .sort((a, b) => (b.wrong || 0) - (a.wrong || 0) || (b.unsure || 0) - (a.unsure || 0)).map((c) => c.id);
}
export function wrongLabel(id: string) {
  const c = vs.cards[id]; if (!c) return "";
  return [c.wrong ? `答错 ${c.wrong} 次` : "", c.unsure ? "自评不认识" : ""].filter(Boolean).join(" · ");
}
export function statusOf(id: string): { label: string; cls: string } {
  const c = vs.cards[id];
  if (!c || c.state === 0) return { label: "未学", cls: "" };
  if (c.mastered) return { label: "已斩", cls: "kill" };
  if (isMastered(c)) return { label: "掌握", cls: "ok" };
  return { label: c.state === 3 || c.state === 1 ? "重学中" : "学习中", cls: "learning" };
}
