// 学习计划与督学的本地模拟实现（主进程 window.trainer.coach 没好之前用；接口与真实实现相同）。
// 规则版策略 + 从已装题包挑真实内容 + 按真实练习记录自动打勾。数据存 localStorage，只用于开发和兜底。
// 调试钩子：window.__coachMock.seed() 生成一份“已经执行了 12 天”的演示计划；.reset() 清空。
import { toRaw } from "vue";
import { aiState, refreshAi, stream } from "../ai";
import { kvGet } from "../kv";
import { allUnits, loadLibrary } from "../library";
import { loadSpeaking, spk, topicQs } from "../speaking";
import { albums as wAlbums, albumUnits as wAlbumUnits, type WRecord, type WUnitRow } from "../writing";
import { currentBook, loadVocab, vs } from "../vocab/store";
import { addDays, dayKey, daysBetween, mdZh, parseDay } from "./dates";
import { CoachError, type ChatMsg, type CoachApi, type Message, type Pace, type Phase, type Plan, type Profile, type Task, type TaskKind, type Today } from "./types";

const KEY = "trainer.coachMock.v1";
interface Store { profile: Profile | null; plan: Plan | null; messages: Record<string, Message>; chat: ChatMsg[]; demo?: Record<string, "done" | "partial" | "todo"> }
function load(): Store { try { return { profile: null, plan: null, messages: {}, chat: [], ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch { return { profile: null, plan: null, messages: {}, chat: [] }; } }
function save(s: Store) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* 存不了 */ } }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

// ------------------------------------------------------------ 内容池
interface Pools { reading: Item[]; listening: Item[]; writing: Item[]; speaking: Item[]; hasVocab: boolean; book: string; newPerDay: number }
interface Item { id: string; title: string; sub?: string; albumId?: string; task?: "task1" | "task2"; part?: 1 | 2; done: boolean; minutes: number }
async function pools(): Promise<Pools> {
  await Promise.all([loadLibrary().catch(() => null), loadSpeaking().catch(() => null), loadVocab().catch(() => null)]);
  const units = allUnits();
  const byFreq = (a: Item, b: Item) => Number(a.done) - Number(b.done);
  const lr = (ch: string, minutes: number): Item[] => {
    const list = units.filter((u) => u.channel === ch).map((u) => ({ id: u.id, title: u.titleZh || u.title, sub: u.partNo ? `Part ${String(u.partNo).replace(/\D/g, "") || u.partNo}` : "", albumId: u.albumId, done: !!(u.resultId || u.lastAttemptAt), minutes, freq: u.sevenDayReportTotal || 0, pk: String(u.partNo || "") }));
    // 按 Part 轮流，避免连着做同一个 Part；没做过的、高频的优先
    const groups = new Map<string, typeof list>();
    for (const x of list.sort((a, b) => Number(a.done) - Number(b.done) || b.freq - a.freq)) { const g = groups.get(x.pk) || []; g.push(x); groups.set(x.pk, g); }
    const out: (typeof list[number])[] = []; const gs = [...groups.values()];
    for (let i = 0; out.length < list.length; i++) for (const g of gs) if (g[i]) out.push(g[i]);
    return out.sort(byFreq).map(({ pk: _pk, freq: _f, ...x }) => x);
  };
  let writing: Item[] = [];
  try {
    const hist = await kvGet<WRecord[]>("writing-history", []);
    const al = await wAlbums();
    const rows: WUnitRow[] = (await Promise.all(al.map((a) => wAlbumUnits(a.id).then((r) => r.list).catch(() => [])))).flat();
    writing = rows.map((r) => { const t1 = /task1/i.test(String(r.writingTaskType || "")); return { id: r.id, title: r.titleZh || r.title, task: t1 ? "task1" as const : "task2" as const, albumId: r.albumId, done: hist.some((h) => h.unitId === r.id), minutes: t1 ? 20 : 40 }; }).sort(byFreq);
  } catch { /* 没有写作包 */ }
  const speaking: Item[] = spk.topics.map((t) => { const qs = topicQs(t); return { id: t.id, title: t.titleZh || t.title, sub: t.part === 2 ? "Part 2 & 3" : "Part 1", part: t.part, done: qs.some((q) => spk.practiced[q.key]), minutes: t.part === 2 ? 20 : 15 }; }).sort(byFreq);
  const b = currentBook();
  return { reading: lr("reading", 20), listening: lr("listening", 10), writing, speaking, hasVocab: !!b, book: b?.packId || "", newPerDay: vs.settings.newPerDay || 20 };
}

