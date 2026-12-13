<script setup lang="ts">
// 网页版登录 / 注册（与桌面应用同一账号：手机号 + 密码，暂不发验证码；docs/LOGIN-UI-SPEC.md 的文案与错误码）
import { computed, reactive } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import BrandMark from "@/components/ui/BrandMark.vue";
import { applyState, authErrorText, getBridge, isPhone, normalizePhone } from "@/lib/auth";
import { friendlyError } from "@/lib/errors";
import { resetStartDecision } from "@/router";

const route = useRoute(); const router = useRouter();
const s = reactive({
  mode: (route.query.mode === "register" ? "register" : "login") as "login" | "register",
  phone: "",
  pw: "",
  pw2: "",
  agreedLegal: false,
  showPw: false,
  busy: false,
  err: "",
  field: "" as string
});
const phone = computed(() => normalizePhone(s.phone));
const canSubmit = computed(
  () =>
    isPhone(phone.value) &&
    s.pw.length >= 8 &&
    (s.mode === "login" || (s.pw2.length >= 8 && s.agreedLegal)) &&
    !s.busy
);

const PILLARS = [
  { icon: "book", title: "真机考离线体验", desc: "还原机考阅读高亮、笔记与听力分 Part 节奏，桌面端断网照常开练。" },
  { icon: "pen", title: "官方标准校准写作评分", desc: "对标官方四维评分细则逐句批注与高分精修，短板一目了然。" },
  { icon: "cloud", title: "手机电脑实时同步", desc: "刷题记录、错题本、单词进度与草稿云端漫游，换设备无缝续接。" }
] as const;

async function submit() {
  s.err = ""; s.field = "";
  if (!isPhone(phone.value)) { s.err = "请输入正确的 11 位中国大陆手机号。"; s.field = "phone"; return; }
  if (s.mode === "register" && s.pw !== s.pw2) { s.err = "两次输入的密码不一致。"; s.field = "password2"; return; }
  if (s.mode === "register" && !s.agreedLegal) { s.err = "请先阅读并勾选同意《服务协议》与《隐私政策》。"; s.field = "legal"; return; }
  const b = getBridge(); if (!b) { s.err = "页面没有加载完整，请刷新后重试。"; return; }
  s.busy = true;
  try {
    const r = s.mode === "login" ? await b.login({ phone: phone.value, password: s.pw, remember: true }) : await b.register({ phone: phone.value, password: s.pw });
    if (!r.ok) {
      const e = authErrorText(r.code, r.error, r.retryAfterSeconds);
      s.err = e.text; s.field = e.field;
      if (e.goLogin) s.mode = "login";
      if (e.clearPassword) s.pw = "";
      return;
    }
    applyState(await b.state());
    resetStartDecision();
    const to = typeof route.query.to === "string" && route.query.to.startsWith("/") && !route.query.to.startsWith("/login") ? route.query.to : "/";
    await router.replace(to);
  } catch (e: unknown) {
    s.err = friendlyError(e, "暂时连不上服务器，请检查网络后重试。");
    s.field = "";
  } finally { s.busy = false; }
}
function setMode(next: "login" | "register") {
  if (s.busy || s.mode === next) return;
  s.mode = next;
  s.err = "";
  s.field = "";
  s.agreedLegal = false;
  if (next === "login") s.pw2 = "";
}
function swap() { setMode(s.mode === "login" ? "register" : "login"); }
</script>

