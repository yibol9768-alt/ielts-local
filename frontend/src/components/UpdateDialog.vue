<script setup lang="ts">
// 「更新」弹窗：版本号、更新要点、大小 →「立即更新」下载（进度/速度/可取消）→ 校验完成「安装并重启」。
// 出错给出原因和“去下载页手动安装”；不支持应用内更新（Linux / 接口不存在）时只给下载页链接。
import { computed } from "vue";
import Modal from "./ui/Modal.vue";
import Icon from "./ui/Icon.vue";
import { canRetry, cancelDownload, downloadFull, errorText, fullActionLabel, installNow, mb, noteLines, openDownloadPage, partial, reopenImage, retryFull, upd } from "@/lib/updater";
import { toast } from "@/lib/overlay";
import { fmtDuration, fmtMinutes } from "@/lib/format";

const pct = computed(() => (upd.total ? Math.min(100, (upd.received / upd.total) * 100) : 0));
const eta = computed(() => { if (!upd.speed || !upd.total) return ""; const s = Math.max(0, (upd.total - upd.received) / upd.speed); return `约 ${s < 60 ? fmtDuration(Math.ceil(s)) : fmtMinutes(Math.ceil(s / 60))}`; });
const notes = computed(() => noteLines(upd.notes));
const date = computed(() => { const d = upd.publishedAt ? new Date(upd.publishedAt) : null; return d && !isNaN(+d) ? `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日发布` : ""; });
const busy = computed(() => upd.phase === "downloading" || upd.phase === "verifying" || upd.phase === "installing");
async function manual() { if (!(await openDownloadPage())) toast("没能打开下载页，请稍后再试，或联系客服获取新版本", "info"); }
function close() { if (upd.phase === "installing") return; upd.dialog = false; }
const mac = computed(() => upd.dai && upd.platform === "darwin");
const win = computed(() => upd.dai && upd.platform === "win32");
const resumePct = computed(() => (upd.resumedFrom && upd.total ? Math.floor((upd.resumedFrom / upd.total) * 100) : 0));
const title = computed(() => (upd.phase === "ready" && upd.manualInstall ? "把新版拖到“应用程序”" : upd.phase === "ready" ? "新版本已下载好" : upd.phase === "installing" ? (mac.value ? "正在打开安装包…" : "正在安装…") : upd.phase === "error" ? "更新没有完成" : `有新版本 ${upd.latest}`));
</script>
<template>
  <Modal v-if="upd.dialog" :title="title" :width="500" :closable="upd.phase !== 'installing'" @close="close">
    <div class="upd">
      <div class="upd-meta">
        <span class="upd-ver"><span class="muted">当前 {{ upd.current || "—" }}</span><Icon name="chev-r" size="xs" /><b>{{ upd.latest }}</b></span>
        <span v-if="upd.sizeBytes || upd.total" class="muted">· {{ mb(upd.sizeBytes || upd.total) }}</span>
        <span v-if="date" class="muted">· {{ date }}</span>
      </div>

      <div v-if="notes.length && (upd.phase === 'available' || upd.phase === 'idle' || !upd.inApp)" class="upd-notes selectable">
        <template v-for="(l, i) in notes" :key="i"><h4 v-if="l.head">{{ l.text }}</h4><p v-else>{{ l.text }}</p></template>
      </div>

      <template v-if="!upd.inApp">
        <p class="upd-tip"><Icon name="info" size="sm" />这个系统暂不支持应用内更新。打开下载页下载新版本，安装后会保留你的题包和练习记录。</p>
      </template>

      <div v-else-if="upd.phase === 'downloading' || upd.phase === 'verifying'" class="upd-prog" role="status" aria-live="polite">
        <div class="upd-bar" role="progressbar" :aria-valuenow="Math.round(pct)" aria-valuemin="0" aria-valuemax="100"><i :style="{ width: pct + '%' }" :class="{ verifying: upd.phase === 'verifying' }" /></div>
        <div class="upd-nums">
          <b class="num">{{ upd.phase === "verifying" ? "正在校验安装包…" : `${Math.floor(pct)}%` }}</b>
          <span v-if="upd.phase === 'downloading'" class="muted num">{{ mb(upd.received) }} / {{ mb(upd.total) }}<template v-if="upd.speed"> · {{ mb(upd.speed) }}/s · {{ eta }}</template></span>
        </div>
        <p v-if="resumePct && upd.phase === 'downloading'" class="upd-tip muted">从 {{ resumePct }}% 接着下（断点续传），不用从头开始。</p>
        <p class="upd-tip muted">{{ mac ? "下载在后台进行，下好并校验后会自动打开安装包。" : "下载在后台进行，可以关掉这个窗口继续练习；下好后侧栏会提示安装。" }}</p>
      </div>

      <div v-else-if="upd.phase === 'ready' && upd.manualInstall" class="upd-ready">
        <span class="upd-ok"><Icon name="check" size="sm" /></span>
        <div><p><b>退出雅思训练，把新版拖到“应用程序”替换。</b></p><p class="muted">安装包已经打开并校验通过。替换后再打开雅思训练，题包、练习记录和设置都会保留。</p></div>
      </div>

      <div v-else-if="upd.phase === 'ready'" class="upd-ready">
        <span class="upd-ok"><Icon name="check" size="sm" /></span>
        <div>
          <p>{{ mac ? "安装包已下载并校验通过。点「打开安装包」，再把新版拖到“应用程序”替换；题包、练习记录和设置都会保留。" : "安装包已下载并校验通过。安装时应用会关闭，几秒后自动打开新版本；题包、练习记录和设置都会保留。" }}</p>
          <p v-if="win" class="muted upd-smart">安装包暂未签名，如果 Windows 提示“已保护你的电脑”，点「更多信息」→「仍要运行」。</p>
        </div>
      </div>

      <div v-else-if="upd.phase === 'installing'" class="upd-prog" role="status">
        <div class="upd-bar"><i class="verifying" style="width: 100%" /></div>
        <p class="upd-tip muted">{{ mac ? "正在打开安装包…" : "正在安装，应用马上会重新打开。" }}</p>
      </div>

      <div v-else-if="partial()" class="upd-prog">
        <div class="upd-bar"><i :style="{ width: pct + '%' }" /></div>
        <div class="upd-nums"><b class="num">已下载 {{ Math.floor(pct) }}%</b><span class="muted num">{{ mb(upd.received) }} / {{ mb(upd.total) }}</span></div>
        <p class="upd-tip muted">已下载的部分保留着，继续下载会从断开的地方接着下。</p>
      </div>

      <div v-else-if="upd.phase === 'error'" class="upd-err" role="alert">
        <Icon name="info" size="sm" /><p>{{ errorText(upd.code, upd.error) }}</p>
      </div>
      <p v-if="upd.mock" class="upd-mock">模拟模式（{{ upd.mock }}）：用于界面验收，不会真的下载或安装。</p>
    </div>
    <template #footer>
      <template v-if="!upd.inApp"><button class="btn" @click="close">以后再说</button><button class="btn primary" @click="manual"><Icon name="download" size="sm" />去下载页</button></template>
      <template v-else-if="upd.phase === 'downloading' || upd.phase === 'verifying'"><button class="btn" @click="close">后台下载</button><button class="btn" :disabled="upd.phase === 'verifying'" @click="cancelDownload">取消下载</button></template>
      <template v-else-if="upd.phase === 'ready' && upd.manualInstall"><button class="btn" @click="reopenImage">重新打开安装包</button><button class="btn primary" @click="close">知道了</button></template>
      <template v-else-if="upd.phase === 'ready' && mac"><button class="btn" @click="close">稍后</button><button class="btn primary" @click="installNow"><Icon name="download" size="sm" />打开安装包</button></template>
      <template v-else-if="upd.phase === 'ready'"><button class="btn" @click="close">稍后安装</button><button class="btn primary" @click="installNow"><Icon name="refresh" size="sm" />安装并重启</button></template>
      <template v-else-if="upd.phase === 'installing'"><button class="btn primary" disabled>{{ mac ? "打开中…" : "安装中…" }}</button></template>
      <template v-else-if="upd.phase === 'error'"><button class="btn" @click="manual">去下载页手动安装</button><button v-if="canRetry(upd.code)" class="btn primary" @click="retryFull">重试</button></template>
      <template v-else><button class="btn" @click="close">以后再说</button><button class="btn primary" :disabled="busy" @click="downloadFull"><Icon name="download" size="sm" />{{ fullActionLabel() }}</button></template>
    </template>
  </Modal>