// ------------------------------------------------------------ 策略（规则模板）
type Focus = Phase["focus"];
const BASE: Record<string, Focus> = {
  基础: { listening: 20, reading: 20, writing: 15, speaking: 15, vocab: 30 },
  强化: { listening: 22, reading: 22, writing: 22, speaking: 16, vocab: 18 },
  冲刺: { listening: 22, reading: 22, writing: 24, speaking: 20, vocab: 12 },
  模考: { listening: 25, reading: 25, writing: 25, speaking: 15, vocab: 10 }
};
const GOAL: Record<string, string> = {
  基础: "补词汇和句子理解，熟悉各题型做法，每天保证输入量。",
  强化: "按题型专项突破薄弱点，写作每周至少两篇，口语过完常考话题。",
  冲刺: "限时训练，提高速度和准确率；写作看范文、改错，口语练 Part 2 题卡。",
  模考: "按考试时长整套模考，复盘错题，调整作息和答题节奏。"
};
const SKILL_WORDS: [keyof Focus, RegExp][] = [["listening", /听力/], ["reading", /阅读/], ["writing", /写作|Task/], ["speaking", /口语/], ["vocab", /词汇|单词/]];
function focusFor(name: string, p: Profile): Focus {
  const f = { ...BASE[name] };
  for (const k of ["listening", "reading", "writing", "speaking"] as const) {
    const t = p.targetBand[k] ?? p.targetBand.overall, c = p.currentBand?.[k] ?? p.currentBand?.overall;
    if (t != null && c != null) f[k] += Math.max(0, Math.min(8, (t - c) * 6));
  }
  for (const w of p.weakAreas || []) for (const [k, re] of SKILL_WORDS) if (re.test(w)) f[k] += 3;
  const sum = Object.values(f).reduce((a, b) => a + b, 0);
  for (const k of Object.keys(f) as (keyof Focus)[]) f[k] = Math.round((f[k] / sum) * 100);
  return f;
}
function strategy(p: Profile, start: string, end: string): Plan["strategy"] {
  const total = daysBetween(start, end) + 1;
  const shape = total >= 42 ? [["基础", 0.25], ["强化", 0.35], ["冲刺", 0.25], ["模考", 0.15]] : total >= 21 ? [["强化", 0.45], ["冲刺", 0.35], ["模考", 0.2]] : [["冲刺", 0.6], ["模考", 0.4]];
  const phases: Phase[] = []; let cur = start;
  shape.forEach(([name, r], i) => {
    const len = i === shape.length - 1 ? daysBetween(cur, end) + 1 : Math.max(3, Math.round(total * Number(r)));
    const to = i === shape.length - 1 ? end : addDays(cur, len - 1);
    phases.push({ id: `ph${i + 1}`, name: `${name}阶段`, from: cur, to, goalZh: GOAL[String(name)], focus: focusFor(String(name), p) });
    cur = addDays(to, 1);
  });
  const milestones = phases.map((ph) => ({ date: ph.to, titleZh: `${ph.name}结束` }));
  const mockPh = phases.find((x) => x.name.startsWith("模考"));
  if (mockPh) milestones.splice(milestones.length - 1, 0, { date: mockPh.from, titleZh: "第一次整套模考" });
  if (p.examDate) milestones[milestones.length - 1] = { date: p.examDate, titleZh: "考试日" };
  const gaps = (["listening", "reading", "writing", "speaking"] as const).map((k) => ({ k, g: (p.targetBand[k] ?? p.targetBand.overall) - (p.currentBand?.[k] ?? p.currentBand?.overall ?? p.targetBand.overall - 1) })).sort((a, b) => b.g - a.g);
  const zh = { listening: "听力", reading: "阅读", writing: "写作", speaking: "口语" };
  return {
    source: "rule",
    summaryZh: `${p.examDate ? `距考试 ${daysBetween(dayKey(), p.examDate)} 天` : `按 ${Math.round(total / 7)} 周准备`}，分${phases.map((x) => x.name.replace("阶段", "")).join("→")} ${phases.length} 个阶段，每个学习日约 ${p.dailyMinutes} 分钟。目标总分 ${p.targetBand.overall}，${gaps[0].g > 0 ? `${zh[gaps[0].k]}和${zh[gaps[1].k]}离目标最远，时间向这两科倾斜` : "各科均衡推进"}；单词每天不断。`,
    phases, milestones
  };
}

