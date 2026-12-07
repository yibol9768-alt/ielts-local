// 发音：优先词书包里的录音（英/美），没有时用系统离线语音（macOS 自带）
let cur: HTMLAudioElement | null = null;
let settle: (() => void) | null = null;
export function stopSpeech() { cur?.pause(); cur = null; try { speechSynthesis.cancel(); } catch { /* */ } const f = settle; settle = null; f?.(); }
export function speak(text: string, opts: { url?: string | null; accent?: "en-GB" | "en-US"; slow?: boolean } = {}): Promise<void> {
  stopSpeech();
  return new Promise<void>((done) => {
    let over = false;
    const resolve = () => { if (over) return; over = true; if (settle === resolve) settle = null; done(); };
    settle = resolve;
    if (opts.url) {
      const a = new Audio(opts.url); cur = a;
      a.playbackRate = opts.slow ? 0.7 : 1;
      a.onended = () => resolve(); a.onerror = () => { cur = null; tts(text, opts).then(resolve); };
      a.play().catch(() => { tts(text, opts).then(resolve); });
      return;
    }
    tts(text, opts).then(resolve);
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
async function tts(text: string, opts: { accent?: string; slow?: boolean }): Promise<void> {
  const vs = await voices();
  const en = vs.filter((x) => x.lang.startsWith("en"));
  if (!en.length) return;
  return new Promise((resolve) => {
    try {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = opts.accent || "en-GB"; u.rate = opts.slow ? 0.7 : 0.95;
      u.voice = en.find((x) => x.lang === u.lang) || en[0];
      u.onend = () => resolve(); u.onerror = () => resolve();
      speechSynthesis.speak(u);
      setTimeout(resolve, Math.max(6000, text.length * 110)); // onend 偶尔不触发时兜底（长句按字数放宽）
    } catch { resolve(); }
  });
}
