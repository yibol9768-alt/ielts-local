<script setup lang="ts">
// AI 算力与会员中心（/membership）
// 核心商业原则：软件基础练习永久免费，只为 AI 算力付费（不用 AI 永远 0 元）。
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import Icon from "@/components/ui/Icon.vue";
import Modal from "@/components/ui/Modal.vue";
import QuotaChips from "@/components/account/QuotaChips.vue";
import { authState, openAuth, refreshAccount } from "@/lib/auth";
import {
  aiCreditsOf,
  cancelOrder,
  claimReferralCode,
  commercialState,
  copyTextSafe,
  createOrder,
  creditCostsOf,
  creditPacksOf,
  daysRemaining,
  DEFAULT_PLANS_CATALOG,
  DEFAULT_REFERRAL_FALLBACK_CREDITS,
  formatCny,
  formatDateCn,
  isCommercialSupported,
  loadEntitlement,
  loadOrders,
  loadReferral,
  makeOrderRequestId,
  orderItemQuantity,
  orderItemTitle,
  orderNoteOf,
  orderStatusLabel,
  planDisplayName,
  previewCheckout,
  providerLabel,
  redeemCode,
  type CheckoutPreviewResult,
  type CreateOrderResult,
  type CreditPackSpec,
  type OrderItem,
  type PlanCatalogItem
} from "@/lib/commercial";
import { FEATURES, isUnlimited, resetLine } from "@/lib/quota";
import { SUPPORT_CONTACT } from "@/lib/support";
import { friendlyError } from "@/lib/errors";
import { confirmDialog, toast } from "@/lib/overlay";

const FREE_FOREVER_ITEMS = [
  "听读真机考刷题",
  "逐句精读与错题本",
  "FSRS 间隔重复背单词",
  "全真计时模考",
  "跨端云同步",
  "Anki / PDF / Markdown 导出"
];

const signed = computed(() => authState.status === "signedIn" || authState.status === "offline");
const offline = computed(() => authState.status === "offline");
const supported = computed(() => isCommercialSupported());

const ent = computed(() => commercialState.entitlement);
const activeQuota = computed(() => ent.value?.quota ?? authState.quota);
const aiCredits = computed(() => aiCreditsOf(ent.value));
const creditCosts = computed(() => creditCostsOf(ent.value));
const creditPacks = computed(() => creditPacksOf(ent.value));
const plansCatalog = computed<PlanCatalogItem[]>(() => {
  const list = ent.value?.plans?.length ? ent.value.plans : DEFAULT_PLANS_CATALOG;
  return list.filter((p) => p.id !== "trial" || p.enabled === true || ent.value?.plan === "trial");
});

const currentPlanId = computed(() => ent.value?.plan || (authState.user as any)?.plan || "free");
const currentPlanName = computed(() => planDisplayName(currentPlanId.value, ent.value?.planName || (authState.user as any)?.planName));
const expiresAt = computed(() => ent.value?.planExpiresAt || (authState.user as any)?.planExpiresAt || null);
const graceUntil = computed(() => ent.value?.graceUntil || (authState.user as any)?.graceUntil || null);
const inGrace = computed(() => Boolean(ent.value?.inGracePeriod || ent.value?.status === "grace"));
const daysLeftNum = computed(() => daysRemaining(inGrace.value ? graceUntil.value : expiresAt.value));

const statusTag = computed<{ text: string; tone: string }>(() => {
  if (inGrace.value) return { text: "宽限期", tone: "warn" };
  if (ent.value?.status === "expired") return { text: "已恢复免费版", tone: "" };
  if (currentPlanId.value !== "free") return { text: "生效中", tone: "ok" };
  return { text: "永久免费", tone: "ok" };
});

const quotaBars = computed(() => {
  const q = activeQuota.value;
  return FEATURES.map((f) => {
    const item = q?.features?.[f.key];
    if (isUnlimited(item)) {
      return { key: f.key, label: f.short, unit: f.unit, text: "不限", pct: 100, empty: false, unlimited: true };
    }
    const limit = Number(item?.limit ?? ent.value?.dailyAiQuota?.[f.key] ?? 0) || 0;
    const remaining = item ? Math.max(0, Number(item.remaining ?? limit - (item.used || 0)) || 0) : limit;
    const pct = limit > 0 ? Math.min(100, Math.max(0, Math.round((remaining / limit) * 100))) : 0;
    return {
      key: f.key,
      label: f.short,
      unit: f.unit,
      text: `${remaining}/${limit} ${f.unit}`,
      pct,
      empty: limit > 0 && remaining <= 0,
      unlimited: false
    };
  });
});

// ------------------------------------------------------------ 兑换码激活
const redeem = reactive({
  code: "",
  busy: false,
  error: "",
  success: ""
});

async function submitRedeem() {
  if (redeem.busy) return;
  redeem.error = "";
  redeem.success = "";
  if (!signed.value) {
    openAuth("login");
    return;
  }
  const code = redeem.code.trim();
  if (!code) {
    redeem.error = "请先粘贴或输入兑换码。";
    return;
  }
  redeem.busy = true;
  try {
    const r = await redeemCode(code);
    if (!r.ok) {
      redeem.error = friendlyError(r.error, "兑换码核验没有成功，请核对后重试。");
      return;
    }
    const info = r.data.redemption;
    const addedCredits = Number(r.data.creditsAdded ?? info?.credits ?? 0);
    if (addedCredits > 0) {
      redeem.success = `兑换成功！已到账 ${addedCredits} 点永不过期 AI 算力（当前余额 ${aiCredits.value} 点）。`;
    } else {
      const pName = planDisplayName(info?.plan || currentPlanId.value, info?.planName);
      const days = info?.effectiveDurationDays ?? info?.durationDays;
      const exp = info?.newExpiresAt ? `，有效期至 ${formatDateCn(info.newExpiresAt)}` : "";
      redeem.success = `兑换成功！已激活「${pName}」${days ? `（+${days} 天）` : ""}${exp}。`;
    }
    redeem.code = "";
    toast("兑换成功，AI 算力已即时生效", "ok");
  } catch (e: unknown) {
    redeem.error = friendlyError(e, "暂时无法验证兑换码，请检查网络后重试。");
  } finally {
    redeem.busy = false;
  }
}

// ------------------------------------------------------------ 方案选择、自助下单与结账预览
const planMode = ref<"packs" | "passes">("packs");
const cycle = ref<"monthly" | "bimonthly" | "quarterly" | "yearly">("quarterly");

const packOrder = reactive({
  open: false,
  pack: null as CreditPackSpec | null,
  note: "",
  busy: false,
  error: "",
  clientRequestId: "",
  receipt: null as CreateOrderResult | null
});

const checkout = reactive({
  open: false,
  loading: false,
  busySandbox: false,
  busyOrder: false,
  error: "",
  orderError: "",
  note: "",
  clientRequestId: "",
  plan: null as PlanCatalogItem | null,
  preview: null as CheckoutPreviewResult | null,
  receipt: null as CreateOrderResult | null
});

const copiedOrderNo = ref("");
let copiedOrderTimer: ReturnType<typeof setTimeout> | null = null;
function markCopiedOrder(orderNo: string) {
  copiedOrderNo.value = orderNo;
  if (copiedOrderTimer) clearTimeout(copiedOrderTimer);
  copiedOrderTimer = setTimeout(() => { copiedOrderNo.value = ""; }, 2200);
}

async function copyOrderNo(orderNo: string) {
  const no = String(orderNo || "").trim();
  if (!no) return;
  const ok = await copyTextSafe(no);
  if (ok) markCopiedOrder(no);
  toast(ok ? `已复制订单号：${no}` : "复制失败，请手动选中复制", ok ? "ok" : "error");
}

function receiptContactOf(r: CreateOrderResult | null): string {
  return r?.paymentHint?.contact?.trim() || SUPPORT_CONTACT;
}

function receiptInstructionsOf(r: CreateOrderResult | null): string {
  return (
    r?.paymentHint?.instructions?.trim() ||
    "请联系官方客服（18813132610 / yibol9768@gmail.com）并备注上方订单号完成收款确认，确认收款后算力或畅享卡即刻自动到账。"
  );
}

function openPackOrderModal(pack: CreditPackSpec) {
  if (!signed.value) {
    openAuth("login");
    return;
  }
  packOrder.open = true;
  packOrder.pack = pack;
  packOrder.note = "";
  packOrder.busy = false;
  packOrder.error = "";
  packOrder.clientRequestId = makeOrderRequestId();
  packOrder.receipt = null;
}

