<script setup lang="ts">
// 个人备考资料编辑弹窗（昵称 / 目标分 / 考试日期 / 备考目标）
import { computed, reactive, watch } from "vue";
import Icon from "../ui/Icon.vue";
import Modal from "../ui/Modal.vue";
import { extractUserProfile, saveProfile, type UserProfile } from "@/lib/commercial";
import { friendlyError } from "@/lib/errors";
import { toast } from "@/lib/overlay";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: []; saved: [profile: UserProfile] }>();

const BAND_OPTIONS = [5.5, 6.0, 6.5, 7.0, 7.5, 8.0, 8.5, 9.0];

const form = reactive({
  nickname: "",
  targetBand: null as number | null,
  examDate: "",
  studyGoal: "",
  busy: false,
  error: ""
});

function hydrate() {
  const p = extractUserProfile();
  form.nickname = p.nickname ?? "";
  form.targetBand = p.targetBand ?? null;
  form.examDate = p.examDate ?? "";
  form.studyGoal = p.studyGoal ?? "";
  form.error = "";
  form.busy = false;
}

watch(
  () => props.open,
  (v) => {
    if (v) hydrate();
  },
  { immediate: true }
);

const looksLikePhone = computed(() => /1[3-9]\d{9}/.test(form.nickname.replace(/\D/g, "")));
const nickLen = computed(() => [...form.nickname.trim()].length);
const goalLen = computed(() => [...form.studyGoal.trim()].length);

async function submit() {
  if (form.busy) return;
  form.error = "";
  const nickname = form.nickname.trim();
  const studyGoal = form.studyGoal.trim();
  const examDate = form.examDate.trim();
  if (nickname && [...nickname].length > 32) {
    form.error = "昵称最多 32 个字符。";
    return;
  }
  if (examDate && !/^\d{4}-\d{2}-\d{2}$/.test(examDate)) {
    form.error = "考试日期格式应为 YYYY-MM-DD。";
    return;
  }
  if ([...studyGoal].length > 200) {
    form.error = "备考目标最多 200 个字符。";
    return;
  }
  form.busy = true;
  try {
    const res = await saveProfile({
      nickname: nickname || null,
      targetBand: form.targetBand,
      examDate: examDate || null,
      studyGoal: studyGoal || null
    });
    if (!res.ok) {
      form.error = friendlyError(res.error, "备考资料保存失败，请稍后重试。");
      return;
    }
    toast("备考资料已保存", "ok");
    emit("saved", res.data);
    emit("close");
  } catch (e: unknown) {
    form.error = friendlyError(e, "暂时无法保存资料，请检查网络后重试。");
  } finally {
    form.busy = false;
  }
}
</script>

<template>
  <Modal
    v-if="open"
    title="编辑备考资料"
    subtitle="仅用于个性化称呼、成绩单展示与备考节奏参考，不会公开泄露你的手机号。"
    :width="480"
    :closable="!form.busy"
    @close="emit('close')"
  >
    <form class="prf-form" novalidate @submit.prevent="submit">
      <div class="prf-field">
        <div class="prf-label-row">
          <label class="prf-label" for="prf-nick">昵称</label>
          <span class="prf-count num">{{ nickLen }}/32</span>
        </div>
        <div class="input prf-input">
          <input
            id="prf-nick"
            v-model="form.nickname"
            type="text"
            maxlength="32"
            placeholder="例如：阿舟、7.5冲刺同学（留空则不显示昵称）"
            @input="form.error = ''"
          />
        </div>
        <p v-if="looksLikePhone" class="prf-warn">
          <Icon name="info" size="xs" />建议不要把手机号填作昵称，避免分享成绩单或海报时暴露隐私。
        </p>
      </div>

      <div class="prf-field">
        <span class="prf-label">目标总分（Band）</span>
        <div class="prf-bands" role="group" aria-label="选择雅思目标分">
          <button
            type="button"
            class="prf-chip"
            :class="{ on: form.targetBand === null }"
            @click="form.targetBand = null"
          >
            暂不设置
          </button>
          <button
            v-for="b in BAND_OPTIONS"
            :key="b"
            type="button"
            class="prf-chip num"
            :class="{ on: form.targetBand === b }"
            @click="form.targetBand = b"
          >
            {{ b.toFixed(1) }}
          </button>
        </div>
      </div>

      <div class="prf-field">
        <div class="prf-label-row">
          <label class="prf-label" for="prf-date">目标考试日期</label>
          <button v-if="form.examDate" type="button" class="prf-clear" @click="form.examDate = ''">清除日期</button>
        </div>
        <div class="input prf-input">
          <input id="prf-date" v-model="form.examDate" type="date" @input="form.error = ''" />
        </div>
      </div>

      <div class="prf-field">
        <div class="prf-label-row">
          <label class="prf-label" for="prf-goal">备考目标与重点</label>
          <span class="prf-count num">{{ goalLen }}/200</span>
        </div>
        <textarea
          id="prf-goal"
          v-model="form.studyGoal"
          class="textarea prf-textarea"
          rows="3"
          maxlength="200"
          placeholder="例如：12 周冲刺总分 7.0，小分不低于 6.5，重点强化 Task 2 逻辑与口语 Part 3"
          @input="form.error = ''"
        />
      </div>

      <div v-if="form.error" class="prf-err" role="alert">
        <Icon name="info" size="xs" /><span>{{ form.error }}</span>
      </div>
    </form>

    <template #footer>
      <button class="btn prf-btn" type="button" :disabled="form.busy" @click="emit('close')">取消</button>
      <button class="btn primary prf-btn" type="button" :disabled="form.busy" @click="submit">
        {{ form.busy ? "保存中…" : "保存资料" }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.prf-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding-bottom: 4px;
}
.prf-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.prf-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.prf-label {
  font-size: var(--fs-12);
  font-weight: var(--fw-medium);
  color: var(--c-text-2);
}
.prf-count {
  font-size: var(--fs-11);
  color: var(--c-text-3);
}
.prf-clear {
  border: 0;
  background: transparent;
  padding: 0;
  font-size: var(--fs-12);
  color: var(--c-primary-text);
  cursor: pointer;
}
.prf-clear:hover {
  text-decoration: underline;
}
.prf-input {
  height: 40px;
}
.prf-warn {
  display: flex;
  align-items: center;
  gap: 5px;
  margin: 0;
  font-size: var(--fs-12);
  color: var(--c-warn-text);
  line-height: 1.5;
}
.prf-bands {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.prf-chip {
  height: 32px;
  padding: 0 11px;
  border-radius: var(--r-sm);
  border: 1px solid var(--c-border-strong);
  background: var(--c-surface);
  color: var(--c-text-2);
  font-size: var(--fs-12);
  font-weight: var(--fw-medium);
  transition: background var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.prf-chip:hover {
  background: var(--c-hover);
  color: var(--c-text);
}
.prf-chip.on {
  background: var(--c-primary-soft);
  border-color: var(--c-primary);
  color: var(--c-primary-text);
}
.prf-textarea {
  min-height: 84px;
}
.prf-err {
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
@media (max-width: 720px) {
  .prf-input {
    min-height: 44px;
  }
  .prf-chip,
  .prf-btn {
    min-height: 44px;
  }
}
</style>
