// localapp: 题包用的流式 zip 读写（无第三方依赖，支持 ZIP64，大文件不进内存）。
// 写：本地文件头先写占位，数据流式写入（边写边算 CRC32/SHA-256），写完用定位写回填 CRC 和大小。
// 读：从中央目录取条目，按条目流式解出（store 或 deflate）。
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { pipeline } from "node:stream/promises";
import { pipeline as pipe } from "node:stream";
import { Transform, Readable, Writable } from "node:stream";

const SIG_LOCAL = 0x04034b50, SIG_CENTRAL = 0x02014b50, SIG_EOCD = 0x06054b50, SIG_Z64_EOCD = 0x06064b50, SIG_Z64_LOC = 0x07064b50;
const MAX32 = 0xffffffff, MAX16 = 0xffff;
const crc32 = zlib.crc32; // Node ≥ 22.2
// localapp: 解压上限（防写盘/内存炸弹）。条目一律按中央目录声明的大小截断；调用方可再给更小的上限（如清单里的 size）。
export const ZIP_LIMITS = Object.freeze({
  maxEntries: 200_000,
  maxCentralDir: 64 * 1024 * 1024,
  maxRatio: 200,               // 单条目解压/压缩比上限（> 1 MiB 的条目才检查；真实题包最高约 13）
  ratioFloor: 1024 * 1024,
  maxBuffer: 512 * 1024 * 1024 // readBuffer 读进内存的上限
});

function dosTime(d = new Date()) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}
function checkName(name) {
  const n = String(name).replace(/\\/g, "/");
  if (!n || n.startsWith("/") || n.split("/").some((p) => p === ".." || p === "") || /[\0]/.test(n)) throw new Error(`非法的包内路径：${name}`);
  return n;
}

