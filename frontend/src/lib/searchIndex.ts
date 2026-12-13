// 轻量零依赖全站检索索引引擎（C15，< 5ms 响应）
// 支持跨「快捷操作 / 页面导航 / 阅读·听力篇目 / 写作题目 / 口语话题 / 词汇」模糊匹配、
// 拼音（全拼 + 首字母）/ 英文子串 / 中文关键词、多词查询与权重排序。
import { toRaw } from "vue";
import type { Album, AlbumUnits, UnitRow } from "./types";
import type { Topic } from "./speaking";
import type { WUnitRow } from "./writing";
import type { Entry } from "./vocab/store";

export type SearchCategory = "action" | "nav" | "library" | "writing" | "speaking" | "vocab";

export const SEARCH_CATEGORIES: readonly SearchCategory[] = [
  "action",
  "nav",
  "library",
  "writing",
  "speaking",
  "vocab"
] as const;

export const CATEGORY_LABELS: Record<SearchCategory, string> = {
  action: "快捷操作",
  nav: "页面导航",
  library: "阅读 · 听力",
  writing: "写作题目",
  speaking: "口语话题",
  vocab: "词汇速查"
};

const CATEGORY_BOOST: Record<SearchCategory, number> = {
  action: 12,
  nav: 10,
  library: 6,
  writing: 5,
  speaking: 5,
  vocab: 4
};

export interface SearchItem {
  id: string;
  category: SearchCategory;
  title: string;
  subtitle?: string;
  icon?: string;
  badge?: string;
  shortcut?: string;
  keywords?: string[];
  /** 附加拼音别名（全拼/首字母），不传也会自动为中文标题生成 */
  pinyin?: string[];
  /** 路由目标或动作标识 */
  to?: string;
  actionId?: string;
  /** 业务权重微调（默认 0） */
  priority?: number;
  meta?: Record<string, unknown>;
}

export interface SearchHit {
  item: SearchItem;
  score: number;
}

export interface SearchGroup {
  category: SearchCategory;
  label: string;
  items: SearchHit[];
}

export interface SearchOptions {
  limit?: number;
  maxPerGroup?: number;
  categories?: SearchCategory[];
}

export interface SearchIndex {
  readonly size: number;
  search(query: string, opts?: SearchOptions): SearchHit[];
  searchGrouped(query: string, opts?: SearchOptions): SearchGroup[];
}

export interface SearchSources {
  actions?: SearchItem[];
  nav?: SearchItem[];
  albums?: Album[];
  units?: UnitRow[];
  writingUnits?: WUnitRow[];
  speakingTopics?: Topic[];
  vocabEntries?: Entry[];
  maxVocab?: number;
}

export interface HighlightPart {
  text: string;
  hit: boolean;
}