// ------------------------------------------------------------ 展开到每天
let seq = 0;
const tid = (d: string, k: string) => `${d.replace(/-/g, "")}-${k}-${++seq}`;
function expand(p: Profile, strat: Plan["strategy"], from: string, to: string, pl: Pools, opts: { scale?: (d: string) => number; boost?: Partial<Focus>; skip?: Set<string> } = {}): Plan["days"] {
  const days: Plan["days"] = [];
  const cursor: Record<string, number> = { reading: 0, listening: 0, writing: 0, speaking: 0 };
  const used = opts.skip || new Set<string>();
  const take = (k: "reading" | "listening" | "writing" | "speaking", pred?: (x: Item) => boolean): Item | null => {
    const list = pl[k]; if (!list.length) return null;
    for (let n = 0; n < list.length; n++) {
      const x = list[(cursor[k] + n) % list.length];
      if ((pred && !pred(x)) || (used.has(x.id) && n < list.length - 1)) continue;
      cursor[k] = (cursor[k] + n + 1) % list.length; used.add(x.id); return x;
    }
    return null;
  };
  let wToggle = 0, sToggle = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const dow = parseDay(d).getDay();
    if (!p.studyDays.includes(dow)) { days.push({ date: d, tasks: [] }); continue; }
    const ph = strat.phases.find((x) => x.from <= d && d <= x.to) || strat.phases[strat.phases.length - 1];
    const f: Focus = { ...ph.focus }; for (const [k, v] of Object.entries(opts.boost || {})) f[k as keyof Focus] += v as number;
    const budget = Math.round(p.dailyMinutes * (opts.scale?.(d) ?? 1));
    const tasks: Task[] = [];
    const lastStudyDayOfWeek = !p.studyDays.some((x) => x > dow) || dow === 0;
    if (ph.name.startsWith("模考") && lastStudyDayOfWeek) {
      const ch = (daysBetween(from, d) / 7) % 2 < 1 ? "reading" : "listening";
      tasks.push({ id: tid(d, "mock"), kind: "mock", titleZh: ch === "reading" ? "阅读整套模考（P1–P3）" : "听力整套模考（P1–P4）", minutes: ch === "reading" ? 60 : 35, target: { compose: { channel: ch, parts: ch === "reading" ? 3 : 4 } }, status: "todo" });
    }
    let left = budget - tasks.reduce((a, t) => a + t.minutes, 0);
    if (pl.hasVocab && left > 10) {
      const vm = Math.max(10, Math.min(30, Math.round((budget * f.vocab) / 100)));
      const nw = Math.max(5, Math.min(pl.newPerDay, Math.round((vm - 4) / 0.9)));
      tasks.push({ id: tid(d, "vocab"), kind: "vocab", titleZh: `背单词 · 新学 ${nw} 个`, minutes: vm, target: { vocabBook: pl.book, newWords: nw, reviewWords: 60 }, status: "todo" });
      left -= vm;
    }
    const want: Record<string, number> = {}; const sk = ["listening", "reading", "writing", "speaking"] as const;
    const wsum = sk.reduce((a, k) => a + f[k], 0) || 1;
    for (const k of sk) want[k] = (left * f[k]) / wsum;
    const got: Record<string, number> = { listening: 0, reading: 0, writing: 0, speaking: 0 };
    for (let guard = 0; guard < 12 && left >= 10; guard++) {
      const order = [...sk].sort((a, b) => (want[b] - got[b]) - (want[a] - got[a]));
      let placed = false;
      for (const k of order) {
        let item: Item | null = null;
        if (k === "writing") { const t = wToggle++ % 3 === 2 ? "task1" : "task2"; item = take("writing", (x) => x.task === t && x.minutes <= left + 5) || take("writing", (x) => x.minutes <= left + 5); }
        else if (k === "speaking") { const pt = sToggle++ % 2 ? 2 : 1; item = take("speaking", (x) => x.part === pt && x.minutes <= left + 5) || take("speaking", (x) => x.minutes <= left + 5); }
        else item = pl[k].length && pl[k][0].minutes <= left + 5 ? take(k) : null;
        if (!item) {
          if (!pl[k].length && k !== "writing" && k !== "speaking" && left >= 20) { // 没装题包：占位任务
            tasks.push({ id: tid(d, k), kind: k, titleZh: k === "reading" ? "阅读 1 篇" : "听力 2 个 Part", minutes: 20, target: {}, status: "todo", detailZh: "还没有题包，装好后自动换成具体题目" }); left -= 20; got[k] += 20; placed = true; break;
          }
          continue;
        }
        const kind = k as TaskKind;
        const t: Task = { id: tid(d, k), kind, minutes: item.minutes, status: "todo", titleZh: "", target: {} };
        if (k === "reading") Object.assign(t, { titleZh: `阅读 · ${item.title}`, detailZh: item.sub, target: { unitId: item.id, albumId: item.albumId } });
        if (k === "listening") Object.assign(t, { titleZh: `听力 · ${item.title}`, detailZh: item.sub, target: { unitId: item.id, albumId: item.albumId } });
        if (k === "writing") Object.assign(t, { titleZh: `写作 ${item.task === "task1" ? "Task 1" : "Task 2"} · ${item.title}`, target: { writingUnitId: item.id } });
        if (k === "speaking") Object.assign(t, { titleZh: `口语 ${item.sub} · ${item.title}`, target: { speakingTopicId: item.id } });
        tasks.push(t); left -= item.minutes; got[k] += item.minutes; placed = true; break;
      }
      if (!placed) break;
    }
    days.push({ date: d, tasks });
  }
  return days;
}