function closePackOrderModal() {
  if (packOrder.busy) return;
  packOrder.open = false;
  packOrder.pack = null;
  packOrder.receipt = null;
  packOrder.error = "";
  packOrder.note = "";
  packOrder.clientRequestId = "";
}

async function submitPackOrder() {
  if (!packOrder.pack || packOrder.busy || offline.value) return;
  if (!signed.value) {
    openAuth("login");
    return;
  }
  packOrder.busy = true;
  packOrder.error = "";
  try {
    const r = await createOrder({
      kind: "credits",
      packId: packOrder.pack.id,
      note: packOrder.note.trim() || undefined,
      clientRequestId: packOrder.clientRequestId || makeOrderRequestId()
    });
    if (!r.ok) {
      packOrder.error = friendlyError(r.error, "订单提交没有成功，请稍后重试。");
      return;
    }
    packOrder.receipt = r.data;
    toast(`订单已创建：${r.data.order.orderNo}`, "ok");
  } catch (e: unknown) {
    packOrder.error = friendlyError(e, "暂时无法提交订单，请检查网络后重试。");
  } finally {
    packOrder.busy = false;
  }
}

function priceFor(plan: PlanCatalogItem) {
  if (plan.pricing?.[cycle.value]) return plan.pricing[cycle.value];
  if (cycle.value === "yearly" && plan.pricing?.quarterly) return plan.pricing.quarterly;
  return plan.pricing?.monthly || plan.pricing?.quarterly || plan.pricing?.bimonthly || plan.pricing?.yearly || Object.values(plan.pricing || {})[0] || null;
}

function packPriceText(pack: CreditPackSpec): string {
  return pack.amountFen > 0 ? formatCny(pack.amountFen) : (pack.formattedAmount || "¥0");
}

function transitionText(type?: string, upgradeCreditDays?: number): string {
  switch (type) {
    case "renew": return "同级续费顺延（原剩余天数完整保留）";
    case "upgrade": return upgradeCreditDays ? `升级折算（原剩余时长已折抵 +${upgradeCreditDays} 天）` : "升级至更高 AI 算力档位";
    case "new": return "首次开通";
    default: return "立即生效";
  }
}

function closeCheckoutModal() {
  if (checkout.busySandbox || checkout.busyOrder) return;
  checkout.open = false;
  checkout.receipt = null;
  checkout.orderError = "";
  checkout.note = "";
  checkout.clientRequestId = "";
}

async function openPlanPreview(plan: PlanCatalogItem) {
  if (!signed.value) {
    openAuth("login");
    return;
  }
  const price = priceFor(plan);
  checkout.open = true;
  checkout.plan = plan;
  checkout.loading = true;
  checkout.error = "";
  checkout.orderError = "";
  checkout.note = "";
  checkout.clientRequestId = makeOrderRequestId();
  checkout.preview = null;
  checkout.receipt = null;
  try {
    const r = await previewCheckout({
      plan: plan.id,
      cycle: price?.cycle || cycle.value,
      durationDays: price?.durationDays
    });
    if (!r.ok) {
      checkout.error = friendlyError(r.error, "暂时无法拉取开通预览，请稍后重试。");
      return;
    }
    checkout.preview = r.data;
  } catch (e: unknown) {
    checkout.error = friendlyError(e, "暂时无法拉取开通预览，请检查网络后重试。");
  } finally {
    checkout.loading = false;
  }
}

async function submitPlanOrder() {
  if (!checkout.plan || checkout.busyOrder || checkout.busySandbox || offline.value) return;
  if (!signed.value) {
    openAuth("login");
    return;
  }
  const price = priceFor(checkout.plan);
  const selectedCycle = checkout.preview?.cycle || price?.cycle || cycle.value;
  checkout.busyOrder = true;
  checkout.orderError = "";
  try {
    const r = await createOrder({
      kind: "plan",
      plan: checkout.plan.id,
      cycle: selectedCycle,
      note: checkout.note.trim() || undefined,
      clientRequestId: checkout.clientRequestId || makeOrderRequestId()
    });
    if (!r.ok) {
      checkout.orderError = friendlyError(r.error, "开通订单提交没有成功，请稍后重试。");
      return;
    }
    checkout.receipt = r.data;
    toast(`开通订单已创建：${r.data.order.orderNo}`, "ok");
  } catch (e: unknown) {
    checkout.orderError = friendlyError(e, "暂时无法提交开通订单，请检查网络后重试。");
  } finally {
    checkout.busyOrder = false;
  }
}

async function runSandboxDemo() {
  if (!checkout.plan || !checkout.preview?.sandboxEnabled || checkout.busySandbox) return;
  const price = priceFor(checkout.plan);
  checkout.busySandbox = true;
  checkout.error = "";
  try {
    const r = await previewCheckout({
      plan: checkout.plan.id,
      cycle: price?.cycle || cycle.value,
      provider: "sandbox_mock",
      simulateSandbox: true,
      sandboxAction: "fulfill"
    });
    if (!r.ok) {
      checkout.error = friendlyError(r.error, "沙箱模拟未能完成，请稍后重试。");
      return;
    }
    checkout.preview = r.data;
    toast("沙箱模拟开通成功（仅用于验收，无真实扣费）", "ok");
  } catch (e: unknown) {
    checkout.error = friendlyError(e, "沙箱模拟未能完成，请检查网络后重试。");
  } finally {
    checkout.busySandbox = false;
  }
}

function focusRedeemInput() {
  checkout.open = false;
  checkout.receipt = null;
  packOrder.open = false;
  packOrder.receipt = null;
  const el = document.getElementById("mem-redeem-input");
  el?.scrollIntoView({ behavior: "smooth", block: "center" });
  setTimeout(() => el?.focus(), 180);
}

function jumpToOrdersHistory() {
  checkout.open = false;
  checkout.receipt = null;
  packOrder.open = false;
  packOrder.receipt = null;
  historyTab.value = "orders";
  const el = document.getElementById("mem-history");
  el?.scrollIntoView({ behavior: "smooth", block: "start" });
}

// ------------------------------------------------------------ 好友邀请裂变
const referral = computed(() => commercialState.referral);
const referralRewardDays = computed(() => referral.value?.rewardDays ?? 7);
const referralRewardCredits = computed(() => referral.value?.rewardCredits ?? DEFAULT_REFERRAL_FALLBACK_CREDITS);
const copiedKind = ref<"" | "code" | "msg">("");
let copiedTimer: ReturnType<typeof setTimeout> | null = null;
function markCopied(kind: "code" | "msg") {
  copiedKind.value = kind;
  if (copiedTimer) clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => { copiedKind.value = ""; }, 2200);
}
onBeforeUnmount(() => {
  if (copiedTimer) clearTimeout(copiedTimer);
  if (copiedOrderTimer) clearTimeout(copiedOrderTimer);
});
const refForm = reactive({
  code: "",
  busy: false,
  error: "",
  success: ""
});

async function copyMyInviteCode() {
  const code = referral.value?.code;
  if (!code) return;
  const ok = await copyTextSafe(code);
  if (ok) markCopied("code");
  toast(ok ? `已复制你的邀请码：${code}` : "复制失败，请手动选中复制", ok ? "ok" : "error");
}

async function copyInviteMessage() {
  const code = referral.value?.code;
  if (!code) return;
  const msg = `推荐我正在用的「雅思训练」：真机考刷题、精读、背单词、全真模考永久免费无广告，只为 AI 算力付费。登录后在「AI 算力中心」输入我的邀请码 ${code}，我们双方都能领 +${referralRewardDays.value} 天 AI 写作/口语畅享算力！`;
  const ok = await copyTextSafe(msg);
  if (ok) markCopied("msg");
  toast(ok ? "邀请文案已复制，发给备考好友即可" : "复制失败，请稍后重试", ok ? "ok" : "error");
}

