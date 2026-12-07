<script setup lang="ts">
// 首次启动引导：① 填访问码（可跳过，只用公开题包）→ ② 勾选推荐题包 → ③ 一键下载（主进程下载、校验、安装，可离开本页）
import { computed, onBeforeUnmount, onMounted, reactive } from "vue";
import Icon from "./ui/Icon.vue";
import iconUrl from "@/assets/icon.svg";
import { bytes } from "@/lib/format";
import { lib, loadLibrary, loadPacks } from "@/lib/library";
import { loadVocab, vs } from "@/lib/vocab/store";
import { toast } from "@/lib/overlay";
import { refreshAi } from "@/lib/ai";

const emit = defineEmits<{ started: []; finish: [] }>();
const bridge = window.trainer?.bank;
const s = reactive({
  step: 1 as 1 | 2 | 3, code: "", showCode: false, checking: false, codeErr: "", codeOk: false, hadCode: false, savedCodeBad: false,
  loading: true, ok: false, error: "", packs: [] as BankPack[], pick: {} as Record<string, boolean>, open: {} as Record<string, boolean>, jobs: {} as Record<string, BankJob>, started: [] as string[]
});
// 主进程返回结构化错误码（ACCESS_CODE_INVALID 等）；旧版只有文字，保留按文字兜底
function explain(err?: string, code?: string | null) {
  if (!err && !code) return "";
  if (code === "ACCESS_CODE_INVALID" || /403/.test(err || "")) return "访问码不正确，请核对后再试（注意大小写和连字符）。";
  if (code === "RATE_LIMITED" || /429/.test(err || "")) return "尝试次数太多，请过几分钟再试。";
  if (code === "ACCESS_CODE_REQUIRED" || /401/.test(err || "")) return "这些题包需要访问码。";
  if (code === "NETWORK") return "连不上题库服务，请检查网络后重试。";
  return err || "题库服务出错了";
}
async function loadCatalog() {
  s.loading = true;
  try {
    const r = await bridge!.catalog();
    s.ok = r.ok; s.error = r.ok ? "" : r.offline ? "连不上题库服务，请检查网络后重试。" : explain(r.error, r.code); s.packs = r.packs || [];
    s.savedCodeBad = !r.ok && (r.code === "ACCESS_CODE_INVALID" || r.code === "ACCESS_CODE_REQUIRED");
    for (const j of r.jobs || []) s.jobs[j.id] = j;
    return r;
  } catch (e: any) {
    s.ok = false; s.error = e?.message || "连不上题库服务，请检查网络后重试。";
    return { ok: false, error: s.error, packs: [], jobs: [] } as unknown as Awaited<ReturnType<NonNullable<typeof bridge>["catalog"]>>;
  } finally { s.loading = false; }
}
onMounted(async () => {
  if (!bridge) { s.loading = false; s.error = "当前环境不能连接题库服务"; return; }
  const cfg = await bridge.getConfig(); s.code = cfg.accessCode || ""; s.hadCode = !!cfg.accessCode;
  await loadCatalog();
  if (s.hadCode && s.ok) { s.codeOk = s.packs.some((p) => p.access === "code" && !p.locked); recommend(); }
  // 刷新或离开后回来：继续显示上次开始的下载进度
  try { const ids = JSON.parse(sessionStorage.getItem("trainer.onb.ids") || "[]"); if (sessionStorage.getItem("trainer.onb") === "1" && ids.length) { s.started = ids; s.step = 3; } } catch { /* */ }
});
let off: (() => void) | undefined;
onMounted(() => {
  off = bridge?.onProgress(async (j) => {
    s.jobs[j.id] = j;
    if (j.state === "done") { await loadPacks(); if (s.started.every((id) => s.jobs[id]?.state === "done" || installed(id))) { await loadLibrary(true); if (vs.loaded) loadVocab(true); } }
  });
});
onBeforeUnmount(() => off?.());

