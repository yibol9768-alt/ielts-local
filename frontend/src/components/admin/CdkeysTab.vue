<script setup lang="ts">
// 运维管理台 · 兑换码管理 Tab（批量生成套餐码/算力包码 + 一次性明文复制/CSV导出 + 列表查询/吊销）
import { computed, onMounted, reactive, ref, watch } from "vue";
import Icon from "@/components/ui/Icon.vue";
import { adminApi, buildCdkeysCsv, downloadTextFile, type AdminCdkeyRow, type AdminCreatedCdkey } from "@/lib/adminApi";
import { copyTextSafe, formatDateCn, planDisplayName } from "@/lib/commercial";
import { confirmDialog, toast } from "@/lib/overlay";

const props = defineProps<{ refreshKey: number }>();
const emit = defineEmits<{ forbidden: [] }>();

const gen = reactive({
  kind: "plan" as "plan" | "credits",
  plan: "pro",
  durationDays: 30,
  credits: 500,
  count: 10,
  maxUses: 1,
  batchLabel: "",
  note: "",
  expiresAt: "",
  busy: false,
  error: ""
});

const created = ref<AdminCreatedCdkey[]>([]);
const createdBatch = ref<string | null>(null);

async function submitGenerate() {
  if (gen.busy) return;
  gen.busy = true;
  gen.error = "";
  try {
    const payload: Record<string, any> = {
      count: Math.max(1, Math.min(200, Math.floor(Number(gen.count) || 1))),
      maxUses: Math.max(1, Math.min(10000, Math.floor(Number(gen.maxUses) || 1))),
      batchLabel: gen.batchLabel.trim() || null,
      note: gen.note.trim() || null,
      expiresAt: gen.expiresAt ? new Date(`${gen.expiresAt}T23:59:59+08:00`).toISOString() : null
    };
    if (gen.kind === "credits") {
      payload.kind = "credits";
      payload.credits = Math.max(1, Math.floor(Number(gen.credits) || 500));
    } else {
      payload.plan = gen.plan;
      payload.durationDays = Math.max(1, Math.min(3650, Math.floor(Number(gen.durationDays) || 30)));
    }
    const res = await adminApi.createCdkeys(payload);
    if (!res.ok) {
      if (res.forbidden) emit("forbidden");
      gen.error =
        gen.kind === "credits" && res.code === "INVALID_PLAN"
          ? "当前服务端版本暂仅支持套餐兑换码，升级后端后即可签发算力包兑换码。"
          : res.error;
      return;
    }
    created.value = res.data.items || [];
    createdBatch.value = res.data.batchLabel ?? null;
    toast(`已生成 ${created.value.length} 个兑换码，请立即复制或导出 CSV`, "ok");
    void loadList(true);
  } finally {
    gen.busy = false;
  }
}

async function copyAllCreated() {
  if (!created.value.length) return;
  const text = created.value.map((x) => x.code).join("\n");
  const ok = await copyTextSafe(text);
  toast(ok ? `已复制全部 ${created.value.length} 个明文兑换码` : "复制失败，请点击导出 CSV", ok ? "ok" : "error");
}

function exportCreatedCsv() {
  if (!created.value.length) return;
  const csv = buildCdkeysCsv(created.value);
  const stamp = new Date().toISOString().slice(0, 10);
  const slug = (createdBatch.value || "batch").replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 24);
  const ok = downloadTextFile(`ielts-cdkeys-${slug}-${stamp}.csv`, csv);
  toast(ok ? "兑换码 CSV 已导出" : "当前环境无法触发文件下载，请使用一键复制", ok ? "ok" : "error");
}

// ------------------------------------------------------------ 列表与吊销
const filters = reactive({
  plan: "",
  status: "",
  batchLabel: "",
  page: 1,
  limit: 30
});

const list = reactive({
  loading: false,
  error: "",
  revokingId: null as number | null,
  items: [] as AdminCdkeyRow[],
  total: 0
});

const totalPages = computed(() => Math.max(1, Math.ceil(list.total / filters.limit)));