async function submitReferralClaim() {
  if (refForm.busy) return;
  refForm.error = "";
  refForm.success = "";
  if (!signed.value) {
    openAuth("login");
    return;
  }
  const code = refForm.code.trim();
  if (!code) {
    refForm.error = "请输入好友分享给你的邀请码。";
    return;
  }
  if (referral.value?.code && code.toUpperCase() === referral.value.code.toUpperCase()) {
    refForm.error = "不能填写自己的邀请码，分享给好友即可双方各得奖励。";
    return;
  }
  refForm.busy = true;
  try {
    const r = await claimReferralCode(code);
    if (!r.ok) {
      refForm.error = friendlyError(r.error, "邀请码未能领取成功，请核对后重试。");
      return;
    }
    refForm.code = "";
    if (r.data.rewardCredits && r.data.rewardCredits > 0) {
      refForm.success = `领取成功！当前已是更高档位，已自动发放 +${r.data.rewardCredits} 点永不过期 AI 算力。`;
      toast(`已领取 +${r.data.rewardCredits} 点永不过期 AI 算力`, "ok");
    } else {
      refForm.success = `领取成功！已为你和好友各发放 +${r.data.rewardDays} 天 AI 畅享算力。`;
      toast(`已领取 +${r.data.rewardDays} 天 AI 畅享算力`, "ok");
    }
  } catch (e: unknown) {
    refForm.error = friendlyError(e, "暂时无法领取邀请奖励，请检查网络后重试。");
  } finally {
    refForm.busy = false;
  }
}

// ------------------------------------------------------------ 订单与兑换历史
const historyTab = ref<"orders" | "redemptions">("orders");
const historyLoading = ref(false);
const cancellingOrderNo = ref("");

async function handleCancelOrder(o: OrderItem) {
  if (cancellingOrderNo.value || offline.value || o.status !== "pending") return;
  const ok = await confirmDialog({
    title: `取消待支付订单 ${o.orderNo}？`,
    body: "取消后该订单将关闭且不会产生扣费；如已完成转账，请勿取消并直接联系客服核销。",
    ok: "确认取消订单",
    cancel: "保留订单",
    danger: true
  });
  if (!ok) return;
  cancellingOrderNo.value = o.orderNo;
  try {
    const r = await cancelOrder(o.orderNo);
    if (!r.ok) {
      toast(friendlyError(r.error, "取消订单没有成功，请稍后重试。"), "error");
      return;
    }
    toast(`订单 ${o.orderNo} 已取消`, "ok");
  } catch (e: unknown) {
    toast(friendlyError(e, "暂时无法取消订单，请检查网络后重试。"), "error");
  } finally {
    cancellingOrderNo.value = "";
  }
}

async function hydrateAll(force = false) {
  if (!signed.value || offline.value || !supported.value) return;
  historyLoading.value = true;
  try {
    await Promise.allSettled([
      refreshAccount(),
      loadEntitlement(force),
      loadOrders({ limit: 20, offset: 0 }),
      loadReferral()
    ]);
  } finally {
    historyLoading.value = false;
  }
}

onMounted(() => {
  void hydrateAll(false);
});

watch(
  [() => authState.status, () => authState.user?.id ?? null],
  () => {
    redeem.error = "";
    redeem.success = "";
    refForm.error = "";
    refForm.success = "";
    if (signed.value && !offline.value) void hydrateAll(true);
  }
);
</script>