// ------------------------------------------------------------ 打勾与进度
interface Evidence { units: Map<string, string[]>; writing: Map<string, string[]>; speaking: Map<string, string[]>; vocabNew: Map<string, number>; vocabRev: Map<string, number>; channelDays: Map<string, number> }
async function evidence(): Promise<Evidence> {
  await Promise.all([loadLibrary(true).catch(() => null), loadVocab(true).catch(() => null)]);
  spk.practiced = await kvGet("speaking-practiced", spk.practiced);
  if (!spk.loaded) await loadSpeaking().catch(() => null);
  const ev: Evidence = { units: new Map(), writing: new Map(), speaking: new Map(), vocabNew: new Map(), vocabRev: new Map(), channelDays: new Map() };
  const push = (m: Map<string, string[]>, k: string, d: string) => m.set(k, [...(m.get(k) || []), d]);
  for (const u of allUnits()) if (u.lastAttemptAt) { const d = dayKey(new Date(String(u.lastAttemptAt).replace(" ", "T"))); push(ev.units, u.id, d); ev.channelDays.set(`${u.channel}:${d}`, (ev.channelDays.get(`${u.channel}:${d}`) || 0) + 1); }
  for (const w of await kvGet<WRecord[]>("writing-history", [])) push(ev.writing, w.unitId, dayKey(new Date(w.at)));
  for (const t of spk.topics) for (const q of topicQs(t)) { const p = spk.practiced[q.key]; if (p?.at) push(ev.speaking, t.id, dayKey(new Date(p.at))); }
  for (const e of toRaw(vs.log)) { const d = dayKey(new Date(e.at)); if (e.kind === "new" || e.kind === "kill") ev.vocabNew.set(d, (ev.vocabNew.get(d) || 0) + 1); if (e.kind === "review") ev.vocabRev.set(d, (ev.vocabRev.get(d) || 0) + 1); }
  return ev;
}
function evaluate(plan: Plan, ev: Evidence, demo?: Store["demo"]) {
  const today = dayKey();
  for (const day of plan.days) for (const t of day.tasks) {
    if (demo?.[t.id] && day.date < today) { t.status = demo[t.id]; t.doneAt = t.status === "done" ? `${day.date}T20:00:00` : null; continue; }
    const on = (ds?: string[]) => (ds || []).filter((d) => d >= plan.startDate);
    let st: Task["status"] = "todo"; let at: string | undefined;
    if (t.target.unitId) { const ds = on(ev.units.get(t.target.unitId)); if (ds.length) { st = "done"; at = ds[0]; } }
    else if (t.target.writingUnitId) { const ds = on(ev.writing.get(t.target.writingUnitId)); if (ds.length) { st = "done"; at = ds[0]; } }
    else if (t.target.speakingTopicId) { const ds = on(ev.speaking.get(t.target.speakingTopicId)); if (ds.length >= 3) { st = "done"; at = ds[0]; } else if (ds.length) st = "partial"; t.progress = { done: Math.min(ds.length, 3), total: 3 }; }
    else if (t.kind === "vocab" && day.date <= today) {
      const n = ev.vocabNew.get(day.date) || 0, need = t.target.newWords || 0;
      t.progress = { done: Math.min(n, need), total: need };
      st = n >= need && need > 0 ? "done" : n > 0 || (ev.vocabRev.get(day.date) || 0) > 0 ? "partial" : "todo";
    } else if (t.kind === "mock" && t.target.compose && day.date <= today) {
      const n = ev.channelDays.get(`${t.target.compose.channel}:${day.date}`) || 0; const need = Number(t.target.compose.parts) || 3;
      st = n >= need ? "done" : n ? "partial" : "todo";
    }
    t.status = st; t.doneAt = st === "done" ? at || day.date : null;
  }
}
const W = (t: Task) => (t.status === "done" ? 1 : t.status === "partial" ? 0.5 : 0);
function pace(plan: Plan): Pace {
  const today = dayKey();
  const all = plan.days.flatMap((d) => d.tasks.map((t) => ({ d: d.date, t })));
  const total = all.reduce((a, x) => a + x.t.minutes, 0) || 1;
  const past = all.filter((x) => x.d < today).reduce((a, x) => a + x.t.minutes, 0);
  const todayDone = all.filter((x) => x.d === today).reduce((a, x) => a + x.t.minutes * W(x.t), 0);
  const expected = past + todayDone;
  const actual = all.reduce((a, x) => a + x.t.minutes * W(x.t), 0);
  const studyDays = plan.days.filter((d) => d.tasks.length);
  const perDay = total / Math.max(1, studyDays.length);
  const delta = (actual - expected) / perDay;
  const n = Math.floor(Math.abs(delta) + 0.15);
  return { expectedPct: Math.round((expected / total) * 1000) / 10, actualPct: Math.round((actual / total) * 1000) / 10, status: n >= 1 ? (delta > 0 ? "ahead" : "behind") : "on_track", deltaDays: n };
}
function streak(plan: Plan) {
  const today = dayKey(); let n = 0;
  const days = plan.days.filter((d) => d.date <= today && d.tasks.length).reverse();
  for (const d of days) {
    const tot = d.tasks.reduce((a, t) => a + t.minutes, 0) || 1, got = d.tasks.reduce((a, t) => a + t.minutes * W(t), 0);
    if (got / tot >= 0.5) n++; else if (d.date === today) continue; else break;
  }
  return n;
}