<template>
  <main class="wl wlg-page">
    <div class="wlg-ambient" aria-hidden="true" />
    <div class="wlg-shell">
      <!-- 左栏：极简建筑品牌叙事（桌面端展示） -->
      <section class="wlg-editorial" aria-label="产品介绍">
        <div class="wlg-mark-row">
          <BrandMark size="md" wordmark />
        </div>

        <h1 class="wlg-headline serif">静下来，只管备考。</h1>
        <p class="wlg-lead">专为认真备考打造的阅读、听力、写作、口语与背词一体工作台，去掉一切多余噪音，把专注还给每一篇真题。</p>

        <div class="wlg-pledge">
          <Icon name="shield" size="sm" />
          <span>刷题 · 模考 · 精读 · 背词 · 同步永久免费 · 仅 AI 算力按需付费</span>
        </div>

        <ul class="wlg-pillars">
          <li v-for="p in PILLARS" :key="p.title" class="wlg-pillar">
            <span class="wlg-pillar-ic"><Icon :name="p.icon" size="sm" /></span>
            <div class="wlg-pillar-body">
              <b>{{ p.title }}</b>
              <p>{{ p.desc }}</p>
            </div>
          </li>
        </ul>
      </section>

      <!-- 右栏：登录 / 注册卡片（保留全部既有类名、表单 name、ARIA role 与提交逻辑） -->
      <section class="wl-card wlg-card" :aria-label="s.mode === 'login' ? '登录' : '注册'">
        <div class="wl-brand wlg-mbrand">
          <BrandMark size="sm" wordmark :show-subtitle="false" />
          <p class="wlg-mbrand-sub">静下来，只管备考。</p>
        </div>
        <p class="wlg-mpledge"><Icon name="shield" size="xs" /><span>刷题/模考/精读/背词/同步永久免费，只为 AI 算力付费</span></p>

        <header class="wlg-card-head">
          <h2 class="serif">{{ s.mode === "login" ? "欢迎回来" : "创建学习账号" }}</h2>
          <p>{{ s.mode === "login" ? "使用手机号登录，与桌面应用共享同一账号与进度。" : "10 秒创建账号，暂不需要短信验证码。" }}</p>
        </header>

        <div class="wl-tabs wlg-tabs" role="tablist" aria-label="登录或注册">
          <button type="button" role="tab" :aria-selected="s.mode === 'login'" :class="{ on: s.mode === 'login' }" @click="setMode('login')">登录</button>
          <button type="button" role="tab" :aria-selected="s.mode === 'register'" :class="{ on: s.mode === 'register' }" @click="setMode('register')">注册</button>
        </div>

        <form class="wl-form wlg-form" @submit.prevent="submit" novalidate>
          <label class="wl-f wlg-f" :class="{ bad: s.field === 'phone' }">
            <span class="wlg-label">手机号</span>
            <span class="wlg-inp-wrap">
              <input v-model="s.phone" name="phone" type="tel" inputmode="numeric" autocomplete="username" placeholder="11 位手机号" maxlength="20" @input="s.field === 'phone' && (s.field = '')" />
            </span>
          </label>

          <label class="wl-f wlg-f" :class="{ bad: s.field === 'password' }">
            <span class="wlg-label">密码</span>
            <span class="wlg-inp-wrap">
              <input v-model="s.pw" name="password" :type="s.showPw ? 'text' : 'password'" :autocomplete="s.mode === 'login' ? 'current-password' : 'new-password'" placeholder="至少 8 位，不能全是数字" @input="s.field === 'password' && (s.field = '')" />
              <button class="wlg-eye" type="button" :aria-label="s.showPw ? '隐藏密码' : '显示密码'" :title="s.showPw ? '隐藏密码' : '显示密码'" @click="s.showPw = !s.showPw">
                <Icon :name="s.showPw ? 'eye-off' : 'eye'" size="sm" />
              </button>
            </span>
          </label>

          <label v-if="s.mode === 'register'" class="wl-f wlg-f" :class="{ bad: s.field === 'password2' }">
            <span class="wlg-label">再输一次密码</span>
            <span class="wlg-inp-wrap">
              <input v-model="s.pw2" name="password2" :type="s.showPw ? 'text' : 'password'" autocomplete="new-password" placeholder="再输入一次" @input="s.field === 'password2' && (s.field = '')" />
              <button class="wlg-eye" type="button" :aria-label="s.showPw ? '隐藏密码' : '显示密码'" :title="s.showPw ? '隐藏密码' : '显示密码'" @click="s.showPw = !s.showPw">
                <Icon :name="s.showPw ? 'eye-off' : 'eye'" size="sm" />
              </button>
            </span>
          </label>

          <div
            v-if="s.mode === 'register'"
            class="wlg-consent"
            :class="{ bad: s.field === 'legal' }"
            data-wlg-pipl-consent
          >
            <label class="wlg-consent-hit" for="wlg-pipl-agree">
              <input
                id="wlg-pipl-agree"
                v-model="s.agreedLegal"
                class="wlg-consent-box"
                name="agreedLegal"
                type="checkbox"
                aria-label="我已阅读并同意《服务协议》与《隐私政策》"
                @change="s.field === 'legal' && ((s.field = ''), (s.err = ''))"
              />
            </label>
            <span class="wlg-consent-text">
              <label for="wlg-pipl-agree">我已阅读并同意</label><a href="/terms" target="_blank" rel="noopener noreferrer" aria-label="阅读《服务协议》（新标签打开）">《服务协议》</a><label for="wlg-pipl-agree">与</label><a href="/privacy" target="_blank" rel="noopener noreferrer" aria-label="阅读《隐私政策》（新标签打开）">《隐私政策》</a>
            </span>
          </div>

          <p v-if="s.err" class="wl-err wlg-err" role="alert"><Icon name="info" size="sm" /><span>{{ s.err }}</span></p>

          <button class="btn primary wl-go wlg-go wlg-submit" :class="{ 'is-busy': s.busy }" type="submit" :disabled="!canSubmit">{{ s.busy ? "请稍候…" : s.mode === "login" ? "登录" : "注册并登录" }}</button>
        </form>

        <p class="wl-sub wlg-sub">
          <template v-if="s.mode === 'login'">还没有账号？<a href="#" @click.prevent="swap">注册一个</a>。与桌面应用是同一个账号。</template>
          <template v-else>已有账号？<a href="#" @click.prevent="swap">直接登录</a>。暂不需要短信验证码。</template>
        </p>

        <div class="wlg-foot">
          <p class="wl-note wlg-note">做题记录、错题、单词进度和草稿都保存在账号里，换手机或清除浏览器数据后重新登录即可恢复。</p>
          <p v-if="s.mode === 'login'" class="wlg-legal">登录即代表同意<a href="/terms" target="_blank" rel="noopener noreferrer" aria-label="阅读《服务协议》（新标签打开）">《服务协议》</a>与<a href="/privacy" target="_blank" rel="noopener noreferrer" aria-label="阅读《隐私政策》（新标签打开）">《隐私政策》</a></p>
        </div>
      </section>
    </div>
  </main>
