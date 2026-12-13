// 错题集离线导出（Markdown / Anki TSV / 可打印 A4）与专项重刷队列/判分工具（C14）
// 全部基础练习与导出功能 100% 永久免费，纯前端离线生成，无服务端依赖。
import type { MistakeQ, MistakeSet } from "./mistakes";
import type { Option } from "./types";

export const DRILL_QUEUE_KEY = "trainer.mistakes.drillQueue.v1";

export type DrillChannelFilter = "all" | "reading" | "listening";
export type DrillStatusFilter = "todo" | "done";
export type DrillLimit = number | "all";

export interface DrillQuestionItem {
  uid: string;
  resultId: string;
  unitId: string;
  albumId?: string;
  channel: "reading" | "listening";
  title: string;
  fullTitle: string;
  at: string;
  questionId: string;
  qNumber: string;
  typeLabel: string;
  typeKey: string;
  partId?: string;
  userAnswer: string;
  rightAnswer: string;
  stem?: string;
  analysis?: string;
}

export interface DrillQueueFilters {
  ch: DrillChannelFilter;
  status: DrillStatusFilter;
  typeKey?: string;
  typeLabel?: string;
  limit: DrillLimit;
}

export interface DrillQueuePayload {
  version: 1;
  createdAt: string;
  sourceLabel: string;
  filters: DrillQueueFilters;
  items: DrillQuestionItem[];
}

export interface MistakeExportDetail {
  stem?: string;
  analysis?: string;
}

export interface MistakeExportOptions {
  groupBy?: "set" | "type";
  filterSummary?: string;
  exportedAt?: string | Date;
  includeAnkiHeader?: boolean;
  detailsByKey?: Record<string, MistakeExportDetail>;
}

const channelZh = (c: "reading" | "listening" | string) => (c === "listening" ? "听力" : "阅读");

function qNumOrder(n: string): number {
  const v = parseFloat(String(n || ""));
  return Number.isFinite(v) ? v : 1e9;
}

export function sortMistakeQs(qs: MistakeQ[]): MistakeQ[] {
  return [...qs].sort((a, b) => qNumOrder(a.qNumber) - qNumOrder(b.qNumber) || a.qNumber.localeCompare(b.qNumber));
}

export function mistakeItemKey(resultId: string, q: Pick<MistakeQ, "questionId" | "qNumber">): string {
  return `${resultId}:${q.questionId || q.qNumber}`;
}

