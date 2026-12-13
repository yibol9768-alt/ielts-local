<script setup lang="ts">
// 网页版「学习数据」：导出账号档案；导入桌面应用导出的旧档案（分片续传 → 预览 → 确认合并，docs/WEB-API.md「桌面档案和账号导入」）
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import { authState } from "@/lib/auth";
import { draftReceiptState, hydrateCurrentDraftConflicts, listCurrentDraftConflicts, readDraft } from "@/lib/drafts";
import { findUnit } from "@/lib/library";
import { toast } from "@/lib/overlay";
import { syncState, type RecordConflict } from "@/web/records";
import { WEB_API, webFetch, webJson } from "@/web/session";

const router = useRouter();

onMounted(() => {
  hydrateCurrentDraftConflicts();
});

watch(
  () => [authState.status, authState.user?.id ?? ""] as const,
  () => {
    hydrateCurrentDraftConflicts();
  }
);

const conflicts = computed(() => {
  void (syncState as any).conflictTick;
  void (syncState as any).receiptTick;
  void draftReceiptState.tick;
  void authState.status;
  void authState.user?.id;
  return listCurrentDraftConflicts();
});

const syncSummary = computed(() => {
  if (conflicts.value.length > 0) {
    return `有 ${conflicts.value.length} 份草稿同步冲突需手动处理。`;
  }
  if (syncState.pending) return "正在同步…";
  if (syncState.failed) return "有草稿还没同步，联网后会自动重试。";
  return "草稿已同步。";
});

function conflictTitle(c: RecordConflict): string {
  if (c.kind === "writing-draft") return `写作题 ${c.id}`;
  if (c.id.startsWith("composition-")) return "组卷 / 整套练习";
  const unit = findUnit(c.id);
  if (unit?.title) return unit.title;
  const local = readDraft(c.id);
  if (local?.title?.trim()) return local.title.trim();
  const chLabel = c.channel === "listening" ? "听力练习" : "阅读练习";
  return `${chLabel} ${c.id}`;
}

function conflictReasonText(c: RecordConflict): string {
  if (c.reason === "remote-clear-vs-unsynced-local") {
    return "另一台设备已清空或交卷，本机仍有未同步草稿";
  }
  return "另一台设备已有更新草稿，对方新稿仍在云端";
}

function openConflict(c: RecordConflict) {
  if (c.kind === "writing-draft") {
    void router.push({ name: "write", params: { unitId: c.id } });
    return;
  }
  if (c.id.startsWith("composition-")) {
    void router.push({ name: "exam", params: { unitId: "c" }, query: { composition: c.id.slice("composition-".length) } });
    return;
  }
  const unit = findUnit(c.id);
  void router.push({
    name: "exam",
    params: { unitId: c.id },
    ...(unit?.albumId ? { query: { albumId: unit.albumId } } : {})
  });
}

const LABELS: Record<string, string> = {
  attempts: "做题与作文记录", question_notes: "题目笔记", tags: "错题标签", tag_questions: "标签里的题", kv: "设置与计划等",
  vocab_cards: "单词卡", vocab_log: "背词记录", sentence_cards: "句子卡", article_word_marks: "精读标词", article_annotations: "精读批注",
  ai_conversations: "AI 对话", ai_messages: "AI 消息", ai_usage_log: "AI 使用记录", web_records: "草稿与设置", web_conflicts: "冲突版本"
};
const s = reactive({ busy: false, step: "" as "" | "upload" | "preview" | "done", pct: 0, file: null as File | null, importId: "", preview: null as any, result: null as any, err: "" });
const input = ref<HTMLInputElement | null>(null);

