// 句子结构的离线粗拆（规则法，不联网、不调模型）：主干（主语 / 谓语 / 宾语或表语）、从句、并列分句、修饰成分。
// 只按引导词、标点和一个小动词表判断，长难句会有错，界面上标明“自动拆解 · 仅供参考”。
import { tokenize, type Tok } from "./text";

export type Role = "S" | "V" | "O" | "C" | "A" | "SUB" | "CO";
export interface Seg { s: number; e: number; role: Role; label: string }
export interface Breakdown { segs: Seg[]; passive: boolean; ok: boolean }
export const ROLE_NAME: Record<Role, string> = { S: "主语", V: "谓语", O: "宾语", C: "表语", A: "修饰", SUB: "从句", CO: "并列分句" };

const AUX = new Set("am is are was were be been being has have had do does did can could will would may might must shall should".split(" "));
const BE = new Set("am is are was were be been being".split(" "));
const LINK = new Set([...BE, "become", "becomes", "became", "seem", "seems", "seemed", "appear", "appears", "appeared", "remain", "remains", "remained", "look", "looks", "looked", "sound", "sounds", "feel", "feels", "felt", "prove", "proves", "proved"]);
const ADVS = new Set("not never also often still already always usually now just even only rarely generally largely increasingly mainly typically actually really simply then thus therefore further first n't".split(" "));
const DET = new Set("the a an this that these those its their his her our my your some any each every no many much more most such of to in on at for with by from as".split(" "));
const PRON = new Set("i we you they he she it people who which that there one".split(" "));
const IRREG = new Set("found made became took gave began showed shown seems means meant led held saw knew thought brought grew rose fell kept left lost paid put ran said sent set spent stood told understood went won wrote got gets makes takes gives shows suggests suggested argues argued claims claimed believes believed involves involved remains provides provided requires required allows allowed helps helped tends tended needs needed lies lay leads include includes included considered developed produced reported described used uses known called built written taken given seen done grown shown brought bought caught taught sold spread cut hit set".split(" "));
const BASEV = new Set("argue suggest show believe think know claim find say indicate mean need seem appear include require become remain provide make take give tend help allow lead involve depend rely affect determine increase reduce use create develop produce consider explain describe reveal predict start begin continue fail try seem come go turn change grow".split(" "));
const ADV_SUB: Record<string, string> = {
  because: "原因状语从句", although: "让步状语从句", though: "让步状语从句", whereas: "对比状语从句", while: "时间/对比状语从句",
  unless: "条件状语从句", if: "条件状语从句", when: "时间状语从句", whenever: "时间状语从句", once: "时间状语从句",
  until: "时间状语从句", since: "原因/时间状语从句", before: "时间状语从句", after: "时间状语从句", as: "原因/时间状语从句", wherever: "地点状语从句"
};
const MULTI_SUB: [string[], string][] = [
  [["so", "that"], "目的/结果状语从句"], [["even", "though"], "让步状语从句"], [["even", "if"], "让步状语从句"], [["as", "if"], "方式状语从句"],
  [["as", "soon", "as"], "时间状语从句"], [["in", "order", "that"], "目的状语从句"], [["provided", "that"], "条件状语从句"], [["now", "that"], "原因状语从句"], [["given", "that"], "原因状语从句"]
];
const REL = new Set(["which", "who", "whom", "whose"]);
const NOUN_CL = new Set(["whether", "what", "how", "why"]);
const SAY = /^(say|says|said|believe[sd]?|show[sn]?|showed|suggest(s|ed)?|f(ou|i)nd(s)?|argue[sd]?|claim(s|ed)?|think(s)?|thought|know[sn]?|knew|indicate[sd]?|report(s|ed)?|mean[st]?|ensure[sd]?|reali[sz]e[sd]?|note[sd]?|reveal(s|ed)?|demonstrate[sd]?|assume[sd]?|estimate[sd]?|conclude[sd]?|predict(s|ed)?|notice[sd]?|explain(s|ed)?|state[sd]?|agree[sd]?|recogni[sz]e[sd]?|hope[sd]?|fear[sd]?|admit(s|ted)?|prove[sd]?|is|was|are|were|clear|likely|possible|true|evident|important|fact|idea|view|evidence|hypothesis|belief)$/;
const PREP = new Set("in on at by for with from during through over under across within without between among despite towards toward into onto upon about against along around beyond like via per unlike throughout besides except following regarding concerning alongside amid".split(" "));
const COORD = new Set(["and", "but", "or", "yet", "so", "while"]);
// 不规则过去分词：“, commonly known as salt,”“, called …,” 这类插在逗号之间的分词短语
const PART = new Set("known called built written taken given seen done grown shown made found held led kept brought bought caught taught sold spread born worn drawn named described".split(" "));
// 句首能作状语的开头：介词、不定式、分词、-ly 副词、常见的句首副词；名词开头的“X, …,” 多是主语 + 同位语，不当状语
const LEAD_ADV = new Set("however therefore thus today yesterday recently historically traditionally nowadays meanwhile consequently furthermore moreover nevertheless nonetheless instead finally initially eventually similarly likewise overall originally later earlier still yet once".split(" "));