// ---------------------------------------------------------------- 零依赖轻量中文拼音映射
// 覆盖雅思学习、应用操作与常见学术话题高频汉字，构建期一次性展开，查询期 0 开销。
const PY_MAP: Record<string, string> = {
  一: "yi", 二: "er", 三: "san", 四: "si", 五: "wu", 六: "liu", 七: "qi", 八: "ba", 九: "jiu", 十: "shi",
  今: "jin", 天: "tian", 日: "ri", 周: "zhou", 月: "yue", 年: "nian", 时: "shi", 间: "jian",
  学: "xue", 习: "xi", 计: "ji", 划: "hua", 报: "bao", 告: "gao", 统: "tong", 记: "ji", 录: "lu",
  阅: "yue", 读: "du", 听: "ting", 力: "li", 写: "xie", 作: "zuo", 口: "kou", 语: "yu",
  单: "dan", 词: "ci", 背: "bei", 本: "ben", 书: "shu", 汇: "hui", 生: "sheng", 错: "cuo", 题: "ti",
  重: "chong", 刷: "shua", 复: "fu", 盘: "pan", 精: "jing", 模: "mo", 考: "kao", 全: "quan", 真: "zhen",
  试: "shi", 卷: "juan", 组: "zu", 专: "zhuan", 项: "xiang", 训: "xun", 练: "lian", 测: "ce", 评: "ping",
  估: "gu", 分: "fen", 成: "cheng", 绩: "ji", 雅: "ya", 思: "si", 剑: "jian", 桥: "qiao", 官: "guan", 方: "fang",
  问: "wen", 教: "jiao", 助: "zhu", 手: "shou", 督: "du", 对: "dui", 话: "hua", 聊: "liao",
  切: "qie", 换: "huan", 深: "shen", 浅: "qian", 色: "se", 暗: "an", 黑: "hei", 亮: "liang", 护: "hu", 眼: "yan",
  主: "zhu", 外: "wai", 观: "guan", 设: "she", 置: "zhi", 偏: "pian", 好: "hao", 字: "zi", 号: "hao",
  算: "suan", 账: "zhang", 户: "hu", 登: "deng", 退: "tui", 出: "chu", 会: "hui", 员: "yuan", 套: "tao", 餐: "can",
  额: "e", 度: "du", 权: "quan", 益: "yi", 激: "ji", 活: "huo", 码: "ma",
  同: "tong", 步: "bu", 进: "jin", 云: "yun", 端: "duan", 备: "bei", 份: "fen", 数: "shu", 据: "ju",
  包: "bao", 下: "xia", 载: "zai", 管: "guan", 理: "li", 导: "dao", 入: "ru",
  诊: "zhen", 断: "duan", 能: "neng", 画: "hua", 像: "xiang", 强: "qiang", 弱: "ruo", 误: "wu",
  首: "shou", 页: "ye", 返: "fan", 回: "hui", 搜: "sou", 索: "suo", 查: "cha", 找: "zhao", 快: "kuai", 捷: "jie",
  操: "cao", 功: "gong", 航: "hang", 速: "su",
  人: "ren", 物: "wu", 地: "di", 点: "dian", 事: "shi", 件: "jian", 经: "jing", 历: "li",
  城: "cheng", 市: "shi", 交: "jiao", 通: "tong", 环: "huan", 境: "jing", 保: "bao", 自: "zi", 然: "ran",
  科: "ke", 技: "ji", 社: "she", 文: "wen", 化: "hua", 史: "shi", 艺: "yi", 术: "shu", 音: "yin", 乐: "yue",
  健: "jian", 康: "kang", 医: "yi", 疗: "liao", 运: "yun", 动: "dong", 饮: "yin", 食: "shi", 旅: "lv", 行: "xing",
  家: "jia", 庭: "ting", 朋: "peng", 友: "you", 工: "gong", 职: "zhi", 业: "ye", 济: "ji", 商: "shang",
  媒: "mei", 体: "ti", 网: "wang", 络: "luo", 游: "you", 戏: "xi", 电: "dian", 影: "ying",
  植: "zhi", 海: "hai", 洋: "yang", 气: "qi", 候: "hou", 源: "yuan", 农: "nong", 建: "jian", 筑: "zhu",
  心: "xin", 脑: "nao", 儿: "er", 童: "tong", 老: "lao", 政: "zheng", 府: "fu", 法: "fa", 律: "lv", 犯: "fan", 罪: "zui",
  图: "tu", 表: "biao", 柱: "zhu", 状: "zhuang", 折: "zhe", 线: "xian", 饼: "bing", 流: "liu", 程: "cheng",
  议: "yi", 论: "lun", 范: "fan", 批: "pi", 改: "gai", 润: "run", 升: "sheng", 档: "dang",
  开: "kai", 始: "shi", 继: "ji", 续: "xu", 完: "wan", 已: "yi", 未: "wei", 新: "xin", 高: "gao", 频: "pin",
  必: "bi", 核: "he", 基: "ji", 础: "chu", 难: "nan", 句: "ju", 篇: "pian", 目: "mu", 辑: "ji",
  第: "di", 节: "jie", 部: "bu", 课: "ke", 班: "ban", 校: "xiao", 大: "da", 小: "xiao", 中: "zhong", 国: "guo", 世: "shi", 界: "jie",
  发: "fa", 展: "zhan", 变: "bian", 响: "xiang", 解: "jie", 决: "jue", 析: "xi",
  原: "yuan", 因: "yin", 结: "jie", 果: "guo", 优: "you", 缺: "que", 利: "li", 弊: "bi", 比: "bi", 较: "jiao",
  买: "mai", 购: "gou", 消: "xiao", 费: "fei", 广: "guang", 钱: "qian", 居: "ju", 住: "zhu", 房: "fang",
  空: "kong", 水: "shui", 树: "shu", 花: "hua", 鸟: "niao", 鱼: "yu", 虫: "chong", 馆: "guan", 博: "bo",
  来: "lai", 过: "guo", 去: "qu", 现: "xian", 在: "zai", 梦: "meng", 想: "xiang", 标: "biao",
  星: "xing", 期: "qi", 早: "zao", 晚: "wan", 睡: "shui", 休: "xiu", 息: "xi", 放: "fang", 松: "song",
  爱: "ai", 兴: "xing", 趣: "qu", 喜: "xi", 欢: "huan", 说: "shuo",
  卡: "ka", 追: "zhui", 声: "sheng", 朗: "lang", 译: "yi", 释: "shi", 义: "yi", 例: "li",
  革: "ge", 命: "ming", 咖: "ka", 啡: "fei", 茶: "cha"
};

