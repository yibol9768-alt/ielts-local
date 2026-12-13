<script setup lang="ts">
// 分享海报预览与定制弹窗（小红书 3:4 / 朋友圈 2:3 · 象牙浅色 / 炭黑深色 · 隐私脱敏）
import { computed, reactive, watch } from "vue";
import Modal from "@/components/ui/Modal.vue";
import Icon from "@/components/ui/Icon.vue";
import { toast } from "@/lib/overlay";
import { friendlyError } from "@/lib/errors";
import {
  buildShareCardSvg,
  buildShareCopy,
  containsPhoneNumber,
  copyShareCardImageToClipboard,
  copyShareText,
  downloadShareCardPng,
  sanitizeInviteCode,
  sanitizeNickname,
  svgToDataUrl,
  type ShareCardAspect,
  type ShareCardPayload,
  type ShareCardScoreData,
  type ShareCardStreakData,
  type ShareCardTemplate,
  type ShareCardTheme
} from "@/lib/shareCard";

const props = withDefaults(
  defineProps<{
    initialTemplate?: ShareCardTemplate;
    scoreData?: ShareCardScoreData | null;
    streakData?: ShareCardStreakData | null;
    defaultNickname?: string | null;
    defaultInviteCode?: string | null;
  }>(),
  {
    initialTemplate: "score",
    scoreData: null,
    streakData: null,
    defaultNickname: "备考同学",
    defaultInviteCode: ""
  }
);

const emit = defineEmits<{
  close: [];
}>();

const form = reactive({
  template: props.initialTemplate as ShareCardTemplate,
  theme: "ivory" as ShareCardTheme,
  aspect: "xhs" as ShareCardAspect,
  hidePhone: true,
  nickname: sanitizeNickname(props.defaultNickname, "备考同学"),
  showInvite: Boolean(sanitizeInviteCode(props.defaultInviteCode)),
  inviteCode: sanitizeInviteCode(props.defaultInviteCode) || "IELTS7",
  exporting: false,
  copyingImg: false
});

watch(
  () => props.initialTemplate,
  (next) => {
    form.template = next;
  }
);

const nicknameHadPhone = computed(() => containsPhoneNumber(form.nickname));

const effectiveNickname = computed(() =>
  form.hidePhone ? sanitizeNickname(form.nickname, "备考同学") : sanitizeNickname(form.nickname, "备考同学")
);

const effectiveInviteCode = computed(() => sanitizeInviteCode(form.inviteCode));

const payload = computed<ShareCardPayload>(() => ({
  template: form.template,
  theme: form.theme,
  aspect: form.aspect,
  nickname: effectiveNickname.value,
  hidePhone: true,
  inviteCode: form.showInvite ? effectiveInviteCode.value : "",
  showInvite: form.showInvite && Boolean(effectiveInviteCode.value),
  score: props.scoreData || {
    overall: null,
    skills: {}
  },
  streak: props.streakData || {
    streakDays: 1,
    totalQuestions: 0,
    masteredWords: 0,
    weeklyCompletionPct: null
  }
}));

const svgMarkup = computed(() => buildShareCardSvg(payload.value));
const previewUrl = computed(() => svgToDataUrl(svgMarkup.value));
const shareCopy = computed(() => buildShareCopy(payload.value));

async function onDownloadPng() {
  if (form.exporting) return;
  form.exporting = true;
  try {
    await downloadShareCardPng(payload.value);
    toast("高清 2x 分享海报已开始下载", "ok");
  } catch (e: unknown) {
    toast(friendlyError(e, "海报导出失败，请稍后重试"), "error");
  } finally {
    form.exporting = false;
  }
}

async function onCopyImage() {
  if (form.copyingImg) return;
  form.copyingImg = true;
  try {
    const r = await copyShareCardImageToClipboard(payload.value);
    if (r.ok) {
      toast("高清海报已复制到剪贴板，可直接粘贴发送", "ok");
    } else {
      toast(r.reason || "当前环境不支持直接复制图片，请点击下载 PNG", "info", { ms: 4200 });
    }
  } finally {
    form.copyingImg = false;
  }
}

