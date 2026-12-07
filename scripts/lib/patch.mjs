// 补丁的生成（diff → 字符串替换）与应用。只用 Node 内置模块。
//
// 每个被修改的原版文件对应 patches/<相对路径>.json：
//   { file, origSha256, patchedSha256, edits: [ ... ] }
// localapp: 用 SHA-256 锁定底稿，以 UTF-16 偏移定位修改，补丁里只记录替换文本。
// 继续支持旧格式的字符串定位。所有 edit 都在同一底稿上定位，结果用 patchedSha256 校验。
import crypto from "node:crypto";

export const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

export class PatchError extends Error {}

// ---------------------------------------------------------------- 应用
function locate(text, edit, file, idx) {
  const where = `${file} 第 ${idx + 1} 处修改`;
  if (Object.hasOwn(edit, "start")) {
    const { start, end } = edit;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > text.length) {
      throw new PatchError(`${where}：补丁范围无效`);
    }
    return { start, end };
  }
  const unique = (s, what) => {
    const i = text.indexOf(s);
    if (i === -1) throw new PatchError(`${where}：在原版文件里找不到${what}。原版版本不匹配（需要 0.9.23-rc.2）或文件已被改过。\n  定位串开头: ${JSON.stringify(s.slice(0, 80))}`);
    if (text.indexOf(s, i + 1) !== -1) throw new PatchError(`${where}：${what}在原版文件里出现不止一次，无法唯一定位。原版版本不匹配？`);
    return i;
  };
  if (typeof edit.find === "string") {
    const s = unique(edit.find, "原字符串");
    return { start: s, end: s + edit.find.length };
  }
  const s = unique(edit.from, "起始定位串");
  const t = unique(edit.to, "结束定位串");
  const end = t + edit.to.length;
  if (t < s || end - s !== edit.origLength) {
    throw new PatchError(`${where}：起止定位串之间的长度是 ${end - s}，应为 ${edit.origLength}。原版版本不匹配？`);
  }
  return { start: s, end };
}

export function applyEdits(text, patch) {
  const spans = patch.edits.map((e, i) => ({ ...locate(text, e, patch.file, i), replace: e.replace, i }));
  spans.sort((a, b) => a.start - b.start);
  for (let k = 1; k < spans.length; k++) {
    if (spans[k].start < spans[k - 1].end) throw new PatchError(`${patch.file}：第 ${spans[k - 1].i + 1} 与第 ${spans[k].i + 1} 处修改重叠`);
  }
  let out = "", pos = 0;
  for (const sp of spans) { out += text.slice(pos, sp.start) + sp.replace; pos = sp.end; }
  return out + text.slice(pos);
}

// buf: 原版文件内容 Buffer。返回改后的 Buffer；任何不一致都抛 PatchError。
export function applyPatch(buf, patch) {
  const got = sha256(buf);
  if (got !== patch.origSha256) {
    throw new PatchError(`${patch.file}：原版文件 sha256 不对（应为 ${patch.origSha256.slice(0, 12)}…，实际 ${got.slice(0, 12)}…）。只支持原版 0.9.23-rc.2。`);
  }
  const out = Buffer.from(applyEdits(buf.toString("utf8"), patch), "utf8");
  const res = sha256(out);
  if (res !== patch.patchedSha256) {
    throw new PatchError(`${patch.file}：打完补丁后 sha256 不对（应为 ${patch.patchedSha256.slice(0, 12)}…，实际 ${res.slice(0, 12)}…）`);
  }
  return out;
}

// ---------------------------------------------------------------- 生成
// 词法切分：标识符/数字、空白串、其余单个字符。
const tokenize = (s) => s.match(/[A-Za-z0-9_$]+|\s+|[\s\S]/gu) || [];

// Myers O(ND) 差分，返回 [{a0,a1,b0,b1}]（a、b 的 token 下标区间，左闭右开）。
function diffTokens(a, b) {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf), B = b.slice(pre, b.length - suf);
  const N = A.length, M = B.length, MAX = N + M;
  if (MAX === 0) return [];
  const off = MAX + 1;
  const v = new Int32Array(2 * MAX + 3);
  const trace = [];
  let D = -1;
  outer: for (let d = 0; d <= MAX; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < N && y < M && A[x] === B[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= N && y >= M) { trace.push(v.slice(off - d, off + d + 1)); D = d; break outer; }
    }
    trace.push(v.slice(off - d, off + d + 1));
  }
  // 回溯，得到逐个 token 的增删
  const ops = []; // [type, ai, bi]  type: 'd' 删 A[ai]，'i' 插 B[bi]
  let x = N, y = M;
  for (let d = D; d > 0; d--) {
    const prev = trace[d - 1]; // k ∈ [-(d-1), d-1]，下标 k+d-1
    const k = x - y;
    const pv = (kk) => prev[kk + d - 1];
    const down = k === -d || (k !== d && pv(k - 1) < pv(k + 1));
    const pk = down ? k + 1 : k - 1;
    const px = pv(pk), py = px - pk;
    if (down) ops.push(["i", px, py]); else ops.push(["d", px, py]);
    x = px; y = py;
  }
  ops.reverse();
  // 合并成区间（按 A 的位置）
  const hunks = [];
  let cur = null;
  for (const [t, ai, bi] of ops) {
    // 在 op 之前 A 的位置是 ai，B 的位置是 bi
    if (cur && ai === cur.a1 && bi === cur.b1) {
      if (t === "d") cur.a1++; else cur.b1++;
    } else {
      cur = { a0: ai, a1: ai + (t === "d" ? 1 : 0), b0: bi, b1: bi + (t === "i" ? 1 : 0) };
      hunks.push(cur);
    }
  }
  return hunks.map((h) => ({ a0: h.a0 + pre, a1: h.a1 + pre, b0: h.b0 + pre, b1: h.b1 + pre }));
}

// localapp: 生成只含新增文本的偏移补丁，应用自检须逐字节还原目标。
export function makePatch(file, origBuf, modBuf) {
  const orig = origBuf.toString("utf8"), mod = modBuf.toString("utf8");
  if (!Buffer.from(orig, "utf8").equals(origBuf) || !Buffer.from(mod, "utf8").equals(modBuf)) {
    throw new PatchError(`${file}：不是合法 UTF-8 文本，不能生成补丁`);
  }
  const originalTokens = tokenize(orig), modifiedTokens = tokenize(mod);
  const offsets = (tokens) => {
    const starts = [0];
    for (const token of tokens) starts.push(starts.at(-1) + token.length);
    return starts;
  };
  const originalOffsets = offsets(originalTokens), modifiedOffsets = offsets(modifiedTokens);
  const edits = diffTokens(originalTokens, modifiedTokens).map(({ a0, a1, b0, b1 }) => ({
    start: originalOffsets[a0], end: originalOffsets[a1],
    replace: mod.slice(modifiedOffsets[b0], modifiedOffsets[b1])
  }));
  const patch = { file, origSha256: sha256(origBuf), patchedSha256: sha256(modBuf), edits };
  if (!applyPatch(origBuf, patch).equals(modBuf)) throw new PatchError(`${file}：补丁自检失败`);
  return patch;
}
