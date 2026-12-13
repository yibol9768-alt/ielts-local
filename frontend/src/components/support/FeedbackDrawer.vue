<script setup lang="ts">
// 应用内意见反馈 / 工单抽屉（支持问题反馈、功能建议、算力账单、题库勘误与历史工单官方回复）
import { computed, inject, onBeforeUnmount, reactive, ref, watch } from "vue";
import { routeLocationKey } from "vue-router";
import Icon from "../ui/Icon.vue";
import { authState, openAuth } from "@/lib/auth";
import {
  collectSafeDiagnostics,
  commercialState,
  FEEDBACK_CATEGORIES,
  feedbackCategoryLabel,
  feedbackStatusLabel,
  formatDateCn,
  loadFeedbackTickets,
  submitFeedbackTicket,
  type FeedbackCategory
} from "@/lib/commercial";
import { SUPPORT_CONTACT } from "@/lib/support";
import { friendlyError } from "@/lib/errors";
import { toast } from "@/lib/overlay";

const props = withDefaults(
  defineProps<{
    open: boolean;
    defaultCategory?: FeedbackCategory;
    routePath?: string;
  }>(),
  { defaultCategory: "bug", routePath: "" }
);

const emit = defineEmits<{ close: [] }>();
const currentRoute = inject(routeLocationKey, null);

const tab = ref<"submit" | "tickets">("submit");
const showDiagPreview = ref(false);

const form = reactive({
  category: props.defaultCategory as FeedbackCategory,
  subject: "",
  message: "",
  includeDiagnostics: true,
  busy: false,
  error: "",
  loadingTickets: false,
  ticketsError: ""
});

const signed = computed(() => authState.status === "signedIn");
const tickets = computed(() => commercialState.tickets);
const subjectLen = computed(() => [...form.subject.trim()].length);
const messageLen = computed(() => [...form.message.trim()].length);
const resolvedRoutePath = computed(() => props.routePath || currentRoute?.path || "");
const diagnosticsObj = computed(() => collectSafeDiagnostics(resolvedRoutePath.value));
const diagnosticsPreview = computed(() => JSON.stringify(diagnosticsObj.value, null, 2));

async function refreshTickets() {
  if (!signed.value) return;
  form.loadingTickets = true;
  form.ticketsError = "";
  try {
    const r = await loadFeedbackTickets({ limit: 20, offset: 0 });
    if (!r.ok) form.ticketsError = friendlyError(r.error, "暂时无法读取工单记录，请稍后重试。");
  } catch (e: unknown) {
    form.ticketsError = friendlyError(e, "暂时无法读取工单记录，请检查网络后重试。");
  } finally {
    form.loadingTickets = false;
  }
}

async function submit() {
  if (form.busy) return;
  form.error = "";
  const subject = form.subject.trim();
  const message = form.message.trim();
  if ([...subject].length < 2 || [...subject].length > 120) {
    form.error = "请填写 2–120 字的简要标题。";
    return;
  }
  if ([...message].length < 5 || [...message].length > 4000) {
    form.error = "请填写 5–4000 字的具体描述，便于我们快速定位。";
    return;
  }
  form.busy = true;
  try {
    const res = await submitFeedbackTicket({
      category: form.category,
      subject,
      message,
      diagnostics: form.includeDiagnostics ? diagnosticsObj.value : null
    });
    if (!res.ok) {
      form.error = friendlyError(res.error, "反馈未能提交成功，请稍后重试。");
      return;
    }
    form.subject = "";
    form.message = "";
    form.error = "";
    toast("反馈已提交，可在「我的工单」查看官方回复", "ok");
    tab.value = "tickets";
  } catch (e: unknown) {
    form.error = friendlyError(e, "暂时无法提交反馈，请检查网络后重试。");
  } finally {
    form.busy = false;
  }
}

function onKeydown(e: KeyboardEvent) {
  if (props.open && e.key === "Escape" && !form.busy) {
    e.stopPropagation();
    emit("close");
  }
}

watch(
  () => props.open,
  (v) => {
    if (v) {
      form.category = props.defaultCategory;
      form.error = "";
      if (signed.value) void refreshTickets();
      if (typeof window !== "undefined") window.addEventListener("keydown", onKeydown, true);
    } else if (typeof window !== "undefined") {
      window.removeEventListener("keydown", onKeydown, true);
    }
  },
  { immediate: true }
);

watch(tab, (next) => {
  if (next === "tickets" && props.open && signed.value && !tickets.value.length && !form.loadingTickets) {
    void refreshTickets();
  }
});