</template>
<style>
.upd { display: flex; flex-direction: column; gap: 14px; padding-bottom: 6px; }
.upd-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: var(--fs-13); }
.upd-ver { display: inline-flex; align-items: center; gap: 4px; }
.upd-ver b { font-weight: 600; color: var(--c-primary-text); }
.upd-notes { max-height: 220px; overflow: auto; background: var(--c-bg); border-radius: 12px; padding: 12px 16px; font-size: var(--fs-13); line-height: 1.7; color: var(--c-text-2); }
.upd-notes h4 { font-size: var(--fs-13); font-weight: 600; color: var(--c-text); margin: 4px 0 2px; }
.upd-notes p { position: relative; padding-left: 12px; }
.upd-notes p::before { content: ""; position: absolute; left: 0; top: .75em; width: 4px; height: 4px; border-radius: 50%; background: var(--c-text-4); }
.upd-prog { display: flex; flex-direction: column; gap: 8px; }
.upd-bar { height: 8px; border-radius: 4px; background: var(--c-surface-3); overflow: hidden; }
.upd-bar i { display: block; height: 100%; background: var(--c-primary); border-radius: 4px; transition: width var(--dur) linear; }
.upd-bar i.verifying { background: repeating-linear-gradient(-45deg, var(--c-primary) 0 10px, color-mix(in srgb, var(--c-primary) 70%, var(--c-surface)) 10px 20px); background-size: 28px 28px; animation: upd-stripe 1s linear infinite; }
@keyframes upd-stripe { to { background-position: 28px 0; } }
@media (prefers-reduced-motion: reduce) { .upd-bar i.verifying { animation: none; } }
.upd-nums { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.upd-nums b { font-size: var(--fs-15); font-weight: 600; }
.upd-nums .muted { font-size: var(--fs-12); }
.upd-tip { display: flex; gap: 8px; align-items: flex-start; font-size: var(--fs-12); line-height: 1.6; color: var(--c-text-2); }
.upd-tip .ic { flex: none; margin-top: 2px; color: var(--c-text-3); }
.upd-ready { display: flex; gap: 12px; align-items: flex-start; font-size: var(--fs-13); line-height: 1.7; color: var(--c-text-2); }
.upd-ok { width: 26px; height: 26px; border-radius: 50%; background: var(--c-correct-fill); color: #fff; display: grid; place-items: center; flex: none; }
.upd-err { display: flex; gap: 10px; align-items: flex-start; padding: 12px 14px; border-radius: 12px; background: var(--c-wrong-soft); color: var(--c-wrong-text); font-size: var(--fs-13); line-height: 1.6; }
.upd-err .ic { flex: none; margin-top: 3px; }
.upd-ready .muted { font-size: var(--fs-12); margin-top: 4px; }
.upd-ready b { font-weight: 600; color: var(--c-text); }
.upd-mock { font-size: var(--fs-11); color: var(--c-warn-text); }
</style>
