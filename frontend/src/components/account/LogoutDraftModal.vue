<script setup lang="ts">
// 退出登录/注销前的未同步草稿保护弹窗：明确告知未同步的写作与听读草稿，提供取消、重试同步、导出备份、复制草稿与确认放弃后退出。
import { computed, reactive, watch } from "vue";
import Icon from "../ui/Icon.vue";
import Modal from "../ui/Modal.vue";
import {
  exportUnsyncedDraftsBackup,
  formatUnsyncedDraftsText,
  trySyncUnsyncedDrafts,
  type UnsyncedDraftReport
} from "@/lib/drafts";
import { toast } from "@/lib/overlay";

const props = withDefaults(defineProps<{
  open: boolean;
  action: "logout" | "logoutAll" | "delete";
  report: UnsyncedDraftReport;
  offline?: boolean;
  busy?: boolean;
}>(), { offline: false, busy: false });

const emit = defineEmits<{
  close: [];
  confirm: [];
  "update:report": [r: UnsyncedDraftReport];
}>();

const s = reactive({
  ack: false,
  syncing: false,
  exporting: false,
  statusText: "",
  statusTone: "" as "" | "ok" | "warn" | "bad"
});

watch(() => props.open, (v) => {
  if (v) {
    s.ack = false;
    s.syncing = false;
    s.exporting = false;
    s.statusText = "";
    s.statusTone = "";
  }
});

const hasUnsynced = computed(() => props.report.totalCount > 0);
const needsAck = computed(() => hasUnsynced.value || props.report.storageError);
const title = computed(() => {
  if (props.report.storageError && !hasUnsynced.value) return "无法核对本机草稿";
  if (!hasUnsynced.value) {
    return props.action === "logoutAll" ? "在所有设备上退出？" : props.action === "delete" ? "继续注销账号？" : "退出登录？";
  }
  return `有 ${props.report.totalCount} 份草稿尚未同步`;
});

const summaryLine = computed(() => {
  const parts: string[] = [];
  if (props.report.writingCount > 0) parts.push(`${props.report.writingCount} 篇写作`);
  if (props.report.examCount > 0) parts.push(`${props.report.examCount} 份阅读/听力`);
  return parts.join("、");
});

const confirmLabel = computed(() => {
  if (props.busy) return "正在处理…";
  if (!needsAck.value) {
    return props.action === "logoutAll" ? "全部退出" : props.action === "delete" ? "继续注销" : "退出登录";
  }
  if (props.action === "logoutAll") return "放弃草稿并全部退出";
  if (props.action === "delete") return "放弃草稿并继续注销";
  return "放弃草稿并退出";
});

const visibleItems = computed(() => props.report.items.slice(0, 6));
const extraCount = computed(() => Math.max(0, props.report.items.length - visibleItems.value.length));

async function retrySync() {
  if (s.syncing || props.busy) return;
  s.syncing = true;
  s.statusText = "";
  s.statusTone = "";
  try {
    const res = await trySyncUnsyncedDrafts();
    emit("update:report", res.report);
    if (res.syncedAll) {
      s.statusTone = "ok";
      s.statusText = "所有草稿已同步到云端，现在可以安全退出。";
      toast("草稿已同步到云端", "ok");
    } else if (res.report.storageError) {
      s.statusTone = "bad";
      s.statusText = "本机存储读取异常，未能确认同步状态。";
    } else {
      s.statusTone = "warn";
      s.statusText = `仍有 ${res.report.totalCount} 份草稿尚未同步到云端，请先导出备份或取消退出。`;
    }
  } finally {
    s.syncing = false;
  }
}

async function doExport() {
  if (s.exporting || props.busy || !hasUnsynced.value) return;
  s.exporting = true;
  try {
    const r = await exportUnsyncedDraftsBackup(props.report);
    if (r.ok) {
      s.statusTone = "ok";
      s.statusText = r.file ? `已导出备份文件（${r.file}），请妥善保存。` : "已导出草稿备份文件，请妥善保存。";
      toast("未同步草稿已导出备份", "ok");
    } else if (r.cancelled) {
      s.statusTone = "warn";
      s.statusText = "已取消导出，草稿尚未备份。";
    } else {
      s.statusTone = "bad";
      s.statusText = r.error || "导出没有成功，可以改用「复制草稿」备份。";
    }
  } finally {
    s.exporting = false;
  }
}

async function doCopy() {
  if (!hasUnsynced.value) return;
  const text = formatUnsyncedDraftsText(props.report);
  if (!text) return;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      s.statusTone = "ok";
      s.statusText = "已复制全部未同步草稿，可先粘贴到备忘录保存。";
      toast("已复制未同步草稿", "ok");
      return;
    }
  } catch { /* 回退 */ }
  try {
    const el = document.createElement("textarea");
    el.value = text;
    el.setAttribute("readonly", "");
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    el.remove();
    if (ok) {
      s.statusTone = "ok";
      s.statusText = "已复制全部未同步草稿，可先粘贴到备忘录保存。";
      toast("已复制未同步草稿", "ok");
      return;
    }
  } catch { /* 忽略 */ }
  s.statusTone = "bad";
  s.statusText = "复制没有成功，请点击「导出备份」或先取消退出。";
}

