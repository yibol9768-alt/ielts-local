<script setup lang="ts">
// 首次使用（PM-SPEC §1.2）：① 目标 → ② 时间和水平 → ③ 账号：登录或注册（可跳过，跳过不清旧访问码；LOGIN-UI-SPEC S0）→ ④ 选题库档位（入门/进阶/完整，默认入门版）→ ⑤ 等题包装好并生成计划 → 今天。
// 全屏、没有侧栏；右上角「先随便看看」；每一步的进度存本地 kv，中途关掉应用下次回到同一屏。/welcome?only=goal 只走 ①②，然后生成。
import { computed, onBeforeUnmount, onMounted, reactive, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import BrandMark from "@/components/ui/BrandMark.vue";
import GoalStep from "@/components/welcome/GoalStep.vue";
import TimeStep from "@/components/welcome/TimeStep.vue";
import LoginStep from "@/components/welcome/LoginStep.vue";
import PackStep from "@/components/welcome/PackStep.vue";
import GenerateStep from "@/components/welcome/GenerateStep.vue";
import { coach, setPlan, type Plan } from "@/lib/coach";
import { aiState, refreshAi } from "@/lib/ai";
import { lib, loadLibrary, loadPacks } from "@/lib/library";
import { toast } from "@/lib/overlay";
import { friendlyError } from "@/lib/errors";
import { emptyState, formFromProfile, loadFirstRun, profileFromForm, resumeFirstRun, saveFirstRun, explainBankError, type FirstRunState } from "@/lib/firstrun";
import { IS_WEB } from "@/web/session";

const route = useRoute(); const router = useRouter();
const only = computed(() => route.query.only === "goal");
const isWeb = computed(() => IS_WEB || Boolean((window.trainer as any)?.web));
const st = reactive<FirstRunState>(emptyState());
const ui = reactive({ ready: false, dir: 1, busy: false });
const bank = reactive({ loading: false, loaded: false, offline: false, error: "", packs: [] as BankPack[], bundles: [] as BankBundleInfo[], jobs: {} as Record<string, BankJob>, hasSaved: false, savedBad: false, codeOk: false, codeAuto: false });
const getBank = () => window.trainer?.bank;

const DOTS = computed(() => (only.value ? ["目标", "时间"] : ["目标", "时间", "账号", "题包"]));
const stepCaption = computed(() => {
  if (st.step === 4) return "正在生成计划";
  const idx = Math.min(st.step, DOTS.value.length - 1);
  return `第 ${idx + 1} / ${DOTS.value.length} 步 · ${DOTS.value[idx]}`;
});
function persist() { return saveFirstRun({ ...st, status: "pending" }); }
// 填的值随时存（防抖），中途关掉也不丢
let saveT: ReturnType<typeof setTimeout> | undefined;
watch(() => st.form, () => { if (!ui.ready) return; clearTimeout(saveT); saveT = setTimeout(() => { saveT = undefined; persist(); }, 300); }, { deep: true });
onBeforeUnmount(() => { if (saveT) { clearTimeout(saveT); persist(); } });
// 结束向导（完成/进入/先看看）前取消待存的“进行中”，否则离开页面时会把刚存的结束状态盖回 pending
function settle(status: FirstRunState["status"]) { clearTimeout(saveT); saveT = undefined; return saveFirstRun({ ...st, status }); }
function go(step: number) { ui.dir = step >= st.step ? 1 : -1; st.step = step; st.maxStep = Math.max(st.maxStep, Math.min(step, 3)); persist(); }

let bankInflight: Promise<void> | null = null;
async function loadBank() {
  if (bankInflight) return bankInflight;
  const task = (async () => {
    bank.loading = true;
    bank.error = "";
    const bridge = getBank();
    if (!bridge) {
      bank.hasSaved = false; bank.savedBad = false; bank.codeOk = false;
      bank.offline = true;
      bank.error = isWeb.value ? "暂时连不上服务器，请检查网络后重试。" : "连不上题库服务，已装的题包照常能用。联网后在「题包」页下载。";
      bank.packs = []; bank.bundles = [];
      bank.loading = false; bank.loaded = true;
      return;
    }
    let has = false;
    try { const cfg: any = await bridge.getConfig(); has = !!(cfg?.hasAccessCode ?? cfg?.accessCode); } catch { /* */ }
    const [cat] = await Promise.all([
      bridge.catalog().catch((e: any) => ({ ok: false, offline: true, code: "NETWORK", error: e?.message || "", packs: [] as BankPack[], bundles: [] as BankBundleInfo[], jobs: [] as BankJob[] })),
      has ? refreshAi().catch(() => null) : null,
      loadPacks().catch(() => null)
    ]);
    const valid = has && aiState.status !== "invalid_code" && aiState.status !== "needs_code";
    const offline = !cat.ok && (Boolean(cat.offline) || cat.code === "NETWORK");
    bank.hasSaved = has; bank.savedBad = has && !valid && !offline; bank.codeOk = valid; bank.offline = offline;
    bank.packs = cat.packs || []; bank.bundles = cat.bundles || [];
    for (const j of cat.jobs || []) bank.jobs[j.id] = j;
    if (offline) {
      bank.error = isWeb.value ? "暂时连不上服务器，请检查网络后重试。" : "连不上题库服务，已装的题包照常能用。联网后在「题包」页下载。";
    } else if (!cat.ok) {
      bank.error = explainBankError(cat.error, cat.code, false);
    } else {
      bank.error = "";
    }
    // 保存的码失效时目录请求会 403：改用不带码的目录，④ 照常列出全部题包
    if (bank.savedBad && !bank.packs.length) {
      try {
        const p = await bridge.catalog({ accessCode: "" });
        if (p.ok) {
          bank.packs = p.packs || [];
          bank.bundles = p.bundles || bank.bundles;
          bank.offline = false;
          bank.error = "";
        } else {
          bank.offline = Boolean(p.offline) || p.code === "NETWORK";
          bank.error = explainBankError(p.error, p.code, bank.offline);
        }
      } catch { /* */ }
    }
    bank.loading = false; bank.loaded = true;
  })().finally(() => {
    if (bankInflight === task) bankInflight = null;
  });
  bankInflight = task;
  return task;
}

onMounted(async () => {
  const saved = await loadFirstRun().catch(() => null);
  // 走完过一次再进来（「设定目标」「改一下目标」）从 ① 开始、表单取当前档案；中途退出才回到上次那一屏
  Object.assign(st, resumeFirstRun(saved, formFromProfile(await coach.getProfile().catch(() => null)), only.value));
  persist();
  await loadPacks().catch(() => null);
  if (st.step >= 2) await loadBank();
  ui.ready = true;
});
let offProg: (() => void) | undefined;
onMounted(() => {
  offProg = getBank()?.onProgress(async (j) => {
    bank.jobs[j.id] = j;
    if (j.state === "done") { await loadPacks().catch(() => null); if (st.started.every((id) => lib.packs.some((p) => p.packId === id))) loadLibrary(true).catch(() => null); }
  });
});
onBeforeUnmount(() => offProg?.());

// ① → ②
function nextGoal() { go(1); }
// ② → 保存 profile（中断也不丢）→ ③ 账号（已登录时显示“已登录”一行，点「去选题包」继续）或 ⑤（only=goal）
async function nextTime() {
  if (ui.busy) return;
  ui.busy = true;
  try {
    try { await coach.saveProfile(profileFromForm(st.form!)); } catch (e: any) { toast(`目标没有保存成功：${friendlyError(e, "请稍后重试")}`, "error"); }
    if (only.value) { go(4); return; }
    await loadBank();
    go(2);
  } finally {
    ui.busy = false;
  }
}
// ③ 登录/注册成功（lib/ai 订阅账号变化，会自动 refreshAi）
function loginOk() { refreshAi(); go(3); }
// 先跳过：不清除已保存的旧访问码（与 0.2.5 一致），题包目录本来就不带码
function loginSkip() { go(3); }
function packBack() { go(2); }
// ④
async function download(p: BankPack) {
  const bridge = getBank();
  if (!bridge || isWeb.value) return false;
  const r = await bridge.download(JSON.parse(JSON.stringify(p)));
  if (!r.ok) { toast(`「${p.name}」无法开始：${friendlyError(r.error, "请稍后重试")}`, "error"); return false; }
  if (!st.started.includes(p.id)) st.started.push(p.id);
  if (r.job) bank.jobs[p.id] = r.job;
  persist();
  return true;
}
// ④ 选好档位：新主进程整档入队（installBundle），旧主进程逐包下载；网页版题目在服务器上直接继续
async function packNext(list: BankPack[], tier?: string) {
  if (ui.busy) return;
  ui.busy = true;
  try {
    if (!isWeb.value && list.length) {
      const bridge = getBank();
      if (tier && bridge?.installBundle) {
        const r = await bridge.installBundle(tier).catch((e: any) => ({ ok: false as const, error: e?.message || String(e) }));
        if (!r.ok) { toast(`题包无法开始下载：${friendlyError(r.error, "请稍后重试")}`, "error"); return; }
        for (const p of list) if (!st.started.includes(p.id)) st.started.push(p.id);
        try { for (const j of await bridge.jobs()) bank.jobs[j.id] = j; } catch { /* */ }
        persist();
      } else {
        for (const p of list) await download(p);
      }
    }
    go(4);
  } finally {
    ui.busy = false;
  }
}
// ⑤
async function done(plan: Plan) {
  await settle("done");
  await setPlan(plan).catch(() => null);
  router.replace("/today");
}
async function enter() { await settle("done"); router.replace("/today"); }
async function browse() {
  await settle("skipped");
  router.replace("/today");
}
function genBack() { go(only.value ? 1 : 3); }
const dotOn = (i: number) => (st.step === 4 ? i === DOTS.value.length - 1 : st.step === i);
</script>

<template>
  <div class="wl wl-stage">
    <header class="wl-top drag">
      <div class="wl-brand"><BrandMark size="xs" wordmark :show-subtitle="false" /></div>
      <div class="wl-stepper">
        <nav class="wl-dots" aria-label="步骤">
          <button
            v-for="(t, i) in DOTS" :key="t" type="button" class="wl-dot" :class="{ on: dotOn(i), done: i < st.step && !dotOn(i) }"
            :disabled="st.step === 4 || i > st.maxStep || dotOn(i)" :aria-current="dotOn(i) ? 'step' : undefined" :aria-label="`第 ${i + 1} 步：${t}`" :title="t" @click="go(i)"
          />
        </nav>
        <span class="wl-step-tag" aria-hidden="true">{{ stepCaption }}</span>
      </div>
      <button class="btn ghost sm wl-browse" type="button" @click="browse">先随便看看</button>
    </header>
    <div class="wl-scroll">
      <main v-if="ui.ready && st.form" class="wl-main">
        <Transition :name="ui.dir > 0 ? 'wl-fwd' : 'wl-back'" mode="out-in">
          <div v-if="st.step === 0" key="0" class="wl-card card">
            <GoalStep :form="st.form" />
            <footer class="ws-foot"><span class="grow" /><button class="btn primary lg" type="button" @click="nextGoal">下一步<Icon name="chev-r" size="sm" /></button></footer>
          </div>
          <div v-else-if="st.step === 1" key="1" class="wl-card card">
            <TimeStep :form="st.form" />
            <footer class="ws-foot"><button class="btn ghost" type="button" :disabled="ui.busy" @click="go(0)"><Icon name="chev-l" size="sm" />上一步</button><span class="grow" /><button class="btn primary lg" type="button" :disabled="!st.form.days.length || ui.busy" @click="nextTime">{{ only ? "生成计划" : "下一步" }}<Icon name="chev-r" size="sm" /></button></footer>
          </div>
          <div v-else-if="st.step === 2" key="2" class="wl-card card">
            <LoginStep :offline="bank.offline && !bank.loading" @ok="loginOk" @skip="loginSkip" @back="go(1)" @retry="loadBank" />
          </div>
          <div v-else-if="st.step === 3" key="3" class="wl-card card">
            <PackStep :packs="bank.packs" :bundles="bank.bundles" :jobs="bank.jobs" :started="st.started" :offline="bank.offline" :loading="bank.loading || !bank.loaded" :busy="ui.busy" :error="bank.error" :form="st.form" @download="download" @next="packNext" @back="packBack" @retry="loadBank" />
          </div>
          <div v-else key="4" class="wl-card card">
            <GenerateStep :form="st.form" :packs="bank.packs" :jobs="bank.jobs" :started="st.started" @done="done" @enter="enter" @back="genBack" />
          </div>
        </Transition>
        <p class="wl-pledge">
          <Icon name="shield" size="xs" />
          <span>刷题/模考/精读/背词/同步永久免费，只为 AI 算力付费 · 登录可同步进度并启用 AI 教练</span>
        </p>
      </main>
    </div>
  </div>
</template>
