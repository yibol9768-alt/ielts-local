<script setup lang="ts">
// 设置页「数据目录」下：新旧两个目录都有学习记录时（主进程没有自动合并），显示旧版本数据和切换入口。
// prompt 为真时多一段提示（「知道了」后主进程记住，不再提示，入口保留）；切换要二次确认，成功后主进程重启应用。
// 桥里没有 legacyData / switchDataProfile 时整行不显示。
import { onMounted, reactive } from "vue";
import Icon from "../ui/Icon.vue";
import { confirmDialog, toast } from "@/lib/overlay";
import { dismissLegacyNotice, readLegacyData, switchDataProfile, type LegacyData } from "@/lib/dataDir";
const s = reactive({ data: null as LegacyData | null, notice: false, busy: false });
onMounted(async () => { const d = await readLegacyData(); s.data = d; s.notice = !!d?.prompt; });
async function hide() { s.notice = false; await dismissLegacyNotice(); }
async function doSwitch() {
  const d = s.data; if (!d || s.busy) return;
  const toLegacy = d.active === "current";
  const ok = await confirmDialog(toLegacy
    ? { title: "切换到旧版本数据？", body: `应用会重新打开，改用旧版本留下的练习记录（${d.path}）。现在这份数据不会删除，之后可以在这里切回来。`, ok: "切换并重新打开", cancel: "取消" }
    : { title: "切回新数据？", body: "应用会重新打开，改用新版本的数据目录。旧版本数据不会删除，之后可以再切换过来。", ok: "切回并重新打开", cancel: "取消" });
  if (!ok) return;
  s.busy = true;
  const r = await switchDataProfile(toLegacy ? "legacy" : "current");
  if (!r.ok) { s.busy = false; toast(r.message || "没能切换学习数据", "error"); return; }
  s.notice = false; toast("正在重新打开…", "info");
}
</script>
<template>
  <div v-if="s.data" class="sv-f sv-legacy-data">
    <span>旧版本数据</span>
    <div>
      <p v-if="s.notice && s.data.active === 'current'" class="sv-legacy-note" role="status"><Icon name="info" size="sm" />发现旧版本留下的学习数据，当前打开的是新数据目录，两边没有合并。需要旧记录的话可以切换过去。</p>
      <p v-if="s.data.active === 'legacy'" class="sv-legacy-note"><Icon name="info" size="sm" />现在用的是旧版本数据。</p>
      <div class="row gap-2">
        <span class="sv-path sv-sel grow" :title="s.data.path">{{ s.data.path }}</span>
        <button v-if="s.notice && s.data.active === 'current'" class="btn ghost sm" :disabled="s.busy" @click="hide">知道了</button>
        <button class="btn sm" :disabled="s.busy" @click="doSwitch">{{ s.busy ? "正在切换…" : s.data.active === "current" ? "切换到旧数据" : "切回新数据" }}</button>
      </div>
    </div>
  </div>
</template>
<style scoped>
.sv-legacy-note { display: flex; gap: 6px; align-items: flex-start; margin: 0 0 6px; font-size: var(--fs-12); color: var(--c-text-2); }
</style>