// ------------------------------------------------------------ 消息与聊天
function context(st: Store, plan: Plan, today: Today) {
  const p = st.profile!;
  const last7 = plan.days.filter((d) => d.date < today.date && d.date >= addDays(today.date, -7) && d.tasks.length);
  const rows = last7.map((d) => `${d.date}：${d.tasks.filter((t) => t.status === "done").length}/${d.tasks.length} 项完成`).join("；");
  return `学员目标总分 ${p.targetBand.overall}${p.examDate ? `，考试日 ${p.examDate}` : ""}，每天 ${p.dailyMinutes} 分钟。计划：${plan.strategy.summaryZh}\n近 7 天：${rows || "刚开始"}。\n进度：应完成 ${today.pace.expectedPct}%，实际 ${today.pace.actualPct}%（${today.pace.status === "behind" ? `落后 ${today.pace.deltaDays} 天` : today.pace.status === "ahead" ? `超前 ${today.pace.deltaDays} 天` : "正常"}），连续打卡 ${today.streak} 天。\n今天任务：${today.tasks.map((t) => t.titleZh).join("、") || "休息日"}。薄弱项：${(p.weakAreas || []).join("、") || "未填写"}。`;
}
function ruleMessage(plan: Plan, today: Today): string {
  const y = [...plan.days].reverse().find((d) => d.date < today.date && d.tasks.length);
  const yDone = y ? y.tasks.filter((t) => t.status === "done").length : 0;
  const head = !y ? "计划今天开始，先把第一天的任务做完，节奏比强度重要。" : yDone === y.tasks.length ? `上个学习日（${mdZh(y.date)}）${y.tasks.length} 项全部完成，状态不错。` : yDone ? `上个学习日完成了 ${yDone}/${y.tasks.length} 项，还有 ${y.tasks.length - yDone} 项没做。` : `上个学习日的任务还没动，没关系，从今天接上就好。`;
  const pc = today.pace.status === "behind" ? `现在比计划落后约 ${today.pace.deltaDays} 天，今天先把最重要的${today.tasks.find((t) => t.kind !== "vocab")?.titleZh.split(" · ")[0] || "任务"}做完，落后太多可以让我帮你调整计划。` : today.pace.status === "ahead" ? `比计划超前 ${today.pace.deltaDays} 天，可以把多出来的时间留给错题复盘。` : "进度和计划一致。";
  const td = today.tasks.length ? `今天 ${today.tasks.length} 项，约 ${today.tasks.reduce((a, t) => a + t.minutes, 0)} 分钟。` : "今天是休息日，可以只背单词。";
  return `${head}${pc}${td}登录后启用 AI 教练，这里会根据你的正确率写更具体的点评。`;
}
const SYS = "你是雅思备考教练，说话简洁、具体、温和但不纵容，用中文回答。基于学员数据给建议，不编造数据。如果建议调整学习计划（比如减量、加强某科、改每日时长），在回复最后单独一行写：【调整建议】摘要：<一句话说改什么>｜原因：<一句话>。不需要调整就不写这一行。";
const PROP = /【调整建议】\s*摘要[:：]\s*([^｜|\n]+)[｜|]\s*原因[:：]\s*([^\n]+)\s*$/;
function splitProposal(text: string) { const m = PROP.exec(text.trim()); return m ? { text: text.trim().replace(PROP, "").trim(), proposal: { summaryZh: m[1].trim(), reasonZh: m[2].trim() } } : { text, proposal: null }; }
async function needAi() {
  if (!aiState.checked) await refreshAi();
  if (!aiState.configured) {
    const st = aiState.status;
    // §6.2：需要登录 → AI_LOGIN_REQUIRED；旧码停用 → AI_LEGACY_RETIRED；离线 → NETWORK；旧外壳仍是访问码错误码
    const [msg, code] = st === "invalid_code" ? ["访问码无效", "ACCESS_CODE_INVALID"] : st === "needs_code" ? ["填访问码启用 AI 教练", "AI_NEEDS_ACCESS_CODE"]
      : st === "legacy_retired" ? ["访问码已停用，请登录账号使用 AI", "AI_LEGACY_RETIRED"] : st === "offline" ? ["离线了，AI 需要联网才能用", "NETWORK"]
      : st === "unavailable" ? ["AI 暂时不可用", "AI_UNAVAILABLE"] : st === "rate_limited" ? ["用的人有点多", "AI_RATE_LIMITED"] : ["登录后启用 AI 教练", "AI_LOGIN_REQUIRED"];
    throw new CoachError(msg, code);
  }
}