export class ZipWriter {
  constructor(outPath) {
    this.outPath = outPath;
    this.entries = [];
    this.offset = 0;
  }
  async open() {
    await fsp.mkdir(path.dirname(this.outPath), { recursive: true });
    this.fh = await fsp.open(this.outPath, "w");
  }
  async #write(buf) { await this.fh.write(buf, 0, buf.length, this.offset); this.offset += buf.length; }
  // 写入一个条目；source 为 Buffer/字符串 或 文件路径（{file}）。返回 {size, sha256}
  async add(name, source, { compress = true } = {}) {
    name = checkName(name);
    const nameBuf = Buffer.from(name, "utf8");
    const isFile = source && typeof source === "object" && !Buffer.isBuffer(source) && source.file;
    const knownSize = isFile ? (await fsp.stat(source.file)).size : Buffer.byteLength(source);
    const method = compress ? 8 : 0;
    const needZ64 = knownSize >= MAX32 - 1024; // 本条目可能超 4GB
    const { time, date } = dosTime();
    const headerOffset = this.offset;
    const extra = needZ64 ? Buffer.alloc(20) : Buffer.alloc(0);
    if (needZ64) { extra.writeUInt16LE(0x0001, 0); extra.writeUInt16LE(16, 2); }
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(SIG_LOCAL, 0); lh.writeUInt16LE(needZ64 ? 45 : 20, 4); lh.writeUInt16LE(0x0800, 6); // UTF-8 文件名
    lh.writeUInt16LE(method, 8); lh.writeUInt16LE(time, 10); lh.writeUInt16LE(date, 12);
    lh.writeUInt16LE(nameBuf.length, 26); lh.writeUInt16LE(extra.length, 28);
    await this.#write(Buffer.concat([lh, nameBuf, extra]));
    const dataStart = this.offset;
    let crc = 0, usize = 0;
    const hash = crypto.createHash("sha256");
    const self = this;
    const tap = new Transform({ transform(chunk, _e, cb) { crc = crc32(chunk, crc); usize += chunk.length; hash.update(chunk); cb(null, chunk); } });
    const sink = new Writable({
      async write(chunk, _e, cb) { try { await self.#write(chunk); cb(); } catch (e) { cb(e); } }
    });
    const src = isFile ? fs.createReadStream(source.file, { highWaterMark: 1 << 20 }) : Readable.from([Buffer.from(source)]);
    if (compress) await pipeline(src, tap, zlib.createDeflateRaw({ level: 6 }), sink);
    else await pipeline(src, tap, sink);
    const csize = this.offset - dataStart;
    // 回填本地头
    const fix = Buffer.alloc(12);
    fix.writeUInt32LE(crc >>> 0, 0);
    fix.writeUInt32LE(needZ64 ? MAX32 : csize, 4); fix.writeUInt32LE(needZ64 ? MAX32 : usize, 8);
    await this.fh.write(fix, 0, 12, headerOffset + 14);
    if (needZ64) {
      const z = Buffer.alloc(16); z.writeBigUInt64LE(BigInt(usize), 0); z.writeBigUInt64LE(BigInt(csize), 8);
      await this.fh.write(z, 0, 16, headerOffset + 30 + nameBuf.length + 4);
    }
    const sha256 = hash.digest("hex");
    this.entries.push({ nameBuf, method, time, date, crc: crc >>> 0, csize, usize, offset: headerOffset });
    return { size: usize, sha256 };
  }
  async close() {
    const cdStart = this.offset;
    for (const e of this.entries) {
      const z = [];
      if (e.usize >= MAX32) z.push(BigInt(e.usize));
      if (e.csize >= MAX32) z.push(BigInt(e.csize));
      if (e.offset >= MAX32) z.push(BigInt(e.offset));
      const extra = Buffer.alloc(z.length ? 4 + 8 * z.length : 0);
      if (z.length) { extra.writeUInt16LE(0x0001, 0); extra.writeUInt16LE(8 * z.length, 2); z.forEach((v, i) => extra.writeBigUInt64LE(v, 4 + 8 * i)); }
      const ch = Buffer.alloc(46);
      ch.writeUInt32LE(SIG_CENTRAL, 0); ch.writeUInt16LE(z.length ? 45 : 20, 4); ch.writeUInt16LE(z.length ? 45 : 20, 6);
      ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(e.method, 10); ch.writeUInt16LE(e.time, 12); ch.writeUInt16LE(e.date, 14);
      ch.writeUInt32LE(e.crc, 16); ch.writeUInt32LE(Math.min(e.csize, MAX32), 20); ch.writeUInt32LE(Math.min(e.usize, MAX32), 24);
      ch.writeUInt16LE(e.nameBuf.length, 28); ch.writeUInt16LE(extra.length, 30);
      ch.writeUInt32LE(Math.min(e.offset, MAX32), 42);
      await this.#write(Buffer.concat([ch, e.nameBuf, extra]));
    }
    const cdSize = this.offset - cdStart;
    const count = this.entries.length;
    const z64 = count >= MAX16 || cdStart >= MAX32 || cdSize >= MAX32;
    if (z64) {
      const z64Start = this.offset;
      const r = Buffer.alloc(56);
      r.writeUInt32LE(SIG_Z64_EOCD, 0); r.writeBigUInt64LE(44n, 4); r.writeUInt16LE(45, 12); r.writeUInt16LE(45, 14);
      r.writeBigUInt64LE(BigInt(count), 24); r.writeBigUInt64LE(BigInt(count), 32); r.writeBigUInt64LE(BigInt(cdSize), 40); r.writeBigUInt64LE(BigInt(cdStart), 48);
      const loc = Buffer.alloc(20);
      loc.writeUInt32LE(SIG_Z64_LOC, 0); loc.writeBigUInt64LE(BigInt(z64Start), 8); loc.writeUInt32LE(1, 16);
      await this.#write(Buffer.concat([r, loc]));
    }
    const eo = Buffer.alloc(22);
    eo.writeUInt32LE(SIG_EOCD, 0);
    eo.writeUInt16LE(Math.min(count, MAX16), 8); eo.writeUInt16LE(Math.min(count, MAX16), 10);
    eo.writeUInt32LE(Math.min(cdSize, MAX32), 12); eo.writeUInt32LE(Math.min(cdStart, MAX32), 16);
    await this.#write(eo);
    await this.fh.close();
  }
}

export class ZipReader {
  constructor(file) { this.file = file; }
  async open() {
    this.fh = await fsp.open(this.file, "r");
    const { size } = await this.fh.stat();
    this.size = size;
    const tailLen = Math.min(size, 65557);
    const tail = Buffer.alloc(tailLen);
    await this.fh.read(tail, 0, tailLen, size - tailLen);
    let p = -1;
    for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === SIG_EOCD) { p = i; break; }
    if (p < 0) throw new Error("不是有效的 zip 文件（找不到目录结尾）");
    let count = tail.readUInt16LE(p + 10), cdSize = tail.readUInt32LE(p + 12), cdStart = tail.readUInt32LE(p + 16);
    const eocdAbs = size - tailLen + p;
    if (count === MAX16 || cdSize === MAX32 || cdStart === MAX32) {
      const loc = Buffer.alloc(20);
      await this.fh.read(loc, 0, 20, eocdAbs - 20);
      if (loc.readUInt32LE(0) !== SIG_Z64_LOC) throw new Error("zip64 定位记录损坏");
      const r = Buffer.alloc(56);
      await this.fh.read(r, 0, 56, Number(loc.readBigUInt64LE(8)));
      if (r.readUInt32LE(0) !== SIG_Z64_EOCD) throw new Error("zip64 目录结尾损坏");
      count = Number(r.readBigUInt64LE(32)); cdSize = Number(r.readBigUInt64LE(40)); cdStart = Number(r.readBigUInt64LE(48));
    }
    if (cdStart + cdSize > size) throw new Error("zip 中央目录越界（文件不完整？）");
    if (cdSize > ZIP_LIMITS.maxCentralDir || count > ZIP_LIMITS.maxEntries) throw new Error("zip 条目过多或目录过大");
    const cd = Buffer.alloc(cdSize);
    await this.fh.read(cd, 0, cdSize, cdStart);
    this.entries = new Map();
    let o = 0;
    for (let i = 0; i < count; i++) {
      if (cd.readUInt32LE(o) !== SIG_CENTRAL) throw new Error("zip 中央目录损坏");
      const method = cd.readUInt16LE(o + 10), crc = cd.readUInt32LE(o + 16);
      let csize = cd.readUInt32LE(o + 20), usize = cd.readUInt32LE(o + 24);
      const nl = cd.readUInt16LE(o + 28), xl = cd.readUInt16LE(o + 30), cl = cd.readUInt16LE(o + 32);
      let offset = cd.readUInt32LE(o + 42);
      const name = cd.toString("utf8", o + 46, o + 46 + nl);
      let x = o + 46 + nl;
      const xEnd = x + xl;
      while (x + 4 <= xEnd) {
        const id = cd.readUInt16LE(x), len = cd.readUInt16LE(x + 2);
        if (id === 0x0001) {
          let q = x + 4;
          if (usize === MAX32) { usize = Number(cd.readBigUInt64LE(q)); q += 8; }
          if (csize === MAX32) { csize = Number(cd.readBigUInt64LE(q)); q += 8; }
          if (offset === MAX32) { offset = Number(cd.readBigUInt64LE(q)); q += 8; }
        }
        x += 4 + len;
      }
      if (!name.endsWith("/")) this.entries.set(checkName(name), { name, method, crc, csize, usize, offset });
      o = xEnd + cl;
    }
    return this;
  }
  has(name) { return this.entries.has(name); }
  async #dataStart(e) {
    const h = Buffer.alloc(30);
    await this.fh.read(h, 0, 30, e.offset);
    if (h.readUInt32LE(0) !== SIG_LOCAL) throw new Error(`条目 ${e.name} 的本地头损坏`);
    return e.offset + 30 + h.readUInt16LE(26) + h.readUInt16LE(28);
  }
  // 返回解压后的可读流：超过声明大小（或 maxBytes）立即报错中止，结束时校验 CRC 和大小。
  async stream(name, { maxBytes } = {}) {
    const e = this.entries.get(name);
    if (!e) throw new Error(`包内缺少 ${name}`);
    const limit = Math.min(e.usize, maxBytes ?? Infinity);
    if (maxBytes != null && e.usize > maxBytes) throw new Error(`条目 ${name} 超过大小上限`);
    if (e.method === 8 && e.usize > ZIP_LIMITS.ratioFloor && e.usize > Math.max(e.csize, 1) * ZIP_LIMITS.maxRatio) {
      throw new Error(`条目 ${name} 压缩比异常，拒绝解压`);
    }
    if (e.method !== 8 && e.method !== 0) throw new Error(`不支持的压缩方式 ${e.method}（${name}）`);
    if (e.method === 0 && e.csize !== e.usize) throw new Error(`条目 ${name} 大小不符`);
    const start = await this.#dataStart(e);
    if (start + e.csize > this.size) throw new Error(`条目 ${name} 越界（文件不完整？）`);
    const raw = e.csize ? fs.createReadStream(this.file, { start, end: start + e.csize - 1, highWaterMark: 1 << 20 }) : Readable.from([]);
    let crc = 0, n = 0;
    const check = new Transform({
      transform(c, _e, cb) {
        n += c.length;
        if (n > limit) return cb(new Error(`条目 ${name} 解压后超过声明大小，已中止`));
        crc = crc32(c, crc); cb(null, c);
      },
      flush(cb) { cb((crc >>> 0) !== e.crc || n !== e.usize ? new Error(`条目 ${name} 校验失败（CRC/大小不符）`) : null); }
    });
    // 出错时整条链一起销毁（关闭文件句柄、停止解压）。
    const streams = e.method === 8 ? [raw, zlib.createInflateRaw(), check] : [raw, check];
    return pipe(...streams, () => {});
  }
  async readBuffer(name, { maxBytes = ZIP_LIMITS.maxBuffer } = {}) {
    const chunks = [];
    for await (const c of await this.stream(name, { maxBytes })) chunks.push(c);
    return Buffer.concat(chunks);
  }
  // 解到 dest，边解边算 sha256，返回 {size, sha256}；超限时中止并删掉半截文件
  async extractTo(name, dest, { maxBytes } = {}) {
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    const hash = crypto.createHash("sha256");
    let size = 0;
    const tap = new Transform({ transform(c, _e, cb) { hash.update(c); size += c.length; cb(null, c); } });
    try {
      await pipeline(await this.stream(name, { maxBytes }), tap, fs.createWriteStream(dest));
    } catch (error) {
      await fsp.rm(dest, { force: true }).catch(() => {});
      throw error;
    }
    return { size, sha256: hash.digest("hex") };
  }
  async hashEntry(name, { maxBytes } = {}) {
    const hash = crypto.createHash("sha256");
    let size = 0;
    for await (const c of await this.stream(name, { maxBytes })) { hash.update(c); size += c.length; }
    return { size, sha256: hash.digest("hex") };
  }
  async close() { await this.fh?.close(); }
}