onBeforeUnmount(() => {
  if (typeof window !== "undefined") window.removeEventListener("keydown", onKeydown, true);
});
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="fbk-scrim" @mousedown.self="!form.busy && emit('close')">
      <aside class="fbk-drawer" role="dialog" aria-modal="true" aria-label="意见反馈与工单中心" data-feedback-drawer>
        <header class="fbk-head">
          <div class="fbk-head-copy">
            <h2 class="fbk-title serif">意见反馈与工单</h2>
            <p class="fbk-sub">直接提交给研发与教研团队，我们会在工单中回复进展。</p>
          </div>
          <button class="btn ghost sm icon fbk-close" type="button" aria-label="关闭反馈抽屉" :disabled="form.busy" @click="emit('close')">
            <Icon name="x" />
          </button>
        </header>

        <div class="fbk-tabs-bar">
          <div class="seg fbk-seg" role="tablist" aria-label="反馈切换">
            <button type="button" role="tab" :aria-selected="tab === 'submit'" :class="{ on: tab === 'submit' }" @click="tab = 'submit'">提交反馈</button>
            <button type="button" role="tab" :aria-selected="tab === 'tickets'" :class="{ on: tab === 'tickets' }" @click="tab = 'tickets'">
              我的工单<em v-if="tickets.length">{{ tickets.length }}</em>
            </button>
          </div>
        </div>

        <div class="fbk-body">
          <div v-if="!signed" class="fbk-guest">
            <span class="fbk-guest-ic"><Icon name="chat" size="lg" /></span>
            <b>登录后即可提交工单并追踪回复</b>
            <p>工单会自动关联你的账号，官方回复会同步展示在这里。急事也可直接联系人工客服：</p>
            <p class="fbk-contact selectable">{{ SUPPORT_CONTACT }}</p>
            <button class="btn primary fbk-touch" type="button" @click="openAuth('login')">登录 / 注册</button>
          </div>

          <form v-else-if="tab === 'submit'" class="fbk-form" novalidate @submit.prevent="submit">
            <div class="fbk-field">
              <span class="fbk-label">问题分类</span>
              <div class="fbk-cats" role="radiogroup" aria-label="反馈分类">
                <button
                  v-for="c in FEEDBACK_CATEGORIES"
                  :key="c.key"
                  type="button"
                  class="fbk-cat-btn"
                  :class="{ on: form.category === c.key }"
                  @click="form.category = c.key"
                >
                  {{ c.label }}
                </button>
              </div>
              <span class="fbk-hint">{{ FEEDBACK_CATEGORIES.find((x) => x.key === form.category)?.hint }}</span>
            </div>

            <div class="fbk-field">
              <div class="fbk-label-row">
                <label class="fbk-label" for="fbk-subject">简要标题</label>
                <span class="fbk-count num">{{ subjectLen }}/120</span>
              </div>
              <div class="input fbk-input">
                <input
                  id="fbk-subject"
                  v-model="form.subject"
                  type="text"
                  maxlength="120"
                  placeholder="一句话概括遇到的问题或建议"
                  @input="form.error = ''"
                />
              </div>
            </div>

            <div class="fbk-field">
              <div class="fbk-label-row">
                <label class="fbk-label" for="fbk-message">详细说明</label>
                <span class="fbk-count num">{{ messageLen }}/4000</span>
              </div>
              <textarea
                id="fbk-message"
                v-model="form.message"
                class="textarea fbk-textarea"
                rows="5"
                maxlength="4000"
                placeholder="请说明复现步骤、具体题号或期望效果（无需填写手机号或密码）"
                @input="form.error = ''"
              />
            </div>

            <div class="fbk-diag-box">
              <label class="fbk-diag-check">
                <input v-model="form.includeDiagnostics" type="checkbox" />
                <span>附带非隐私环境诊断信息（版本、当前页面、主题与窗口尺寸，绝不含手机号、令牌或作答内容）</span>
              </label>
              <button type="button" class="fbk-diag-toggle" @click="showDiagPreview = !showDiagPreview">
                {{ showDiagPreview ? "收起预览" : "查看附带字段" }}
              </button>
              <pre v-if="showDiagPreview" class="fbk-diag-pre selectable">{{ diagnosticsPreview }}</pre>
            </div>

            <div v-if="form.error" class="fbk-err" role="alert">
              <Icon name="info" size="xs" /><span>{{ form.error }}</span>
            </div>

            <div class="fbk-submit-row">
              <p class="fbk-support-note selectable">{{ SUPPORT_CONTACT }}</p>
              <button class="btn primary fbk-touch" type="submit" :disabled="form.busy">
                <Icon name="send" size="xs" />{{ form.busy ? "提交中…" : "提交反馈" }}
              </button>
            </div>
          </form>

          <div v-else class="fbk-tickets">
            <div class="fbk-tickets-bar">
              <span class="fbk-hint">共 {{ commercialState.ticketsTotal || tickets.length }} 条记录</span>
              <button class="btn ghost sm fbk-touch" type="button" :disabled="form.loadingTickets" @click="refreshTickets">
                <Icon name="refresh" size="xs" />{{ form.loadingTickets ? "刷新中…" : "刷新" }}
              </button>
            </div>

            <div v-if="form.ticketsError" class="fbk-err" role="alert">
              <Icon name="info" size="xs" /><span>{{ form.ticketsError }}</span>
            </div>

            <div v-else-if="form.loadingTickets && !tickets.length" class="fbk-skel-col">
              <div class="fbk-skel skel" />
              <div class="fbk-skel skel" />
            </div>

            <div v-else-if="!tickets.length" class="fbk-empty">
              <Icon name="chat" size="lg" />
              <p>你还没有提交过工单。遇到任何体验问题或建议，随时在「提交反馈」告诉我们。</p>
            </div>

            <ul v-else class="fbk-list" aria-label="我的历史工单">
              <li v-for="tk in tickets" :key="tk.id" class="fbk-card">
                <div class="fbk-card-top">
                  <span class="tag">{{ feedbackCategoryLabel(tk.category) }}</span>
                  <span class="tag" :class="feedbackStatusLabel(tk.status).tone">{{ feedbackStatusLabel(tk.status).text }}</span>
                  <span class="fbk-card-time num">#{{ tk.id }} · {{ formatDateCn(tk.createdAt, true) }}</span>
                </div>
                <b class="fbk-card-subj">{{ tk.subject }}</b>
                <p class="fbk-card-msg selectable">{{ tk.message }}</p>
                <div v-if="tk.replyText" class="fbk-reply">
                  <div class="fbk-reply-head">
                    <span><Icon name="check" size="xs" />官方回复</span>
                    <span v-if="tk.repliedAt" class="num">{{ formatDateCn(tk.repliedAt, true) }}</span>
                  </div>
                  <p class="fbk-reply-body selectable">{{ tk.replyText }}</p>
                </div>
              </li>
            </ul>
          </div>
        </div>
      </aside>
    </div>
  </Teleport>