/** 为中文字符串提取全拼与拼音首字母（非中文字符按原样保留以便中英混排） */
export function toPinyin(text: string): { full: string; initials: string } {
  if (!text) return { full: "", initials: "" };
  let full = "";
  let initials = "";
  let prevAlnum = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const py = PY_MAP[ch];
    if (py) {
      full += py;
      initials += py[0];
      prevAlnum = false;
    } else {
      const code = ch.charCodeAt(0);
      const isAsciiAlnum =
        (code >= 48 && code <= 57) ||
        (code >= 65 && code <= 90) ||
        (code >= 97 && code <= 122);
      if (isAsciiAlnum) {
        const lower = ch.toLowerCase();
        full += lower;
        if (!prevAlnum) initials += lower;
        prevAlnum = true;
      } else {
        if (full && full[full.length - 1] !== " ") full += " ";
        prevAlnum = false;
      }
    }
  }
  return { full: full.trim(), initials: initials.trim() };
}

interface IndexedEntry {
  item: SearchItem;
  titleLower: string;
  subtitleLower: string;
  keywordsLower: string;
  pinyinFull: string;
  pinyinInitials: string;
  letterMask: number;
  digitMask: number;
  categoryBoost: number;
  priority: number;
  order: number;
}

function asciiMasks(str: string): { letters: number; digits: number } {
  let letters = 0;
  let digits = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c >= 97 && c <= 122) letters |= 1 << (c - 97);
    else if (c >= 48 && c <= 57) digits |= 1 << (c - 48);
  }
  return { letters, digits };
}

const WORD_SEP_RE = /[\s·•\-_/.,:;!?()[\]{}（）【】《》「」、，。]/;

function isWordBoundary(str: string, idx: number): boolean {
  if (idx <= 0) return true;
  return WORD_SEP_RE.test(str[idx - 1]);
}

/** 轻量 FZF 风格子序列模糊打分（仅在长度 ≥ 2 且匹配紧凑时命中，避免低质量噪声） */
function fuzzySubsequenceScore(haystack: string, needle: string): number {
  const nLen = needle.length;
  const hLen = haystack.length;
  if (nLen < 2 || nLen > hLen || hLen > 120) return 0;

  let hi = haystack.indexOf(needle[0]);
  if (hi < 0 || hLen - hi < nLen) return 0;

  const firstIdx = hi;
  let lastIdx = hi;
  let consecutive = 1;
  let maxConsecutive = 1;
  let boundaries = isWordBoundary(haystack, hi) ? 1 : 0;
  let qi = 1;

  for (hi = hi + 1; hi < hLen && qi < nLen; hi++) {
    if (haystack.charCodeAt(hi) === needle.charCodeAt(qi)) {
      if (lastIdx === hi - 1) {
        consecutive++;
        if (consecutive > maxConsecutive) maxConsecutive = consecutive;
      } else {
        consecutive = 1;
      }
      if (isWordBoundary(haystack, hi)) boundaries++;
      lastIdx = hi;
      qi++;
    }
  }

  if (qi !== nLen) return 0;
  const span = lastIdx - firstIdx + 1;
  // 匹配跨度过大且无词首/连续命中时丢弃，保持高精准度
  if (span > nLen * 4 + 6 && boundaries < 2 && maxConsecutive < 2) return 0;

  const density = nLen / span;
  const startBonus = firstIdx === 0 ? 8 : firstIdx <= 3 ? 4 : 0;
  return Math.round(14 + density * 14 + Math.min(maxConsecutive, 5) * 2.5 + Math.min(boundaries, 4) * 2.5 + startBonus);
}

