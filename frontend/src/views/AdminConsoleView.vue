<script setup lang="ts">
// 企业级运维管理台（/admin）
// 严格 RBAC 门禁：未登录引导登录，非 admin 直接渲染权限拦截页且绝不发起任何 /v1/admin/* 请求。
import { computed, inject, ref, watch } from "vue";
import { routerKey } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import OverviewTab from "@/components/admin/OverviewTab.vue";
import OrdersTab from "@/components/admin/OrdersTab.vue";
import UsersTab from "@/components/admin/UsersTab.vue";
import CdkeysTab from "@/components/admin/CdkeysTab.vue";
import FeedbackTab from "@/components/admin/FeedbackTab.vue";
import AuditTab from "@/components/admin/AuditTab.vue";
import { authState, maskPhone, openAuth } from "@/lib/auth";

type AdminTab = "overview" | "orders" | "users" | "cdkeys" | "feedback" | "audit";

const TABS: { key: AdminTab; label: string; icon: string }[] = [
  { key: "overview", label: "KPI 概览", icon: "chart" },
  { key: "orders", label: "订单核销", icon: "list" },
  { key: "users", label: "用户与算力", icon: "user" },
  { key: "cdkeys", label: "兑换码批次", icon: "key" },
  { key: "feedback", label: "反馈工单", icon: "chat" },
  { key: "audit", label: "审计日志", icon: "shield" }
];

const router = inject(routerKey, null);
const activeTab = ref<AdminTab>("overview");
const refreshKey = ref(0);
const serverDenied = ref(false);
const pendingOrdersCount = ref(0);

const signed = computed(() => authState.status === "signedIn" || authState.status === "offline");
const isAdmin = computed(() => signed.value && authState.user?.role === "admin" && !serverDenied.value);

watch(
  [() => authState.status, () => authState.user?.id ?? null, () => authState.user?.role ?? null],
  () => {
    serverDenied.value = false;
    pendingOrdersCount.value = 0;
  }
);

function goHome() {
  if (router) {
    void router.push("/today");
  } else if (typeof window !== "undefined") {
    window.location.hash = "#/today";
  }
}
</script>