</template>

<style scoped>
.wlg-page {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  background: var(--c-bg);
  overflow-y: auto;
  overflow-x: hidden;
  -webkit-overflow-scrolling: touch;
  padding: max(20px, env(safe-area-inset-top)) clamp(16px, 4vw, 40px) max(24px, env(safe-area-inset-bottom));
}

.wlg-ambient {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 0;
  background:
    radial-gradient(68% 58% at 14% 12%, rgba(214, 134, 96, .13) 0%, rgba(245, 243, 236, 0) 64%),
    radial-gradient(56% 48% at 88% 82%, rgba(182, 84, 54, .07) 0%, rgba(245, 243, 236, 0) 66%);
}
:root[data-theme="dark"] .wlg-ambient {
  background:
    radial-gradient(64% 52% at 18% 12%, rgba(224, 123, 90, .14) 0%, rgba(22, 22, 20, 0) 64%),
    radial-gradient(54% 48% at 86% 84%, rgba(168, 92, 64, .10) 0%, rgba(22, 22, 20, 0) 66%);
}

.wlg-shell {
  position: relative;
  z-index: 1;
  width: 100%;
  max-width: 1060px;
  margin: auto;
  display: grid;
  grid-template-columns: minmax(0, 1.12fr) minmax(370px, 428px);
  gap: clamp(32px, 5vw, 72px);
  align-items: center;
}

/* ---------- 左侧编辑部品牌叙事 ---------- */
.wlg-editorial {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  min-width: 0;
  padding: 12px 0;
}

.wlg-mark-row {
  display: inline-flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 28px;
}