type PosOf = (low: string) => string[] | null;
function verbish(t: Tok[], i: number, posOf: PosOf): boolean {
  const w = t[i].low, prev = t[i - 1]?.low || "";
  if (AUX.has(w)) return true;
  if (["who", "which", "that"].includes(prev) && !DET.has(w) && !PREP.has(w) && (BASEV.has(w) || IRREG.has(w) || /[a-z]{2,}(s|ed)$/.test(w) || !!posOf(w)?.some((p) => /^v/.test(p)))) return true; // 关系代词后的动词
  if (DET.has(prev)) return false; // the/a/of/to + 词：名词或不定式
  if (IRREG.has(w)) return true;
  const pos = posOf(w);
  const isV = !!pos && pos.some((p) => /^v/.test(p));
  if (/[a-z]{3,}ed$/.test(w) && (isV || !pos)) return true;
  if (isV && (PRON.has(prev) || /s$/.test(w))) return true;
  const base = BASEV.has(w) || (/s$/.test(w) && BASEV.has(w.slice(0, -1))) || (/ed$/.test(w) && (BASEV.has(w.slice(0, -2)) || BASEV.has(w.slice(0, -1))));
  if (base && !DET.has(prev)) return true;
  return false;
}
/** 从 i 开始的谓语动词组（助动词 + 副词 + 实义动词） */
function verbGroup(t: Tok[], i: number, posOf: PosOf): number {
  let j = i;
  while (j + 1 < t.length) {
    const n = t[j + 1].low;
    if (AUX.has(n) || ADVS.has(n)) { j++; continue; }
    if (AUX.has(t[j].low) && (/[a-z]{2,}(ed|en|ing)$/.test(n) || IRREG.has(n) || (posOf(n) || []).some((p) => /^v/.test(p)))) { j++; continue; }
    break;
  }
  return j;
}