async function onCopyText() {
  const ok = await copyShareText(shareCopy.value);
  if (ok) {
    toast("小红书 / 朋友圈打卡文案已复制", "ok");
  } else {
    toast("复制失败，请手动选中上方文案复制", "error");
  }
}
</script>

<template>
  <Modal
    title="生成分享海报"
    subtitle="本地离线生成 2x 高清长图（刷题永久免费 · 只为 AI 算力付费），默认隐藏手机号，适配小红书与微信朋友圈。"
    :width="860"
    @close="emit('close')"
  >
    <div class="spost-layout">
      <!-- Left: Live Poster Preview -->
      <div class="spost-stage">
        <div
          class="spost-preview-box"
          :class="[`spost-aspect-${form.aspect}`, `spost-theme-${form.theme}`]"
          :data-template="form.template"
          :data-theme="form.theme"
          :data-aspect="form.aspect"
        >
          <img :src="previewUrl" alt="分享海报实时预览" class="spost-preview-img" />
        </div>
        <p class="spost-dim num">
          {{ form.aspect === "moments" ? "朋友圈竖版 1080 × 1620（2x 输出 2160 × 3240）" : "小红书 3:4 比例 1080 × 1440（2x 输出 2160 × 2880）" }}
        </p>
      </div>

      <!-- Right: Customization Panel -->
      <div class="spost-controls">
        <div class="spost-group">
          <span class="spost-label">海报模板</span>
          <div class="seg spost-seg" role="tablist" aria-label="选择海报模板">
            <button
              type="button"
              role="tab"
              :aria-selected="form.template === 'score'"
              :class="{ on: form.template === 'score' }"
              @click="form.template = 'score'"
            >
              模考成绩单卡
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="form.template === 'streak'"
              :class="{ on: form.template === 'streak' }"
              @click="form.template = 'streak'"
            >
              连续打卡里程碑
            </button>
          </div>
        </div>

        <div class="spost-row-two">
          <div class="spost-group">
            <span class="spost-label">画幅比例</span>
            <div class="seg sm spost-seg">
              <button type="button" :class="{ on: form.aspect === 'xhs' }" @click="form.aspect = 'xhs'">小红书 3:4</button>
              <button type="button" :class="{ on: form.aspect === 'moments' }" @click="form.aspect = 'moments'">朋友圈 2:3</button>
            </div>
          </div>

          <div class="spost-group">
            <span class="spost-label">纸面主题</span>
            <div class="seg sm spost-seg">
              <button type="button" :class="{ on: form.theme === 'ivory' }" @click="form.theme = 'ivory'">
                <Icon name="sun" size="xs" />象牙浅色
              </button>
              <button type="button" :class="{ on: form.theme === 'charcoal' }" @click="form.theme = 'charcoal'">
                <Icon name="moon" size="xs" />炭黑深色
              </button>
            </div>
          </div>
        </div>

        <!-- Privacy & Nickname -->
        <div class="spost-panel">
          <div class="spost-switch-row">
            <div class="spost-switch-text">
              <b><Icon name="shield" size="xs" /> 隐藏手机号，仅显示昵称</b>
              <small>隐私保护已开启，真实手机号绝不会渲染到海报中</small>
            </div>
            <button
              type="button"
              class="switch"
              role="switch"
              aria-label="隐藏手机号，仅显示昵称"
              :aria-checked="form.hidePhone"
              :class="{ on: form.hidePhone }"
              @click="form.hidePhone = !form.hidePhone"
            />
          </div>
          <label class="input spost-input">
            <Icon name="user" size="sm" />
            <input
              v-model="form.nickname"
              type="text"
              maxlength="24"
              aria-label="海报显示昵称"
              placeholder="输入展示昵称（默认：备考同学）"
              spellcheck="false"
            />
          </label>
          <p v-if="nicknameHadPhone" class="spost-warn" role="status">
            已自动过滤手机号数字，海报将安全显示为「{{ effectiveNickname }}」。
          </p>
        </div>

        <!-- Invite Code -->
        <div class="spost-panel">
          <div class="spost-switch-row">
            <div class="spost-switch-text">
              <b>附带专属邀请码</b>
              <small>展示「刷题永久免费 · 好友填码各得 7 天 AI 算力」邀请角标</small>
            </div>
            <button
              type="button"
              class="switch"
              role="switch"
              aria-label="附带专属邀请码"
              :aria-checked="form.showInvite"
              :class="{ on: form.showInvite }"
              @click="form.showInvite = !form.showInvite"
            />
          </div>
          <label v-if="form.showInvite" class="input spost-input">
            <Icon name="key" size="sm" />
            <input
              v-model="form.inviteCode"
              type="text"
              maxlength="20"
              aria-label="专属邀请码"
              placeholder="例如 IELTS7"
              spellcheck="false"
            />
          </label>
        </div>

        <!-- Accompanying Social Copy -->
        <div class="spost-copy-box">
          <div class="spost-copy-head">
            <span class="spost-label">小红书 / 朋友圈配套文案</span>
            <button type="button" class="btn ghost sm" @click="onCopyText">
              <Icon name="text" size="xs" />复制文案
            </button>
          </div>
          <textarea
            class="textarea spost-copy-ta selectable"
            :value="shareCopy"
            readonly
            rows="4"
            aria-label="配套分享文案"
          />
        </div>
      </div>
    </div>

    <template #footer>
      <button type="button" class="btn" @click="onCopyText">
        <Icon name="text" size="sm" />复制文案
      </button>
      <button type="button" class="btn" :disabled="form.copyingImg" @click="onCopyImage">
        <Icon name="image" size="sm" />{{ form.copyingImg ? "复制中…" : "复制图片" }}
      </button>
      <button type="button" class="btn primary" :disabled="form.exporting" @click="onDownloadPng">
        <Icon name="download" size="sm" />{{ form.exporting ? "生成 PNG…" : "下载高清 PNG" }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.spost-layout {
  display: grid;
  grid-template-columns: minmax(250px, 310px) minmax(0, 1fr);
  gap: 22px;
  align-items: start;
}

.spost-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.spost-preview-box {
  width: 100%;
  border-radius: 16px;
  overflow: hidden;
  border: 1px solid var(--c-border-strong);
  box-shadow: var(--sh-3);
  background: var(--c-surface-2);
}

.spost-aspect-xhs {
  aspect-ratio: 3 / 4;
}

.spost-aspect-moments {
  aspect-ratio: 2 / 3;
}

.spost-preview-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}