.wlg-emblem {
  width: 44px;
  height: 44px;
  border-radius: 13px;
  background: var(--c-surface);
  border: 1px solid var(--c-card-border, var(--c-border));
  box-shadow: var(--sh-2);
  display: grid;
  place-items: center;
  flex: none;
}
.wlg-emblem img {
  width: 28px;
  height: 26px;
  object-fit: contain;
  display: block;
}
.wlg-emblem-sm {
  width: 40px;
  height: 40px;
  border-radius: 12px;
}
.wlg-emblem-sm img {
  width: 25px;
  height: 23px;
}

.wlg-brand-copy {
  display: flex;
  flex-direction: column;
  line-height: 1.2;
}
.wlg-brand-copy strong {
  font-family: var(--font-display);
  font-size: 19px;
  font-weight: 500;
  color: var(--c-text);
  letter-spacing: -.01em;
}
.wlg-brand-copy span {
  margin-top: 2px;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: .12em;
  color: var(--c-text-3);
}

.wlg-headline {
  font-size: clamp(36px, 4.1vw, 48px);
  font-weight: 500;
  line-height: 1.14;
  letter-spacing: -.028em;
  color: var(--c-text);
  margin: 0;
}

.wlg-lead {
  margin: 16px 0 0;
  max-width: 460px;
  font-size: var(--fs-14);
  line-height: 1.75;
  color: var(--c-text-2);
}

.wlg-pledge {
  margin-top: 24px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 7px 14px;
  border-radius: var(--r-full);
  background: var(--c-primary-soft);
  border: 1px solid var(--c-primary-soft-2);
  color: var(--c-primary-text);
  font-size: var(--fs-12);
  font-weight: 500;
  line-height: 1.45;
  box-shadow: var(--sh-1);
}
.wlg-pledge :deep(.ic) {
  flex: none;
  color: var(--c-primary-text);
}

.wlg-pillars {
  list-style: none;
  margin: 28px 0 0;
  padding: 0;
  width: 100%;
  max-width: 500px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.wlg-pillar {
  display: flex;
  align-items: flex-start;
  gap: 13px;
  padding: 13px 16px;
  border-radius: 14px;
  background: var(--c-surface);
  border: 1px solid var(--c-card-border, var(--c-border));
  box-shadow: var(--sh-1);
  transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease), transform var(--dur-fast) var(--ease);
}
.wlg-pillar:hover {
  background: var(--c-surface);
  border-color: var(--c-border-strong);
  transform: translateY(-1px);
}

.wlg-pillar-ic {
  width: 32px;
  height: 32px;
  border-radius: 9px;
  background: var(--c-primary-soft);
  color: var(--c-primary-text);
  display: grid;
  place-items: center;
  flex: none;
  margin-top: 1px;
}

.wlg-pillar-body {
  min-width: 0;
}
.wlg-pillar-body b {
  display: block;
  font-size: var(--fs-13);
  font-weight: 600;
  color: var(--c-text);
  line-height: 1.4;
}
.wlg-pillar-body p {
  margin: 3px 0 0;
  font-size: var(--fs-12);
  color: var(--c-text-3);
  line-height: 1.58;
}

/* ---------- 右侧登录 / 注册卡片 ---------- */
.wlg-card {
  width: 100%;
  max-width: 428px;
  justify-self: end;
  background: var(--c-surface);
  border: 1px solid var(--c-card-border, var(--c-border));
  border-radius: 20px;
  padding: 32px 30px 26px;
  display: flex;
  flex-direction: column;
  gap: 18px;
  box-shadow: var(--sh-3);
}
:root[data-theme="dark"] .wlg-card {
  border-color: var(--c-border-strong);
  box-shadow: var(--sh-pop);
}

/* 移动端品牌头（桌面端隐藏，左栏已完整展示） */
.wlg-mbrand,
.wlg-mpledge {
  display: none;
}

