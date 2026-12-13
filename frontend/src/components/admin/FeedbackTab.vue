<script setup lang="ts">
// 运维管理台 · 用户反馈工单台（筛选、查看非 PII 诊断信息、更新状态与官方回复）
import { computed, onMounted, reactive, watch } from "vue";
import Icon from "@/components/ui/Icon.vue";
import { adminApi, type AdminFeedbackRow } from "@/lib/adminApi";
import { FEEDBACK_CATEGORIES, feedbackCategoryLabel, feedbackStatusLabel, formatDateCn, type FeedbackStatus } from "@/lib/commercial";
import { toast } from "@/lib/overlay";

const props = defineProps<{ refreshKey: number }>();
const emit = defineEmits<{ forbidden: [] }>();

const filters = reactive({
  status: "",
  category: "",
  userId: "",
  page: 1,
  limit: 20
});

const state = reactive({
  loading: false,
  error: "",
  items: [] as AdminFeedbackRow[],
  total: 0,
  savingId: null as number | null
});

const drafts = reactive<Record<number, { status: FeedbackStatus; replyText: string; showDiag: boolean }>>({});
const totalPages = computed(() => Math.max(1, Math.ceil(state.total / filters.limit)));

function ensureDraft(tk: AdminFeedbackRow) {
  if (!drafts[tk.id]) {
    drafts[tk.id] = {
      status: tk.status,
      replyText: tk.replyText || "",
      showDiag: false
    };
  }
  return drafts[tk.id];
}

async function load(resetPage = false) {
  if (resetPage) filters.page = 1;
  state.loading = true;
  state.error = "";
  try {
    const res = await adminApi.listFeedback({
      status: filters.status,
      category: filters.category,
      userId: filters.userId,
      page: filters.page,
      limit: filters.limit
    });
    if (!res.ok) {
      if (res.forbidden) emit("forbidden");
      state.error = res.error;
      return;
    }
    state.items = res.data.items || [];
    state.total = Number(res.data.total) || 0;
    for (const tk of state.items) {
      drafts[tk.id] = {
        status: tk.status,
        replyText: tk.replyText || "",
        showDiag: drafts[tk.id]?.showDiag ?? false
      };
    }
  } finally {
    state.loading = false;
  }
}

async function saveTicket(tk: AdminFeedbackRow) {
  if (state.savingId !== null) return;
  const d = ensureDraft(tk);
  state.savingId = tk.id;
  try {
    const res = await adminApi.updateFeedback(tk.id, {
      status: d.status,
      replyText: d.replyText.trim() || null
    });
    if (!res.ok) {
      if (res.forbidden) emit("forbidden");
      toast(res.error, "error");
      return;
    }
    const idx = state.items.findIndex((x) => x.id === tk.id);
    if (idx >= 0) {
      state.items[idx] = { ...state.items[idx], ...res.data.ticket };
    }
    toast(`工单 #${tk.id} 已保存并回复`, "ok");
  } finally {
    state.savingId = null;
  }
}

onMounted(() => { void load(true); });
watch(() => props.refreshKey, () => { void load(false); });
</script>