<template>
  <div class="mem-page" data-membership-view>
    <div class="mem-scroll">
      <div class="mem-wrap">
        <!-- 顶部编辑部承诺横幅 -->
        <header class="card mem-hero">
          <div class="mem-hero-top">
            <span class="tag primary mem-eyebrow"><Icon name="shield" size="xs" />基础练习永久免费 · 只为 AI 算力付费</span>
            <button v-if="signed && !offline" class="btn ghost sm mem-touch" type="button" :disabled="commercialState.loading" @click="hydrateAll(true)">
              <Icon name="refresh" size="xs" />{{ commercialState.loading ? "同步中…" : "刷新余额" }}
            </button>
          </div>
          <h1 class="mem-h1 serif">AI 算力与会员中心</h1>
          <p class="mem-manifesto">
            <strong>不用 AI，永远 0 元。</strong>刷题 · 真机考 · 精读 · 背单词 · 全真模考 · 跨端同步 · Anki/PDF 导出——全部永久免费。仅在使用 AI 写作批改、口语点评、逐题讲题与教练调整时消耗 AI 额度。
          </p>
          <ul class="mem-free-list" aria-label="永久免费能力清单">
            <li v-for="item in FREE_FOREVER_ITEMS" :key="item" class="mem-free-pill">
              <Icon name="check" size="xs" /><span>{{ item }}</span>
            </li>
          </ul>
        </header>

        <!-- 未登录引导 -->
        <section v-if="!signed" class="card mem-guest-card">
          <div class="mem-guest-copy">
            <b>登录后查看今日免费 AI 额度、算力余额与好友邀请码</b>
            <p>基础刷题与本地练习无需付费；登录账号即可领取每日免费 AI 额度并跨设备同步进度。</p>
          </div>
          <button class="btn primary mem-touch" type="button" @click="openAuth('login')">登录 / 注册</button>
        </section>

        <!-- 离线提示 -->
        <div v-else-if="offline" class="mem-notice mem-notice-warn" role="status">
          <Icon name="offline" size="sm" />
          <span>当前处于离线状态，显示的是上次缓存的 AI 额度；所有离线刷题、精读与背单词照常可用。</span>
        </div>

        <!-- 已登录：当前 AI 方案 + 永不过期算力包余额双卡 -->
        <section v-if="signed" class="mem-status-grid">
          <article class="card mem-card mem-plan-card" data-mem-plan-card>
            <div class="mem-card-head">
              <div>
                <span class="label">当前 AI 方案</span>
                <div class="mem-plan-title-row">
                  <h2 class="mem-h2 serif">{{ currentPlanName }}</h2>
                  <span class="tag" :class="statusTag.tone">{{ statusTag.text }}</span>
                </div>
              </div>
              <span v-if="expiresAt" class="mem-exp-chip num">
                {{ inGrace ? `宽限至 ${formatDateCn(graceUntil)}` : `有效至 ${formatDateCn(expiresAt)}` }}
                <template v-if="daysLeftNum !== null"> · 剩 {{ daysLeftNum }} 天</template>
              </span>
              <span v-else class="mem-exp-chip">每日免费重置</span>
            </div>

            <div v-if="inGrace" class="mem-notice mem-notice-warn" role="status">
              <Icon name="clock" size="sm" />
              <span>当前处于宽限期，将于 {{ formatDateCn(graceUntil) }} 自动恢复为永久免费版。所有学习记录、错题本与本地导出永久保留。</span>
            </div>

            <div class="mem-quota-block">
              <div class="mem-quota-top">
                <span class="label">今日免费 / 套餐 AI 额度</span>
                <span class="mem-reset-text">{{ resetLine(activeQuota) || "北京时间每天 0 点重置" }}</span>
              </div>
              <QuotaChips v-if="activeQuota" :quota="activeQuota" :stale="authState.quotaStale" />
              <div class="mem-bars">
                <div v-for="b in quotaBars" :key="b.key" class="mem-bar-row">
                  <div class="mem-bar-label">
                    <span>{{ b.label }}</span>
                    <b class="num" :class="{ 'mem-empty': b.empty }">{{ b.text }}</b>
                  </div>
                  <div class="bar" :class="{ ok: b.unlimited }">
                    <i :style="{ width: `${b.pct}%` }" />
                  </div>
                </div>
              </div>
            </div>
          </article>

          <article class="card mem-card mem-credits-card" data-mem-credits-card>
            <div class="mem-card-head">
              <div>
                <span class="label">永不过期 AI 算力加油包</span>
                <div class="mem-credits-num-row">
                  <strong class="mem-credits-num num" data-mem-credits-balance>{{ aiCredits }}</strong>
                  <span class="mem-credits-unit">点</span>
                  <span class="tag ok">永不过期</span>
                </div>
              </div>
              <a class="btn soft sm mem-touch" href="#mem-redeem" @click.prevent="focusRedeemInput">
                <Icon name="key" size="xs" />兑换算力码
              </a>
            </div>

            <p class="mem-credits-desc">
              按 DeepSeek API 成本价直供，每日免费 / 套餐 AI 额度用完后自动按次接续扣除，不强制续月卡，考完二战也能继续用。
            </p>

            <div class="mem-cost-grid" aria-label="AI 算力消耗标准">
              <div class="mem-cost-item">
                <span>写作 AI 深度精批</span>
                <b class="num">{{ creditCosts.writing }} 点 / 篇</b>
              </div>
              <div class="mem-cost-item">
                <span>口语转写与点评</span>
                <b class="num">{{ creditCosts.speaking }} 点 / 次</b>
              </div>
              <div class="mem-cost-item">
                <span>AI 讲题 / 教练对话</span>
                <b class="num">{{ creditCosts.chat }} 点 / 条</b>
              </div>
              <div class="mem-cost-item">
                <span>拍照识题</span>
                <b class="num">{{ creditCosts.photo }} 点 / 次</b>
              </div>
            </div>
          </article>
        </section>

        <!-- 兑换码一键激活（兼容套餐码 + 算力加油包码） -->
        <section id="mem-redeem" class="card mem-card mem-redeem-card">
          <div class="mem-section-head">
            <div>
              <h2 class="mem-h2 serif">兑换码一键激活</h2>
              <p class="mem-sec-sub">同时支持 <b>AI 冲刺畅享卡兑换码</b> 与 <b>永不过期 AI 算力加油包兑换码</b>，不区分大小写，激活后立即到账。</p>
            </div>
          </div>
          <form class="mem-redeem-form" novalidate @submit.prevent="submitRedeem">
            <div class="input mem-redeem-input-wrap">
              <Icon name="key" size="sm" />
              <input
                id="mem-redeem-input"
                v-model="redeem.code"
                class="mem-mono"
                type="text"
                autocomplete="off"
                spellcheck="false"
                placeholder="输入 IELTS-XXXX-XXXX-XXXX"
                :disabled="redeem.busy || offline"
                @input="redeem.error = ''; redeem.success = ''"
              />
            </div>
            <button class="btn primary mem-touch mem-redeem-btn" type="submit" :disabled="redeem.busy || offline || !redeem.code.trim()">
              {{ redeem.busy ? "验证兑换中…" : "立即激活" }}
            </button>
          </form>
          <div v-if="redeem.success" class="mem-notice mem-notice-ok" role="status" data-mem-redeem-ok>
            <Icon name="check" size="sm" /><span>{{ redeem.success }}</span>
          </div>
          <div v-if="redeem.error" class="mem-notice mem-notice-bad" role="alert" data-mem-redeem-err>
            <Icon name="info" size="sm" /><span>{{ redeem.error }}</span>
          </div>
          <p class="mem-footnote">说明：同等级畅享卡自动在原有效期上顺延，算力加油包点数直接累加且永不过期。</p>
        </section>

        <!-- 透明 AI 算力方案：加油包 vs 冲刺畅享卡 -->
        <section id="mem-plans" class="mem-plans-wrap">
          <div class="mem-plans-bar">
            <div>
              <h2 class="mem-h2 serif">透明 AI 算力方案</h2>
              <p class="mem-sec-sub">按 DeepSeek API 成本价直供：轻度使用选「按次加油包（永不过期）」，考前高频精批选「冲刺畅享卡（每日大额重置）」。</p>
            </div>
            <div class="seg mem-mode-seg" role="tablist" aria-label="方案类型切换">
              <button type="button" role="tab" :aria-selected="planMode === 'packs'" :class="{ on: planMode === 'packs' }" @click="planMode = 'packs'">
                AI 算力加油包
              </button>
              <button type="button" role="tab" :aria-selected="planMode === 'passes'" :class="{ on: planMode === 'passes' }" @click="planMode = 'passes'">
                AI 冲刺畅享卡
              </button>
            </div>
          </div>

          <!-- 1) AI 算力加油包 -->
          <div v-if="planMode === 'packs'" class="mem-pack-grid" data-mem-credit-packs>
            <article v-for="pack in creditPacks" :key="pack.id" class="card mem-offer-card" :class="{ 'mem-offer-rec': pack.recommended }">
              <div class="mem-offer-top">
                <b class="mem-offer-name">{{ pack.name }}</b>
                <span v-if="pack.badge" class="tag" :class="pack.recommended ? 'primary' : ''">{{ pack.badge }}</span>
              </div>
              <div class="mem-price-row">
                <strong class="mem-price num">{{ packPriceText(pack) }}</strong>
                <span class="mem-price-unit num">
                  {{ pack.credits + (pack.bonusCredits || 0) }} 点 AI 算力
                  <template v-if="pack.bonusCredits">（含赠 {{ pack.bonusCredits }} 点）</template>
                </span>
                <span v-if="pack.savingsLabel" class="tag primary">{{ pack.savingsLabel }}</span>
              </div>
              <p v-if="pack.description" class="mem-offer-desc">{{ pack.description }}</p>
              <ul v-if="pack.highlights?.length" class="mem-offer-list">
                <li v-for="h in pack.highlights" :key="h"><Icon name="check" size="xs" /><span>{{ h }}</span></li>
              </ul>
              <button
                class="btn mem-touch mem-offer-btn"
                :class="pack.recommended ? 'primary' : ''"
                type="button"
                :disabled="offline"
                :data-mem-buy-pack="pack.id"
                @click="openPackOrderModal(pack)"
              >
                立即购买 / 下单
              </button>
            </article>
          </div>

          <!-- 2) AI 冲刺畅享卡 -->
          <div v-else class="mem-pass-section" data-mem-pass-plans>
            <div class="mem-cycle-row">
              <span class="label">计费周期</span>
              <div class="seg sm mem-cycle-seg" role="group" aria-label="畅享卡周期">
                <button type="button" data-cycle="monthly" :class="{ on: cycle === 'monthly' }" @click="cycle = 'monthly'">30 天冲刺</button>
                <button type="button" data-cycle="bimonthly" :class="{ on: cycle === 'bimonthly' }" @click="cycle = 'bimonthly'">60 天冲刺<em>立省¥3</em></button>
                <button type="button" data-cycle="quarterly" :class="{ on: cycle === 'quarterly' }" @click="cycle = 'quarterly'">90 天季卡<em>省14%+</em></button>
                <button type="button" data-cycle="yearly" :class="{ on: cycle === 'yearly' }" @click="cycle = 'yearly'">机构年席 · 365天</button>
              </div>
            </div>

            <div class="mem-pass-grid">
              <article
                v-for="plan in plansCatalog"
                :key="plan.id"
                class="card mem-offer-card"
                :class="{ 'mem-offer-rec': plan.recommended, 'mem-offer-cur': currentPlanId === plan.id }"
              >
                <div class="mem-offer-top">
                  <b class="mem-offer-name">{{ plan.name }}</b>
                  <span v-if="currentPlanId === plan.id" class="tag ok">当前方案</span>
                  <span v-else-if="plan.recommended" class="tag primary">推荐</span>
                  <span v-else class="tag">{{ plan.badge }}</span>
                </div>

                <div class="mem-price-row">
                  <template v-if="!plan.isPaid">
                    <strong class="mem-price num">¥0</strong>
                    <span class="mem-price-unit">基础练习永久免费</span>
                  </template>
                  <template v-else-if="priceFor(plan)">
                    <strong class="mem-price num">{{ formatCny(priceFor(plan)!.amountFen) }}</strong>
                    <span class="mem-price-unit">{{ priceFor(plan)!.label }}</span>
                    <span v-if="priceFor(plan)!.savingsLabel" class="tag primary">{{ priceFor(plan)!.savingsLabel }}</span>
                  </template>
                </div>

                <p class="mem-offer-desc">{{ plan.description }}</p>

                <div class="mem-quota-mini num">
                  <span>写作 {{ plan.dailyAiQuota.writing }}/日</span>
                  <span>对话 {{ plan.dailyAiQuota.chat }}/日</span>
                  <span>口语 {{ plan.dailyAiQuota.speaking }}/日</span>
                  <span>看图 {{ plan.dailyAiQuota.photo }}/日</span>
                </div>

                <ul class="mem-offer-list">
                  <li v-for="h in plan.highlights" :key="h"><Icon name="check" size="xs" /><span>{{ h }}</span></li>
                </ul>

                <button
                  v-if="plan.isPaid"
                  class="btn mem-touch mem-offer-btn"
                  :class="plan.recommended ? 'primary' : ''"
                  type="button"
                  :disabled="offline"
                  @click="openPlanPreview(plan)"
                >
                  {{ plan.contactSales ? "查看团队方案与开通" : currentPlanId === plan.id ? "续费顺延 / 预览" : "查看开通与折算预览" }}
                </button>
                <span v-else class="mem-free-footer">无需购买，登录即可永久使用</span>
              </article>
            </div>
          </div>
        </section>

        <!-- 好友邀请裂变卡片（老带新双方各得 +7 天 AI 畅享算力） -->
        <section v-if="signed" id="mem-referral" class="card mem-card mem-ref-card" data-mem-referral-card>
          <div class="mem-section-head">
            <div>
              <span class="tag primary">老带新双向奖励</span>
              <h2 class="mem-h2 serif mem-mt-1">邀请备考好友，双方各得 +{{ referralRewardDays }} 天 AI 畅享算力</h2>
              <p class="mem-sec-sub">把邀请码发给同考期的朋友，对方登录后输入你的邀请码，双方账号自动增加 {{ referralRewardDays }} 天 Pro 级 AI 算力（每日写作 20 / 对话 200 / 口语 60 / 看图 30；已在更高档位自动发放 +{{ referralRewardCredits }} 点永不过期算力）。</p>
            </div>
          </div>

          <div v-if="!commercialState.referralSupported" class="mem-notice">
            <Icon name="info" size="sm" />
            <span>当前服务器暂未开启好友邀请活动，开放后将自动在此展示你的专属邀请码。</span>
          </div>

          <div v-else class="mem-ref-grid">
            <div class="mem-ref-box">
              <span class="label">我的专属邀请码</span>
              <div class="mem-ref-code-row">
                <code class="mem-ref-code selectable" data-mem-my-invite-code>{{ referral?.code || "加载中…" }}</code>
                <button class="btn sm mem-touch" :class="{ 'mem-copied-btn': copiedKind === 'code' }" type="button" :disabled="!referral?.code" @click="copyMyInviteCode">
                  <Icon v-if="copiedKind === 'code'" name="check" size="xs" />{{ copiedKind === "code" ? "已复制邀请码" : "复制邀请码" }}
                </button>
                <button class="btn ghost sm mem-touch" :class="{ 'mem-copied-btn': copiedKind === 'msg' }" type="button" :disabled="!referral?.code" @click="copyInviteMessage">
                  <Icon v-if="copiedKind === 'msg'" name="check" size="xs" />{{ copiedKind === "msg" ? "已复制文案" : "复制邀请文案" }}
                </button>
              </div>
              <p class="mem-ref-stats num">
                已成功邀请 <b>{{ referral?.invitedCount ?? 0 }}</b> 位好友 · 累计获赠 <b>{{ referral?.totalRewardDays ?? 0 }}</b> 天 AI 算力
              </p>
            </div>

            <div class="mem-ref-box">
              <span class="label">填写好友邀请码</span>
              <div v-if="referral?.claimedCode || referral?.claimedByMe" class="mem-notice mem-notice-ok">
                <Icon name="check" size="sm" />
                <span v-if="referral?.claimedCode">已领取好友邀请码 <b class="mem-mono">{{ referral.claimedCode }}</b> 的奖励。</span>
                <span v-else>你已领取过好友邀请奖励，每个账号仅限领取一次。</span>
              </div>
              <form v-else class="mem-ref-claim-form" novalidate @submit.prevent="submitReferralClaim">
                <div class="input mem-ref-input">
                  <input
                    v-model="refForm.code"
                    class="mem-mono"
                    type="text"
                    autocomplete="off"
                    spellcheck="false"
                    placeholder="输入好友发来的邀请码"
                    :disabled="refForm.busy || offline"
                    @input="refForm.error = ''; refForm.success = ''"
                  />
                </div>
                <button class="btn soft mem-touch" type="submit" :disabled="refForm.busy || offline || !refForm.code.trim()">
                  {{ refForm.busy ? "领取中…" : `领取 +${referralRewardDays} 天` }}
                </button>
              </form>
              <div v-if="refForm.success" class="mem-notice mem-notice-ok" role="status">{{ refForm.success }}</div>
              <div v-if="refForm.error" class="mem-notice mem-notice-bad" role="alert">{{ refForm.error }}</div>
            </div>
          </div>
        </section>

        <!-- 历史订单与兑换记录 -->
        <section v-if="signed" id="mem-history" class="card mem-card mem-hist-card" data-mem-history-card>
          <div class="mem-hist-head">
            <div>
              <h2 class="mem-h2 serif">历史订单与兑换记录</h2>
              <p class="mem-sec-sub">每一笔兑换、邀请赠礼与算力变更均可随时核对。</p>
            </div>
            <div class="seg sm" role="tablist" aria-label="记录类型切换">
              <button type="button" role="tab" :aria-selected="historyTab === 'orders'" :class="{ on: historyTab === 'orders' }" @click="historyTab = 'orders'">
                订单<em>{{ commercialState.orders.length }}</em>
              </button>
              <button type="button" role="tab" :aria-selected="historyTab === 'redemptions'" :class="{ on: historyTab === 'redemptions' }" @click="historyTab = 'redemptions'">
                兑换码<em>{{ commercialState.redemptions.length }}</em>
              </button>
            </div>
          </div>

          <div v-if="historyLoading && !commercialState.orders.length && !commercialState.redemptions.length" class="mem-skel-wrap">
            <div class="mem-skel skel" />
            <div class="mem-skel skel" />
          </div>

          <div v-else-if="historyTab === 'orders'">
            <p v-if="!commercialState.orders.length" class="mem-empty-hist">
              还没有订单记录。不用 AI 时所有基础练习永久免费，需要时随时可通过兑换码激活算力。
            </p>
            <div v-else class="mem-table-scroll">
              <table class="mem-table">
                <thead>
                  <tr>
                    <th>单号</th>
                    <th>商品</th>
                    <th>时长 / 点数</th>
                    <th>渠道</th>
                    <th>金额</th>
                    <th>状态</th>
                    <th>时间</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="o in commercialState.orders" :key="o.orderNo || o.id" :data-mem-order-no="o.orderNo">
                    <td class="mem-mono selectable">{{ o.orderNo }}</td>
                    <td>
                      <div class="mem-order-item">{{ orderItemTitle(o) }}</div>
                      <span v-if="orderNoteOf(o)" class="mem-order-note">备注：{{ orderNoteOf(o) }}</span>
                    </td>
                    <td class="num">{{ orderItemQuantity(o) }}</td>
                    <td>{{ providerLabel(o.provider) }}</td>
                    <td class="num">{{ o.formattedAmount || formatCny(o.amountFen) }}</td>
                    <td>
                      <span class="tag" :class="orderStatusLabel(o.status).tone === 'neutral' ? '' : orderStatusLabel(o.status).tone">
                        {{ orderStatusLabel(o.status).text }}
                      </span>
                    </td>
                    <td class="num mem-muted">{{ formatDateCn(o.createdAt, true) }}</td>
                    <td>
                      <div v-if="o.status === 'pending'" class="mem-order-acts">
                        <button
                          class="btn sm mem-touch"
                          :class="{ 'mem-copied-btn': copiedOrderNo === o.orderNo }"
                          type="button"
                          :data-mem-copy-order="o.orderNo"
                          @click="copyOrderNo(o.orderNo)"
                        >
                          <Icon v-if="copiedOrderNo === o.orderNo" name="check" size="xs" />{{ copiedOrderNo === o.orderNo ? "已复制" : "复制单号" }}
                        </button>
                        <button
                          class="btn ghost danger sm mem-touch"
                          type="button"
                          :disabled="offline || cancellingOrderNo === o.orderNo"
                          :data-mem-cancel-order="o.orderNo"
                          @click="handleCancelOrder(o)"
                        >
                          {{ cancellingOrderNo === o.orderNo ? "取消中…" : "取消订单" }}
                        </button>
                      </div>
                      <span v-else class="mem-muted">—</span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div v-else>
            <p v-if="!commercialState.redemptions.length" class="mem-empty-hist">
              还没有兑换码激活记录。
            </p>
            <div v-else class="mem-table-scroll">
              <table class="mem-table">
                <thead>
                  <tr>
                    <th>码前缀</th>
                    <th>激活内容</th>
                    <th>时长 / 点数</th>
                    <th>新有效期</th>
                    <th>兑换时间</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="r in commercialState.redemptions" :key="r.id">
                    <td class="mem-mono">{{ r.codePrefix }}</td>
                    <td>{{ planDisplayName(r.plan, r.planName) }}</td>
                    <td class="num">
                      <template v-if="r.credits && r.credits > 0">+{{ r.credits }} 点</template>
                      <template v-else>+{{ r.durationDays }} 天</template>
                    </td>
                    <td class="num">{{ r.newExpiresAt ? formatDateCn(r.newExpiresAt) : "永不过期" }}</td>
                    <td class="num mem-muted">{{ formatDateCn(r.redeemedAt, true) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </section>
      </div>
    </div>

    <!-- 算力加油包自助下单弹窗 & 下单成功回执 -->
    <Modal
      v-if="packOrder.open && packOrder.pack"
      :title="packOrder.receipt ? '订单提交成功' : `确认下单 · ${packOrder.pack.name}`"
      :subtitle="packOrder.receipt ? '请妥善保存专属订单号并按指引完成付款核销' : `${packPriceText(packOrder.pack)} · 到账 ${packOrder.pack.credits + (packOrder.pack.bonusCredits || 0)} 点永不过期 AI 算力`"
      :width="490"
      :closable="!packOrder.busy"
      @close="closePackOrderModal"
    >
      <!-- 下单成功回执态 -->
      <div v-if="packOrder.receipt" class="mem-modal-body" data-mem-order-receipt>
        <div class="mem-receipt-banner">
          <span class="tag ok"><Icon name="check" size="xs" />订单已提交 · 待确认收款</span>
          <span class="mem-receipt-amt num">{{ packOrder.receipt.order.formattedAmount || formatCny(packOrder.receipt.order.amountFen) }}</span>
        </div>

        <div class="mem-receipt-no-box">
          <div class="mem-receipt-no-meta">
            <span class="label">专属订单号（核销唯一凭证）</span>
            <code class="mem-receipt-no selectable" data-mem-receipt-order-no>{{ packOrder.receipt.order.orderNo }}</code>
          </div>
          <button
            class="btn sm mem-touch"
            :class="{ 'mem-copied-btn': copiedOrderNo === packOrder.receipt.order.orderNo }"
            type="button"
            data-mem-receipt-copy
            @click="copyOrderNo(packOrder.receipt.order.orderNo)"
          >
            <Icon v-if="copiedOrderNo === packOrder.receipt.order.orderNo" name="check" size="xs" />{{ copiedOrderNo === packOrder.receipt.order.orderNo ? "已复制订单号" : "复制订单号" }}
          </button>
        </div>

        <div class="mem-preview-summary">
          <div class="mem-preview-row">
            <span>商品内容</span>
            <b>{{ orderItemTitle(packOrder.receipt.order) }}（{{ orderItemQuantity(packOrder.receipt.order) }}，永不过期）</b>
          </div>
          <div class="mem-preview-row">
            <span>应付金额</span>
            <strong class="num">{{ packOrder.receipt.order.formattedAmount || formatCny(packOrder.receipt.order.amountFen) }}</strong>
          </div>
          <div v-if="orderNoteOf(packOrder.receipt.order)" class="mem-preview-row">
            <span>付款备注</span>
            <span>{{ orderNoteOf(packOrder.receipt.order) }}</span>
          </div>
        </div>

        <div class="mem-contact-box selectable">
          <span class="label">付款核销指引</span>
          <b>{{ receiptContactOf(packOrder.receipt) }}</b>
          <p class="mem-contact-desc">{{ receiptInstructionsOf(packOrder.receipt) }}</p>
        </div>
        <p class="mem-footnote">如已在发卡平台购买兑换码，也可点击下方直接前往本页兑换框一键激活。</p>
      </div>

      <!-- 下单确认态 -->
      <div v-else class="mem-modal-body" data-mem-pack-order-form>
        <div class="mem-preview-summary">
          <div class="mem-preview-row">
            <span>商品名称</span>
            <b>{{ packOrder.pack.name }}</b>
          </div>
          <div class="mem-preview-row">
            <span>永不过期点数</span>
            <b class="num">+{{ packOrder.pack.credits + (packOrder.pack.bonusCredits || 0) }} 点 AI 算力</b>
          </div>
          <div class="mem-preview-row">
            <span>应付金额</span>
            <strong class="mem-summary-price num">{{ packPriceText(packOrder.pack) }}</strong>
          </div>
        </div>

        <label class="mem-field">
          <span class="label">付款备注（选填，便于客服快速核对收款）</span>
          <div class="input mem-note-input">
            <input
              v-model="packOrder.note"
              type="text"
              maxlength="120"
              placeholder="如微信 / 支付宝昵称，或转账单号后 4 位"
              :disabled="packOrder.busy"
              data-mem-pack-note
              @input="packOrder.error = ''"
            />
          </div>
        </label>

        <div v-if="packOrder.error" class="mem-notice mem-notice-bad" role="alert" data-mem-pack-order-err>
          <Icon name="info" size="sm" /><span>{{ packOrder.error }}</span>
        </div>

        <p class="mem-footnote">提交后将生成唯一订单号（绝不自动扣费）。联系客服备注订单号确认收款后，点数立即自动到账且永不过期。</p>
      </div>

      <template #footer>
        <template v-if="packOrder.receipt">
          <button class="btn soft mem-touch" type="button" @click="focusRedeemInput">已有兑换码，去激活</button>
          <button class="btn mem-touch" type="button" @click="jumpToOrdersHistory">查看订单记录</button>
          <button class="btn primary mem-touch" type="button" @click="closePackOrderModal">完成</button>
        </template>
        <template v-else>
          <button class="btn ghost mem-touch" type="button" :disabled="packOrder.busy" @click="focusRedeemInput">已有兑换码</button>
          <button class="btn mem-touch" type="button" :disabled="packOrder.busy" @click="closePackOrderModal">取消</button>
          <button
            class="btn primary mem-touch"
            type="button"
            :disabled="packOrder.busy || offline"
            data-mem-submit-pack-order
            @click="submitPackOrder"
          >
            {{ packOrder.busy ? "提交订单中…" : "确认提交订单" }}
          </button>
        </template>
      </template>
    </Modal>

    <!-- 畅享卡结账预览 & 提交开通订单弹窗 -->
    <Modal
      v-if="checkout.open"
      :title="checkout.receipt ? '开通订单提交成功' : (checkout.plan ? `开通预览 · ${checkout.plan.name}` : '方案预览')"
      :subtitle="checkout.receipt ? '请保存专属订单号，确认收款后套餐即刻自动生效' : '透明核算折算天数与当前可用开通通道，绝不自动扣费。'"
      :width="510"
      :closable="!checkout.busySandbox && !checkout.busyOrder"
      @close="closeCheckoutModal"
    >
      <!-- 下单成功回执态 -->
      <div v-if="checkout.receipt" class="mem-modal-body" data-mem-order-receipt>
        <div class="mem-receipt-banner">
          <span class="tag ok"><Icon name="check" size="xs" />开通订单已提交 · 待确认收款</span>
          <span class="mem-receipt-amt num">{{ checkout.receipt.order.formattedAmount || formatCny(checkout.receipt.order.amountFen) }}</span>
        </div>

        <div class="mem-receipt-no-box">
          <div class="mem-receipt-no-meta">
            <span class="label">专属订单号（核销唯一凭证）</span>
            <code class="mem-receipt-no selectable" data-mem-receipt-order-no>{{ checkout.receipt.order.orderNo }}</code>
          </div>
          <button
            class="btn sm mem-touch"
            :class="{ 'mem-copied-btn': copiedOrderNo === checkout.receipt.order.orderNo }"
            type="button"
            data-mem-receipt-copy
            @click="copyOrderNo(checkout.receipt.order.orderNo)"
          >
            <Icon v-if="copiedOrderNo === checkout.receipt.order.orderNo" name="check" size="xs" />{{ copiedOrderNo === checkout.receipt.order.orderNo ? "已复制订单号" : "复制订单号" }}
          </button>
        </div>

        <div class="mem-preview-summary">
          <div class="mem-preview-row">
            <span>开通方案</span>
            <b>{{ orderItemTitle(checkout.receipt.order) }}（{{ orderItemQuantity(checkout.receipt.order) }}）</b>
          </div>
          <div class="mem-preview-row">
            <span>应付金额</span>
            <strong class="num">{{ checkout.receipt.order.formattedAmount || formatCny(checkout.receipt.order.amountFen) }}</strong>
          </div>
          <div v-if="orderNoteOf(checkout.receipt.order)" class="mem-preview-row">
            <span>付款备注</span>
            <span>{{ orderNoteOf(checkout.receipt.order) }}</span>
          </div>
        </div>

        <div class="mem-contact-box selectable">
          <span class="label">付款核销指引</span>
          <b>{{ receiptContactOf(checkout.receipt) }}</b>
          <p class="mem-contact-desc">{{ receiptInstructionsOf(checkout.receipt) }}</p>
        </div>
        <p class="mem-footnote">如已有发卡平台购买的兑换码，也可点击下方一键跳转本页兑换框立即激活。</p>
      </div>

      <div v-else-if="checkout.loading" class="mem-skel-wrap">
        <div class="mem-skel skel" />
        <div class="mem-skel skel" />
      </div>
      <div v-else-if="checkout.error" class="mem-notice mem-notice-bad" role="alert">
        <Icon name="info" size="sm" /><span>{{ checkout.error }}</span>
      </div>
      <div v-else-if="checkout.preview" class="mem-modal-body" data-mem-checkout-preview>
        <div class="mem-preview-summary">
          <div class="mem-preview-row">
            <span>参考价格</span>
            <strong class="num">{{ checkout.preview.formattedAmount || formatCny(checkout.preview.amountFen) }}</strong>
          </div>
          <div class="mem-preview-row">
            <span>生效方式</span>
            <span>{{ transitionText(checkout.preview.transitionType, checkout.preview.upgradeCreditDays) }}</span>
          </div>
          <div v-if="checkout.preview.effectiveDurationDays" class="mem-preview-row">
            <span>实际到账时长</span>
            <b class="num">+{{ checkout.preview.effectiveDurationDays }} 天</b>
          </div>
          <div v-if="checkout.preview.projectedExpiresAt" class="mem-preview-row">
            <span>预计有效期至</span>
            <b class="num">{{ formatDateCn(checkout.preview.projectedExpiresAt) }}</b>
          </div>
        </div>

        <div class="mem-channels">
          <span class="label">当前可用开通方式</span>
          <ul class="mem-channel-list">
            <li v-for="ch in checkout.preview.channels" :key="ch.id" class="mem-channel-item">
              <div class="mem-channel-head">
                <b>{{ ch.name }}</b>
                <span class="tag" :class="ch.configured ? 'ok' : ''">{{ ch.configured ? (ch.sandboxOnly ? "沙箱可用" : "在线可用") : "通道配置中" }}</span>
              </div>
              <p v-if="ch.hint">{{ ch.hint }}</p>
            </li>
          </ul>
        </div>

        <label class="mem-field">
          <span class="label">付款备注（选填，提交订单时附给客服核销）</span>
          <div class="input mem-note-input">
            <input
              v-model="checkout.note"
              type="text"
              maxlength="120"
              placeholder="如微信 / 支付宝昵称，或转账单号后 4 位"
              :disabled="checkout.busyOrder || checkout.busySandbox"
              data-mem-plan-note
              @input="checkout.orderError = ''"
            />
          </div>
        </label>

        <div v-if="checkout.orderError" class="mem-notice mem-notice-bad" role="alert" data-mem-plan-order-err>
          <Icon name="info" size="sm" /><span>{{ checkout.orderError }}</span>
        </div>

        <div class="mem-contact-box selectable">
          <span class="label">官方客服核销 / 机构对公采购</span>
          <b>{{ SUPPORT_CONTACT }}</b>
        </div>
      </div>

      <template #footer>
        <template v-if="checkout.receipt">
          <button class="btn soft mem-touch" type="button" @click="focusRedeemInput">用兑换码立即激活</button>
          <button class="btn mem-touch" type="button" @click="jumpToOrdersHistory">查看订单记录</button>
          <button class="btn primary mem-touch" type="button" @click="closeCheckoutModal">完成</button>
        </template>
        <template v-else>
          <button class="btn mem-touch" type="button" :disabled="checkout.busySandbox || checkout.busyOrder" @click="closeCheckoutModal">关闭</button>
          <button
            v-if="checkout.preview?.sandboxEnabled"
            class="btn soft mem-touch"
            type="button"
            :disabled="checkout.busySandbox || checkout.busyOrder"
            @click="runSandboxDemo"
          >
            {{ checkout.busySandbox ? "沙箱模拟中…" : "沙箱模拟开通" }}
          </button>
          <button class="btn soft mem-touch" type="button" :disabled="checkout.busyOrder" @click="focusRedeemInput">用兑换码立即激活</button>
          <button
            v-if="checkout.plan && checkout.preview && !checkout.error"
            class="btn primary mem-touch"
            type="button"
            :disabled="checkout.busyOrder || checkout.busySandbox || offline"
            data-mem-submit-plan-order
            @click="submitPlanOrder"
          >
            {{ checkout.busyOrder ? "提交订单中…" : "提交开通订单" }}
          </button>
        </template>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.mem-page {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--c-bg);
}
.mem-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}
.mem-wrap {
  max-width: 960px;
  margin: 0 auto;
  padding: 28px 28px 56px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.mem-hero {
  padding: 24px 26px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  background: linear-gradient(180deg, var(--c-surface) 0%, var(--c-surface-2) 100%);
}
.mem-hero-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}
.mem-eyebrow {
  height: 26px;
  padding: 0 10px;
  font-size: var(--fs-12);
}
.mem-h1 {
  font-size: 26px;
  font-weight: var(--fw-medium);
  color: var(--c-text);
  letter-spacing: -0.015em;
  line-height: 1.28;
}
.mem-h2 {
  font-size: 18px;
  font-weight: var(--fw-medium);
  color: var(--c-text);
  line-height: 1.35;
}
.mem-mt-1 {
  margin-top: 6px;
}
.mem-manifesto {
  font-size: var(--fs-14);
  color: var(--c-text-2);
  line-height: 1.7;
  max-width: 760px;
}
.mem-manifesto strong {
  color: var(--c-text);
  font-weight: var(--fw-semibold);
}
.mem-free-list {
  list-style: none;
  margin: 4px 0 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.mem-free-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border-radius: var(--r-full);
  background: var(--c-correct-soft);
  color: var(--c-correct-text);
  font-size: var(--fs-12);
  font-weight: var(--fw-medium);
}
.mem-guest-card {
  padding: 18px 22px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.mem-guest-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.mem-guest-copy b {
  font-size: var(--fs-14);
  color: var(--c-text);
}
.mem-guest-copy p {
  font-size: var(--fs-12);
  color: var(--c-text-3);
}
.mem-status-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);
  gap: 16px;
}
.mem-card {
  padding: 20px 22px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.mem-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}
