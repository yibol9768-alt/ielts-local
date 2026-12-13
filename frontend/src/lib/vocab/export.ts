// 商业级生词本 / 错词本导出：Anki CSV（UTF-8 BOM + 防公式注入）、Anki 制表符卡片（TSV）、Markdown 学习讲义（Notion / Obsidian / 打印）
import type { Card } from "./fsrs";
import type { Entry, Star } from "./store";
import { posLabel } from "./quiz";

export interface VocabExportItem {
  word: string;
  entry: Entry | null;
  card?: Card | null;
  star?: Star | null;
  statusLabel?: string;
  wrongLabel?: string;
  tags?: string[];
}

export interface VocabExportMeta {
  title: string;
  bookTitle?: string;
  scopeKey?: string;
  exportedAt?: Date;
}

export const UTF8_BOM = "\uFEFF";

/**
 * 防 CSV / Excel 公式注入（OWASP 规范）：
 * 若单元格原始内容或跳过前导空白/控制字符后的首字符为 = + - @ \t \r，则前置单引号 ' 进行中和。
 */
export function sanitizeCsvFormula(raw: string): string {
  const cleaned = String(raw ?? "").replace(/\0/g, "");
  if (!cleaned) return "";
  if (/^[\t\r=+\-@]/.test(cleaned) || /^[\s\x00-\x1f]+[=+\-@]/.test(cleaned)) {
    return `'${cleaned}`;
  }
  return cleaned;
}