function submitConfirm() {
  if (props.busy || s.syncing) return;
  if (needsAck.value && !s.ack) return;
  emit("confirm");
}
</script>

<template>
  <Modal v-if="open" :title="title" :width="480" :closable="!busy && !s.syncing" @close="emit('close')">
    <div class="ldm-wrap">
      <p v-if="hasUnsynced" class="ldm-body">
        当前还有 <b>{{ summaryLine }}</b> 尚未同步到云端{{ offline ? "（当前处于离线状态）" : "" }}。为防止切换账号后他人看到你的内容，退出登录会清除本机草稿，未同步的内容清除后无法自动恢复。
      </p>
      <p v-else-if="report.storageError" class="ldm-body">
        本机存储暂时无法访问，无法核对是否存在未同步草稿，退出时也可能无法完整清理本机记录。建议先取消退出并检查存储状态。
      </p>
      <p v-else class="ldm-body">
        本机草稿已全部同步到云端，现在可以安全退出登录。
      </p>

      <ul v-if="hasUnsynced" class="ldm-list" aria-label="未同步草稿列表">
        <li v-for="item in visibleItems" :key="item.localKey" class="ldm-item">
          <span class="ldm-tag">{{ item.channel === "writing" ? "写作" : item.channel === "listening" ? "听力" : "阅读" }}</span>
          <div class="ldm-meta">
            <b class="ldm-name">{{ item.title }}</b>
            <span class="ldm-prev">{{ item.preview }}</span>
          </div>
        </li>
        <li v-if="extraCount > 0" class="ldm-more">另有 {{ extraCount }} 份未同步草稿</li>
      </ul>

      <div v-if="hasUnsynced" class="ldm-tools">
        <button class="btn sm" type="button" :disabled="s.syncing || busy" @click="retrySync">
          <Icon name="refresh" size="xs" />{{ s.syncing ? "正在同步…" : "重试同步" }}
        </button>
        <button class="btn sm" type="button" :disabled="s.exporting || busy" @click="doExport">
          <Icon name="download" size="xs" />{{ s.exporting ? "正在导出…" : "导出备份" }}
        </button>
        <button class="btn ghost sm" type="button" :disabled="busy" @click="doCopy">复制草稿</button>
      </div>

      <p v-if="s.statusText" class="ldm-status" :class="`is-${s.statusTone}`" role="status">{{ s.statusText }}</p>

      <label v-if="needsAck" class="ldm-ack">
        <input v-model="s.ack" type="checkbox" :disabled="busy || s.syncing" />
        <span>{{ hasUnsynced ? "我已备份，或确认放弃这些未同步草稿并退出" : "我已了解上述风险，仍要退出" }}</span>
      </label>
    </div>

    <template #footer>
      <button class="btn" type="button" :disabled="busy || s.syncing" @click="emit('close')">取消</button>
      <button
        class="btn"
        :class="needsAck ? 'danger solid' : 'primary'"
        type="button"
        :disabled="busy || s.syncing || (needsAck && !s.ack)"
        @click="submitConfirm"
      >
        {{ confirmLabel }}
      </button>
    </template>
  </Modal>
</template>

<style>
.ldm-wrap { display: flex; flex-direction: column; gap: 12px; }
.ldm-body { margin: 0; font-size: var(--fs-13); line-height: 1.65; color: var(--c-text-2); }
.ldm-body b { color: var(--c-text); }
.ldm-list { list-style: none; margin: 0; padding: 8px 10px; border-radius: var(--r-lg); border: 1px solid var(--c-border); background: var(--c-surface-2, var(--n-50)); display: flex; flex-direction: column; gap: 8px; max-height: 190px; overflow-y: auto; }
.ldm-item { display: flex; align-items: flex-start; gap: 8px; font-size: var(--fs-12); line-height: 1.45; }
.ldm-tag { flex: none; padding: 1px 6px; border-radius: 6px; background: var(--c-warn-soft); color: var(--c-warn-text); font-weight: 500; }
.ldm-meta { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.ldm-name { color: var(--c-text); font-weight: 500; }
.ldm-prev { color: var(--c-text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ldm-more { font-size: var(--fs-12); color: var(--c-text-3); text-align: center; }
.ldm-tools { display: flex; flex-wrap: wrap; gap: 8px; }
.ldm-status { margin: 0; padding: 8px 10px; border-radius: var(--r-md); font-size: var(--fs-12); line-height: 1.5; }
.ldm-status.is-ok { background: var(--c-correct-soft); color: var(--c-correct-text); }
.ldm-status.is-warn { background: var(--c-warn-soft); color: var(--c-warn-text); }
.ldm-status.is-bad { background: var(--c-wrong-soft); color: var(--c-wrong-text); }
.ldm-ack { display: flex; align-items: flex-start; gap: 8px; font-size: var(--fs-13); color: var(--c-text); line-height: 1.5; cursor: pointer; }
.ldm-ack input { margin-top: 3px; flex: none; }
</style>