// ------------------------------------------------------------ 调整
function adjustOpts(reason: string, from: string) {
  const busy = /忙|没时间|减|少一点|轻一点|出差|生病|累/.test(reason), more = /加量|多一点|有空|时间多|加快|赶/.test(reason);
  const boost: Partial<Focus> = {};
  for (const [k, re] of SKILL_WORDS) if (re.test(reason) && /加强|多练|重点|补|弱/.test(reason)) boost[k] = 12;
  const scale = (d: string) => (busy && daysBetween(from, d) < 7 ? 0.6 : more ? 1.25 : /落后|补上|追/.test(reason) && daysBetween(from, d) < 14 ? 1.15 : 1);
  return { scale, boost };
}
async function rebuild(st: Store, reason: string): Promise<Plan> {
  const plan = clone(st.plan!); const today = dayKey();
  const pl = await pools();
  const keep = plan.days.filter((d) => d.date < today);
  const todayDay = plan.days.find((d) => d.date === today);
  const kept = todayDay ? todayDay.tasks.filter((t) => t.status !== "todo") : [];
  const skip = new Set(plan.days.flatMap((d) => d.tasks).filter((t) => t.status === "done").map((t) => String(t.target.unitId || t.target.writingUnitId || t.target.speakingTopicId || "")));
  const o = adjustOpts(reason, today);
  const fresh = expand(st.profile!, plan.strategy, today, plan.endDate, pl, { ...o, skip });
  if (fresh[0] && kept.length) { const keptMin = kept.reduce((a, t) => a + t.minutes, 0); fresh[0].tasks = [...kept, ...fresh[0].tasks.filter((t) => t.kind !== "vocab" || !kept.some((k) => k.kind === "vocab"))].filter((_, i, arr) => arr.slice(0, i).reduce((a, t) => a + t.minutes, 0) < Math.max(keptMin, st.profile!.dailyMinutes * o.scale(today))); }
  plan.days = [...keep, ...fresh];
  return plan;
}

