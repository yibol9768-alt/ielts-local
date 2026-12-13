import test from "node:test";
import assert from "node:assert/strict";
import { cleanUnitTitles, stripVersion } from "../titles.js";

test("去掉篇名里的版本后缀", () => {
  assert.equal(stripVersion("记忆冠军（版本二）"), "记忆冠军");
  assert.equal(stripVersion("伏尼契手稿（版本二）（另一套题）"), "伏尼契手稿（另一套题）");
  assert.equal(stripVersion("The Voynich Manuscript V2"), "The Voynich Manuscript");
  assert.equal(stripVersion("Memory Champions (V2)"), "Memory Champions");
  assert.equal(stripVersion("Saving The Skink V2 (Test 3)"), "Saving The Skink (Test 3)");
  // 不误伤正常标题
  assert.equal(stripVersion("Vitamin V and the V8 engine"), "Vitamin V and the V8 engine");
  assert.equal(stripVersion("剑桥雅思 18 Test 2"), "剑桥雅思 18 Test 2");
});

test("成对的版本一/版本二去后缀后不重名，第二篇写第 2 套题", () => {
  const units = cleanUnitTitles([
    { id: "b", title: "铅笔的历史（版本二）" },
    { id: "a", title: "铅笔的历史（版本一）" },
    { id: "c", title: "记忆冠军（版本二）" },
    { id: "d", title: "茶叶简史" },
    { id: "e", title: "茶叶简史" },
    { id: "g", title: "伏尼契手稿（版本二）（另一套题）" },
    { id: "f", title: "伏尼契手稿（版本一）（另一套题）" },
    { id: "h", title: "动物学习（另一套题）" }
  ]);
  assert.deepEqual(units.map((u) => [u.id, u.title]), [
    ["b", "铅笔的历史（第 2 套题）"], ["a", "铅笔的历史"], ["c", "记忆冠军"], ["d", "茶叶简史"], ["e", "茶叶简史"],
    ["g", "伏尼契手稿（第 2 套题）"], ["f", "伏尼契手稿"], ["h", "动物学习（另一套题）"]
  ]);
  for (const u of units) assert.doesNotMatch(u.title, /版本|V\d/);
});