.wlg-card-head h2 {
  font-size: 24px;
  font-weight: 500;
  line-height: 1.25;
  letter-spacing: -.02em;
  color: var(--c-text);
  margin: 0;
}
.wlg-card-head p {
  margin: 5px 0 0;
  font-size: var(--fs-12);
  color: var(--c-text-3);
  line-height: 1.6;
}

.wlg-tabs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 3px;
  background: var(--c-surface-3);
  border: 1px solid var(--c-divider);
  border-radius: 11px;
  padding: 3px;
  box-shadow: inset 0 1px 2px rgba(45, 35, 25, .045);
}
:root[data-theme="dark"] .wlg-tabs {
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, .32);
}
.wlg-tabs button {
  border: 0;
  background: transparent;
  min-height: 36px;
  padding: 6px 0;
  border-radius: 8px;
  font-size: var(--fs-13);
  font-weight: 500;
  color: var(--c-text-2);
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), box-shadow var(--dur-fast) var(--ease);
}
.wlg-tabs button:hover {
  color: var(--c-text);
}
.wlg-tabs button.on {
  background: var(--n-0);
  color: var(--c-text);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(45, 35, 25, .08);
}
:root[data-theme="dark"] .wlg-tabs button.on {
  background: var(--n-200);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .07), 0 1px 3px rgba(0, 0, 0, .40);
}

.wlg-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.wlg-f {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.wlg-label {
  font-size: var(--fs-12);
  font-weight: 500;
  color: var(--c-text-2);
}

.wlg-inp-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 0 12px;
  border-radius: 11px;
  border: 1px solid var(--c-border-strong);
  background: var(--n-0);
  box-shadow: inset 0 1px 2px rgba(45, 35, 25, .035);
  transition: border-color var(--dur-fast) var(--ease), box-shadow var(--dur-fast) var(--ease);
}
:root[data-theme="dark"] .wlg-inp-wrap {
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, .25);
}
.wlg-inp-wrap:hover {
  border-color: var(--n-400);
}
.wlg-inp-wrap:focus-within {
  border-color: var(--c-primary);
  box-shadow: 0 0 0 3.5px var(--c-focus);
}
.wlg-f.bad .wlg-inp-wrap {
  border-color: var(--c-wrong);
  box-shadow: 0 0 0 3px var(--c-wrong-soft);
}

/* iPhone：输入框字号 ≥16px，避免 Safari 聚焦时自动放大页面 */
.wlg-inp-wrap input {
  flex: 1;
  min-width: 0;
  width: 100%;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--c-text);
  font-size: 16px;
  line-height: 1.4;
  padding: 10px 0;
  user-select: text;
  cursor: text;
}
.wlg-inp-wrap input::placeholder {
  color: var(--c-text-3);
  opacity: .72;
  font-size: 14px;
}

.wlg-eye {
  flex: none;
  width: 32px;
  height: 32px;
  margin-right: -4px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--c-text-3);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.wlg-eye:hover {
  background: var(--c-hover);
  color: var(--c-text);
}

.wlg-err {
  margin: 0;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 12px;
  border-radius: 10px;
  background: var(--c-wrong-soft);
  color: var(--c-wrong-text);
  font-size: var(--fs-12);
  line-height: 1.55;
  white-space: pre-line;
}
.wlg-err :deep(.ic) {
  flex: none;
  margin-top: 2px;
}

.wlg-consent {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 2px 4px 2px 0;
  border-radius: 10px;
  border: 1px solid transparent;
  transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}
.wlg-consent.bad {
  padding-left: 6px;
  padding-right: 8px;
  border-color: var(--c-wrong);
  background: var(--c-wrong-soft);
}
.wlg-consent-hit {
  flex: none;
  width: 44px;
  height: 44px;
  margin-left: -10px;
  display: grid;
  place-items: center;
  cursor: pointer;
}
.wlg-consent-box {
  width: 18px;
  height: 18px;
  margin: 0;
  accent-color: var(--c-primary-fill);
  cursor: pointer;
  border-radius: 4px;
}
.wlg-consent-text {
  font-size: var(--fs-12);
  color: var(--c-text-2);
  line-height: 1.6;
}
.wlg-consent-text label {
  cursor: pointer;
}
.wlg-consent-text a {
  color: var(--c-primary-text);
  font-weight: 500;
  text-decoration: underline;
  text-decoration-color: color-mix(in srgb, var(--c-primary) 42%, transparent);
  text-underline-offset: 3px;
  transition: color var(--dur-fast) var(--ease), text-decoration-color var(--dur-fast) var(--ease);
}
.wlg-consent-text a:hover {
  text-decoration-color: var(--c-primary-text);
}