/** 单字段匹配评分 */
function scoreField(haystack: string, token: string, weight: number, allowFuzzy: boolean): number {
  if (!haystack || !token) return 0;
  if (haystack === token) return Math.round(120 * weight);
  if (haystack.startsWith(token)) return Math.round(96 * weight);
  const idx = haystack.indexOf(token);
  if (idx >= 0) {
    const boundaryBonus = isWordBoundary(haystack, idx) ? 14 : 0;
    const posPenalty = Math.min(12, Math.floor(idx / 6));
    return Math.round((68 + boundaryBonus - posPenalty) * weight);
  }
  if (allowFuzzy) {
    const fz = fuzzySubsequenceScore(haystack, token);
    if (fz > 0) return Math.round(fz * weight);
  }
  return 0;
}

function scoreToken(
  entry: IndexedEntry,
  token: string,
  isAscii: boolean,
  qLetters: number,
  qDigits: number
): number {
  if (isAscii && (((entry.letterMask & qLetters) !== qLetters) || ((entry.digitMask & qDigits) !== qDigits))) {
    return 0;
  }
  let best = scoreField(entry.titleLower, token, 1.0, isAscii);
  if (best >= 89) return best;

  if (entry.subtitleLower) {
    const sScore = scoreField(entry.subtitleLower, token, 0.72, isAscii);
    if (sScore > best) best = sScore;
  }

  if (entry.keywordsLower) {
    const kScore = scoreField(entry.keywordsLower, token, 0.68, false);
    if (kScore > best) best = kScore;
  }

  if (isAscii) {
    if (entry.pinyinInitials) {
      const pi = scoreField(entry.pinyinInitials, token, 0.74, false);
      if (pi > best) best = pi;
    }
    if (entry.pinyinFull && best < 86) {
      const pf = scoreField(entry.pinyinFull, token, 0.72, token.length >= 3);
      if (pf > best) best = pf;
    }
  }

  return best;
}

function scoreEntry(
  entry: IndexedEntry,
  fullQuery: string,
  tokens: string[],
  tokenAscii: boolean[],
  tokenLetters: number[],
  tokenDigits: number[]
): number {
  if (tokens.length === 1) {
    const s = scoreToken(entry, tokens[0], tokenAscii[0], tokenLetters[0], tokenDigits[0]);
    if (s <= 0) return 0;
    const lenAdjust = Math.max(0, 6 - Math.floor(entry.titleLower.length / 10));
    return s + entry.categoryBoost + entry.priority + lenAdjust;
  }

  // 多词查询：所有词元都必须命中
  let total = 0;
  for (let i = 0; i < tokens.length; i++) {
    const s = scoreToken(entry, tokens[i], tokenAscii[i], tokenLetters[i], tokenDigits[i]);
    if (s <= 0) return 0;
    total += s;
  }
  // 若整句连续命中标题，再加额外加分
  const phraseBonus = entry.titleLower.includes(fullQuery) ? 24 : 0;
  return Math.round(total / tokens.length) + 18 + phraseBonus + entry.categoryBoost + entry.priority;
}