<template>
  <div class="adm-fb" data-admin-feedback>
    <form class="card adm-filter-bar" @submit.prevent="load(true)">
      <select v-model="filters.status" class="adm-select" aria-label="按工单状态筛选" @change="load(true)">
        <option value="">全部状态</option>
        <option value="open">待处理</option>
        <option value="in_progress">处理中</option>
        <option value="resolved">已解决</option>
        <option value="closed">已关闭</option>
      </select>
      <select v-model="filters.category" class="adm-select" aria-label="按分类筛选" @change="load(true)">
        <option value="">全部分类</option>
        <option v-for="c in FEEDBACK_CATEGORIES" :key="c.key" :value="c.key">{{ c.label }}</option>
      </select>
      <div class="input adm-uid-input">
        <input v-model="filters.userId" type="text" placeholder="用户 ID（选填）" />
      </div>
      <button class="btn primary sm adm-touch" type="submit" :disabled="state.loading">筛选</button>
      <span class="label num adm-total">共 {{ state.total }} 条工单</span>
    </form>

    <div v-if="state.error" class="adm-alert adm-alert-bad" role="alert">{{ state.error }}</div>

    <div v-else-if="state.loading && !state.items.length" class="adm-skel-col">
      <div class="adm-skel skel" />
      <div class="adm-skel skel" />
    </div>

    <div v-else-if="!state.items.length" class="card adm-empty">当前筛选条件下暂无用户反馈工单。</div>

    <div v-else class="adm-ticket-list">
      <article v-for="tk in state.items" :key="tk.id" class="card adm-ticket" :data-admin-ticket-id="tk.id">
        <div class="adm-tk-head">
          <div class="adm-tk-badges">
            <b class="num">#{{ tk.id }}</b>
            <span class="tag">{{ feedbackCategoryLabel(tk.category) }}</span>
            <span class="tag" :class="feedbackStatusLabel(tk.status).tone">{{ feedbackStatusLabel(tk.status).text }}</span>
            <span class="adm-tk-user num">{{ tk.userPhoneMasked }}（UID {{ tk.userId }}{{ tk.userNickname ? ` · ${tk.userNickname}` : "" }}）</span>
          </div>
          <span class="adm-tk-time num">{{ formatDateCn(tk.createdAt, true) }}</span>
        </div>

        <h4 class="adm-tk-subj">{{ tk.subject }}</h4>
        <p class="adm-tk-msg selectable">{{ tk.message }}</p>

        <div v-if="tk.diagnostics" class="adm-diag">
          <button type="button" class="adm-diag-btn" @click="ensureDraft(tk).showDiag = !ensureDraft(tk).showDiag">
            <Icon name="info" size="xs" />{{ ensureDraft(tk).showDiag ? "收起诊断信息" : "查看非 PII 诊断信息" }}
          </button>
          <pre v-if="ensureDraft(tk).showDiag" class="adm-diag-pre selectable">{{ JSON.stringify(tk.diagnostics, null, 2) }}</pre>
        </div>

        <form class="adm-reply-form" @submit.prevent="saveTicket(tk)">
          <div class="adm-reply-top">
            <label class="adm-inline-field">
              <span>工单状态</span>
              <select v-model="ensureDraft(tk).status" class="adm-select">
                <option value="open">待处理</option>
                <option value="in_progress">处理中</option>
                <option value="resolved">已解决</option>
                <option value="closed">已关闭</option>
              </select>
            </label>
            <span v-if="tk.repliedAt" class="label num">上次回复：{{ formatDateCn(tk.repliedAt, true) }}</span>
          </div>
          <textarea
            v-model="ensureDraft(tk).replyText"
            class="textarea adm-reply-ta"
            rows="2"
            maxlength="4000"
            placeholder="输入给用户的官方回复（用户将在应用内「我的工单」直接看到）"
          />
          <div class="adm-reply-foot">
            <button class="btn primary sm adm-touch" type="submit" :disabled="state.savingId !== null">
              {{ state.savingId === tk.id ? "保存中…" : "保存状态并回复" }}
            </button>
          </div>
        </form>
      </article>
    </div>

    <div v-if="totalPages > 1" class="adm-pager">
      <button class="btn sm adm-touch" type="button" :disabled="filters.page <= 1 || state.loading" @click="filters.page--; load()">上一页</button>
      <span class="label num">{{ filters.page }} / {{ totalPages }}</span>
      <button class="btn sm adm-touch" type="button" :disabled="filters.page >= totalPages || state.loading" @click="filters.page++; load()">下一页</button>
    </div>
  </div>
</template>

<style scoped>
.adm-fb {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.adm-filter-bar {
  padding: 12px 14px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.adm-select {
  height: 36px;
  padding: 0 10px;
  border-radius: var(--r-md);
  border: 1px solid var(--c-border-strong);
  background: var(--n-0);
  color: var(--c-text);
  font-size: var(--fs-13);
  transition: border-color var(--dur-fast) var(--ease), box-shadow var(--dur-fast) var(--ease);
}
.adm-select:hover {
  border-color: var(--n-400);
}
.adm-select:focus {
  border-color: var(--c-primary);
  box-shadow: 0 0 0 3px var(--c-focus);
}
.adm-select option {
  background: var(--c-surface);
  color: var(--c-text);
}
.adm-uid-input {
  width: 148px;
  height: 36px;
}
.adm-total {
  margin-left: auto;
}
.adm-alert {
  padding: 10px 12px;
  border-radius: var(--r-md);
  font-size: var(--fs-12);
}
.adm-alert-bad {
  background: var(--c-wrong-soft);
  color: var(--c-wrong-text);
}
.adm-skel-col {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.adm-skel {
  height: 150px;
  border-radius: var(--r-xl);
}
.adm-empty {
  padding: 28px 16px;
  text-align: center;
  font-size: var(--fs-13);
  color: var(--c-text-3);
}
.adm-ticket-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.adm-ticket {
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.adm-tk-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}
.adm-tk-badges {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.adm-tk-user,
.adm-tk-time {
  font-size: var(--fs-12);
  color: var(--c-text-3);
}
.adm-tk-subj {
  font-size: var(--fs-15);
  font-weight: var(--fw-semibold);
  color: var(--c-text);
}
.adm-tk-msg {
  font-size: var(--fs-13);
  color: var(--c-text-2);
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;
}
.adm-diag-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 0;
  background: transparent;
  padding: 0;
  font-size: var(--fs-12);
  color: var(--c-primary-text);
}
.adm-diag-btn:hover {
  text-decoration: underline;
}
.adm-diag-pre {
  margin: 6px 0 0;
  padding: 8px 10px;
  border-radius: var(--r-sm);
  background: var(--c-surface-2);
  border: 1px solid var(--c-divider);
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--c-text-2);
  overflow-x: auto;
}
.adm-reply-form {
  padding-top: 10px;
  border-top: 1px solid var(--c-divider);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.adm-reply-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}
.adm-inline-field {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: var(--fs-12);
  color: var(--c-text-2);
}
.adm-reply-ta {
  min-height: 68px;
}
.adm-reply-foot {
  display: flex;
  justify-content: flex-end;
}
.adm-pager {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
}
@media (max-width: 720px) {
  .adm-ticket {
    padding: 14px;
  }
  .adm-select,
  .adm-uid-input,
  .adm-touch {
    min-height: 44px;
  }
  .adm-uid-input {
    width: 100%;
  }
  .adm-total {
    margin-left: 0;
    width: 100%;
  }
  .adm-reply-foot .btn {
    width: 100%;
  }
}
</style>