.wlg-go {
  width: 100%;
  height: 46px;
  border-radius: var(--r-full);
  font-size: 15px;
  font-weight: 600;
  margin-top: 2px;
}
.wlg-submit:disabled {
  opacity: 1;
  background-color: color-mix(in srgb, var(--c-surface-3) 86%, var(--c-primary-soft));
  border-color: var(--c-border);
  color: var(--c-text-3);
  box-shadow: none;
}
:root[data-theme="dark"] .wlg-submit:disabled {
  background-color: color-mix(in srgb, var(--c-surface-3) 90%, var(--c-primary-soft));
  border-color: var(--c-border-strong);
  color: var(--c-text-3);
}
.wlg-submit.is-busy:disabled {
  background-color: var(--c-primary-fill);
  border-color: transparent;
  color: var(--c-on-primary);
  opacity: .78;
}

.wlg-sub {
  margin: 0;
  font-size: var(--fs-12);
  color: var(--c-text-2);
  line-height: 1.65;
  text-align: center;
}
.wlg-sub a {
  color: var(--c-primary-text);
  font-weight: 600;
  text-underline-offset: 3px;
}
.wlg-sub a:hover {
  text-decoration: underline;
}

.wlg-foot {
  padding-top: 14px;
  border-top: 1px solid var(--c-divider);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.wlg-note {
  margin: 0;
  font-size: 12px;
  color: var(--c-text-3);
  line-height: 1.6;
}
.wlg-legal {
  margin: 0;
  font-size: 12px;
  color: var(--c-text-3);
  line-height: 1.55;
}
.wlg-legal a {
  color: var(--c-text-2);
  text-decoration: underline;
  text-decoration-color: var(--c-border-strong);
  text-underline-offset: 3px;
  transition: color var(--dur-fast) var(--ease), text-decoration-color var(--dur-fast) var(--ease);
}
.wlg-legal a:hover {
  color: var(--c-primary-text);
  text-decoration-color: var(--c-primary-text);
}

/* ---------- 手机与平板竖屏（< 960px）：精致单栏 ---------- */
@media (max-width: 959px) {
  .wlg-shell {
    grid-template-columns: minmax(0, 1fr);
    max-width: 440px;
    gap: 0;
  }
  .wlg-editorial {
    display: none;
  }
  .wlg-card {
    justify-self: stretch;
    max-width: none;
    padding: 26px 22px 22px;
    border-radius: 20px;
    gap: 15px;
  }
  .wlg-mbrand {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .wlg-mbrand-sub {
    margin: 0;
    font-size: 12px;
    color: var(--c-text-3);
  }
  .wlg-mpledge {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: -2px 0 0;
    padding: 7px 10px;
    border-radius: 10px;
    background: var(--c-primary-soft);
    color: var(--c-primary-text);
    font-size: 11px;
    font-weight: 500;
    letter-spacing: -.01em;
    line-height: 1.45;
  }
  .wlg-mpledge :deep(.ic) {
    flex: none;
  }
  .wlg-card-head h2 {
    font-size: 20px;
  }
  .wlg-tabs button {
    min-height: 40px;
    font-size: 14.5px;
  }
  .wlg-eye {
    width: 38px;
    height: 38px;
  }
}

/* 极窄屏（320px）：收紧内边距确保零溢出 */
@media (max-width: 360px) {
  .wlg-page {
    padding: max(12px, env(safe-area-inset-top)) 10px max(16px, env(safe-area-inset-bottom));
  }
  .wlg-card {
    padding: 20px 16px 18px;
    border-radius: 18px;
  }
}
</style>