async function loadList(resetPage = false) {
  if (resetPage) filters.page = 1;
  list.loading = true;
  list.error = "";
  try {
    const res = await adminApi.listCdkeys({
      ...(filters.plan === "credits" ? { kind: "credits" } : filters.plan ? { plan: filters.plan } : {}),
      status: filters.status,
      batchLabel: filters.batchLabel,
      page: filters.page,
      limit: filters.limit
    });
    if (!res.ok) {
      if (res.forbidden) emit("forbidden");
      list.error = res.error;
      return;
    }
    list.items = res.data.items || [];
    list.total = Number(res.data.total) || 0;
  } finally {
    list.loading = false;
  }
}

async function handleRevoke(row: AdminCdkeyRow) {
  if (list.revokingId !== null) return;
  const ok = await confirmDialog({
    title: `吊销兑换码 ${row.codePrefix}？`,
    body: "吊销后该码将立即作废不可再兑换（已成功兑换用户的权益不受影响），操作将写入不可变审计日志。",
    ok: "确认吊销",
    cancel: "取消",
    danger: true
  });
  if (!ok) return;
  list.revokingId = row.id;
  try {
    const res = await adminApi.revokeCdkey(row.id);
    if (!res.ok) {
      if (res.forbidden) emit("forbidden");
      toast(res.error, "error");
      return;
    }
    toast(`已吊销 ${row.codePrefix}`, "ok");
    void loadList();
  } finally {
    list.revokingId = null;
  }
}

function statusTag(st: AdminCdkeyRow["status"]) {
  switch (st) {
    case "active": return { text: "可用", tone: "ok" };
    case "exhausted": return { text: "已用完", tone: "" };
    case "expired": return { text: "已过期", tone: "warn" };
    case "revoked": return { text: "已吊销", tone: "bad" };
  }
}

onMounted(() => { void loadList(true); });
watch(() => props.refreshKey, () => { void loadList(false); });
</script>

