// 发音：优先词书包里的录音（英/美），没有时用系统离线语音（macOS 自带）
// speak() 结束时给出是否真的发出了声音：录音放完、或系统语音读完 → true；录音放不了且没有英文语音 → false。
// 被下一次 speak()/stopSpeech() 打断算 true（那是用户自己换了内容，不是没声音）。
let cur: HTMLAudioElement | null = null;
let settle: ((ok?: boolean) => void) | null = null;
export function stopSpeech() { cur?.pause(); cur = null; try { speechSynthesis.cancel(); } catch { /* */ } const f = settle; settle = null; f?.(true); }
// 录音迟迟没开始播放（没有音频设备时 play() 可能既不成功也不报错）就改用系统语音
const START_TIMEOUT = 3000;
export function speak(text: string, opts: { url?: string | null; accent?: "en-GB" | "en-US"; slow?: boolean } = {}): Promise<boolean> {
  stopSpeech();
  return new Promise<boolean>((done) => {
    let over = false;
    const resolve = (ok = true) => { if (over) return; over = true; if (settle === resolve) settle = null; done(ok); };
    settle = resolve;
    const viaTts = () => { if (!over) tts(text, opts).then(resolve); };
    if (opts.url) {
      const a = new Audio(opts.url); cur = a;
      let fellBack = false;
      const fallback = () => { if (fellBack || over) return; fellBack = true; clearTimeout(t); if (cur === a) { a.pause(); cur = null; } viaTts(); };
      const t = setTimeout(fallback, START_TIMEOUT);
      a.playbackRate = opts.slow ? 0.7 : 1;
      a.onplaying = () => clearTimeout(t);
      a.onended = () => { clearTimeout(t); resolve(true); };
      a.onerror = fallback;
      a.play().catch(fallback);
      return;
    }
    viaTts();
  });
}
let voicesReady: Promise<SpeechSynthesisVoice[]> | null = null;
function voices(): Promise<SpeechSynthesisVoice[]> {
  // 系统语音可能异步加载；等不到（如没有语音引擎的 Linux）就当没有，避免卡住页面
  return (voicesReady ||= new Promise((res) => {
    try {
      const v = speechSynthesis.getVoices(); if (v.length) return res(v);
      const t = setTimeout(() => res(speechSynthesis.getVoices()), 800);
      speechSynthesis.addEventListener("voiceschanged", () => { clearTimeout(t); res(speechSynthesis.getVoices()); }, { once: true });
    } catch { res([]); }
  }));
}
async function tts(text: string, opts: { accent?: string; slow?: boolean }): Promise<boolean> {
  const vs = await voices();
  const en = vs.filter((x) => x.lang.startsWith("en"));
  if (!en.length) return false;
  return new Promise<boolean>((resolve) => {
    try {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = opts.accent || "en-GB"; u.rate = opts.slow ? 0.7 : 0.95;
      u.voice = en.find((x) => x.lang === u.lang) || en[0];
      u.onend = () => resolve(true);
      u.onerror = (ev) => resolve((ev as SpeechSynthesisErrorEvent).error === "interrupted" || (ev as SpeechSynthesisErrorEvent).error === "canceled");
      speechSynthesis.speak(u);
      setTimeout(() => resolve(true), Math.max(6000, text.length * 110)); // onend 偶尔不触发时兜底（长句按字数放宽）
    } catch { resolve(false); }
  });
}