async function sha256Hex(buf: ArrayBuffer) {
  const h = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, "0")).join("");
}
async function post(path: string, body: unknown) {
  return webJson(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, { timeout: 60000 });
}
async function exportNow() {
  s.busy = true; s.err = "";
  try {
    const res = await webFetch("/v1/learning/export", {}, { timeout: 120000 });
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `导出失败（${res.status}）`);
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = `ielts-learning-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    toast("学习档案已导出", "ok");
  } catch (e: any) { s.err = e?.message || "导出失败"; }
  finally { s.busy = false; }
}
async function pick(ev: Event) {
  const f = (ev.target as HTMLInputElement).files?.[0];
  (ev.target as HTMLInputElement).value = "";
  if (!f) return;
  s.file = f; s.err = ""; s.preview = null; s.result = null; s.busy = true; s.step = "upload"; s.pct = 0;
  try {
    if (f.size > 64 * 1024 * 1024) throw new Error("档案超过 64 MB，请联系客服协助导入。");
    const buf = await f.arrayBuffer();
    const sha256 = await sha256Hex(buf);
    const begin: any = await post("/v1/learning/imports", { sha256, size: f.size });
    const b = begin.data;
    s.importId = b.importId;
    if (b.confirmedAt) { s.result = b.result; s.step = "done"; return; }
    const size = b.chunkSize || 524288;
    for (let part = b.nextPart ?? 0; part * size < f.size; part++) {
      const chunk = buf.slice(part * size, Math.min(f.size, (part + 1) * size));
      const res = await webFetch(`/v1/learning/imports/${b.importId}/chunks/${part}`, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: chunk }, { timeout: 60000 });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `上传失败（${res.status}）`);
      s.pct = Math.round(Math.min(f.size, (part + 1) * size) / f.size * 100);
    }
    const pv: any = await webJson(`/v1/learning/imports/${b.importId}/preview`, {}, { timeout: 60000 });
    s.preview = pv.data.preview; s.step = "preview";
  } catch (e: any) { s.err = e?.message || "导入失败"; s.step = ""; }
  finally { s.busy = false; }
}
async function confirm() {
  s.busy = true; s.err = "";
  try {
    const r: any = await post(`/v1/learning/imports/${s.importId}/confirm`, { previewToken: s.preview.previewToken });
    s.result = r.data; s.step = "done";
    toast("桌面学习记录已合并到账号", "ok");
  } catch (e: any) { s.err = e?.message || "确认失败"; }
  finally { s.busy = false; }
}
async function cancel() {
  if (s.importId) await webFetch(`/v1/learning/imports/${s.importId}`, { method: "DELETE" }).catch(() => null);
  s.step = ""; s.preview = null; s.importId = "";
}
const rows = (counts: Record<string, any> | undefined) => Object.entries(counts || {}).filter(([, v]) => v && (v.inserted || v.duplicate || v.conflict)).map(([k, v]) => ({ k, label: LABELS[k] || k, ...v }));
void WEB_API;
</script>

<template>
  <section id="set-data" class="card set-card">
    <header><span class="set-ic"><Icon name="box" /></span><div><h3>学习数据</h3><p>做题记录、错题、单词进度、计划和草稿都保存在账号里。{{ syncSummary }}</p></div></header>
    <div class="set-body wd">
      <div v-if="conflicts.length" class="wd-conflicts" role="alert" aria-live="polite">
        <div class="wd-conflicts-head">
          <Icon name="info" size="sm" />
          <b>有 {{ conflicts.length }} 份草稿同步冲突需处理</b>
        </div>
        <div class="wd-conflict-list">
          <div v-for="c in conflicts" :key="`${c.kind}:${c.id}`" class="wd-conflict-item">
            <div class="wd-conflict-meta">
              <div class="wd-conflict-title">{{ conflictTitle(c) }}</div>
              <p class="wd-conflict-desc">{{ conflictReasonText(c) }}</p>
            </div>
            <button class="btn sm primary" type="button" @click="openConflict(c)">前往处理</button>
          </div>
        </div>
      </div>
      <div class="sv-row"><div class="grow"><div class="label">导出档案</div><p class="sv-note">下载一份 JSON，自己留存，或导入到别的账号。</p></div><button class="btn" :disabled="s.busy" @click="exportNow">导出</button></div>
      <div class="sv-row"><div class="grow"><div class="label">导入桌面应用的学习记录</div><p class="sv-note">在桌面应用里导出学习档案（.json），在这里选择文件。先预览，确认后才合并；重复导入不会产生重复记录。</p></div>
        <button class="btn" :disabled="s.busy" @click="input?.click()">选择文件</button>
        <input ref="input" type="file" accept=".json,application/json" hidden @change="pick" />
      </div>
      <p v-if="s.step === 'upload'" class="sv-note">正在上传 {{ s.file?.name }}：{{ s.pct }}%</p>
      <div v-if="s.step === 'preview' && s.preview" class="wd-pv">
        <div class="label">预览：{{ s.file?.name }}</div>
        <table><thead><tr><th>内容</th><th>新增</th><th>已有</th><th>冲突（两份都保留）</th></tr></thead>
          <tbody><tr v-for="r in rows(s.preview.counts)" :key="r.k"><td>{{ r.label }}</td><td class="num">{{ r.inserted || 0 }}</td><td class="num">{{ r.duplicate || 0 }}</td><td class="num">{{ r.conflict || 0 }}</td></tr></tbody></table>
        <div class="row gap-2"><button class="btn primary" :disabled="s.busy" @click="confirm">确认合并</button><button class="btn ghost" :disabled="s.busy" @click="cancel">取消</button></div>
      </div>
      <p v-if="s.step === 'done'" class="sv-note wd-ok">已合并。刷新页面后可在报告、错题本和单词里看到导入的记录。</p>
      <p v-if="s.err" class="sv-note wd-err" role="alert">{{ s.err }}</p>
    </div>
  </section>
</template>

<style scoped>
.wd-pv { display: flex; flex-direction: column; gap: 10px; }
.wd-pv table { border-collapse: collapse; font-size: 13px; width: 100%; }
.wd-pv th, .wd-pv td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--c-border); }
.wd-err { color: var(--c-wrong-text); }
.wd-ok { color: var(--c-correct-text); }
.wd-conflicts { display: flex; flex-direction: column; gap: 10px; padding: 12px 14px; border-radius: 12px; background: var(--c-warn-soft); color: var(--c-warn-text); }
.wd-conflicts-head { display: flex; align-items: center; gap: 8px; font-size: var(--fs-13); }
.wd-conflicts-head .ic { flex: none; }
.wd-conflict-list { display: flex; flex-direction: column; gap: 8px; }
.wd-conflict-item { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 12px; padding: 8px 10px; border-radius: 10px; background: var(--c-surface); color: var(--c-text); border: 1px solid var(--c-border); }
.wd-conflict-meta { min-width: 0; flex: 1 1 200px; }
.wd-conflict-title { font-size: var(--fs-13); font-weight: 600; overflow-wrap: anywhere; }
.wd-conflict-desc { margin: 2px 0 0; font-size: var(--fs-12); color: var(--c-text-2); line-height: 1.45; overflow-wrap: anywhere; }
@media (max-width: 720px) {
  .wd .sv-row { flex-wrap: wrap; }
  .wd-conflicts { padding: 10px 12px; }
}
</style>
