import { randomUUID } from "node:crypto";
import { SKILLS, LABELS, addDays, between, dates, daysBetween, weekday } from "./strategy.js";

const durations = { reading: 20, listening: 12, speaking: 12, vocab: 10 };
const mockParts = { reading: 3, listening: 4 };

function resourceKeys(task) {
  const { unitId, unitIds, writingUnitId, speakingTopicId } = task.target;
  return unitIds || [unitId ?? writingUnitId ?? speakingTopicId].filter(Boolean);
}

export function expandSchedule({ profile, strategy, from, to, catalog, records, previous = [], adjustment, priorities = [] }) {
  const assigned = new Map();
  const parts = new Map();
  const plannedWords = new Map();
  const items = new Map(SKILLS.flatMap((skill) => catalog[skill].map((item) => [item.id, item])));
  const mocks = { reading: 0, listening: 0 };
  const assignedBySkill = new Map();
  let focusDebt = Object.fromEntries(SKILLS.map((skill) => [skill, 0]));
  let phaseId = "";
  let lastMock = addDays(from, -7);

  function reserve(task) {
    for (const key of resourceKeys(task)) {
      assigned.set(key, (assigned.get(key) || 0) + 1);
      const item = items.get(key);
      const skill = task.target.channel ?? task.target.compose?.channel ?? task.kind;
      const part = `${skill}:${item?.part || 0}`;
      parts.set(part, (parts.get(part) || 0) + 1);
    }
    if (task.kind === "vocab") {
      const { vocabBook, newWords } = task.target;
      plannedWords.set(vocabBook, (plannedWords.get(vocabBook) || 0) + newWords);
    }
  }
  const keep = new Map();
  // 临时调整（“这周/下周/某几天”）只重排范围内的日子；范围外的日子原样保留，连同未完成任务
  const temporary = !!adjustment && (!!adjustment.end || adjustment.start > from);
  const outside = (date) => temporary && (date < adjustment.start || (!!adjustment.end && date > adjustment.end));
  const untouched = new Map();
  for (const day of previous) {
    if (day.date >= from && outside(day.date)) untouched.set(day.date, day);
    const tasks = day.date < from || untouched.has(day.date) ? day.tasks : day.tasks.filter((task) => task.status === "done");
    if (day.date >= from) keep.set(day.date, tasks);
    for (const task of tasks) {
      if (task.kind !== "vocab" || day.date >= from) reserve(task);
    }
  }

  function choose(pool, skill, used) {
    const score = (item) => {
      const history = skill === "speaking" ? records.spoken(item) : records.units.get(item.id);
      return [
        Number(!!history || assigned.has(item.id)), assigned.get(item.id) || 0, parts.get(`${skill}:${item.part}`) || 0,
        history?.accuracy ?? 100, -(item.high || 0)
      ];
    };
    const ranked = pool.filter((item) => !used.has(item.id)).map((item) => ({ item, score: score(item) }));
    ranked.sort((a, b) => {
      for (let i = 0; i < a.score.length; i++) if (a.score[i] !== b.score[i]) return a.score[i] - b.score[i];
      return a.item.id.localeCompare(b.item.id);
    });
    return ranked[0]?.item;
  }

  function makeTask(kind, titleZh, minutes, target) {
    return { id: randomUUID(), kind, titleZh, minutes, target, status: "todo" };
  }

  function pickMock(used, available, allowed) {
    for (const skill of ["reading", "listening"].sort((a, b) => mocks[a] - mocks[b])) {
      const minutes = skill === "reading" ? 60 : 40;
      if (!allowed.has(skill) || available < minutes) continue;
      const parts = Array.from({ length: mockParts[skill] }, (_, i) =>
        choose(catalog[skill].filter((item) => item.mix && item.part === i + 1 && item.partId), skill, used));
      if (parts.some((part) => !part)) continue;
      mocks[skill]++;
      return makeTask("mock", `整套${LABELS[skill]}模考`, minutes, {
        unitIds: parts.map((part) => part.id),
        compose: { channel: skill, parts: parts.map((part) => String(part.partId)), selections: parts.map((part) => ({
          unitId: part.id, albumId: part.albumId, partId: String(part.partId), slot: `P${part.part}`
        })) }
      });
    }
    return null;
  }

  function pickVocab(day, available, usedBooks) {
    for (const book of catalog.vocab) {
      if (usedBooks.has(book.id)) continue;
      const known = records.vocabKnown.get(book.id) || 0;
      const planned = plannedWords.get(book.id) || 0;
      const remaining = Math.max(0, book.count - known - planned);
      const due = (records.vocabDue.get(book.id) || []).filter((d) => d <= day).length;
      const reviewable = Math.min(known + planned, due + planned);
      const reviewWords = Math.min(reviewable, Math.floor(available * (remaining ? 1 : 2)));
      const newWords = Math.min(remaining, Math.max(0, (available - Math.ceil(reviewWords / 2)) * 2));
      if (!newWords && !reviewWords) continue;
      const suffix = [newWords ? `新学 ${newWords} 词` : "", reviewWords ? `复习 ${reviewWords} 词` : ""].filter(Boolean).join("，");
      return makeTask("vocab", `${book.title} · ${suffix}`, available, { vocabBook: book.id, newWords, reviewWords });
    }
    return null;
  }

  const days = [];
  for (const date of dates(from, to)) {
    const same = untouched.get(date);
    if (same) {
      days.push({ ...same, tasks: [...same.tasks] });
      if (same.tasks.some((task) => task.kind === "mock")) lastMock = date;
      continue;
    }
    const phase = strategy.phases.find((p) => between(date, p.from, p.to));
    if (phase.id !== phaseId) {
      phaseId = phase.id;
      focusDebt = Object.fromEntries(SKILLS.map((skill) => [skill, 0]));
    }
    const day = { date, used: new Set(), tasks: [...(keep.get(date) || [])] };
    const usedBooks = new Set(day.tasks.filter((t) => t.kind === "vocab").map((t) => t.target.vocabBook));
    for (const task of day.tasks) for (const id of resourceKeys(task)) day.used.add(id);
    const changed = adjustment && date >= adjustment.start && (!adjustment.end || date <= adjustment.end);
    day.budget = profile.studyDays.includes(weekday(date)) ? (changed ? adjustment.minutes ?? profile.dailyMinutes : profile.dailyMinutes) : 0;
    const doneMinutes = day.tasks.reduce((total, task) => total + task.minutes, 0);
    let remaining = Math.max(0, day.budget - doneMinutes);
    // 已完成的任务保留，可能已超过调整后的时长：标出来，预览里解释“为什么没减到”
    const overBudgetZh = changed && doneMinutes > day.budget
      ? `已完成 ${doneMinutes} 分钟，超过调整后的 ${day.budget} 分钟；已完成的任务保留，当天不再加新任务` : null;
    const paused = changed ? adjustment.pausedSkills ?? [] : [];
    const allowed = new Set(SKILLS.filter((skill) => catalog[skill].length && !paused.includes(skill)));
    const weights = SKILLS.map((skill) => {
      if (!allowed.has(skill)) return 0;
      return phase.focus[skill] + (changed && adjustment.boost.includes(skill) ? .35 : 0)
        + (priorities.some((item) => item.skill === skill) ? .12 : 0);
    });
    const weightTotal = weights.reduce((sum, n) => sum + n, 0);
    if (weightTotal) for (const [i, skill] of SKILLS.entries()) focusDebt[skill] += remaining * weights[i] / weightTotal;

    const add = (task, skill) => {
      day.tasks.push(task);
      reserve(task);
      remaining -= task.minutes;
      focusDebt[skill] -= task.minutes;
      for (const key of resourceKeys(task)) day.used.add(key);
      if (task.kind === "vocab") usedBooks.add(task.target.vocabBook);
    };
    if (remaining && daysBetween(lastMock, date) >= 7 &&
      (/模考|冲刺/.test(phase.name) || daysBetween(date, to) <= 7)) {
      const mock = pickMock(day.used, remaining, allowed);
      if (mock) { add(mock, mock.target.compose.channel); lastMock = date; }
    }

    while (remaining > 0 && allowed.size) {
      const skill = [...allowed].sort((a, b) => Number(phase.focus[b] > 0) - Number(phase.focus[a] > 0) ||
        focusDebt[b] - focusDebt[a])[0];
      if (skill === "vocab") {
        const task = pickVocab(date, Math.min(durations.vocab, remaining), usedBooks);
        if (task) add(task, skill);
        else allowed.delete(skill);
        continue;
      }
      const sequence = assignedBySkill.get(skill) ?? 0;
      const weak = priorities.filter((item) => item.skill === skill);
      const focus = weak.length && sequence % 3 < 2 ? weak[Math.floor(sequence / 3) % weak.length] : null;
      const focusedItem = focus && choose(catalog[skill].filter((item) => focus.units.has(item.id)), skill, day.used);
      const item = focusedItem || choose(catalog[skill], skill, day.used);
      if (!item) { allowed.delete(skill); continue; }
      const minutes = Math.min(remaining, skill === "writing" ? (item.part === 1 ? 20 : 40)
        : skill === "speaking" && item.legacy ? 18 : durations[skill]);
      let kind = skill;
      let title = item.title;
      let target;
      if (skill === "speaking") {
        target = { speakingTopicId: item.id, speakingSetId: item.legacy ? item.id : undefined,
          speakingQuestions: item.questions };
      } else if (skill === "writing") {
        target = { writingUnitId: item.id, albumId: item.albumId };
      } else {
        const previousAttempt = records.units.get(item.id);
        target = { unitId: item.id, albumId: item.albumId, channel: skill };
        if (previousAttempt?.accuracy != null && previousAttempt.accuracy < 100) {
          kind = "review";
          target.reviewResultId = previousAttempt.id;
          title = `错题复盘并重做 · ${title}`;
        } else if (previousAttempt || assigned.has(item.id)) {
          title = `重做 · ${title}`;
        }
      }
      if (focusedItem) {
        target.questionType = focus.questionType;
        target.questionTypeZh = focus.labelZh;
        title = `专项 · ${focus.labelZh} · ${title}`;
      }
      assignedBySkill.set(skill, sequence + 1);
      add(makeTask(kind, title, minutes, target), skill);
    }
    days.push({ date, tasks: day.tasks, budgetMinutes: day.budget, unallocatedMinutes: remaining,
      ...(changed ? { adjusted: true } : {}), ...(overBudgetZh ? { overBudgetZh } : {}),
      ...(priorities.length ? { priorityTypes: priorities.map(({ questionType, labelZh }) => ({ questionType, labelZh })) } : {}),
      ...(day.budget > 0 && !day.tasks.length && paused.length === 0 ? { needsMaterials: true } : {}) });
  }
  return days;
}

export function weeklySummary(days, phases) {
  const weeks = new Map();
  for (const day of days) {
    const from = addDays(day.date, -((weekday(day.date) + 6) % 7));
    if (!weeks.has(from)) weeks.set(from, { from, to: addDays(from, 6), focusZh: [], priorityTypes: [], total: 0, done: 0, partial: 0, plannedMinutes: 0 });
    const week = weeks.get(from);
    for (const item of day.priorityTypes || []) {
      if (!week.priorityTypes.some((other) => other.questionType === item.questionType)) week.priorityTypes.push(item);
    }
    const phase = phases.find((p) => between(day.date, p.from, p.to));
    const goals = phase?.weeklyGoalsZh || [];
    if (goals.length) {
      const index = Math.max(0, Math.floor(daysBetween(phase.from, day.date) / 7));
      const focus = goals[Math.min(goals.length - 1, index)];
      if (!week.focusZh.includes(focus)) week.focusZh.push(focus);
    }
    for (const task of day.tasks) {
      week.total++;
      week.done += Number(task.status === "done");
      week.partial += Number(task.status === "partial");
      week.plannedMinutes += task.minutes;
    }
  }
  return [...weeks.values()];
}