function formatDateTag(at?: string | Date): string {
  const d = at instanceof Date ? at : at ? new Date(at) : new Date();
  if (Number.isNaN(d.getTime())) return "export";
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

function formatExportTime(at?: string | Date): string {
  const d = at instanceof Date ? at : at ? new Date(at) : new Date();
  if (Number.isNaN(d.getTime())) return String(at || "");
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ------------------------------------------------------------ 专项重刷队列
export function buildDrillQueue(
  sets: MistakeSet[],
  opts: {
    limit?: DrillLimit;
    sourceLabel?: string;
    filters?: Partial<DrillQueueFilters>;
    detailsByKey?: Record<string, MistakeExportDetail>;
  } = {}
): DrillQueuePayload {
  const limit = opts.limit ?? "all";
  const seen = new Set<string>();
  const allItems: DrillQuestionItem[] = [];
  for (const set of sets) {
    const ordered = sortMistakeQs(set.wrong);
    for (const w of ordered) {
      const uid = mistakeItemKey(set.resultId, w);
      if (seen.has(uid)) continue;
      seen.add(uid);
      const detail = opts.detailsByKey?.[uid] || (w.questionId ? opts.detailsByKey?.[w.questionId] : undefined);
      allItems.push({
        uid,
        resultId: set.resultId,
        unitId: set.unitId,
        albumId: set.albumId,
        channel: set.channel,
        title: set.title,
        fullTitle: set.fullTitle || set.title,
        at: set.at,
        questionId: w.questionId,
        qNumber: w.qNumber,
        typeLabel: w.typeLabel,
        typeKey: w.typeKey,
        partId: w.partId,
        userAnswer: w.userAnswer,
        rightAnswer: w.rightAnswer,
        stem: detail?.stem,
        analysis: detail?.analysis
      });
    }
  }
  const items = typeof limit === "number" && limit > 0 ? allItems.slice(0, limit) : allItems;
  const filters: DrillQueueFilters = {
    ch: opts.filters?.ch ?? "all",
    status: opts.filters?.status ?? "todo",
    typeKey: opts.filters?.typeKey || undefined,
    typeLabel: opts.filters?.typeLabel || undefined,
    limit
  };
  return {
    version: 1,
    createdAt: new Date().toISOString(),
    sourceLabel: opts.sourceLabel || "错题专项重刷",
    filters,
    items
  };
}

export function saveDrillQueue(payload: DrillQueuePayload): boolean {
  try {
    sessionStorage.setItem(DRILL_QUEUE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function loadDrillQueue(): DrillQueuePayload | null {
  try {
    const raw = sessionStorage.getItem(DRILL_QUEUE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.items)) return null;
    const items = parsed.items.filter(
      (x: any): x is DrillQuestionItem =>
        !!x && typeof x.resultId === "string" && typeof x.qNumber === "string" && typeof x.rightAnswer === "string"
    );
    return {
      version: 1,
      createdAt: String(parsed.createdAt || ""),
      sourceLabel: String(parsed.sourceLabel || "错题专项重刷"),
      filters: {
        ch: parsed.filters?.ch === "reading" || parsed.filters?.ch === "listening" ? parsed.filters.ch : "all",
        status: parsed.filters?.status === "done" ? "done" : "todo",
        typeKey: typeof parsed.filters?.typeKey === "string" ? parsed.filters.typeKey : undefined,
        typeLabel: typeof parsed.filters?.typeLabel === "string" ? parsed.filters.typeLabel : undefined,
        limit: typeof parsed.filters?.limit === "number" ? parsed.filters.limit : "all"
      },
      items
    };
  } catch {
    return null;
  }
}

export function clearDrillQueue(): void {
  try {
    sessionStorage.removeItem(DRILL_QUEUE_KEY);
  } catch {
    /* ignore storage errors */
  }
}

// ------------------------------------------------------------ 专项重刷判分（纯函数）
const JUDGE_ALIASES: Record<string, string> = {
  t: "true",
  true: "true",
  f: "false",
  false: "false",
  ng: "not given",
  "not given": "not given",
  notgiven: "not given",
  y: "yes",
  yes: "yes",
  n: "no",
  no: "no"
};

export function normalizeAnswerText(raw: string): string {
  return String(raw ?? "")
    .replace(/[’‘`]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.,;!?]+$/g, "")
    .trim()
    .toLowerCase();
}

function expandOptionalParens(variant: string): string[] {
  const base = normalizeAnswerText(variant);
  if (!base) return [];
  const out = new Set<string>([base]);
  if (/[()]/.test(variant)) {
    // "(the) library" -> "the library" and "library"
    const withWords = normalizeAnswerText(variant.replace(/[()]/g, " "));
    const withoutWords = normalizeAnswerText(variant.replace(/\([^)]*\)/g, " "));
    if (withWords) out.add(withWords);
    if (withoutWords) out.add(withoutWords);
  }
  return [...out];
}

export function parseRightAnswers(rightAnswerRaw: string): string[] {
  const parts = String(rightAnswerRaw ?? "")
    .split("|")
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length ? parts : [];
}

function canonicalToken(raw: string, options?: Option[]): string {
  const norm = normalizeAnswerText(raw);
  if (!norm) return "";
  if (options?.length) {
    const byNum = options.find((o) => normalizeAnswerText(o.optionNum) === norm);
    const optTxt = byNum ? normalizeAnswerText(String(byNum.option ?? byNum.optionContent ?? "")) : "";
    if (optTxt && JUDGE_ALIASES[optTxt]) return JUDGE_ALIASES[optTxt];
  }
  if (JUDGE_ALIASES[norm]) return JUDGE_ALIASES[norm];
  return norm;
}

export function gradeDrillAnswer(userInput: string, rightAnswerRaw: string, options?: Option[]): boolean {
  const userNorm = canonicalToken(userInput, options);
  if (!userNorm) return false;
  const variants = parseRightAnswers(rightAnswerRaw);
  if (!variants.length) return false;

  for (const v of variants) {
    // 多选字母列表（如 "A,C" 或 "A C"）允许无序匹配
    if (/^[a-z](?:\s*[,，/&]\s*[a-z])+$/i.test(v.trim())) {
      const expected = v
        .split(/[\s,，/&]+/)
        .map((x) => x.trim().toLowerCase())
        .filter(Boolean)
        .sort()
        .join(",");
      const got = userInput
        .split(/[\s,，/&]+/)
        .map((x) => x.trim().toLowerCase())
        .filter(Boolean)
        .sort()
        .join(",");
      if (expected && expected === got) return true;
    }

    for (const expanded of expandOptionalParens(v)) {
      const expCanon = canonicalToken(expanded, options);
      if (expCanon && expCanon === userNorm) return true;
      // 若标准答案是选项字母（如 A），用户输入该选项的完整词（如 TRUE）也可对上
      if (options?.length) {
        const matchedOpt = options.find((o) => normalizeAnswerText(o.optionNum) === expanded);
        if (matchedOpt) {
          const text = normalizeAnswerText(String(matchedOpt.option ?? matchedOpt.optionContent ?? ""));
          if (text && (text === userNorm || (JUDGE_ALIASES[text] && JUDGE_ALIASES[text] === userNorm))) return true;
        }
      }
    }
  }
  return false;
}

// ------------------------------------------------------------ 安全转义 & 公式注入防护
export function escapeHtml(raw: string): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * CSV / TSV 公式注入防护（OWASP）：
 * 任何以 =, +, -, @ 开头（含前导空白后紧跟这些字符）或含前导 \t / \r 的单元格，
 * 一律加单引号前缀 `'`，防止 Excel / LibreOffice / Google Sheets 执行公式。
 */
export function sanitizeFormulaCell(raw: string): string {
  const s = String(raw ?? "");
  if (!s) return "";
  if (/^[\t\r]/.test(s) || /^\s*[=+\-@]/.test(s)) return `'${s}`;
  return s;
}

/**
 * 清洗单个 TSV 单元格：移除原始制表符与换行，并施加公式注入防护。
 * Anki 开启 `#html:true` 时可用 `multilineHtml: true` 将换行转为 `<br>`。
 */
export function sanitizeTsvCell(raw: string, opts: { multilineHtml?: boolean } = {}): string {
  const cleaned = String(raw ?? "")
    .replace(/\t+/g, " ")
    .replace(/\r\n|\r|\n/g, opts.multilineHtml ? "<br>" : " ")
    .trim();
  return sanitizeFormulaCell(cleaned);
}

function escapeMdInline(raw: string): string {
  return String(raw ?? "")
    .replace(/\r\n|\r|\n/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

function toAnkiTag(raw: string): string {
  const clean = String(raw ?? "")
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[^\p{L}\p{N}_:\-]/gu, "");
  return clean || "未分类";
}

function resolveDetail(
  set: MistakeSet,
  w: MistakeQ,
  detailsByKey?: Record<string, MistakeExportDetail>
): MistakeExportDetail | undefined {
  if (!detailsByKey) return undefined;
  return detailsByKey[mistakeItemKey(set.resultId, w)] || (w.questionId ? detailsByKey[w.questionId] : undefined);
}

// ------------------------------------------------------------ 1. Markdown 错题讲义
export function buildMistakeMarkdown(sets: MistakeSet[], opts: MistakeExportOptions = {}): string {
  const groupBy = opts.groupBy ?? "set";
  const totalQ = sets.reduce((sum, x) => sum + x.wrong.length, 0);
  const lines: string[] = [
    "# 雅思错题讲义",
    "",
    `> 导出时间：${formatExportTime(opts.exportedAt)}`,
    `> 筛选范围：${opts.filterSummary || "当前错题列表"}`,
    `> 错题统计：共 ${sets.length} 篇，${totalQ} 道错题`,
    ""
  ];

  if (!sets.length || totalQ === 0) {
    lines.push("当前筛选条件下暂无错题记录。", "");
    return lines.join("\n");
  }

  if (groupBy === "type") {
    const groups = new Map<string, { label: string; rows: { set: MistakeSet; w: MistakeQ }[] }>();
    for (const set of sets) {
      for (const w of sortMistakeQs(set.wrong)) {
        const key = `${set.channel}:${w.typeKey}`;
        let g = groups.get(key);
        if (!g) {
          g = { label: `${channelZh(set.channel)} · ${w.typeLabel}`, rows: [] };
          groups.set(key, g);
        }
        g.rows.push({ set, w });
      }
    }
    const ordered = [...groups.values()].sort((a, b) => b.rows.length - a.rows.length);
    for (const g of ordered) {
      lines.push(`## ${g.label}（${g.rows.length} 题）`, "");
      for (const { set, w } of g.rows) {
        const detail = resolveDetail(set, w, opts.detailsByKey);
        const myAns = w.userAnswer.trim() ? `\`${escapeMdInline(w.userAnswer)}\`` : "未作答";
        const rightAns = `\`${escapeMdInline(w.rightAnswer || "—")}\``;
        lines.push(`- **第 ${escapeMdInline(w.qNumber)} 题** · ${escapeMdInline(set.fullTitle || set.title)}`);
        if (detail?.stem) lines.push(`  - 题干：${escapeMdInline(detail.stem)}`);
        lines.push(`  - 我的误答：${myAns} ｜ 标准答案：${rightAns}`);
        if (detail?.analysis) lines.push(`  - 解析摘要：${escapeMdInline(detail.analysis)}`);
      }
      lines.push("");
    }
    return lines.join("\n");
  }

  // 按篇目分组（默认）
  for (const set of sets) {
    const title = set.fullTitle || set.title;
    lines.push(`## [${channelZh(set.channel)}] ${escapeMdInline(title)}（错 ${set.wrong.length} 题）`, "");
    const byType = new Map<string, MistakeQ[]>();
    for (const w of sortMistakeQs(set.wrong)) {
      let bucket = byType.get(w.typeLabel);
      if (!bucket) {
        bucket = [];
        byType.set(w.typeLabel, bucket);
      }
      bucket.push(w);
    }
    for (const [tLabel, ws] of byType) {
      lines.push(`### ${escapeMdInline(tLabel)}`, "");
      lines.push("| 题号 | 我的误答 | 标准答案 | 题干 / 解析摘要 |");
      lines.push("| --- | --- | --- | --- |");
      for (const w of ws) {
        const detail = resolveDetail(set, w, opts.detailsByKey);
        const myAns = w.userAnswer.trim() ? escapeMdInline(w.userAnswer) : "未作答";
        const rightAns = escapeMdInline(w.rightAnswer || "—");
        const notes = [detail?.stem ? `题干：${escapeMdInline(detail.stem)}` : "", detail?.analysis ? `解析：${escapeMdInline(detail.analysis)}` : ""]
          .filter(Boolean)
          .join("<br>");
        lines.push(`| 第 ${escapeMdInline(w.qNumber)} 题 | ${myAns} | **${rightAns}** | ${notes || "—"} |`);
      }
      lines.push("");
    }
  }
  return lines.join("\n");
}

// ------------------------------------------------------------ 2. Anki 制表符卡片（.tsv）
export function buildAnkiTsv(sets: MistakeSet[], opts: MistakeExportOptions = {}): string {
  const includeHeader = opts.includeAnkiHeader ?? true;
  const rows: string[] = [];
  if (includeHeader) {
    rows.push("#separator:tab");
    rows.push("#html:true");
    rows.push("#tags column:3");
  }

  for (const set of sets) {
    const chLabel = channelZh(set.channel);
    const title = set.title || set.fullTitle || "未命名篇目";
    const fullTitle = set.fullTitle || title;
    for (const w of sortMistakeQs(set.wrong)) {
      const detail = resolveDetail(set, w, opts.detailsByKey);
      const frontParts = [
        `[${escapeHtml(chLabel)} · ${escapeHtml(w.typeLabel)}] ${escapeHtml(title)} · 第 ${escapeHtml(w.qNumber)} 题`
      ];
      if (detail?.stem) frontParts.push(escapeHtml(detail.stem));
      frontParts.push(`上次误答：${w.userAnswer.trim() ? escapeHtml(w.userAnswer.trim()) : "未作答"}`);

      const backParts = [`正确答案：<b>${escapeHtml(w.rightAnswer || "—")}</b>`];
      if (detail?.analysis) backParts.push(`解析：${escapeHtml(detail.analysis)}`);
      if (fullTitle !== title) backParts.push(`篇目：${escapeHtml(fullTitle)}`);

      const front = sanitizeTsvCell(frontParts.join("\n"), { multilineHtml: true });
      const back = sanitizeTsvCell(backParts.join("\n"), { multilineHtml: true });
      const tags = sanitizeTsvCell(
        `IELTS::${toAnkiTag(chLabel)} IELTS::${toAnkiTag(w.typeLabel)} IELTS::错题本`,
        { multilineHtml: false }
      );
      rows.push(`${front}\t${back}\t${tags}`);
    }
  }

  // 带 UTF-8 BOM（\uFEFF），确保 Excel / macOS Numbers / Anki 均无中文乱码
  return `\uFEFF${rows.join("\n")}\n`;
}

// ------------------------------------------------------------ 3. 可打印 A4 错题讲义 HTML
export function buildPrintableHtml(sets: MistakeSet[], opts: MistakeExportOptions = {}): string {
  const groupBy = opts.groupBy ?? "set";
  const totalQ = sets.reduce((sum, x) => sum + x.wrong.length, 0);
  const summaryText = escapeHtml(opts.filterSummary || "当前错题列表");
  const timeText = escapeHtml(formatExportTime(opts.exportedAt));

  let bodyHtml = "";
  if (!sets.length || totalQ === 0) {
    bodyHtml = `<p class="empty">当前筛选条件下暂无错题记录。</p>`;
  } else if (groupBy === "type") {
    const groups = new Map<string, { label: string; rows: { set: MistakeSet; w: MistakeQ }[] }>();
    for (const set of sets) {
      for (const w of sortMistakeQs(set.wrong)) {
        const key = `${set.channel}:${w.typeKey}`;
        let g = groups.get(key);
        if (!g) {
          g = { label: `${channelZh(set.channel)} · ${w.typeLabel}`, rows: [] };
          groups.set(key, g);
        }
        g.rows.push({ set, w });
      }
    }
    const ordered = [...groups.values()].sort((a, b) => b.rows.length - a.rows.length);
    bodyHtml = ordered
      .map((g) => {
        const rowsHtml = g.rows
          .map(({ set, w }) => {
            const detail = resolveDetail(set, w, opts.detailsByKey);
            const myAns = w.userAnswer.trim() ? escapeHtml(w.userAnswer.trim()) : "未作答";
            const rightAns = escapeHtml(w.rightAnswer || "—");
            return `<tr class="q-row">
              <td class="col-q">Q${escapeHtml(w.qNumber)}</td>
              <td class="col-src">
                <div class="src-title">${escapeHtml(set.fullTitle || set.title)}</div>
                ${detail?.stem ? `<div class="src-stem">${escapeHtml(detail.stem)}</div>` : ""}
                ${detail?.analysis ? `<div class="src-note">解析：${escapeHtml(detail.analysis)}</div>` : ""}
              </td>
              <td class="col-wrong">${myAns}</td>
              <td class="col-right">${rightAns}</td>
            </tr>`;
          })
          .join("");
        return `<section class="sheet-sec">
          <h2><span>${escapeHtml(g.label)}</span><em>${g.rows.length} 题</em></h2>
          <table>
            <thead><tr><th>题号</th><th>篇目与要点</th><th>上次误答</th><th>标准答案</th></tr></thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </section>`;
      })
      .join("");
  } else {
    bodyHtml = sets
      .map((set) => {
        const rowsHtml = sortMistakeQs(set.wrong)
          .map((w) => {
            const detail = resolveDetail(set, w, opts.detailsByKey);
            const myAns = w.userAnswer.trim() ? escapeHtml(w.userAnswer.trim()) : "未作答";
            const rightAns = escapeHtml(w.rightAnswer || "—");
            return `<tr class="q-row">
              <td class="col-q">Q${escapeHtml(w.qNumber)}</td>
              <td class="col-type">${escapeHtml(w.typeLabel)}</td>
              <td class="col-wrong">${myAns}</td>
              <td class="col-right">${rightAns}</td>
              <td class="col-note">
                ${detail?.stem ? `<div class="src-stem">${escapeHtml(detail.stem)}</div>` : ""}
                ${detail?.analysis ? `<div class="src-note">${escapeHtml(detail.analysis)}</div>` : detail?.stem ? "" : "—"}
              </td>
            </tr>`;
          })
          .join("");
        return `<section class="sheet-sec">
          <h2>
            <span><i class="badge">${escapeHtml(channelZh(set.channel))}</i> ${escapeHtml(set.fullTitle || set.title)}</span>
            <em>错 ${set.wrong.length} 题</em>
          </h2>
          <table>
            <thead><tr><th>题号</th><th>题型</th><th>上次误答</th><th>标准答案</th><th>题干 / 解析</th></tr></thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </section>`;
      })
      .join("");
  }

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>雅思错题讲义 · 打印版</title>
<style>
  @page { size: A4; margin: 15mm 14mm; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    color: #1F1E1D;
    background: #FFFFFF;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif;
    font-size: 12px;
    line-height: 1.55;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .sheet-head {
    border-bottom: 2px solid #B5573A;
    padding-bottom: 10px;
    margin-bottom: 16px;
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 12px;
  }
  .sheet-head h1 {
    margin: 0 0 4px;
    font-family: "Georgia", "Songti SC", "Noto Serif CJK SC", serif;
    font-size: 20px;
    font-weight: 700;
    letter-spacing: 0.02em;
  }
  .sheet-meta { color: #68655E; font-size: 11px; }
  .sheet-stat { text-align: right; font-variant-numeric: tabular-nums; font-size: 12px; color: #53524E; }
  .sheet-stat strong { color: #B5573A; font-size: 15px; }
  .sheet-sec { margin-bottom: 16px; break-inside: avoid-page; }
  .sheet-sec h2 {
    margin: 0 0 8px;
    padding: 5px 8px;
    background: #F5F4ED;
    border-left: 3px solid #B5573A;
    border-radius: 4px;
    font-size: 13px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
  }
  .sheet-sec h2 em { font-style: normal; font-weight: 500; font-size: 11px; color: #68655E; white-space: nowrap; }
  .badge {
    display: inline-block;
    font-style: normal;
    font-size: 10.5px;
    padding: 1px 6px;
    margin-right: 4px;
    border-radius: 4px;
    background: #F5E6DE;
    color: #A04A2D;
    vertical-align: 1px;
  }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  th, td { border: 1px solid #DEDAD0; padding: 6px 8px; text-align: left; vertical-align: top; word-break: break-word; }
  th { background: #FAF9F5; font-weight: 600; color: #53524E; font-size: 11px; }
  tr.q-row { break-inside: avoid; }
  .col-q { width: 52px; font-weight: 600; font-variant-numeric: tabular-nums; color: #1F1E1D; }
  .col-type { width: 105px; color: #53524E; }
  .col-wrong { width: 110px; color: #9C4337; }
  .col-right { width: 120px; font-weight: 600; color: #4E7043; }
  .src-title { font-weight: 600; color: #1F1E1D; }
  .src-stem { margin-top: 3px; color: #33322F; }
  .src-note { margin-top: 3px; color: #53524E; font-size: 11px; }
  .empty { color: #68655E; text-align: center; padding: 24px 0; }
  .sheet-foot { margin-top: 18px; padding-top: 8px; border-top: 1px solid #E6E2D8; font-size: 10.5px; color: #87847B; display: flex; justify-content: space-between; }
</style>
</head>
<body>
  <header class="sheet-head">
    <div>
      <h1>雅思错题讲义</h1>
      <div class="sheet-meta">筛选范围：${summaryText} · 导出时间：${timeText}</div>
    </div>
    <div class="sheet-stat">共 <strong>${sets.length}</strong> 篇 · <strong>${totalQ}</strong> 道错题</div>
  </header>
  ${bodyHtml}
  <footer class="sheet-foot">
    <span>雅思训练 · 错题本离线讲义</span>
    <span>建议结合原卷定位句二次精读</span>
  </footer>
</body>
</html>`;
}

// ------------------------------------------------------------ 浏览器下载与打印触发
export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportMistakesMarkdown(sets: MistakeSet[], opts: MistakeExportOptions = {}): string {
  const md = buildMistakeMarkdown(sets, opts);
  downloadTextFile(`ielts-mistakes-${formatDateTag(opts.exportedAt)}.md`, md, "text/markdown;charset=utf-8");
  return md;
}

export function exportMistakesAnkiTsv(sets: MistakeSet[], opts: MistakeExportOptions = {}): string {
  const tsv = buildAnkiTsv(sets, opts);
  downloadTextFile(`ielts-mistakes-anki-${formatDateTag(opts.exportedAt)}.tsv`, tsv, "text/tab-separated-values;charset=utf-8");
  return tsv;
}

export function printMistakeSheet(sets: MistakeSet[], opts: MistakeExportOptions = {}): boolean {
  const html = buildPrintableHtml(sets, opts);
  try {
    const iframe = document.createElement("iframe");
    iframe.setAttribute("aria-hidden", "true");
    iframe.style.position = "fixed";
    iframe.style.width = "0";
    iframe.style.height = "0";
    iframe.style.border = "0";
    iframe.style.opacity = "0";
    iframe.style.pointerEvents = "none";
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    const win = iframe.contentWindow;
    if (!doc || !win) {
      document.body.removeChild(iframe);
      return false;
    }
    doc.open();
    doc.write(html);
    doc.close();
    const cleanup = () => {
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    };
    win.addEventListener("afterprint", cleanup, { once: true });
    setTimeout(() => {
      try {
        win.focus();
        win.print();
      } catch {
        cleanup();
      }
    }, 60);
    setTimeout(cleanup, 60000);
    return true;
  } catch {
    return false;
  }
}