<template>
  <div class="adm-cd" data-admin-cdkeys>
    <!-- 批量发码表单 -->
    <section class="card adm-panel">
      <header class="adm-panel-head">
        <div>
          <h3 class="adm-h3 serif">批量生成兑换码（CDKey）</h3>
          <p class="adm-sub">数据库仅保存哈希与前缀，明文兑换码仅在生成后展示一次，请妥善导出保管。</p>
        </div>
        <div class="seg sm" role="tablist" aria-label="兑换码类型">
          <button type="button" role="tab" :aria-selected="gen.kind === 'plan'" :class="{ on: gen.kind === 'plan' }" @click="gen.kind = 'plan'">套餐时长码</button>
          <button type="button" role="tab" :aria-selected="gen.kind === 'credits'" :class="{ on: gen.kind === 'credits' }" @click="gen.kind = 'credits'">AI 算力包码</button>
        </div>
      </header>

      <form class="adm-gen-grid" @submit.prevent="submitGenerate">
        <template v-if="gen.kind === 'plan'">
          <label class="adm-f">
            <span>方案档位</span>
            <select v-model="gen.plan" class="adm-select">
              <option value="trial">7 天体验版（trial）</option>
              <option value="pro">专业冲刺版（pro）</option>
              <option value="pro_plus">旗舰尊享版（pro_plus）</option>
              <option value="enterprise">机构 / 团队版（enterprise）</option>
            </select>
          </label>
          <label class="adm-f">
            <span>有效时长（天）</span>
            <div class="input"><input v-model.number="gen.durationDays" type="number" min="1" max="3650" /></div>
          </label>
        </template>
        <template v-else>
          <label class="adm-f">
            <span>每码算力点数（永不过期）</span>
            <div class="input"><input v-model.number="gen.credits" type="number" min="1" max="100000" /></div>
          </label>
          <div class="adm-f">
            <span>常用面额</span>
            <div class="adm-chips">
              <button v-for="pt in [500, 1500, 4000]" :key="pt" type="button" class="btn ghost sm num" @click="gen.credits = pt">{{ pt }} 点</button>
            </div>
          </div>
        </template>

        <label class="adm-f">
          <span>生成数量（1–200）</span>
          <div class="input"><input v-model.number="gen.count" type="number" min="1" max="200" /></div>
        </label>
        <label class="adm-f">
          <span>单码可兑次数</span>
          <div class="input"><input v-model.number="gen.maxUses" type="number" min="1" max="10000" /></div>
        </label>
        <label class="adm-f">
          <span>批次渠道标签（选填）</span>
          <div class="input"><input v-model="gen.batchLabel" type="text" maxlength="64" placeholder="例如：ch:afdian-dec" /></div>
        </label>
        <label class="adm-f">
          <span>截止兑换日期（选填）</span>
          <div class="input"><input v-model="gen.expiresAt" type="date" /></div>
        </label>
        <label class="adm-f adm-span-2">
          <span>备注（选填）</span>
          <div class="input"><input v-model="gen.note" type="text" maxlength="200" placeholder="用途说明或渠道备注" /></div>
        </label>
        <div class="adm-gen-foot adm-span-2">
          <div v-if="gen.error" class="adm-alert adm-alert-bad" role="alert">{{ gen.error }}</div>
          <button class="btn primary adm-touch" type="submit" :disabled="gen.busy" data-admin-cdkey-generate>
            <Icon name="plus" size="xs" />{{ gen.busy ? "生成中…" : "批量生成兑换码" }}
          </button>
        </div>
      </form>

      <!-- 一次性明文展示区 -->
      <div v-if="created.length" class="adm-created-box" data-admin-cdkey-created>
        <div class="adm-created-head">
          <div>
            <b>本次已生成 {{ created.length }} 个明文兑换码</b>
            <p class="adm-sub">明文仅在此显示一次，刷新后不可再查看，请立即复制或导出 CSV。</p>
          </div>
          <div class="adm-created-acts">
            <button class="btn sm adm-touch" type="button" data-admin-cdkey-copy @click="copyAllCreated">一键复制全部</button>
            <button class="btn primary sm adm-touch" type="button" data-admin-cdkey-csv @click="exportCreatedCsv">
              <Icon name="download" size="xs" />导出 CSV
            </button>
            <button class="btn ghost sm adm-touch" type="button" @click="created = []">清空预览</button>
          </div>
        </div>
        <pre class="adm-code-pre selectable">{{ created.map((x) => x.code).join("\n") }}</pre>
      </div>
    </section>

    <!-- 既有兑换码列表 -->
    <form class="card adm-filter-bar" @submit.prevent="loadList(true)">
      <div class="input adm-search-input">
        <Icon name="search" size="sm" />
        <input v-model="filters.batchLabel" type="search" placeholder="按批次标签搜索（如 ch:xhs）" />
      </div>
      <select v-model="filters.plan" class="adm-select" aria-label="按方案筛选" @change="loadList(true)">
        <option value="">全部类型</option>
        <option value="trial">体验版</option>
        <option value="pro">专业版</option>
        <option value="pro_plus">旗舰版</option>
        <option value="enterprise">机构版</option>
        <option value="credits">算力包</option>
      </select>
      <select v-model="filters.status" class="adm-select" aria-label="按状态筛选" @change="loadList(true)">
        <option value="">全部状态</option>
        <option value="active">可用</option>
        <option value="exhausted">已用完</option>
        <option value="expired">已过期</option>
        <option value="revoked">已吊销</option>
      </select>
      <button class="btn primary sm adm-touch" type="submit" :disabled="list.loading">筛选</button>
    </form>

    <div v-if="list.error" class="adm-alert adm-alert-bad" role="alert">{{ list.error }}</div>

    <div class="card adm-table-card">
      <div class="adm-table-head">
        <span class="label num">历史兑换码共 {{ list.total }} 条（仅展示脱敏前缀）</span>
        <span class="label num">第 {{ filters.page }} / {{ totalPages }} 页</span>
      </div>
      <p v-if="!list.loading && !list.items.length" class="adm-empty">暂无兑换码记录。</p>
      <div v-else class="adm-table-scroll">
        <table class="adm-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>前缀</th>
              <th>方案 / 面额</th>
              <th>核销进度</th>
              <th>状态</th>
              <th>批次 / 备注</th>
              <th>创建时间</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="c in list.items" :key="c.id" :data-admin-cdkey-id="c.id">
              <td class="num">#{{ c.id }}</td>
              <td class="adm-mono">{{ c.codePrefix }}</td>
              <td>
                <b>{{ planDisplayName(c.plan, c.planName) }}</b>
                <span class="adm-sub-cell num">
                  <template v-if="c.credits && c.credits > 0">{{ c.credits }} 点算力</template>
                  <template v-else>{{ c.durationDays }} 天</template>
                </span>
              </td>
              <td class="num">{{ c.usedCount }} / {{ c.maxUses }}</td>
              <td>
                <span class="tag" :class="statusTag(c.status).tone">{{ statusTag(c.status).text }}</span>
              </td>
              <td>
                <div>{{ c.batchLabel || "—" }}</div>
                <span v-if="c.note" class="adm-sub-cell">{{ c.note }}</span>
              </td>
              <td class="num">{{ formatDateCn(c.createdAt, true) }}</td>
              <td>
                <button
                  v-if="c.status === 'active'"
                  class="btn ghost sm danger adm-touch"
                  type="button"
                  :disabled="list.revokingId !== null"
                  @click="handleRevoke(c)"
                >
                  {{ list.revokingId === c.id ? "吊销中…" : "吊销" }}
                </button>
                <span v-else class="adm-sub-cell">—</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="totalPages > 1" class="adm-pager">
        <button class="btn sm adm-touch" type="button" :disabled="filters.page <= 1 || list.loading" @click="filters.page--; loadList()">上一页</button>
        <span class="label num">{{ filters.page }} / {{ totalPages }}</span>
        <button class="btn sm adm-touch" type="button" :disabled="filters.page >= totalPages || list.loading" @click="filters.page++; loadList()">下一页</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.adm-cd {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.adm-panel {
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.adm-panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}
.adm-h3 {
  font-size: var(--fs-15);
  font-weight: var(--fw-semibold);
  color: var(--c-text);
}
.adm-sub {
  margin-top: 3px;
  font-size: var(--fs-12);
  color: var(--c-text-3);
}
.adm-gen-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 14px;
}
.adm-span-2 {
  grid-column: 1 / -1;
}
.adm-f {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: var(--fs-12);
  color: var(--c-text-2);
}
.adm-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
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
.adm-gen-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 10px;
}
.adm-created-box {
  padding: 14px 16px;
  border-radius: var(--r-lg);
  border: 1px solid var(--c-primary);
  background: var(--c-primary-soft);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.adm-created-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}
