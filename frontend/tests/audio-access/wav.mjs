/**
 * Deterministic synthetic PCM WAV generator + HTTP Range responder for offline loopback tests.
 * Generates 16-bit mono PCM WAV in memory so zero external audio files or real recordings are needed.
 */

export function createSyntheticWav({ durationSec = 12, sampleRate = 8000, freqHz = 440, amplitude = 0.2 } = {}) {
  const numChannels = 1;
  const bitsPerSample = 16;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const numSamples = Math.max(1, Math.round(durationSec * sampleRate));
  const dataSize = numSamples * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16); // PCM fmt chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataSize, 40);

  const maxSample = Math.round(32767 * amplitude);
  const twoPiF = 2 * Math.PI * freqHz;
  for (let i = 0; i < numSamples; i++) {
    // Gentle fade-in / fade-out envelope + pure sine tone
    const env = Math.min(1, i / 400, (numSamples - 1 - i) / 400);
    const val = Math.round(Math.sin((twoPiF * i) / sampleRate) * maxSample * env);
    buf.writeInt16LE(val, 44 + i * 2);
  }
  return buf;
}

export function serveBufferWithRange(req, res, buf, contentType = "audio/wav") {
  const total = buf.length;
  const range = req.headers?.range;
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", contentType);

  if (typeof range === "string" && range.startsWith("bytes=")) {
    const [startStr, endStr] = range.slice(6).split("-");
    const start = startStr === "" ? Math.max(0, total - Number(endStr || 0)) : Number(startStr);
    const end = endStr === "" || endStr === undefined ? total - 1 : Math.min(total - 1, Number(endStr));
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start < 0 || start >= total) {
      res.writeHead(416, { "Content-Range": `bytes */${total}` });
      res.end();
      return;
    }
    const chunk = buf.subarray(start, end + 1);
    res.writeHead(206, {
      "Content-Range": `bytes ${start}-${end}/${total}`,
      "Content-Length": String(chunk.length)
    });
    res.end(chunk);
    return;
  }

  res.writeHead(200, { "Content-Length": String(total) });
  res.end(buf);
}