// 先用填入的访问码试连目录（不写配置），确认能解锁题包后才保存；失败时原配置和公开题包入口都不受影响
async function checkCode() {
  if (!bridge) return;
  const code = s.code.trim();
  s.checking = true; s.codeErr = "";
  try {
    const r = await bridge.catalog({ accessCode: code });
    if (!r.ok) { s.codeErr = r.offline ? "连不上题库服务，请检查网络后重试。" : explain(r.error, r.code); return; }
    if (code && !(r.packs || []).some((p) => p.access === "code" && !p.locked)) { s.codeErr = "访问码不正确，或它没有可下载的题包。"; return; }
    await bridge.setConfig({ accessCode: code });
    s.ok = true; s.error = ""; s.savedCodeBad = false; s.packs = r.packs || []; for (const j of r.jobs || []) s.jobs[j.id] = j;
    s.hadCode = !!code; s.codeOk = !!code; recommend(); s.step = 2;
    refreshAi(); // 填了访问码，内置 AI 随即可用
  } catch (e: any) { s.codeErr = e?.message || "没有保存成功"; }
  finally { s.checking = false; }
}
// 已保存的访问码失效时（旧版本先存后验留下的错码），跳过即清掉它，回到公开题包
async function skipCode() { if (bridge && (!s.hadCode || s.savedCodeBad)) await bridge.setConfig({ accessCode: "" }); await loadCatalog(); s.codeOk = false; recommend(); s.step = 2; }

const installed = (id: string) => lib.packs.some((p) => p.packId === id);
const avail = computed(() => s.packs.filter((p) => !p.locked));
/** 默认只勾一个体积小的入门包（没有就都不勾）；其余按需在每行单独“下载”，一次只下一个也行。
 *  类别默认折叠，只展开放着默认勾选项的那一类（都没有就展开第一类） */
function recommend() {
  const cand = avail.value.filter((p) => !installed(p.id) && !s.started.includes(p.id));
  const starters = cand.filter((p) => /starter|入门/i.test(`${p.id} ${p.name}`)).sort((a, b) => (a.sizeBytes || 0) - (b.sizeBytes || 0));
  const pick: Record<string, boolean> = {};
  if (starters[0]) pick[starters[0].id] = true;
  s.pick = pick;
  const first = starters[0]?.category || groups.value[0]?.[0];
  s.open = first ? { [first]: true } : {};
}
const ORDER = ["阅读", "听力", "写作", "口语", "词表"];
const groups = computed(() => {
  const m = new Map<string, BankPack[]>();
  for (const p of avail.value) { const c = p.category || "其他"; if (!m.has(c)) m.set(c, []); m.get(c)!.push(p); }
  return [...m.entries()].sort((a, b) => (ORDER.indexOf(a[0]) + 99) % 99 - (ORDER.indexOf(b[0]) + 99) % 99);
});
const chosen = computed(() => avail.value.filter((p) => s.pick[p.id] && !installed(p.id) && !s.started.includes(p.id)));
const sizeOf = (ps: BankPack[]) => ps.reduce((a, p) => a + (p.sizeBytes || 0), 0);
const total = computed(() => chosen.value.reduce((a, p) => a + (p.sizeBytes || 0), 0));
const lockedCount = computed(() => s.packs.filter((p) => p.locked).length);
/** 单独下载一个题包：留在本步，可以接着挑别的；行内显示进度 */
async function startOne(p: BankPack) {
  const r = await bridge!.download(JSON.parse(JSON.stringify(p)));
  if (!r.ok) { toast(`「${p.name}」无法开始：${r.error}`, "error"); return false; }
  if (!s.started.includes(p.id)) s.started.push(p.id);
  if (r.job) s.jobs[p.id] = r.job;
  s.pick[p.id] = false;
  try { sessionStorage.setItem("trainer.onb.ids", JSON.stringify(s.started)); } catch { /* */ }
  emit("started");
  return true;
}
async function startAll() {
  for (const p of chosen.value) await startOne(p);
  if (s.started.length) s.step = 3;
}
const prog = computed(() => {
  let rec = 0, tot = 0, done = 0, err = 0;
  for (const id of s.started) { const j = s.jobs[id]; const p = s.packs.find((x) => x.id === id); tot += j?.total || p?.sizeBytes || 0; if (j?.state === "done" || (!j && installed(id))) { done++; rec += j?.total || p?.sizeBytes || 0; } else { rec += j?.received || 0; if (j?.state === "error") err++; } }
  return { rec, tot, done, err, n: s.started.length, pct: tot ? Math.min(100, (rec / tot) * 100) : 0 };
});
const catIcon = (c?: string) => (c === "听力" ? "head" : c === "写作" ? "pen" : c === "口语" ? "mic" : c === "词表" ? "words" : "book");
const jobText = (id: string) => { const j = s.jobs[id]; if (!j) return installed(id) ? "已安装" : "排队中"; return j.state === "downloading" ? `${(j.total ? (j.received / j.total) * 100 : 0).toFixed(0)}%` : ({ queued: "排队中", verifying: "校验中", installing: "安装中", done: "已安装", paused: "已暂停", error: "出错", cancelled: "已取消" } as Record<string, string>)[j.state]; };
</script>