.adm-created-head b {
  color: var(--c-primary-text);
  font-size: var(--fs-13);
}
.adm-created-acts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.adm-code-pre {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: var(--c-surface);
  border: 1px solid var(--c-border);
  font-family: var(--font-mono);
  font-size: var(--fs-12);
  color: var(--c-text);
  max-height: 200px;
  overflow: auto;
  line-height: 1.6;
}
.adm-filter-bar {
  padding: 12px 14px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.adm-search-input {
  flex: 1 1 200px;
  min-width: 0;
  height: 36px;
}
.adm-alert {
  padding: 9px 12px;
  border-radius: var(--r-md);
  font-size: var(--fs-12);
}
.adm-alert-bad {
  background: var(--c-wrong-soft);
  color: var(--c-wrong-text);
}
.adm-table-card {
  overflow: hidden;
}
.adm-table-head {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--c-divider);
}
.adm-empty {
  padding: 24px 16px;
  text-align: center;
  font-size: var(--fs-13);
  color: var(--c-text-3);
}
.adm-table-scroll {
  width: 100%;
  overflow-x: auto;
}
.adm-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--fs-12);
  min-width: 680px;
}
.adm-table th,
.adm-table td {
  text-align: left;
  padding: 10px 12px;
  border-bottom: 1px solid var(--c-divider);
  vertical-align: middle;
}
.adm-table th {
  color: var(--c-text-3);
  font-weight: var(--fw-medium);
  white-space: nowrap;
}
.adm-table tbody tr:hover td {
  background: var(--c-hover);
}
.adm-table tbody tr:last-child td {
  border-bottom: 0;
}
.adm-mono {
  font-family: var(--font-mono);
  white-space: nowrap;
}
.adm-sub-cell {
  display: block;
  font-size: var(--fs-11);
  color: var(--c-text-3);
  margin-top: 2px;
}
.adm-pager {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  padding: 12px 16px;
}
@media (max-width: 720px) {
  .adm-panel {
    padding: 14px;
  }
  .adm-gen-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .adm-span-2 {
    grid-column: auto;
  }
  .adm-select,
  .adm-search-input,
  .adm-touch {
    min-height: 44px;
  }
  .adm-created-acts .btn {
    flex: 1 1 auto;
  }
}
</style>
