<script setup lang="ts">
import { computed } from "vue";
import Icon from "@/components/ui/Icon.vue";
import Modal from "@/components/ui/Modal.vue";
import type { RecordConflict } from "@/web/records";

const props = withDefaults(defineProps<{
  conflict: RecordConflict;
  busy?: boolean;
  actionError?: string;
  variant?: "bar" | "card";
  uploadButtonClass?: string;
  discardOpen?: boolean;
  discardDetail?: string;
}>(), {
  busy: false,
  actionError: "",
  variant: "bar",
  uploadButtonClass: "",
  discardOpen: false,
  discardDetail: ""
});

const emit = defineEmits<{
  upload: [];
  "open-discard": [];
  "confirm-discard": [];
  "cancel-discard": [];
  pull: [];
  dismiss: [];
}>();

const summaryText = computed(() => {
  if (props.conflict.reason === "remote-clear-vs-unsynced-local") {
    return props.conflict.kind === "writing-draft"
      ? "另一台设备已清空或交卷，但本机仍有未同步作文草稿；不会自动覆盖云端，请选择上传或放弃。"
      : "另一台设备已清空或交卷，但本机仍有未同步草稿；不会自动覆盖云端，请选择上传或放弃。";
  }
  return "另一台设备已有更新的草稿，对方新稿仍在云端，本次清除未覆盖。可拉取最新草稿继续作答。";
});

const discardBody = computed(() => {
  if (props.discardDetail) return props.discardDetail;
  return props.conflict.kind === "writing-draft"
    ? "将仅删除本机未同步的作文草稿，不会影响其他设备后续保存的新草稿。此操作无法撤销。"
    : "将仅删除本机未同步的作答草稿，不会影响其他设备后续保存的新草稿。此操作无法撤销。";
});
</script>

<template>
  <div
    class="dcb-wrap"
    :class="[`dcb-${variant}`, conflict.reason === 'remote-clear-vs-unsynced-local' ? 'is-local' : 'is-remote']"
    role="alert"
    aria-live="polite"
  >
    <div class="dcb-main">
      <Icon name="info" size="sm" class="dcb-ic" />
      <div class="dcb-copy">
        <p class="dcb-msg">{{ summaryText }}</p>
        <p v-if="actionError" class="dcb-err" role="alert">{{ actionError }}</p>
      </div>
    </div>
    <div class="dcb-actions">
      <template v-if="conflict.reason === 'remote-clear-vs-unsynced-local'">
        <button
          class="btn sm primary"
          :class="uploadButtonClass"
          type="button"
          :disabled="busy"
          @click="emit('upload')"
        >
          {{ busy ? "正在上传…" : "上传本机草稿" }}
        </button>
        <button
          class="btn sm danger"
          type="button"
          :disabled="busy"
          @click="emit('open-discard')"
        >
          放弃本机草稿
        </button>
      </template>
      <template v-else>
        <button
          class="btn sm primary"
          type="button"
          :disabled="busy"
          @click="emit('pull')"
        >
          {{ busy ? "正在拉取…" : "拉取云端最新草稿" }}
        </button>
        <button
          class="btn ghost sm"
          type="button"
          :disabled="busy"
          @click="emit('dismiss')"
        >
          暂不拉取
        </button>
      </template>
    </div>

    <Modal
      v-if="discardOpen && conflict.reason === 'remote-clear-vs-unsynced-local'"
      title="放弃本机草稿？"
      :width="440"
      @close="emit('cancel-discard')"
    >
      <p class="confirm-body">{{ discardBody }}</p>
      <template #footer>
        <button class="btn" type="button" :disabled="busy" @click="emit('cancel-discard')">取消</button>
        <button class="btn danger" type="button" :disabled="busy" @click="emit('confirm-discard')">确认放弃本机草稿</button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.dcb-wrap {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  font-size: var(--fs-12);
  line-height: 1.5;
  background: var(--c-warn-soft);
  color: var(--c-warn-text);
}
.dcb-bar {
  padding: 9px 20px;
  border-bottom: 1px solid var(--c-exam-split);
}
.dcb-card {
  padding: 10px 12px;
  margin-bottom: 10px;
  border-radius: var(--r-lg);
}
.dcb-main {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  flex: 1 1 240px;
  min-width: 0;
}
.dcb-ic {
  flex: none;
  margin-top: 2px;
}
.dcb-copy {
  min-width: 0;
  flex: 1;
}
.dcb-msg {
  margin: 0;
  overflow-wrap: anywhere;
}
.dcb-err {
  margin: 4px 0 0;
  color: var(--c-wrong-text);
  font-weight: 500;
  overflow-wrap: anywhere;
}
.dcb-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  flex: none;
}
@media (max-width: 720px) {
  .dcb-bar {
    padding: 8px 12px;
    gap: 8px;
  }
  .dcb-card {
    padding: 8px 10px;
    margin-bottom: 8px;
  }
  .dcb-actions {
    width: 100%;
  }
}
</style>
