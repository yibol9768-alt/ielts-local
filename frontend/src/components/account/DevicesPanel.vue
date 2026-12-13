<script setup lang="ts">
// 多设备登录会话管理组件（GET /v1/auth/sessions + DELETE /v1/auth/sessions/:id）
import { computed, onMounted, reactive, watch } from "vue";
import Icon from "../ui/Icon.vue";
import { authState } from "@/lib/auth";
import { commercialState, formatDateCn, isCommercialSupported, loadSessions, revokeSession, type UserSessionItem } from "@/lib/commercial";
import { friendlyError } from "@/lib/errors";
import { confirmDialog, toast } from "@/lib/overlay";

const props = withDefaults(defineProps<{ autoLoad?: boolean }>(), { autoLoad: true });

const s = reactive({
  loading: false,
  revokingId: null as number | null,
  error: "",
  unsupported: false
});

const signed = computed(() => authState.status === "signedIn");
const offline = computed(() => authState.status === "offline");
const sessions = computed<UserSessionItem[]>(() => commercialState.sessions);

async function fetchList() {
  if (!signed.value) return;
  if (!isCommercialSupported()) {
    s.unsupported = true;
    return;
  }
  s.loading = true;
  s.error = "";
  s.unsupported = false;
  try {
    const r = await loadSessions();
    if (!r.ok) {
      if (r.unsupported) s.unsupported = true;
      else s.error = friendlyError(r.error, "暂时无法读取设备会话列表，请稍后重试。");
    }
  } catch (e: unknown) {
    s.error = friendlyError(e, "暂时无法读取设备会话列表，请检查网络后重试。");
  } finally {
    s.loading = false;
  }
}

async function handleRevoke(item: UserSessionItem) {
  if (s.revokingId !== null || item.isCurrent) return;
  const label = item.deviceName || "这台设备";
  const ok = await confirmDialog({
    title: `下线「${label}」？`,
    body: "下线后该设备的登录状态会立即失效，需重新输入手机号和密码登录；不会影响本设备及其他已登录设备。",
    ok: "确认下线",
    cancel: "取消",
    danger: true
  });
  if (!ok) return;
  s.revokingId = item.id;
  s.error = "";
  try {
    const r = await revokeSession(item.id);
    if (r.ok) {
      toast(`已下线「${label}」`, "ok");
    } else {
      const msg = friendlyError(r.error, "未能下线该设备，请稍后重试。");
      s.error = msg;
      toast(msg, "error");
    }
  } catch (e: unknown) {
    const msg = friendlyError(e, "暂时无法下线该设备，请检查网络后重试。");
    s.error = msg;
    toast(msg, "error");
  } finally {
    s.revokingId = null;
  }
}

onMounted(() => {
  if (props.autoLoad && signed.value) void fetchList();
});

watch(
  [() => authState.status, () => authState.user?.id ?? null],
  () => {
    if (props.autoLoad && signed.value) void fetchList();
  }
);
</script>

<template>
  <div class="dev-wrap" data-devices-panel>
    <div class="dev-head">
      <div class="dev-head-text">
        <span class="dev-title"><Icon name="shield" size="sm" />已登录设备明细</span>
        <span class="dev-sub">发现陌生设备可立即单独下线，保护学习记录与 AI 算力安全。</span>
      </div>
      <button v-if="signed && !s.unsupported" class="btn ghost sm dev-refresh" type="button" :disabled="s.loading" @click="fetchList">
        <Icon name="refresh" size="xs" />{{ s.loading ? "刷新中…" : "刷新" }}
      </button>
    </div>

    <div v-if="offline" class="dev-state">
      <Icon name="offline" size="sm" />
      <span>当前处于离线状态，联网后可查看并管理各设备会话。</span>
    </div>

    <div v-else-if="s.unsupported" class="dev-state">
      <Icon name="info" size="sm" />
      <span>当前客户端版本暂不支持分设备查看，可使用下方「退出所有设备」统一清空会话。</span>
    </div>

    <div v-else-if="s.error" class="dev-state dev-err" role="alert">
      <Icon name="info" size="sm" />
      <span>{{ s.error }}</span>
      <button class="btn ghost sm" type="button" @click="fetchList">重试</button>
    </div>

    <div v-else-if="s.loading && !sessions.length" class="dev-list">
      <div class="dev-skel skel" />
      <div class="dev-skel skel" />
    </div>

    <div v-else-if="!sessions.length" class="dev-state">
      <Icon name="info" size="sm" />
      <span>暂无可展示的活跃设备会话。</span>
    </div>

    <ul v-else class="dev-list" aria-label="已登录设备列表">
      <li v-for="item in sessions" :key="item.id" class="dev-item" :class="{ 'dev-current': item.isCurrent }" :data-session-id="item.id">
        <div class="dev-info">
          <div class="dev-name-row">
            <b class="dev-name">{{ item.deviceName || "未知设备" }}</b>
            <span v-if="item.isCurrent" class="tag ok dev-badge">当前设备</span>
          </div>
          <div class="dev-meta num">
            <span>最近活跃：{{ formatDateCn(item.lastUsedAt || item.createdAt, true) }}</span>
            <span class="dev-dot" aria-hidden="true">·</span>
            <span>登录于：{{ formatDateCn(item.createdAt) }}</span>
          </div>
        </div>
        <div class="dev-act">
          <span v-if="item.isCurrent" class="dev-cur-tip">当前会话</span>
          <button
            v-else
            class="btn sm danger dev-revoke-btn"
            type="button"
            :disabled="s.revokingId !== null"
            @click="handleRevoke(item)"
          >
            {{ s.revokingId === item.id ? "下线中…" : "下线此设备" }}
          </button>
        </div>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.dev-wrap {
  margin-top: 10px;
  padding: 12px 14px;
  border-radius: var(--r-lg);
  border: 1px solid var(--c-border);
  background: var(--c-surface-2);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.dev-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.dev-head-text {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.dev-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-13);
  font-weight: var(--fw-semibold);
  color: var(--c-text);
}
.dev-sub {
  font-size: var(--fs-12);
  color: var(--c-text-3);
  line-height: 1.5;
}
.dev-state {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: var(--c-surface);
  border: 1px solid var(--c-divider);
  font-size: var(--fs-12);
  color: var(--c-text-2);
  line-height: 1.5;
}
.dev-state.dev-err {
  background: var(--c-wrong-soft);
  border-color: transparent;
  color: var(--c-wrong-text);
}
.dev-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.dev-skel {
  height: 54px;
  border-radius: var(--r-md);
}
.dev-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: var(--c-surface);
  border: 1px solid var(--c-border);
}
.dev-item.dev-current {
  border-color: var(--c-border-strong);
}
.dev-info {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.dev-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.dev-name {
  font-size: var(--fs-13);
  font-weight: var(--fw-medium);
  color: var(--c-text);
  word-break: break-word;
}
.dev-badge {
  flex: none;
}
.dev-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: var(--fs-12);
  color: var(--c-text-3);
}
.dev-dot {
  opacity: 0.5;
}
.dev-act {
  flex: none;
}
.dev-cur-tip {
  font-size: var(--fs-12);
  color: var(--c-text-3);
  white-space: nowrap;
}
@media (max-width: 720px) {
  .dev-head {
    flex-direction: column;
  }
  .dev-refresh {
    min-height: 44px;
    align-self: flex-start;
  }
  .dev-item {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
  }
  .dev-revoke-btn {
    width: 100%;
    min-height: 44px;
  }
}
</style>
