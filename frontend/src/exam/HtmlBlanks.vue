<script setup lang="ts">
// contentHtml 渲染：<input placeholder="N"> → 填空框（fill-in-the-blank）或拖放空位（matching）
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { cleanHtml } from "@/lib/html";
import type { Group } from "@/lib/types";
import { firstAnswer, groupOptions, isWrong, optText, useCtx, verdictClass } from "./ctx";
import { startPointerDrag } from "./dnd";
import { focusIn } from "@/lib/scroll";

const props = defineProps<{ group: Group; kind: "blank" | "slot"; partId: string }>();
const ctx = useCtx();
const host = ref<HTMLElement | null>(null);
const optMap = computed(() => new Map(groupOptions(props.group).map((o) => [o.optionNum, optText(o)])));

// 题号：解析页是可点的按钮（跳到这道题的解析），做题页是普通文字
const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
function badge(cls: string, q: string) {
  const t = esc(q);
  return ctx.mode === "review" ? `<button type="button" class="${cls} qjump" data-jump="${t}" aria-label="第 ${t} 题，跳到解析" title="第 ${t} 题，跳到解析">${t}</button>` : `<span class="${cls}">${t}</span>`;
}
function onClick(e: MouseEvent) {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-jump]");
  if (b && host.value?.contains(b)) { e.stopPropagation(); ctx.jumpTo?.(b.dataset.jump!); }
}
const html = computed(() => {
  const doc = new DOMParser().parseFromString(cleanHtml(props.group.contentHtml), "text/html");
  doc.querySelectorAll("input").forEach((inp) => {
    const q = inp.getAttribute("placeholder") || "";
    const wrap = doc.createElement("span");
    if (props.kind === "blank") {
      wrap.className = "blank"; wrap.dataset.q = q; wrap.id = `q-${q}`;
      wrap.innerHTML = `${badge("bq", q)}<input class="blank-input" spellcheck="false" autocomplete="off" autocorrect="off" autocapitalize="off" data-gramm="false"><span class="ra" data-anno-skip></span>`;
      wrap.querySelector("input")!.setAttribute("data-q", q);
      wrap.querySelector("input")!.setAttribute("aria-label", `第 ${q} 题`);
    } else {
      wrap.className = "slot"; wrap.dataset.dropQ = q; wrap.dataset.group = props.group.id; wrap.id = `q-${q}`;
      wrap.innerHTML = `${badge("sq", q)}<span class="sv"></span><button class="sx" tabindex="-1" aria-label="清除">×</button><span class="ra" data-anno-skip></span>`;
    }
    inp.replaceWith(wrap);
  });
  return doc.body.innerHTML;
});

function sync() {
  const root = host.value; if (!root) return;
  root.querySelectorAll<HTMLElement>(props.kind === "blank" ? ".blank" : ".slot").forEach((el) => {
    const q = el.dataset.q || el.dataset.dropQ || "";
    const v = ctx.answers[q] ?? "";
    el.classList.toggle("cur", ctx.current === q);
    el.classList.toggle("flagged", !!ctx.bookmarks[q]);
    const r = ctx.results[q];
    el.classList.remove("ok", "bad", "un");
    if (ctx.mode === "review" && r) el.classList.add(verdictClass(r));
    const ra = el.querySelector<HTMLElement>(".ra")!;
    const showRa = ctx.mode === "review" && ctx.showAnswers && isWrong(r) && r!.rightAnswer;
    ra.textContent = showRa ? (props.kind === "slot" && optMap.value.get(firstAnswer(r!.rightAnswer)) ? `${firstAnswer(r!.rightAnswer)} ${optMap.value.get(firstAnswer(r!.rightAnswer))}` : firstAnswer(r!.rightAnswer)) : "";
    ra.hidden = !showRa;
    if (props.kind === "blank") {
      const inp = el.querySelector("input")!;
      if (document.activeElement !== inp && inp.value !== v) inp.value = v;
      inp.readOnly = ctx.mode === "review" || ctx.locked;
      el.classList.toggle("filled", !!v.trim());
    } else {
      el.classList.toggle("filled", !!v);
      const sv = el.querySelector<HTMLElement>(".sv")!;
      sv.innerHTML = "";
      if (v) { const b = document.createElement("b"); b.textContent = v; sv.appendChild(b); const t = optMap.value.get(v); if (t) { const s = document.createElement("span"); s.textContent = t; sv.appendChild(s); } }
    }
  });
}
watch(() => [ctx.answers, ctx.current, ctx.results, ctx.showAnswers, ctx.bookmarks, ctx.locked], () => sync(), { deep: true });
watch(html, () => nextTick(sync));

function onInput(e: Event) {
  const t = e.target as HTMLInputElement;
  if (t.classList.contains("blank-input")) ctx.setAnswer(t.dataset.q!, t.value);
}
function onFocusIn(e: FocusEvent) {
  const t = e.target as HTMLElement;
  if (t.classList.contains("blank-input")) ctx.setCurrent(t.dataset.q!);
}
function onKey(e: KeyboardEvent) {
  const t = e.target as HTMLInputElement;
  if (e.key === "Enter" && t.classList.contains("blank-input")) {
    const all = [...document.querySelectorAll<HTMLInputElement>(".blank-input")];
    const i = all.indexOf(t); focusIn(all[i + 1]);
  }
}
function onPointerDown(e: PointerEvent) {
  if (props.kind !== "slot" || ctx.mode === "review" || ctx.locked) return;
  const slot = (e.target as HTMLElement).closest(".slot") as HTMLElement | null;
  if (!slot) return;
  const q = slot.dataset.dropQ!;
  if ((e.target as HTMLElement).closest(".sx")) { e.preventDefault(); ctx.clearSlot(q); return; }
  const v = ctx.answers[q];
  ctx.setCurrent(q);
  if (!v) { if (ctx.picked && ctx.picked.groupId === props.group.id) { ctx.dropOption(props.group, q, ctx.picked.optionNum); ctx.picked = null; } return; }
  e.preventDefault();
  startPointerDrag(e, slot, { groupId: props.group.id, optionNum: v, text: optMap.value.get(v) || "", fromQ: q }, {
    onDrop: (p, toQ, overBank) => { if (toQ && toQ !== q) ctx.dropOption(props.group, toQ, p.optionNum, q); else if (!toQ && overBank) ctx.clearSlot(q); },
    onClick: () => { if (ctx.picked && ctx.picked.groupId === props.group.id) { ctx.dropOption(props.group, q, ctx.picked.optionNum); ctx.picked = null; } }
  });
}
onMounted(() => nextTick(sync));
onBeforeUnmount(() => { /* 无全局监听 */ });
</script>
<template>
  <div ref="host" class="html-q" :class="`k-${kind}`" :data-anno-root="`p:${partId}:g:${group.id}`" data-anno-area="question" :data-anno-part="partId"
    @input="onInput" @focusin="onFocusIn" @keydown="onKey" @pointerdown="onPointerDown" @click="onClick" v-html="html" />
</template>
