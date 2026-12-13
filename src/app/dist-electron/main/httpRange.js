// localapp: 本地后端的 HTTP Range（单段）。<audio> 拖进度条靠它：服务端不支持 Range 时 Chromium 只能在已缓冲部分里跳。
// /media/*（题包音频，文件流）和 /local/speaking/audio/*（口语录音，内存 Buffer）共用。

/** 解析单段 Range（bytes=a-b / a- / -n）。null = 没有或不认识（按 200 整个返回）；{unsatisfiable:true} = 416；否则 {start,end}（含 end）。 */
export function parseByteRange(header, size) {
  const m = typeof header === "string" && /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  if (m[1] === "") {
    const n = Number(m[2]);
    if (n === 0 || size === 0) return { unsatisfiable: true };
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] !== "" ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start > end || start >= size) return { unsatisfiable: true };
  return { start, end };
}

/** 内存里的字节按 Range 回 206 / 416 / 200，带 Accept-Ranges，HEAD 不带正文。 */
export function sendBytes(req, res, headers, data) {
  const size = data.length;
  const base = { ...headers, "Accept-Ranges": "bytes" };
  const r = parseByteRange(req.headers.range, size);
  if (r?.unsatisfiable) { res.writeHead(416, { ...base, "Content-Range": `bytes */${size}` }); return res.end(); }
  if (r) {
    res.writeHead(206, { ...base, "Content-Range": `bytes ${r.start}-${r.end}/${size}`, "Content-Length": r.end - r.start + 1 });
    return res.end(req.method === "HEAD" ? undefined : data.subarray(r.start, r.end + 1));
  }
  res.writeHead(200, { ...base, "Content-Length": size });
  return res.end(req.method === "HEAD" ? undefined : data);
}