/** 创建预编译内存检索索引（构建一次，查询 < 5ms） */
export function createSearchIndex(items: SearchItem[]): SearchIndex {
  const entries: IndexedEntry[] = items.map((item, order) => {
    const titleLower = (item.title || "").trim().toLowerCase();
    const subtitleLower = (item.subtitle || "").trim().toLowerCase();
    const keywordsList = (item.keywords || []).map((k) => k.trim().toLowerCase()).filter(Boolean);
    const keywordsLower = keywordsList.join(" ");

    const pyTitle = toPinyin(item.title || "");
    const pySub = item.subtitle ? toPinyin(item.subtitle) : { full: "", initials: "" };
    const extraPy = (item.pinyin || []).map((p) => p.trim().toLowerCase()).filter(Boolean);

    const pinyinFull = [pyTitle.full, pySub.full, ...extraPy].filter(Boolean).join(" ");
    const pinyinInitials = [pyTitle.initials, pySub.initials, ...extraPy].filter(Boolean).join(" ");

    const m1 = asciiMasks(titleLower);
    const m2 = asciiMasks(subtitleLower);
    const m3 = asciiMasks(keywordsLower);
    const m4 = asciiMasks(pinyinFull);
    const m5 = asciiMasks(pinyinInitials);

    return {
      item,
      titleLower,
      subtitleLower,
      keywordsLower,
      pinyinFull,
      pinyinInitials,
      letterMask: m1.letters | m2.letters | m3.letters | m4.letters | m5.letters,
      digitMask: m1.digits | m2.digits | m3.digits | m4.digits | m5.digits,
      categoryBoost: CATEGORY_BOOST[item.category] ?? 0,
      priority: item.priority ?? 0,
      order
    };
  });

  function search(query: string, opts: SearchOptions = {}): SearchHit[] {
    const limit = opts.limit ?? 40;
    const maxPerGroup = opts.maxPerGroup ?? 8;
    const allowedCats = opts.categories ? new Set(opts.categories) : null;

    const raw = (query || "").trim().toLowerCase();
    if (!raw) {
      // 空查询：优先展示快捷操作与页面导航（按原顺序）
      const out: SearchHit[] = [];
      const catCounts: Record<string, number> = {};
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (allowedCats && !allowedCats.has(e.item.category)) continue;
        if (!allowedCats && e.item.category !== "action" && e.item.category !== "nav") continue;
        const c = catCounts[e.item.category] ?? 0;
        if (c >= maxPerGroup) continue;
        catCounts[e.item.category] = c + 1;
        out.push({ item: e.item, score: e.categoryBoost + e.priority });
        if (out.length >= limit) break;
      }
      return out;
    }

    const tokens = raw.split(/\s+/).filter(Boolean);
    const tokenAscii = tokens.map((t) => /^[a-z0-9]+$/.test(t));
    const tokenLetters = tokens.map((t, idx) => (tokenAscii[idx] ? asciiMasks(t).letters : 0));
    const tokenDigits = tokens.map((t, idx) => (tokenAscii[idx] ? asciiMasks(t).digits : 0));
    const matched: (SearchHit & { order: number; len: number })[] = [];

    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (allowedCats && !allowedCats.has(e.item.category)) continue;
      const score = scoreEntry(e, raw, tokens, tokenAscii, tokenLetters, tokenDigits);
      if (score > 0) {
        matched.push({ item: e.item, score, order: e.order, len: e.titleLower.length });
      }
    }

    matched.sort((a, b) =>
      b.score !== a.score ? b.score - a.score : a.len !== b.len ? a.len - b.len : a.order - b.order
    );

    const out: SearchHit[] = [];
    const catCounts: Record<string, number> = {};
    for (let i = 0; i < matched.length; i++) {
      const m = matched[i];
      const cat = m.item.category;
      const c = catCounts[cat] ?? 0;
      if (c >= maxPerGroup) continue;
      catCounts[cat] = c + 1;
      out.push({ item: m.item, score: m.score });
      if (out.length >= limit) break;
    }
    return out;
  }

  function searchGrouped(query: string, opts: SearchOptions = {}): SearchGroup[] {
    const hits = search(query, opts);
    const byCat = new Map<SearchCategory, SearchHit[]>();
    for (const h of hits) {
      const list = byCat.get(h.item.category);
      if (list) list.push(h);
      else byCat.set(h.item.category, [h]);
    }

    const hasQuery = Boolean((query || "").trim());
    const groups: SearchGroup[] = [];
    for (const cat of SEARCH_CATEGORIES) {
      const list = byCat.get(cat);
      if (list?.length) {
        groups.push({ category: cat, label: CATEGORY_LABELS[cat], items: list });
      }
    }
    // 有查询词时，按组内最高分排前面（让精准命中的题库或词汇置顶）
    if (hasQuery && groups.length > 1) {
      groups.sort((a, b) => {
        const sa = a.items[0]?.score ?? 0;
        const sb = b.items[0]?.score ?? 0;
        if (sb !== sa) return sb - sa;
        return SEARCH_CATEGORIES.indexOf(a.category) - SEARCH_CATEGORIES.indexOf(b.category);
      });
    }
    return groups;
  }

  return {
    get size() {
      return entries.length;
    },
    search,
    searchGrouped
  };
}

