// localapp: 本地后端 Range（拖音频进度条依赖）的单元测试：解析 + 真实 HTTP 服务器上的 206/416/200/HEAD。
// 直接跑：node --test dist-electron/main/test/httprange.test.mjs
import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { parseByteRange, sendBytes } from "../httpRange.js";

test("parseByteRange：常见写法", () => {
  assert.equal(parseByteRange(undefined, 100), null);
  assert.equal(parseByteRange("", 100), null);
  assert.equal(parseByteRange("items=0-1", 100), null);
  assert.equal(parseByteRange("bytes=0-1,5-6", 100), null); // 多段不支持 → 整个返回
  assert.equal(parseByteRange("bytes=-", 100), null);
  assert.deepEqual(parseByteRange("bytes=0-", 100), { start: 0, end: 99 });
  assert.deepEqual(parseByteRange("bytes=10-19", 100), { start: 10, end: 19 });
  assert.deepEqual(parseByteRange(" bytes=90-500 ", 100), { start: 90, end: 99 }); // 末尾越界夹到 size-1
  assert.deepEqual(parseByteRange("bytes=-10", 100), { start: 90, end: 99 });
  assert.deepEqual(parseByteRange("bytes=-500", 100), { start: 0, end: 99 });
  assert.deepEqual(parseByteRange("bytes=99-99", 100), { start: 99, end: 99 });
});
test("parseByteRange：不可满足 → 416", () => {
  assert.deepEqual(parseByteRange("bytes=100-", 100), { unsatisfiable: true });
  assert.deepEqual(parseByteRange("bytes=20-10", 100), { unsatisfiable: true });
  assert.deepEqual(parseByteRange("bytes=-0", 100), { unsatisfiable: true });
  assert.deepEqual(parseByteRange("bytes=0-", 0), { unsatisfiable: true });
});

test("sendBytes：真实 HTTP 往返", async (t) => {
  const data = Buffer.from([...Array(256).keys()]);
  const srv = http.createServer((req, res) => sendBytes(req, res, { "Content-Type": "audio/webm" }, data));
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => srv.close());
  const u = `http://127.0.0.1:${srv.address().port}/a`;
  let r = await fetch(u);
  assert.equal(r.status, 200); assert.equal(r.headers.get("accept-ranges"), "bytes"); assert.equal((await r.arrayBuffer()).byteLength, 256);
  r = await fetch(u, { headers: { Range: "bytes=10-19" } });
  assert.equal(r.status, 206); assert.equal(r.headers.get("content-range"), "bytes 10-19/256"); assert.equal(r.headers.get("content-length"), "10");
  assert.deepEqual([...new Uint8Array(await r.arrayBuffer())], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  r = await fetch(u, { headers: { Range: "bytes=-6" } });
  assert.equal(r.status, 206); assert.equal(r.headers.get("content-range"), "bytes 250-255/256");
  r = await fetch(u, { headers: { Range: "bytes=300-" } });
  assert.equal(r.status, 416); assert.equal(r.headers.get("content-range"), "bytes */256"); await r.arrayBuffer();
  r = await fetch(u, { method: "HEAD" });
  assert.equal(r.status, 200); assert.equal(r.headers.get("content-length"), "256"); assert.equal(r.headers.get("accept-ranges"), "bytes");
  r = await fetch(u, { method: "HEAD", headers: { Range: "bytes=0-99" } });
  assert.equal(r.status, 206); assert.equal(r.headers.get("content-length"), "100"); assert.equal((await r.arrayBuffer()).byteLength, 0);
});