<template>
  <div class="onb">
    <div class="onb-head">
      <div class="onb-logo"><img :src="iconUrl" alt="" /></div>
      <h1 class="serif">欢迎使用雅思训练</h1>
      <p class="muted-2">软件本身不带题目。按下面两步把题库装到本机，之后断网也能练习。</p>
      <div class="onb-steps"><span :class="{ on: s.step === 1, done: s.step > 1 }"><i><Icon v-if="s.step > 1" name="check" size="xs" /><template v-else>1</template></i>访问码</span><em /><span :class="{ on: s.step === 2, done: s.step > 2 }"><i><Icon v-if="s.step > 2" name="check" size="xs" /><template v-else>2</template></i>选择题包</span><em /><span :class="{ on: s.step === 3 }"><i>3</i>下载安装</span></div>
    </div>

    <!-- 1 访问码 -->
    <section v-if="s.step === 1" class="card onb-card">
      <h3 class="serif">有访问码吗？</h3>
      <p class="muted-2">访问码由发给你软件的人提供，用来解锁完整题库（阅读、听力、写作）。没有也可以先用公开题包：入门模考、口语题库和单词书。</p>
      <div class="row gap-2 code-row">
        <label class="input grow" :class="{ bad: s.codeErr }"><Icon name="key" size="sm" /><input v-model="s.code" :type="s.showCode ? 'text' : 'password'" placeholder="输入访问码" spellcheck="false" autocomplete="off" @keydown.enter="s.code.trim() && checkCode()" /><button class="btn ghost sm show-code" type="button" :title="s.showCode ? '隐藏访问码' : '显示访问码'" @click="s.showCode = !s.showCode"><Icon :name="s.showCode ? 'eye-off' : 'eye'" size="sm" />{{ s.showCode ? "隐藏" : "显示" }}</button></label>
        <button class="btn primary" :disabled="!s.code.trim() || s.checking || !bridge" @click="checkCode">{{ s.checking ? "验证中…" : "验证并继续" }}</button>
      </div>
      <p v-if="s.codeErr" class="err-t code-err"><Icon name="info" size="sm" />{{ s.codeErr }}</p>
      <p v-else-if="!s.loading && !s.ok" class="err-t code-err"><Icon name="offline" size="sm" />{{ s.error }} <button class="btn ghost sm" @click="loadCatalog">重试</button></p>
      <div class="onb-foot"><button class="btn ghost" :disabled="s.loading || (!s.ok && !s.savedCodeBad)" @click="skipCode">没有访问码，先用公开题包<Icon name="chev-r" size="sm" /></button><span class="grow" /><RouterLink to="/settings?section=source" class="muted small-link">题库源设置</RouterLink></div>
    </section>

    <!-- 2 选择 -->
    <section v-else-if="s.step === 2" class="card onb-card">
      <div class="row gap-2"><h3 class="serif grow">选择要下载的题包</h3><span v-if="s.codeOk" class="tag ok"><Icon name="check" size="xs" />访问码有效</span><span v-else-if="lockedCount" class="tag">另有 {{ lockedCount }} 个题包需要访问码</span></div>
      <p class="muted-2">点每一行的「下载」，一次只装一个；也可以勾选几个一起下。默认只勾了体积小的入门包，听力包每个几百 MB，用到再下。</p>
      <div class="onb-groups">
        <div v-for="[cat, ps] in groups" :key="cat" class="onb-group" :class="{ open: s.open[cat] }">
          <button class="onb-gh" type="button" :aria-expanded="!!s.open[cat]" @click="s.open[cat] = !s.open[cat]">
            <Icon :name="s.open[cat] ? 'chev-d' : 'chev-r'" size="sm" class="chev" /><Icon :name="catIcon(cat)" size="sm" /><b>{{ cat }}</b>
            <span class="muted num">{{ ps.length }} 个 · 共 {{ bytes(sizeOf(ps)) }}</span><span class="grow" />
            <span v-if="ps.some((p) => s.pick[p.id] && !installed(p.id) && !s.started.includes(p.id))" class="tag primary num">已选 {{ ps.filter((p) => s.pick[p.id] && !installed(p.id) && !s.started.includes(p.id)).length }}</span>
            <span v-if="ps.some((p) => installed(p.id))" class="muted num">已装 {{ ps.filter((p) => installed(p.id)).length }}</span>
          </button>
          <div v-if="s.open[cat]" class="onb-gbody">
            <label v-for="p in ps" :key="p.id" class="onb-pack" :class="{ on: s.pick[p.id] && !installed(p.id) && !s.started.includes(p.id), dis: installed(p.id) || s.started.includes(p.id) }">
              <input type="checkbox" :checked="s.pick[p.id] || installed(p.id) || s.started.includes(p.id)" :disabled="installed(p.id) || s.started.includes(p.id)" @change="s.pick[p.id] = ($event.target as HTMLInputElement).checked" />
              <span class="ck"><Icon name="check" size="xs" /></span>
              <span class="grow"><b>{{ p.name }}</b><small v-if="p.description">{{ p.description }}</small></span>
              <span class="size num" :class="{ big: (p.sizeBytes || 0) >= 100e6 }">{{ bytes(p.sizeBytes) }}</span>
              <span v-if="installed(p.id)" class="inst"><Icon name="check" size="xs" />已安装</span>
              <span v-else-if="s.started.includes(p.id)" class="prog num" :class="{ err: s.jobs[p.id]?.state === 'error' }">{{ jobText(p.id) }}</span>
              <button v-else class="btn sm one-dl" type="button" :title="`只下载「${p.name}」`" @click.stop.prevent="startOne(p)"><Icon name="download" size="xs" />下载</button>
            </label>
          </div>
        </div>
      </div>
      <div class="onb-foot"><button class="btn ghost" @click="s.step = 1"><Icon name="chev-l" size="sm" />改访问码</button><span class="grow" />
        <button v-if="s.started.length" class="btn" @click="s.step = 3">下载进度 · {{ s.started.length }} 个</button>
        <span v-if="chosen.length" class="muted num">已选 {{ chosen.length }} 个 · {{ bytes(total) }}</span>
        <button class="btn primary lg" :disabled="!chosen.length" @click="startAll"><Icon name="download" size="sm" />下载选中的题包</button></div>
    </section>

    <!-- 3 进度 -->
    <section v-else class="card onb-card">
      <div class="row gap-2"><h3 class="serif grow">{{ prog.done === prog.n ? "全部装好了" : "正在下载与安装" }}</h3><span class="muted num">{{ prog.done }} / {{ prog.n }} 个</span></div>
      <div class="bar onb-bar" :class="{ ok: prog.done === prog.n }"><i :style="{ width: prog.pct + '%' }" /></div>
      <p class="muted num onb-bytes">{{ bytes(prog.rec) }} / {{ bytes(prog.tot) }}<template v-if="prog.err"> · {{ prog.err }} 个出错，可在下载中心重试</template></p>
      <div class="onb-jobs">
        <div v-for="id in s.started" :key="id" class="onb-job"><Icon :name="catIcon(s.packs.find((p) => p.id === id)?.category)" size="sm" /><span class="grow ellipsis">{{ s.packs.find((p) => p.id === id)?.name }}</span><span class="num" :class="{ ok: jobText(id) === '已安装', err: jobText(id) === '出错' }">{{ jobText(id) }}</span></div>
      </div>
      <p class="muted-2 onb-tip">下载在后台进行，离开这一页也不会中断。装好的题包马上就能练。</p>
      <div class="onb-foot"><button class="btn ghost" @click="s.step = 2"><Icon name="chev-l" size="sm" />再选题包</button><RouterLink to="/downloads" class="btn">打开下载中心</RouterLink><span class="grow" /><RouterLink to="/speaking" class="btn">先练口语</RouterLink><button class="btn primary" :disabled="prog.done === 0" @click="emit('finish')">{{ prog.done === prog.n ? "开始练习" : "先用已装好的" }}<Icon name="chev-r" size="sm" /></button></div>
    </section>
  </div>