.spost-dim {
  font-size: var(--fs-11);
  color: var(--c-text-3);
  text-align: center;
}

.spost-controls {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.spost-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.spost-label {
  font-size: var(--fs-12);
  font-weight: 600;
  color: var(--c-text-2);
}

.spost-row-two {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.spost-seg {
  width: 100%;
}

.spost-seg button {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
}

.spost-panel {
  border: 1px solid var(--c-border);
  border-radius: var(--r-lg);
  background: var(--c-surface-2);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.spost-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.spost-switch-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.spost-switch-text b {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--fs-13);
  font-weight: 600;
  color: var(--c-text);
}

.spost-switch-text small {
  font-size: var(--fs-11);
  color: var(--c-text-3);
}

.spost-input {
  height: 34px;
}

.spost-warn {
  font-size: var(--fs-11);
  color: var(--c-warn-text);
}

.spost-copy-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.spost-copy-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.spost-copy-ta {
  font-size: var(--fs-12);
  line-height: 1.55;
  resize: none;
  color: var(--c-text-2);
}

@media (max-width: 720px) {
  .spost-layout {
    grid-template-columns: 1fr;
    gap: 16px;
  }
  .spost-preview-box {
    max-width: 260px;
  }
  .spost-row-two {
    grid-template-columns: 1fr;
  }
}
</style>