/** 将各域数据源归一化为统一 SearchItem[] */
export function buildIndexItems(sources: SearchSources): SearchItem[] {
  const out: SearchItem[] = [];

  if (sources.actions?.length) {
    out.push(...sources.actions);
  }
  if (sources.nav?.length) {
    out.push(...sources.nav);
  }

  // 阅读 · 听力篇目
  const albumTitleMap = new Map<string, string>();
  for (const a of sources.albums || []) {
    albumTitleMap.set(String(a.id), a.title);
  }
  for (const u of sources.units || []) {
    const isListen = u.channel === "listening";
    const albumTitle = u.albumId ? albumTitleMap.get(String(u.albumId)) || "" : "";
    const title = u.titleZh || u.title;
    const subParts = [u.titleZh && u.title !== u.titleZh ? u.title : "", albumTitle].filter(Boolean);
    out.push({
      id: `lib:${u.id}`,
      category: "library",
      title,
      subtitle: subParts.join(" · ") || (isListen ? "听力真题" : "阅读真题"),
      icon: isListen ? "head" : "book",
      badge: isListen ? "听力" : "阅读",
      to: `/exam/${u.id}`,
      keywords: [
        isListen ? "listening 听力" : "reading 阅读",
        u.title,
        u.titleZh || "",
        albumTitle
      ].filter(Boolean),
      meta: { unitId: u.id, channel: u.channel }
    });
  }

  // 写作题目
  for (const w of sources.writingUnits || []) {
    const isTask1 = /^task1/i.test(String(w.writingTaskType || ""));
    const badge = w.writingTaskTypeLabel || (isTask1 ? "Task 1" : "Task 2");
    const title = w.titleZh || w.title;
    out.push({
      id: `write:${w.id}`,
      category: "writing",
      title,
      subtitle: w.titleZh && w.title !== w.titleZh ? w.title : w.cardBodyText?.slice(0, 64) || "雅思写作题目",
      icon: "pen",
      badge,
      to: `/write/${w.id}`,
      keywords: ["writing 写作 作文", isTask1 ? "task1 小作文 图表" : "task2 大作文 议论文", w.title, w.titleZh || "", badge].filter(Boolean),
      meta: { unitId: w.id }
    });
  }

  // 口语话题
  for (const t of sources.speakingTopics || []) {
    const title = t.titleZh || t.title;
    const partLabel = t.part === 2 ? "Part 2&3" : "Part 1";
    out.push({
      id: `spk:${t.id}`,
      category: "speaking",
      title,
      subtitle: t.titleZh && t.title !== t.titleZh ? t.title : `${partLabel} 口语话题`,
      icon: "mic",
      badge: partLabel,
      to: `/speaking/t/${t.id}`,
      keywords: [
        "speaking 口语 话题",
        t.part === 2 ? "part2 part3 p2 p3 题卡" : "part1 p1",
        t.title,
        t.titleZh || "",
        ...(t.tags || [])
      ].filter(Boolean),
      meta: { topicId: t.id, part: t.part }
    });
  }

  // 词汇速查
  const vocabLimit = sources.maxVocab ?? 4000;
  const vocabList = sources.vocabEntries || [];
  const cap = Math.min(vocabList.length, vocabLimit);
  for (let i = 0; i < cap; i++) {
    const v = vocabList[i];
    if (!v?.headword) continue;
    const gloss = (v.senses || [])
      .slice(0, 2)
      .map((s) => `${s.partOfSpeech ? s.partOfSpeech + " " : ""}${s.zh}`)
      .filter(Boolean)
      .join("；");
    out.push({
      id: `vocab:${v.id || v.headword}`,
      category: "vocab",
      title: v.headword,
      subtitle: [v.phonetic || "", gloss].filter(Boolean).join("  ") || "雅思词汇",
      icon: "words",
      badge: v.ielts?.level || "词汇",
      to: `/vocab/words?q=${encodeURIComponent(v.headword)}`,
      keywords: [v.lemma || "", gloss].filter(Boolean),
      meta: { wordId: v.id, headword: v.headword }
    });
  }

  return out;
}