</template>

<style>
.onb { max-width: 720px; width: 100%; margin: 0 auto; padding: clamp(20px, 5vh, 48px) 32px clamp(20px, 5vh, 56px); display: flex; flex-direction: column; gap: clamp(16px, 2.6vh, 22px); }
.onb-head { text-align: center; display: flex; flex-direction: column; align-items: center; gap: 8px; }
.onb-logo { width: clamp(52px, 8vh, 76px); height: clamp(52px, 8vh, 76px); margin-bottom: 4px; filter: drop-shadow(0 8px 18px rgba(120, 60, 30, .18)); }
.onb-logo img { width: 100%; height: 100%; }
.onb-head h1 { font-size: clamp(26px, 4vh, 34px); font-weight: 500; }
.onb-steps { display: flex; align-items: center; gap: 10px; margin-top: clamp(6px, 1.4vh, 14px); font-size: var(--fs-12); color: var(--c-text-3); }
.onb-steps span { display: inline-flex; align-items: center; gap: 6px; }
.onb-steps i { width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; font-style: normal; background: var(--c-surface-3); color: var(--c-text-2); font-size: 11px; font-variant-numeric: tabular-nums; transition: background var(--dur) var(--ease), color var(--dur) var(--ease); }
.onb-steps span.on { color: var(--c-text); font-weight: 500; } .onb-steps span.on i { background: var(--c-primary-fill); color: var(--c-on-primary); }
.onb-steps span.done { color: var(--c-text-2); } .onb-steps span.done i { background: var(--c-correct-soft); color: var(--c-correct-text); }
.onb-steps em { width: 28px; height: 1px; background: var(--c-border-strong); }
.onb-card { padding: 26px 28px 22px; display: flex; flex-direction: column; gap: 10px; animation: onb-in var(--dur-slow) var(--ease); box-shadow: var(--sh-2); }
@keyframes onb-in { from { opacity: 0; transform: translateY(6px); } }
.onb-card h3 { font-size: 22px; font-weight: 500; }
.onb-card > .muted-2 { line-height: 1.7; }
.code-row { margin-top: 8px; }
.code-row .input { height: 42px; font-size: var(--fs-14); }
.code-row .input input { font-family: var(--font-mono); letter-spacing: .04em; }
.code-row .input .show-code, .code-in .input .show-code { height: 26px; padding: 0 8px; margin-right: -6px; color: var(--c-text-3); font-weight: 400; }
.code-row .input.bad { border-color: var(--c-wrong); }
.code-row .btn { height: 42px; }
.code-err { display: flex; align-items: center; gap: 6px; font-size: var(--fs-13); line-height: 1.5; }
.onb-foot { display: flex; align-items: center; gap: 10px; margin-top: 12px; padding-top: 14px; border-top: 1px solid var(--c-divider); }
.small-link { font-size: var(--fs-12); }
.onb-groups { display: flex; flex-direction: column; gap: 8px; margin-top: 6px; max-height: max(140px, calc(78vh - 410px)); overflow: auto; /* 实测：窗口 720–1000 高时卡片和底部说明正好不出滚动条 */ padding-right: 4px; margin-right: -4px; }
.onb-group { flex: none; border: 1px solid var(--c-border); border-radius: var(--r-lg); background: var(--c-surface); overflow: hidden; }
.onb-gh { display: flex; align-items: center; gap: 8px; width: 100%; height: 44px; padding: 0 14px 0 10px; border: 0; background: transparent; text-align: left; font-size: var(--fs-13); color: var(--c-text-2); transition: background var(--dur-fast) var(--ease); }
.onb-gh:hover { background: var(--c-hover); }
.onb-gh b { font-weight: 600; color: var(--c-text); }
.onb-gh .chev { color: var(--c-text-3); }
.onb-gh .muted { font-size: var(--fs-12); }
.onb-gbody { padding: 2px 10px 8px; border-top: 1px solid var(--c-divider); padding-top: 8px; }
.onb-pack .size { font-size: var(--fs-12); color: var(--c-text-3); white-space: nowrap; min-width: 56px; text-align: right; }
.onb-pack .size.big { color: var(--c-warn-text); font-weight: 500; }
.onb-pack .one-dl { flex: none; }
.onb-pack .prog { font-size: var(--fs-12); color: var(--c-text-2); min-width: 52px; text-align: right; white-space: nowrap; }
.onb-pack .prog.err { color: var(--c-wrong-text); }
.onb-pack { display: flex; align-items: center; gap: 12px; padding: 10px 14px; border-radius: var(--r-md); border: 1px solid var(--c-border); background: var(--n-0); margin-bottom: 6px; transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease); }
.onb-pack:has(input:focus-visible) { outline: 2px solid var(--c-primary); outline-offset: 2px; }
.onb-pack:hover { border-color: var(--c-border-strong); }
.onb-pack.on { border-color: var(--c-primary-soft-2); background: var(--c-primary-soft); }
.onb .onb-pack.dis { background: transparent; border-color: var(--c-divider); }
.onb .onb-pack.dis b { color: var(--c-text-2); }
.onb .onb-pack.dis .ck { background: var(--c-correct-soft); border-color: transparent; color: var(--c-correct-text); }
.onb-pack .inst { min-width: 52px; justify-content: flex-end; display: inline-flex; align-items: center; gap: 4px; font-size: var(--fs-12); color: var(--c-correct-text); white-space: nowrap; }
.onb-pack input { position: absolute; opacity: 0; pointer-events: none; }
.onb-pack .ck { width: 18px; height: 18px; border-radius: 5px; border: 1.5px solid var(--c-border-strong); display: grid; place-items: center; color: transparent; flex: none; background: var(--n-0); }
.onb-pack.on .ck { background: var(--c-primary-fill); border-color: var(--c-primary-fill); color: var(--c-on-primary); }
.onb-pack b { display: block; font-weight: 500; font-size: var(--fs-13); }
.onb-pack small { display: block; color: var(--c-text-3); font-size: var(--fs-12); }
.onb-pack .muted { font-size: var(--fs-12); white-space: nowrap; }
.onb-bar { height: 8px; margin-top: 6px; }
.onb-bytes { font-size: var(--fs-12); }
.onb-jobs { display: flex; flex-direction: column; gap: 2px; margin-top: 4px; }
.onb-job { display: flex; align-items: center; gap: 10px; padding: 6px 4px; font-size: var(--fs-13); color: var(--c-text-2); }
.onb-job .ok { color: var(--c-correct-text); } .onb-job .err { color: var(--c-wrong-text); }
.onb-tip { font-size: var(--fs-12); }
</style>