export function analyze(text: string, posOf: PosOf = () => null): Breakdown {
  const t = tokenize(text);
  const n = t.length;
  if (n < 3) return { segs: [], passive: false, ok: false };
  const role: (Role | null)[] = Array(n).fill(null);
  const label: string[] = Array(n).fill("");
  const gap = (a: number, b: number) => text.slice(t[a].e, t[b].s); // 两个词之间的标点/空格
  const commaAfter = (i: number) => i + 1 < n && /[,;:—–]/.test(gap(i, i + 1));
  const commaBefore = (i: number) => i > 0 && /[,;:—–(]/.test(gap(i - 1, i));
  const nextBreak = (i: number) => { let j = i; while (j < n - 1 && !commaAfter(j)) j++; return j; };
  const mark = (a: number, b: number, r: Role, l: string) => { for (let k = a; k <= b && k < n; k++) if (!role[k]) { role[k] = r; label[k] = l; } };
  const hasVerbWithin = (a: number, b: number) => { for (let k = a; k <= Math.min(b, n - 1); k++) if (verbish(t, k, posOf)) return true; return false; };

  // 1. 从句与并列分句
  for (let i = 0; i < n; i++) {
    if (role[i]) continue;
    const w = t[i].low;
    let lab = "", len = 1;
    for (const [seq, l] of MULTI_SUB) if (seq.every((x, k) => t[i + k]?.low === x)) { lab = l; len = seq.length; break; }
    if (!lab && ADV_SUB[w] && (w !== "as" || i === 0 || commaBefore(i)) && hasVerbWithin(i + 1, nextBreak(i))) lab = ADV_SUB[w];
    if (!lab && REL.has(w) && i > 0) lab = "定语从句";
    if (!lab && (w === "where" || w === "when") && i > 0 && commaBefore(i)) lab = "非限制性定语从句";
    if (!lab && NOUN_CL.has(w) && i > 0 && hasVerbWithin(i + 1, nextBreak(i))) lab = "名词性从句";
    if (!lab && w === "that" && i > 0) {
      let p = t[i - 1].low;
      if (commaBefore(i) && i > 1 && /^(therefore|however|thus|perhaps|indeed|then)$/.test(p)) p = t[i - 2].low; // likely, therefore, that …
      if (SAY.test(p)) lab = "名词性从句（宾语/表语）";
      else if (p === "so" || p === "such") lab = "结果状语从句";
      else if (!DET.has(p) && !AUX.has(p) && hasVerbWithin(i + 1, Math.min(n - 1, i + 6))) lab = "定语从句";
    }
    if (!lab && i === 0 && w === "that" && hasVerbWithin(1, n - 1)) lab = "主语从句";
    if (!lab && COORD.has(w) && i > 1 && commaBefore(i) && hasVerbWithin(i + 1, Math.min(nextBreak(i), i + 7)) && !verbish(t, i + 1, posOf)) {
      mark(i, nextBreak(i), "CO", "并列分句"); continue;
    }
    if (!lab && ["and", "but", "or"].includes(w) && i > 1 && commaBefore(i) && verbish(t, i + 1, posOf)) { mark(i, nextBreak(i), "CO", "并列谓语"); i = nextBreak(i); continue; }
    if (!lab && i > 0 && /;/.test(gap(i - 1, i))) { mark(i, nextBreak(i), "CO", "并列分句"); continue; }
    if (!lab) continue;
    // 从句的结束：遇到逗号；或在主句谓语还没出现时（主语里套的限定性从句）遇到第二个谓语
    let end = nextBreak(i);
    const mainVerbSeen = role.slice(0, i).some((r) => r === "V") || t.slice(0, i).some((_, k) => !role[k] && verbish(t, k, posOf));
    if (!mainVerbSeen && !commaBefore(i) && i > 0) {
      let k = i + len, v1 = -1;
      for (; k <= end; k++) if (verbish(t, k, posOf)) { v1 = verbGroup(t, k, posOf); break; }
      if (v1 >= 0) for (let m = v1 + 2; m <= end; m++) if (verbish(t, m, posOf) && !/ing$/.test(t[m].low)) { end = m - 1; break; }
    }
    mark(i, end, "SUB", lab);
    i = end;
  }
  // 2. 句首修饰（介词短语 / 分词 / 不定式 / 副词，到第一个逗号为止，且其中没有谓语）与插入语
  const leadsAdv = (w: string) => PREP.has(w) || !!ADV_SUB[w] || PART.has(w) || w === "born" || w === "back" || w === "to" || /[a-z]{2,}(ing|ed|ly)$/.test(w) || LEAD_ADV.has(w) || ADVS.has(w) || /^\d/.test(w);
  // 句首从句（When/Where/Although … ,）：到第一个逗号为止整段算从句
  if (!role[0] && (ADV_SUB[t[0].low] || t[0].low === "where") && t[0].low !== "as" && nextBreak(0) < n - 1 && hasVerbWithin(1, nextBreak(0)))
    mark(0, nextBreak(0), "SUB", ADV_SUB[t[0].low] || "地点状语从句");
  // “The largest of all venues, it delivers …”：逗号后紧跟代词主语，前面没有谓语的一段是前置修饰
  const lead0 = nextBreak(0);
  const fronted = lead0 < n - 2 && /^(it|they|he|she|we|i|you|this|these)$/.test(t[lead0 + 1].low) && !hasVerbWithin(0, lead0);
  if (!role[0] && (leadsAdv(t[0].low) || fronted)) {
    const b = nextBreak(0);
    if (b < n - 1 && b <= 14 && !t.slice(0, b + 1).some((_, k) => verbish(t, k, posOf) && !/(ing|ed)$/.test(t[k].low)))
      mark(0, b, "A", PREP.has(t[0].low) || /^(as|after|before|since|until)$/.test(t[0].low) ? "状语（介词短语）" : ADV_SUB[t[0].low] ? ADV_SUB[t[0].low] : t[0].low === "to" ? "状语（不定式）" : /ing$/.test(t[0].low) ? "状语（现在分词）" : /ed$/.test(t[0].low) || PART.has(t[0].low) || t[0].low === "born" ? "状语（过去分词）" : "状语");
  }
  for (let i = 1; i < n; i++) {
    if (role[i] || !commaBefore(i)) continue;
    const w = t[i].low;
    const nx = t[i + 1]?.low || "";
    // 插入的过去分词短语：“, known as …,” 或 “, commonly known as …,”
    // 只认主句谓语之前、两个逗号之间的插入（“Richard Green, built …” 里的 built 是谓语，不算）
    const partic = !AUX.has(t[i - 1].low) && (PART.has(w) || (/[a-z]{2,}ly$/.test(w) && PART.has(nx)))
      && nextBreak(i) < n - 1 && !t.slice(0, i).some((_, k) => !role[k] && verbish(t, k, posOf));
    if (PREP.has(w) || /^(however|for|including|such|particularly|especially|for example|in fact|of course)$/.test(w) || (/[a-z]{3,}(ing|ed)$/.test(w) && !AUX.has(t[i - 1].low)) || partic) {
      const b = nextBreak(i);
      if (!hasVerbWithin(i + 1, b) || /ing|ed$/.test(w) || partic) { mark(i, b, "A", partic ? "修饰（过去分词短语）" : PREP.has(w) ? "状语（介词短语）" : /ing$/.test(w) ? "修饰（分词短语）" : /ed$/.test(w) ? "修饰（过去分词短语）" : "插入语"); i = b; }
    }
  }
  // 3. 主干：剩下的词里找第一个谓语
  const free = t.map((_, k) => k).filter((k) => !role[k]);
  let vi = free.find((k) => verbish(t, k, posOf) && !(k > 0 && t[k - 1].low === "to"));
  let passive = false;
  if (vi != null) {
    const ve = verbGroup(t, vi, posOf);
    const grp = t.slice(vi, ve + 1).map((x) => x.low);
    const lastV = grp[grp.length - 1];
    passive = grp.some((x) => BE.has(x)) && !BE.has(lastV) && (/(ed|en|wn)$/.test(lastV) || IRREG.has(lastV));
    let vs = vi; while (vs > 0 && !role[vs - 1] && ADVS.has(t[vs - 1].low)) vs--; // scholars now argue：副词归到谓语
    mark(vs, ve, "V", passive ? "谓语（被动）" : "谓语");
    for (const k of free) if (k < vi && !role[k]) mark(k, k, "S", "主语");
    const link = grp.some((x) => LINK.has(x)) && !passive;
    let k = ve + 1, objLen = 0;
    while (k < n && !role[k]) {
      if (k > ve + 1 && commaBefore(k)) {
        // 宾语/表语是逗号隔开的并列名词（settlement, diet and commerce）：接着算进来
        const b = nextBreak(k), seg = t.slice(k, Math.min(b, k + 4) + 1).map((x) => x.low);
        if (!(seg.includes("and") || seg.includes("or")) || COORD.has(t[k].low) || PREP.has(t[k].low) || hasVerbWithin(k, b)) break;
      }
      if (objLen >= 2 && (PREP.has(t[k].low) || ADV_SUB[t[k].low]) && t[k].low !== "of") break;
      mark(k, k, link ? "C" : passive ? "A" : "O", link ? "表语" : passive ? "状语" : "宾语");
      objLen++; k++;
    }
    for (const q of free) if (!role[q]) mark(q, q, "A", "状语");
  }
  // 4. 合并相邻同类词为片段
  const segs: Seg[] = [];
  for (let i = 0; i < n; i++) {
    const r = role[i]; if (!r) continue;
    const last = segs[segs.length - 1];
    if (last && last.role === r && last.label === label[i] && (i === 0 || role[i - 1] === r)) last.e = t[i].e;
    else segs.push({ s: t[i].s, e: t[i].e, role: r, label: label[i] });
  }
  return { segs, passive, ok: segs.some((x) => x.role === "V") };
}