// ------------------------------------------------------------ 接口
const progressCbs = new Set<(s: string) => void>();
const emit = (s: string) => progressCbs.forEach((f) => f(s));
async function todayOf(st: Store): Promise<Today> {
  const plan = st.plan!; evaluate(plan, await evidence(), st.demo);
  const date = dayKey();
  const tasks = plan.days.find((d) => d.date === date)?.tasks || [];
  const t: Today = { date, tasks, pace: pace(plan), streak: streak(plan), message: st.messages[date] || null };
  return t;
}

export const mockCoach: CoachApi = {
  async getProfile() { return load().profile; },
  async saveProfile(p) { const st = load(); st.profile = clone(p); save(st); return p; },
  onPlanProgress(cb) { progressCbs.add(cb); return () => progressCbs.delete(cb); },
  async generatePlan({ useAi }) {
    const st = load(); if (!st.profile) throw new CoachError("请先完成目标设定", "COACH_NO_PROFILE");
    const p = st.profile;
    emit("读取你的做题、背词和写作记录…"); await sleep(500);
    const pl = await pools();
    emit(`找到 ${pl.reading.length} 篇阅读、${pl.listening.length} 个听力 Part、${pl.writing.length} 道写作题、${pl.speaking.length} 个口语话题`); await sleep(700);
    emit(useAi && aiState.configured ? "AI 正在制定阶段策略…" : "按目标和时间制定阶段策略…"); await sleep(900);
    const start = dayKey();
    const end = p.examDate && p.examDate > start ? addDays(p.examDate, -1) : addDays(start, (p.prepWeeks || 8) * 7 - 1);
    const strat = strategy(p, start, end);
    emit("从题包里挑选题目，排进每一天…"); await sleep(700);
    const days = expand(p, strat, start, end, pl);
    emit("核对每天的时长…"); await sleep(400);
    const plan: Plan = { id: `plan-${Date.now()}`, createdAt: new Date().toISOString(), startDate: start, endDate: end, strategy: strat, days };
    st.plan = plan; st.messages = {}; delete st.demo; save(st);
    return clone(plan);
  },
  async getPlan() { const st = load(); if (!st.plan) return null; evaluate(st.plan, await evidence(), st.demo); return st.plan; },
  async today() { const st = load(); if (!st.plan) throw new CoachError("还没有学习计划", "COACH_NO_PLAN"); return todayOf(st); },
  async dailyMessage({ force } = {}, onChunk) {
    const st = load(); const date = dayKey();
    if (st.messages[date] && !force) return st.messages[date];
    const today = await todayOf(st);
    let text = "";
    if (!aiState.checked) await refreshAi();
    if (aiState.configured) {
      try {
        await stream("/chat", { scope: `coach-daily:${date}:${Date.now()}`, system: SYS, messages: [{ role: "user", content: `${context(st, st.plan!, today)}\n\n请写今天的督学点评：120–180 字，一段话，像教练写给学员的便条；先说上个学习日完成情况和快慢，再给今天最重要的一两件事。不要标题，不要列表，不要写调整建议行。` }] }, { onDelta: (t) => { text += t; onChunk?.(t); } });
      } catch { text = ""; }
    }
    if (!text.trim()) { text = ruleMessage(st.plan!, today); onChunk?.(text); }
    const m = { text: text.trim(), generatedAt: new Date().toISOString() };
    st.messages[date] = m; save(st); return m;
  },
  async previewAdjust({ reasonZh }) { const st = load(); if (!st.plan) throw new CoachError("还没有学习计划", "COACH_NO_PLAN"); evaluate(st.plan, await evidence(), st.demo); return rebuild(st, reasonZh); },
  async adjustPlan({ reasonZh }) {
    const st = load(); if (!st.plan) throw new CoachError("还没有学习计划", "COACH_NO_PLAN");
    evaluate(st.plan, await evidence(), st.demo);
    st.plan = await rebuild(st, reasonZh); delete st.messages[dayKey()]; save(st); return clone(st.plan);
  },
  chat: {
    async history() { return load().chat; },
    async clear() { const st = load(); st.chat = []; save(st); },
    async send(text, onChunk) {
      await needAi();
      const st = load(); if (!st.plan) throw new CoachError("还没有学习计划", "COACH_NO_PLAN");
      const today = await todayOf(st);
      const hist = st.chat.slice(-12).map((m) => ({ role: m.role, content: m.content + (m.proposal ? `\n【调整建议】摘要：${m.proposal.summaryZh}｜原因：${m.proposal.reasonZh}` : "") }));
      let out = "";
      await stream("/chat", { scope: `coach-chat:${Date.now()}`, system: `${SYS}\n\n学员数据：\n${context(st, st.plan, today)}`, messages: [...hist, { role: "user", content: text }] }, { onDelta: (t) => { out += t; onChunk?.(t); } });
      const r = splitProposal(out);
      st.chat.push({ role: "user", content: text, at: new Date().toISOString() }, { role: "assistant", content: r.text, at: new Date().toISOString(), proposal: r.proposal });
      save(st);
      return r;
    }
  }
};