/** RFC 4180 CSV 单元格转义（含公式注入防护） */
export function escapeCsvCell(raw: string): string {
  const safe = sanitizeCsvFormula(raw);
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/** Anki 制表符单元格转义（单行无 Tab，含公式注入防护） */
export function escapeTsvCell(raw: string): string {
  const oneLine = String(raw ?? "")
    .replace(/\0/g, "")
    .replace(/\r\n|\r|\n/g, " ; ")
    .replace(/\t+/g, " ")
    .trim();
  return sanitizeCsvFormula(oneLine);
}

function formatDateYmd(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function formatSensesText(entry: Entry | null): string {
  if (!entry?.senses?.length) return "";
  return entry.senses
    .map((s) => {
      const pos = posLabel(s.partOfSpeech);
      const common = s.ieltsCommon ? "（雅思常考）" : "";
      return `${pos ? `${pos} ` : ""}${s.zh}${common}`.trim();
    })
    .join("；");
}

function formatExampleText(item: VocabExportItem): string {
  const ex = item.entry?.examples?.[0];
  if (ex) {
    return ex.zh ? `${ex.en} — ${ex.zh}` : ex.en;
  }
  if (item.star?.source?.text) {
    const srcTitle = item.star.source.title ? `（${item.star.source.title}）` : "";
    return `${item.star.source.text}${srcTitle}`;
  }
  return "";
}

function formatMnemonicText(entry: Entry | null): string {
  if (entry?.mnemonic?.text) return entry.mnemonic.text.trim();
  if (entry?.morphology?.length) {
    return `词根拆解：${entry.morphology.map((m) => `${m.segment}(${m.zh})`).join(" + ")}`;
  }
  return "";
}

function sanitizeTagToken(raw: string): string {
  return String(raw || "")
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[,;"'\t\r\n]/g, "");
}

function formatTags(item: VocabExportItem, meta: VocabExportMeta): string {
  const tags = new Set<string>(["IELTS"]);
  if (meta.scopeKey) {
    const scopeMap: Record<string, string> = {
      book: "词书",
      star: "生词本",
      wrong: "错词本",
      mastered: "已掌握",
      kill: "已斩",
      search: "查词结果"
    };
    tags.add(`ielts::${scopeMap[meta.scopeKey] || sanitizeTagToken(meta.scopeKey)}`);
  }
  if (meta.bookTitle) {
    const bt = sanitizeTagToken(meta.bookTitle);
    if (bt) tags.add(`book::${bt}`);
  }
  if (item.entry?.ielts?.level) {
    const lv = sanitizeTagToken(item.entry.ielts.level);
    if (lv) tags.add(`level::${lv}`);
  }
  if (item.statusLabel && item.statusLabel !== "未学") {
    tags.add(sanitizeTagToken(item.statusLabel));
  }
  if (item.wrongLabel) {
    tags.add("错词");
  }
  for (const t of item.tags || []) {
    const st = sanitizeTagToken(t);
    if (st) tags.add(st);
  }
  return [...tags].join(" ");
}

function buildRowFields(item: VocabExportItem, meta: VocabExportMeta) {
  const word = item.entry?.headword || item.word;
  const phonetic = item.entry?.phonetic ? `/${item.entry.phonetic}/` : "";
  const meaning = formatSensesText(item.entry);
  const example = formatExampleText(item);
  const mnemonic = formatMnemonicText(item.entry);
  const tags = formatTags(item, meta);
  return { word, phonetic, meaning, example, mnemonic, tags };
}

/** 导出为 Anki / Excel 兼容 CSV（含 UTF-8 BOM 与 CSV 公式注入防护） */
export function buildVocabCsv(items: VocabExportItem[], meta: VocabExportMeta): string {
  const header = ["Word", "Phonetic", "Meaning", "Example", "Mnemonic", "Tags"];
  const lines: string[] = [header.join(",")];
  for (const item of items) {
    const f = buildRowFields(item, meta);
    lines.push([
      escapeCsvCell(f.word),
      escapeCsvCell(f.phonetic),
      escapeCsvCell(f.meaning),
      escapeCsvCell(f.example),
      escapeCsvCell(f.mnemonic),
      escapeCsvCell(f.tags)
    ].join(","));
  }
  return UTF8_BOM + lines.join("\r\n") + "\r\n";
}

/** 导出为 Anki 原生制表符卡片（UTF-8 BOM + Anki 元头 + 防公式注入） */
export function buildVocabAnkiTsv(items: VocabExportItem[], meta: VocabExportMeta): string {
  const lines: string[] = [
    "#separator:tab",
    "#html:false",
    "#tags column:6",
    "#columns:Word\tPhonetic\tMeaning\tExample\tMnemonic\tTags"
  ];
  for (const item of items) {
    const f = buildRowFields(item, meta);
    lines.push([
      escapeTsvCell(f.word),
      escapeTsvCell(f.phonetic),
      escapeTsvCell(f.meaning),
      escapeTsvCell(f.example),
      escapeTsvCell(f.mnemonic),
      escapeTsvCell(f.tags)
    ].join("\t"));
  }
  return UTF8_BOM + lines.join("\n") + "\n";
}

function escapeMdTableCell(raw: string): string {
  return String(raw ?? "")
    .replace(/\r\n|\r|\n/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

/** 导出为排版清晰的 Markdown 学习讲义（适合 Notion / Obsidian / 打印复习） */
export function buildVocabMarkdown(items: VocabExportItem[], meta: VocabExportMeta): string {
  const dateStr = formatDateYmd(meta.exportedAt);
  const out: string[] = [];
  out.push(`# 雅思词汇学习讲义 · ${meta.title}`);
  out.push("");
  const metaParts = [
    meta.bookTitle ? `词书：${meta.bookTitle}` : "",
    `导出日期：${dateStr}`,
    `共 ${items.length} 词`
  ].filter(Boolean);
  out.push(`> ${metaParts.join(" ｜ ")}`);
  out.push("");

  if (!items.length) {
    out.push("_当前筛选范围内暂无单词。_");
    out.push("");
    return out.join("\n");
  }

  out.push("## 速查总表");
  out.push("");
  out.push("| # | 单词 | 音标 | 核心释义 | 状态 |");
  out.push("|---:|---|---|---|---|");
  items.forEach((item, idx) => {
    const word = item.entry?.headword || item.word;
    const ph = item.entry?.phonetic ? `/${item.entry.phonetic}/` : "—";
    const meaning = formatSensesText(item.entry) || "（词书未收录）";
    const status = [item.statusLabel && item.statusLabel !== "未学" ? item.statusLabel : "", item.wrongLabel || ""]
      .filter(Boolean)
      .join(" · ") || "未学";
    out.push(`| ${idx + 1} | **${escapeMdTableCell(word)}** | \`${escapeMdTableCell(ph)}\` | ${escapeMdTableCell(meaning)} | ${escapeMdTableCell(status)} |`);
  });
  out.push("");

  out.push("## 逐词精讲");
  out.push("");
  items.forEach((item, idx) => {
    const word = item.entry?.headword || item.word;
    const ph = item.entry?.phonetic ? ` \`/${item.entry.phonetic}/\`` : "";
    out.push(`### ${idx + 1}. ${word}${ph}`);
    out.push("");
    const badges = [
      item.statusLabel && item.statusLabel !== "未学" ? `状态：${item.statusLabel}` : "",
      item.wrongLabel ? `薄弱记录：${item.wrongLabel}` : "",
      item.entry?.ielts?.level ? `雅思分级：${item.entry.ielts.level}` : ""
    ].filter(Boolean);
    if (badges.length) {
      out.push(`- ${badges.join(" ｜ ")}`);
    }
    if (item.entry?.senses?.length) {
      out.push("- **释义**：");
      for (const s of item.entry.senses) {
        const pos = posLabel(s.partOfSpeech);
        const common = s.ieltsCommon ? " `雅思常考`" : "";
        out.push(`  - ${pos ? `*${pos}* ` : ""}${s.zh}${common}`);
      }
    } else {
      out.push("- **释义**：暂未在已安装词书中匹配到释义。");
    }
    if (item.entry?.mnemonic?.text) {
      out.push(`- **助记**：${item.entry.mnemonic.text.trim()}`);
    } else if (item.entry?.morphology?.length) {
      out.push(`- **词根词缀**：${item.entry.morphology.map((m) => `\`${m.segment}\`（${m.zh}）`).join(" + ")}`);
    }
    if (item.entry?.examples?.length) {
      out.push("- **雅思例句**：");
      for (const ex of item.entry.examples.slice(0, 2)) {
        out.push(`  > ${ex.en}`);
        if (ex.zh) out.push(`  > ${ex.zh}`);
      }
    }
    if (item.entry?.collocations?.length) {
      const cols = item.entry.collocations.slice(0, 5).map((c) => `**${c.en}**（${c.zh}）`).join("；");
      out.push(`- **常用搭配**：${cols}`);
    }
    if (item.star?.source?.text) {
      const srcTitle = item.star.source.title ? `（${item.star.source.title}）` : "";
      out.push(`- **精读出处**${srcTitle}：`);
      out.push(`  > ${item.star.source.text}`);
    }
    out.push("");
  });

  return out.join("\n");
}

export type VocabExportFormat = "csv" | "anki-tsv" | "markdown";

export function makeExportFilename(scopeKey: string, format: VocabExportFormat, d = new Date()): string {
  const safeScope = String(scopeKey || "vocab").replace(/[^a-z0-9_-]/gi, "") || "vocab";
  const ext = format === "csv" ? "csv" : format === "anki-tsv" ? "tsv" : "md";
  return `ielts-vocab-${safeScope}-${formatDateYmd(d)}.${ext}`;
}

export function triggerVocabExportDownload(
  items: VocabExportItem[],
  meta: VocabExportMeta,
  format: VocabExportFormat
): { filename: string; content: string; count: number } {
  const content =
    format === "csv"
      ? buildVocabCsv(items, meta)
      : format === "anki-tsv"
        ? buildVocabAnkiTsv(items, meta)
        : buildVocabMarkdown(items, meta);
  const mime =
    format === "csv"
      ? "text/csv;charset=utf-8"
      : format === "anki-tsv"
        ? "text/tab-separated-values;charset=utf-8"
        : "text/markdown;charset=utf-8";
  const filename = makeExportFilename(meta.scopeKey || "vocab", format, meta.exportedAt);

  if (typeof document !== "undefined" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 1000);
  }
  return { filename, content, count: items.length };
}