export interface LiveStoresSnapshot {
  lib?: { albums?: Album[]; units?: Record<string, AlbumUnits> } | null;
  spk?: { topics?: Topic[] } | null;
  vs?: { byId?: Record<string, Entry>; entries?: Record<string, Entry[]> } | null;
}

/**
 * 零网络开销读取当前内存中已加载的各域题库状态，构建实时 SearchItem[]。
 * 绝不在打开命令面板时额外发起任何网络请求，也不静态强绑定业务 Store，确保零首屏包体拖累。
 */
export function collectLiveSearchItems(
  stores: LiveStoresSnapshot,
  opts: {
    actions?: SearchItem[];
    nav?: SearchItem[];
    writingUnits?: WUnitRow[];
    maxVocab?: number;
  } = {}
): SearchItem[] {
  const albums = stores.lib?.albums ? toRaw(stores.lib.albums) : [];
  const rawUnitsMap = stores.lib?.units ? toRaw(stores.lib.units) : {};
  const units: UnitRow[] = [];
  for (const key of Object.keys(rawUnitsMap)) {
    const list = rawUnitsMap[key]?.list;
    if (Array.isArray(list)) {
      for (let i = 0; i < list.length; i++) units.push(list[i]);
    }
  }

  const speakingTopics = stores.spk?.topics ? toRaw(stores.spk.topics) : [];

  const rawById = stores.vs?.byId ? toRaw(stores.vs.byId) : {};
  const vocabEntries: Entry[] = Object.values(rawById);
  if (!vocabEntries.length && stores.vs?.entries) {
    const rawEntriesMap = toRaw(stores.vs.entries);
    for (const key of Object.keys(rawEntriesMap)) {
      const list = rawEntriesMap[key];
      if (Array.isArray(list)) {
        for (let i = 0; i < list.length; i++) vocabEntries.push(list[i]);
      }
    }
  }

  return buildIndexItems({
    actions: opts.actions,
    nav: opts.nav,
    albums,
    units,
    writingUnits: opts.writingUnits,
    speakingTopics,
    vocabEntries,
    maxVocab: opts.maxVocab
  });
}

/** 为命中标题/副标题生成高亮分段（优先连续子串，其次子序列） */
export function highlightMatches(text: string, query: string): HighlightPart[] {
  if (!text) return [];
  const q = (query || "").trim().toLowerCase();
  if (!q) return [{ text, hit: false }];

  const lower = text.toLowerCase();
  const tokens = q.split(/\s+/).filter(Boolean);
  const marks = new Uint8Array(text.length);

  for (const tok of tokens) {
    const idx = lower.indexOf(tok);
    if (idx >= 0) {
      for (let i = idx; i < idx + tok.length && i < text.length; i++) marks[i] = 1;
    } else if (/^[a-z0-9]+$/.test(tok) && tok.length >= 2) {
      let qi = 0;
      const positions: number[] = [];
      for (let hi = 0; hi < lower.length && qi < tok.length; hi++) {
        if (lower.charCodeAt(hi) === tok.charCodeAt(qi)) {
          positions.push(hi);
          qi++;
        }
      }
      if (qi === tok.length) {
        for (const p of positions) marks[p] = 1;
      }
    }
  }

  const parts: HighlightPart[] = [];
  let curHit = marks[0] === 1;
  let start = 0;
  for (let i = 1; i <= text.length; i++) {
    const hit = i < text.length ? marks[i] === 1 : !curHit;
    if (hit !== curHit || i === text.length) {
      parts.push({ text: text.slice(start, i), hit: curHit });
      start = i;
      curHit = hit;
    }
  }
  return parts;
}
