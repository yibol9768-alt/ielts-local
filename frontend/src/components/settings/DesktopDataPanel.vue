<script setup lang="ts">
// 桌面版「学习数据」：导出学习档案（.json）。自己留作备份，也能在网页版「导入桌面应用的学习记录」里合并到账号。
// 页面里的草稿、复盘标记等存在 localStorage，按主进程同一份白名单一起带上（主进程会再过滤一次）。
import { reactive } from "vue";
import { toast } from "@/lib/overlay";
import { bytes } from "@/lib/format";

const bridge = window.trainer;
const s = reactive({ busy: false, file: "", size: 0, n: 0, err: "" });
const KEYS = new Set(["trainer.prefs.v1", "trainer.speakpack.v1", "trainer.review.view.v1", "trainer.intensive.view.v1", "trainer.diag.v1", "trainer.coachMock.v1"]);
const PREFIXES = ["trainer.exam.v1:", "trainer.write.v1:", "trainer.unknown.v1:", "trainer.unknown.synced.v1:", "trainer.intensive.pos.v1:"];
function rendererData() {
  const out: Record<string, string> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) || "";
      if (KEYS.has(k) || PREFIXES.some((p) => k.startsWith(p) && k.length > p.length)) out[k] = localStorage.getItem(k) ?? "";
    }
  } catch { /* 读不到就只导出数据库里的记录 */ }
  return out;
}
async function exportNow() {
  if (!bridge?.exportLearning || s.busy) return;
  s.busy = true; s.err = "";
  try {
    const r = await bridge.exportLearning(rendererData());
    if (r.ok) {
      s.file = r.file || ""; s.size = r.bytes || 0; s.n = Object.values(r.counts || {}).reduce((a, b) => a + b, 0);
      toast("学习档案已导出", "ok");
    } else if (r.code !== "CANCELLED") { s.err = r.error || "导出失败"; toast(s.err, "error", { ms: 6000 }); }
  } catch (e: any) { s.err = e?.message || "导出失败"; toast(s.err, "error"); }
  finally { s.busy = false; }
}
</script>

<template>
  <section v-if="bridge?.exportLearning" id="set-data" class="card set-card">
    <header class="set-ch"><h3>学习数据</h3></header>
    <div class="set-pref">
      <div class="grow">
        <span class="set-pl">导出学习档案</span>
        <p class="sv-note">做题记录、错题、单词进度、写作和口语文字记录存成一个文件，自己留作备份，也可以在网页版导入到账号。不含登录信息、访问码和录音原声。</p>
      </div>
      <button class="btn sm" type="button" :disabled="s.busy" @click="exportNow">{{ s.busy ? "导出中…" : "导出" }}</button>
    </div>
    <div v-if="s.file" class="sv-status dd-done" role="status">
      <span class="grow min0">已导出 {{ s.n }} 条记录（{{ bytes(s.size) }}）<span class="dd-path" :title="s.file">{{ s.file }}</span></span>
      <button v-if="bridge?.showFile" class="btn ghost sm" type="button" @click="bridge.showFile!(s.file)">在文件夹中显示</button>
    </div>
    <div v-else-if="s.err" class="sv-status bad" role="alert">{{ s.err }}</div>
  </section>
</template>

<style>
.dd-done { display: flex; align-items: center; gap: 10px; }
.dd-done .min0 { min-width: 0; }
.dd-path { display: block; font-size: var(--fs-11); color: var(--c-text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; user-select: text; }
</style>