.mem-plan-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 4px;
}
.mem-exp-chip {
  font-size: var(--fs-12);
  color: var(--c-text-2);
  padding: 4px 10px;
  border-radius: var(--r-full);
  background: var(--c-surface-3);
}
.mem-quota-block {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.mem-quota-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
}
.mem-reset-text {
  font-size: var(--fs-12);
  color: var(--c-text-3);
}
.mem-bars {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 14px;
  padding-top: 4px;
}
.mem-bar-row {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.mem-bar-label {
  display: flex;
  justify-content: space-between;
  font-size: var(--fs-12);
  color: var(--c-text-2);
}
.mem-bar-label b {
  color: var(--c-text);
  font-weight: var(--fw-semibold);
}
.mem-bar-label b.mem-empty {
  color: var(--c-warn-text);
}
.mem-credits-num-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin-top: 4px;
}
.mem-credits-num {
  font-size: 32px;
  font-weight: var(--fw-semibold);
  color: var(--c-text);
  line-height: 1.1;
}
.mem-credits-unit {
  font-size: var(--fs-13);
  color: var(--c-text-2);
}
.mem-credits-desc {
  font-size: var(--fs-12);
  color: var(--c-text-2);
  line-height: 1.6;
}
.mem-cost-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.mem-cost-item {
  padding: 9px 11px;
  border-radius: var(--r-md);
  background: var(--c-surface-2);
  border: 1px solid var(--c-divider);
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: var(--fs-12);
  color: var(--c-text-3);
}
.mem-cost-item b {
  color: var(--c-text);
  font-weight: var(--fw-semibold);
}
.mem-section-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.mem-sec-sub {
  margin-top: 4px;
  font-size: var(--fs-12);
  color: var(--c-text-3);
  line-height: 1.6;
}
.mem-sec-sub b {
  color: var(--c-text-2);
  font-weight: var(--fw-semibold);
}
.mem-redeem-form {
  display: flex;
  align-items: center;
  gap: 10px;
}
.mem-redeem-input-wrap {
  flex: 1;
  min-width: 0;
  height: 42px;
}
.mem-redeem-btn {
  height: 42px;
  padding: 0 20px;
}
.mem-mono {
  font-family: var(--font-mono);
  font-size: var(--fs-13);
  letter-spacing: 0.03em;
}
.mem-footnote {
  font-size: var(--fs-12);
  color: var(--c-text-3);
  line-height: 1.55;
}
.mem-notice {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: var(--c-surface-3);
  color: var(--c-text-2);
  font-size: var(--fs-12);
  line-height: 1.55;
}
.mem-notice-ok {
  background: var(--c-correct-soft);
  color: var(--c-correct-text);
}
.mem-notice-warn {
  background: var(--c-warn-soft);
  color: var(--c-warn-text);
}
.mem-notice-bad {
  background: var(--c-wrong-soft);
  color: var(--c-wrong-text);
}
.mem-plans-wrap {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.mem-plans-bar {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}
.mem-pack-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}
.mem-pass-section {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.mem-cycle-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.mem-pass-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.mem-offer-card {
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 11px;
  min-width: 0;
}
.mem-offer-rec {
  border-color: color-mix(in srgb, var(--c-primary) 55%, var(--c-border));
  box-shadow: var(--sh-card-hover);
}
.mem-offer-cur {
  border-color: color-mix(in srgb, var(--c-correct) 55%, var(--c-border));
}
.mem-offer-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.mem-offer-name {
  font-size: var(--fs-15);
  font-weight: var(--fw-semibold);
  color: var(--c-text);
}
.mem-price-row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px;
}
.mem-price {
  font-size: 28px;
  font-weight: var(--fw-semibold);
  color: var(--c-text);
  line-height: 1.15;
}
.mem-price-unit {
  font-size: var(--fs-12);
  color: var(--c-text-3);
}
.mem-offer-desc {
  font-size: var(--fs-12);
  color: var(--c-text-2);
  line-height: 1.6;
}
.mem-quota-mini {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.mem-quota-mini span {
  padding: 3px 8px;
  border-radius: var(--r-xs);
  background: var(--c-surface-3);
  color: var(--c-text-2);
  font-size: var(--fs-11);
}
.mem-offer-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1;
}
.mem-offer-list li {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: var(--fs-12);
  color: var(--c-text-2);
  line-height: 1.5;
}
.mem-offer-list li .ic {
  color: var(--c-correct-text);
  margin-top: 2px;
}
.mem-offer-btn {
  width: 100%;
  margin-top: 4px;
}
.mem-free-footer {
  font-size: var(--fs-12);
  color: var(--c-correct-text);
  font-weight: var(--fw-medium);
  padding-top: 6px;
}
.mem-ref-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.mem-ref-box {
  padding: 14px 16px;
  border-radius: var(--r-lg);
  background: var(--c-surface-2);
  border: 1px solid var(--c-border);
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.mem-ref-code-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.mem-ref-code {
  padding: 6px 12px;
  border-radius: var(--r-md);
  background: var(--c-surface);
  border: 1px dashed var(--c-border-strong);
  font-family: var(--font-mono);
  font-size: var(--fs-15);
  font-weight: var(--fw-semibold);
  color: var(--c-primary-text);
  letter-spacing: 0.06em;
}
.mem-copied-btn,
.mem-copied-btn:hover {
  background: var(--c-correct-soft);
  border-color: color-mix(in srgb, var(--c-correct) 36%, var(--c-border));
  color: var(--c-correct-text);
}
.mem-ref-stats {
  font-size: var(--fs-12);
  color: var(--c-text-3);
}
.mem-ref-stats b {
  color: var(--c-text);
}
.mem-ref-claim-form {
  display: flex;
  align-items: center;
  gap: 8px;
}
.mem-ref-input {
  flex: 1;
  min-width: 0;
  height: 38px;
}
.mem-hist-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}
.mem-empty-hist {
  padding: 20px 14px;
  border-radius: var(--r-md);
  background: var(--c-surface-2);
  font-size: var(--fs-12);
  color: var(--c-text-3);
  text-align: center;
}
.mem-table-scroll {
  width: 100%;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
}
.mem-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--fs-12);
  min-width: 680px;
}
.mem-table th,
.mem-table td {
  text-align: left;
  padding: 10px 10px;
  border-bottom: 1px solid var(--c-divider);
  white-space: nowrap;
}
.mem-table th {
  color: var(--c-text-3);
  font-weight: var(--fw-medium);
}
.mem-table td {
  color: var(--c-text);
}
.mem-table tbody tr:hover td {
  background: var(--c-hover);
}
.mem-table tbody tr:last-child td {
  border-bottom: 0;
}
.mem-muted {
  color: var(--c-text-3) !important;
}
.mem-skel-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.mem-skel {
  height: 44px;
}
.mem-modal-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  font-size: var(--fs-13);
  color: var(--c-text-2);
  line-height: 1.65;
}
.mem-preview-summary {
  padding: 12px 14px;
  border-radius: var(--r-lg);
  background: var(--c-surface-2);
  border: 1px solid var(--c-border);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.mem-preview-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: var(--fs-13);
}
.mem-preview-row strong,
.mem-preview-row b {
  color: var(--c-text);
}
.mem-channels {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.mem-channel-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.mem-channel-item {
  padding: 10px 12px;
  border-radius: var(--r-md);
  border: 1px solid var(--c-divider);
  background: var(--c-surface-2);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.mem-channel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.mem-channel-head b {
  color: var(--c-text);
  font-size: var(--fs-13);
}
.mem-channel-item p {
  font-size: var(--fs-12);
  color: var(--c-text-3);
  line-height: 1.5;
}
.mem-contact-box {
  padding: 12px 14px;
  border-radius: var(--r-md);
  background: var(--c-primary-soft);
  color: var(--c-primary-text);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.mem-contact-box b {
  font-size: var(--fs-13);
  color: var(--c-text);
}
.mem-contact-desc {
  margin-top: 2px;
  font-size: var(--fs-12);
  color: var(--c-text-2);
  line-height: 1.55;
}
.mem-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.mem-note-input {
  height: 40px;
}
.mem-summary-price {
  font-size: 20px;
  font-weight: var(--fw-semibold);
  color: var(--c-primary-text);
}
.mem-receipt-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.mem-receipt-amt {
  font-size: 22px;
  font-weight: var(--fw-semibold);
  color: var(--c-text);
}
.mem-receipt-no-box {
  padding: 14px 16px;
  border-radius: var(--r-lg);
  background: var(--c-surface-2);
  border: 1px dashed color-mix(in srgb, var(--c-primary) 45%, var(--c-border-strong));
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.mem-receipt-no-meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.mem-receipt-no {
  font-family: var(--font-mono);
  font-size: 18px;
  font-weight: var(--fw-semibold);
  color: var(--c-primary-text);
  letter-spacing: 0.05em;
  word-break: break-all;
}
.mem-order-item {
  font-weight: var(--fw-medium);
  color: var(--c-text);
}
.mem-order-note {
  display: block;
  margin-top: 2px;
  font-size: var(--fs-11);
  color: var(--c-text-3);
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mem-order-acts {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}

@media (max-width: 720px) {
  .mem-wrap {
    padding: 16px 12px 44px;
    gap: 14px;
  }
  .mem-hero,
  .mem-card,
  .mem-offer-card {
    padding: 16px 14px;
  }
  .mem-h1 {
    font-size: 22px;
  }
  .mem-guest-card {
    flex-direction: column;
    align-items: stretch;
    padding: 16px 14px;
  }
  .mem-status-grid,
  .mem-pack-grid,
  .mem-pass-grid,
  .mem-ref-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .mem-bars,
  .mem-cost-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .mem-redeem-form,
  .mem-ref-claim-form {
    flex-direction: column;
    align-items: stretch;
  }
  .mem-redeem-input-wrap,
  .mem-ref-input,
  .mem-redeem-btn,
  .mem-note-input,
  .mem-touch {
    min-height: 44px;
    width: 100%;
  }
  .mem-order-acts .mem-touch {
    width: auto;
  }
  .mem-receipt-no {
    font-size: 16px;
  }
  .mem-mode-seg {
    width: 100%;
  }
  .mem-mode-seg button {
    flex: 1;
    min-height: 44px;
  }
  .mem-cycle-seg {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    width: 100%;
  }
  .mem-cycle-seg button {
    min-height: 40px;
    padding: 4px 6px;
    justify-content: center;
  }
}
</style>
