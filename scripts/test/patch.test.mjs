// 补丁引擎单元测试：scripts/lib/patch.mjs。
// 运行：node --test scripts/test/（check-all.sh 会调用）。
import test from "node:test";
import assert from "node:assert/strict";
import { applyEdits, applyPatch, makePatch, PatchError, sha256 } from "../lib/patch.mjs";

const utf8 = (text) => Buffer.from(text, "utf8");

test("makePatch → applyPatch 逐字节还原修改后的文件", () => {
  const orig = utf8('const name = "旧标题";\nfunction sum(a, b) {\n  return a + b;\n}\n');
  const mod = utf8('const name = "新标题";\nfunction sum(a, b) {\n  return a + b;\n}\nexport const version = 2;\n');
  const patch = makePatch("demo.js", orig, mod);
  assert.equal(patch.file, "demo.js");
  assert.equal(patch.origSha256, sha256(orig));
  assert.equal(patch.patchedSha256, sha256(mod));
  assert.ok(patch.edits.length >= 1, "至少应生成一处修改");
  assert.deepEqual(applyPatch(orig, patch), mod);
});

test("没有改动时生成空补丁，应用结果不变", () => {
  const orig = utf8("alpha\nbeta\n");
  const patch = makePatch("same.js", orig, orig);
  assert.equal(patch.edits.length, 0);
  assert.deepEqual(applyPatch(orig, patch), orig);
});

test("原版内容与补丁记录不符时抛 PatchError", () => {
  const orig = utf8("one\ntwo\n");
  const patch = makePatch("x.js", orig, utf8("one\ntwo\nthree\n"));
  assert.throws(() => applyPatch(utf8("one\ntwo\nchanged\n"), patch), PatchError);
  assert.throws(() => applyPatch(utf8("one\ntwo\nchanged\n"), patch), /sha256 不对/);
});

test("打完补丁的哈希与记录不符时抛 PatchError", () => {
  const orig = utf8("hello\n");
  const patch = { file: "h.js", origSha256: sha256(orig), patchedSha256: "0".repeat(64), edits: [] };
  assert.throws(() => applyPatch(orig, patch), /打完补丁后 sha256 不对/);
});

test("非 UTF-8 的二进制文件不能生成补丁", () => {
  assert.throws(() => makePatch("blob.bin", Buffer.from([0xff, 0xfe, 0x00]), utf8("text")), PatchError);
  assert.throws(() => makePatch("blob.bin", utf8("text"), Buffer.from([0xff, 0xfe, 0x00])), /不是合法 UTF-8/);
});

test("重叠的修改会被拒绝", () => {
  const patch = { file: "overlap.js", edits: [
    { start: 0, end: 4, replace: "AB" },
    { start: 2, end: 6, replace: "CD" },
  ] };
  assert.throws(() => applyEdits("0123456789", patch), /重叠/);
});

test("越界的修改范围会被拒绝", () => {
  const patch = { file: "range.js", edits: [{ start: 3, end: 99, replace: "x" }] };
  assert.throws(() => applyEdits("0123456789", patch), /补丁范围无效/);
});

test("字符串定位串必须唯一", () => {
  const twice = { file: "dup.js", edits: [{ find: "X", replace: "Y" }] };
  assert.throws(() => applyEdits("aXbXc", twice), /不止一次/);
  const missing = { file: "miss.js", edits: [{ find: "NOPE", replace: "Y" }] };
  assert.throws(() => applyEdits("abc", missing), /找不到/);
  assert.equal(applyEdits("aXb", { file: "ok.js", edits: [{ find: "X", replace: "Y" }] }), "aYb");
});

test("多个修改按位置顺序应用，字符长度变化不影响后续定位", () => {
  const patch = { file: "multi.js", edits: [
    { find: "AA", replace: "AAAAAA" },
    { find: "BB", replace: "B" },
  ] };
  assert.equal(applyEdits("x AA y BB z", patch), "x AAAAAA y B z");
});