</template>

<style scoped>
.fbk-scrim {
  position: fixed;
  inset: 0;
  z-index: 110;
  background: var(--c-scrim);
  -webkit-backdrop-filter: blur(4px);
  backdrop-filter: blur(4px);
  display: flex;
  justify-content: flex-end;
  animation: fbk-fade var(--dur) var(--ease);
  -webkit-app-region: no-drag;
}
.fbk-drawer {
  width: 460px;
  max-width: 100vw;
  height: 100%;
  background: var(--c-surface);
  border-left: 1px solid var(--c-border);
  box-shadow: var(--sh-pop);
  display: flex;
  flex-direction: column;
  animation: fbk-slide var(--dur-slow) var(--ease);
}
.fbk-head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 20px 20px 14px 24px;
  border-bottom: 1px solid var(--c-divider);
  flex: none;
}
.fbk-head-copy {
  flex: 1;
  min-width: 0;
}
.fbk-title {
  font-size: 20px;
  font-weight: var(--fw-medium);
  color: var(--c-text);
  line-height: 1.3;
}
.fbk-sub {
  margin-top: 4px;
  font-size: var(--fs-12);
  color: var(--c-text-3);
  line-height: 1.5;
}
.fbk-tabs-bar {
  padding: 12px 24px 0;
  flex: none;
}
.fbk-seg {
  width: 100%;
}
.fbk-seg button {
  flex: 1;
}
.fbk-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 24px 28px;
}
.fbk-guest {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
  padding: 28px 14px;
  border-radius: var(--r-xl);
  background: var(--c-surface-2);
  border: 1px solid var(--c-border);
}
.fbk-guest-ic {
  width: 44px;
  height: 44px;
  border-radius: var(--r-full);
  background: var(--c-primary-soft);
  color: var(--c-primary-text);
  display: grid;
  place-items: center;
}
.fbk-guest p {
  font-size: var(--fs-12);
  color: var(--c-text-2);
  line-height: 1.6;
}
.fbk-contact {
  font-weight: var(--fw-medium);
  color: var(--c-text) !important;
}
.fbk-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.fbk-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.fbk-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.fbk-label {
  font-size: var(--fs-12);
  font-weight: var(--fw-medium);
  color: var(--c-text-2);
}
.fbk-count,
.fbk-hint {
  font-size: var(--fs-12);
  color: var(--c-text-3);
  line-height: 1.5;
}
.fbk-cats {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.fbk-cat-btn {
  height: 32px;
  padding: 0 12px;
  border-radius: var(--r-sm);
  border: 1px solid var(--c-border-strong);
  background: var(--c-surface);
  color: var(--c-text-2);
  font-size: var(--fs-12);
  font-weight: var(--fw-medium);
  transition: background var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.fbk-cat-btn:hover {
  background: var(--c-hover);
  color: var(--c-text);
}
.fbk-cat-btn.on {
  background: var(--c-primary-soft);
  border-color: var(--c-primary);
  color: var(--c-primary-text);
}
.fbk-input {
  height: 40px;
}
.fbk-textarea {
  min-height: 120px;
}
.fbk-diag-box {
  padding: 11px 12px;
  border-radius: var(--r-md);
  background: var(--c-surface-2);
  border: 1px solid var(--c-border);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.fbk-diag-check {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: var(--fs-12);
  color: var(--c-text-2);
  line-height: 1.55;
  cursor: pointer;
}
.fbk-diag-check input {
  margin-top: 2px;
  accent-color: var(--c-primary);
  flex: none;
}
.fbk-diag-toggle {
  align-self: flex-start;
  border: 0;
  background: transparent;
  padding: 0;
  font-size: var(--fs-12);
  color: var(--c-primary-text);
}
.fbk-diag-toggle:hover {
  text-decoration: underline;
}
.fbk-diag-pre {
  margin: 2px 0 0;
  padding: 8px 10px;
  border-radius: var(--r-sm);
  background: var(--c-surface);
  border: 1px solid var(--c-divider);
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--c-text-2);
  overflow-x: auto;
  line-height: 1.5;
}
.fbk-err {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 9px 12px;
  border-radius: var(--r-md);
  background: var(--c-wrong-soft);
  color: var(--c-wrong-text);
  font-size: var(--fs-12);
  line-height: 1.5;
}
.fbk-submit-row {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 4px;
}
.fbk-support-note {
  font-size: var(--fs-11);
  color: var(--c-text-3);
  line-height: 1.5;
}
.fbk-tickets {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.fbk-tickets-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.fbk-skel-col {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.fbk-skel {
  height: 92px;
  border-radius: var(--r-lg);
}
.fbk-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 8px;
  padding: 36px 16px;
  color: var(--c-text-3);
  font-size: var(--fs-13);
}
.fbk-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.fbk-card {
  padding: 13px 14px;
  border-radius: var(--r-lg);
  border: 1px solid var(--c-border);
  background: var(--c-surface-2);
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.fbk-card-top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.fbk-card-time {
  margin-left: auto;
  font-size: var(--fs-11);
  color: var(--c-text-3);
}
.fbk-card-subj {
  font-size: var(--fs-14);
  font-weight: var(--fw-semibold);
  color: var(--c-text);
  line-height: 1.4;
}
.fbk-card-msg {
  font-size: var(--fs-12);
  color: var(--c-text-2);
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}
.fbk-reply {
  margin-top: 2px;
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: var(--c-correct-soft);
  color: var(--c-correct-text);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.fbk-reply-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--fs-11);
  font-weight: var(--fw-semibold);
}
.fbk-reply-head > span:first-child {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.fbk-reply-body {
  font-size: var(--fs-12);
  color: var(--c-text);
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}
@keyframes fbk-fade {
  from { opacity: 0; }
}
@keyframes fbk-slide {
  from { transform: translateX(24px); opacity: 0; }
}
@media (max-width: 720px) {
  .fbk-drawer {
    width: 100vw;
    border-left: 0;
  }
  .fbk-head {
    padding: 16px 14px 12px 16px;
  }
  .fbk-tabs-bar {
    padding: 10px 16px 0;
  }
  .fbk-body {
    padding: 14px 16px calc(24px + env(safe-area-inset-bottom));
  }
  .fbk-close,
  .fbk-cat-btn,
  .fbk-touch,
  .fbk-input {
    min-height: 44px;
  }
  .fbk-close {
    min-width: 44px;
  }
}
</style>