<template>
  <div class="adm-page" data-admin-console>
    <div class="adm-scroll">
      <div class="adm-wrap">
        <!-- 未登录拦截 -->
        <section v-if="!signed" class="card adm-guard" data-admin-guard="guest">
          <span class="adm-guard-ic"><Icon name="lock" size="xl" /></span>
          <h1 class="adm-h1 serif">请先登录管理员账号</h1>
          <p class="adm-guard-desc">企业级运维管理台仅向具备管理员权限的账号开放，所有操作均受不可变安全审计日志保护。</p>
          <div class="adm-guard-acts">
            <button class="btn primary adm-touch" type="button" @click="openAuth('login')">登录管理员账号</button>
            <button class="btn adm-touch" type="button" @click="goHome">返回学习主页</button>
          </div>
        </section>

        <!-- 非管理员权限拦截页（403） -->
        <section v-else-if="!isAdmin" class="card adm-guard" data-admin-guard="forbidden">
          <span class="adm-guard-ic adm-guard-denied"><Icon name="shield" size="xl" /></span>
          <span class="tag bad">403 · 权限拦截</span>
          <h1 class="adm-h1 serif">仅限管理员访问</h1>
          <p class="adm-guard-desc">
            当前登录账号（<span class="num">{{ maskPhone(authState.user?.phone) || "普通用户" }}</span>）不具备运维管理台权限。如需开通管理权限，请联系系统负责人在服务端通过命令行授权。
          </p>
          <div class="adm-guard-acts">
            <button class="btn primary adm-touch" type="button" @click="goHome">返回学习主页</button>
          </div>
        </section>

        <!-- 管理员控制台主体 -->
        <template v-else>
          <header class="adm-top">
            <div class="adm-top-left">
              <div class="adm-title-row">
                <h1 class="adm-h1 serif">企业级运维管理台</h1>
                <span class="tag primary">管理员</span>
                <span class="adm-admin-phone num">{{ maskPhone(authState.user?.phone) }}</span>
              </div>
              <p class="adm-top-sub">实时观测用户、AI 算力、兑换码核销、工单回复与不可变安全审计记录。</p>
            </div>
            <div class="adm-top-acts">
              <button class="btn sm adm-touch" type="button" @click="refreshKey += 1">
                <Icon name="refresh" size="xs" />刷新数据
              </button>
              <button class="btn ghost sm adm-touch" type="button" @click="goHome">返回应用</button>
            </div>
          </header>

          <nav class="adm-nav" role="tablist" aria-label="管理台模块切换">
            <button
              v-for="t in TABS"
              :key="t.key"
              type="button"
              role="tab"
              class="adm-tab"
              :class="{ on: activeTab === t.key }"
              :aria-selected="activeTab === t.key"
              :data-admin-tab="t.key"
              @click="activeTab = t.key"
            >
              <Icon :name="t.icon" size="sm" /><span>{{ t.label }}</span>
              <span
                v-if="t.key === 'orders' && pendingOrdersCount > 0"
                class="adm-tab-badge num"
                data-admin-orders-badge
                :aria-label="`待确认 ${pendingOrdersCount} 单`"
              >
                {{ pendingOrdersCount > 99 ? "99+" : pendingOrdersCount }}
              </span>
            </button>
          </nav>

          <main class="adm-main">
            <OverviewTab
              v-if="activeTab === 'overview'"
              :refresh-key="refreshKey"
              @forbidden="serverDenied = true"
              @pending-count="pendingOrdersCount = $event"
              @open-orders="activeTab = 'orders'"
            />
            <OrdersTab
              v-else-if="activeTab === 'orders'"
              :refresh-key="refreshKey"
              @forbidden="serverDenied = true"
              @pending-count="pendingOrdersCount = $event"
            />
            <UsersTab v-else-if="activeTab === 'users'" :refresh-key="refreshKey" @forbidden="serverDenied = true" />
            <CdkeysTab v-else-if="activeTab === 'cdkeys'" :refresh-key="refreshKey" @forbidden="serverDenied = true" />
            <FeedbackTab v-else-if="activeTab === 'feedback'" :refresh-key="refreshKey" @forbidden="serverDenied = true" />
            <AuditTab v-else :refresh-key="refreshKey" @forbidden="serverDenied = true" />
          </main>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.adm-page {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--c-bg);
}
.adm-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}
.adm-wrap {
  max-width: 1120px;
  margin: 0 auto;
  padding: 24px 28px 56px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.adm-guard {
  max-width: 520px;
  margin: 48px auto;
  padding: 32px 28px;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 12px;
}
.adm-guard-ic {
  width: 56px;
  height: 56px;
  border-radius: var(--r-full);
  background: var(--c-surface-3);
  color: var(--c-text-2);
  display: grid;
  place-items: center;
}
.adm-guard-denied {
  background: var(--c-wrong-soft);
  color: var(--c-wrong-text);
}
.adm-guard-desc {
  font-size: var(--fs-13);
  color: var(--c-text-2);
  line-height: 1.65;
}
.adm-guard-acts {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 10px;
  margin-top: 6px;
}
.adm-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}
.adm-top-left {
  min-width: 0;
}
.adm-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.adm-h1 {
  font-size: 24px;
  font-weight: var(--fw-medium);
  color: var(--c-text);
  line-height: 1.3;
}
.adm-admin-phone {
  font-size: var(--fs-12);
  color: var(--c-text-3);
}
.adm-top-sub {
  margin-top: 4px;
  font-size: var(--fs-12);
  color: var(--c-text-3);
}
.adm-top-acts {
  display: flex;
  align-items: center;
  gap: 8px;
}
.adm-nav {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px;
  border-radius: var(--r-lg);
  background: var(--c-surface-3);
  border: 1px solid var(--c-divider);
  overflow-x: auto;
  scrollbar-width: none;
}
.adm-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 14px;
  border-radius: var(--r-md);
  border: 0;
  background: transparent;
  color: var(--c-text-2);
  font-size: var(--fs-13);
  font-weight: var(--fw-medium);
  white-space: nowrap;
  flex: none;
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), box-shadow var(--dur-fast) var(--ease);
}
.adm-tab:hover {
  color: var(--c-text);
}
.adm-tab.on {
  background: var(--n-0);
  color: var(--c-text);
  font-weight: var(--fw-semibold);
  box-shadow: 0 1px 2px rgba(45, 35, 25, .08), 0 0 0 .5px rgba(45, 35, 25, .06);
}
.adm-tab-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 6px;
  border-radius: var(--r-full);
  background: var(--c-primary-soft);
  color: var(--c-primary-text);
  border: 1px solid color-mix(in srgb, var(--c-primary) 26%, transparent);
  font-size: var(--fs-11);
  font-weight: var(--fw-semibold);
  line-height: 1;
}
:root[data-theme="dark"] .adm-tab.on {
  background: var(--n-200);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .07), 0 1px 3px rgba(0, 0, 0, .42);
}
.adm-main {
  min-width: 0;
}
@media (max-width: 720px) {
  .adm-wrap {
    padding: 16px 12px 44px;
  }
  .adm-guard {
    margin: 20px auto;
    padding: 24px 16px;
  }
  .adm-h1 {
    font-size: 21px;
  }
  .adm-tab,
  .adm-touch {
    min-height: 44px;
  }
  .adm-top-acts {
    width: 100%;
  }
  .adm-top-acts .btn {
    flex: 1;
  }
}
</style>