// ------------------------------------------------------------ 演示数据（截图与开发用）
async function seed(opts: { daysAgo?: number; behind?: boolean } = {}) {
  const st = load(); const ago = opts.daysAgo ?? 12;
  const start = addDays(dayKey(), -ago);
  const exam = addDays(dayKey(), 46);
  st.profile = st.profile || { targetBand: { overall: 7, writing: 6.5 }, examDate: exam, prepWeeks: null, currentBand: { overall: 6, listening: 6.5, reading: 6.5, writing: 5.5, speaking: 5.5 }, dailyMinutes: 120, studyDays: [1, 2, 3, 4, 5, 6], weakAreas: ["写作 Task 2 议论文", "听力地图题", "口语流利度"], reminderTime: "20:30" };
  st.profile.examDate = exam;
  const pl = await pools();
  const strat = strategy(st.profile, start, addDays(exam, -1));
  const days = expand(st.profile, strat, start, addDays(exam, -1), pl);
  const demo: Store["demo"] = {};
  const pattern = opts.behind ? ["done", "done", "partial", "todo", "done", "todo", "partial", "done", "todo", "todo", "partial", "done"] : ["done", "done", "done", "partial", "done", "done", "done", "done", "partial", "done", "done", "done"];
  days.filter((d) => d.date < dayKey()).forEach((d, i) => d.tasks.forEach((t, j) => { const p = pattern[i % pattern.length]; demo[t.id] = (p === "partial" ? (j % 2 ? "todo" : j === 0 ? "partial" : "done") : p) as "done" | "partial" | "todo"; }));
  st.plan = { id: `plan-demo-${Date.now()}`, createdAt: new Date(Date.now() - ago * 86400000).toISOString(), startDate: start, endDate: addDays(exam, -1), strategy: strat, days };
  st.demo = demo; st.messages = {}; save(st);
  return true;
}
if (import.meta.env.DEV && typeof window !== "undefined") {
  (window as any).__coachMock = { seed, reset: () => { localStorage.removeItem(KEY); return true; }, dump: () => load() };
}
