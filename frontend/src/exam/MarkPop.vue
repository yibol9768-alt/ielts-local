<script setup lang="ts">
// 点在已有标注上（或句尾的批注小图标）：列出这个位置上的各层标注，可以逐个取消；批注可直接查看 / 编辑（快照批注以只读气泡展示）。
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import Icon from "@/components/ui/Icon.vue";
import { clampPopoverPos, markLabel, viewportBounds, type VMark } from "./annoKit";

const props = defineProps<{ x: number; y: number; top?: number; bottom?: number; marks: VMark[]; noteOnly?: boolean; showJumpNotes?: boolean }>();
const emit = defineEmits<{ remove: [m: VMark]; note: [m: VMark, text: string]; jumpNotes: [m: VMark]; close: [] }>();
const root = ref<HTMLElement | null>(null);
const drafts = ref<Record<string, string>>(Object.fromEntries(props.marks.filter((m) => m.type === "note" && !m.readonly).map((m) => [m.id, m.note || ""])));
const pos = ref({ left: 8, top: 8 });

function reposition() {
  const vp = viewportBounds();
  const rect = root.value?.getBoundingClientRect();
  const width = rect && rect.width > 0 ? rect.width : Math.min(300, Math.max(180, vp.width - 16));
  const height = rect && rect.height > 0 ? rect.height : 185;
  pos.value = clampPopoverPos(
    { x: props.x, y: props.y, top: props.top, bottom: props.bottom },
    { width, height },
    vp,
    8,
    10
  );
}
reposition();

// 每次输入都交给页面（页面负责防抖保存、关浮层前补存）
function edit(m: VMark, v: string) { drafts.value[m.id] = v; emit("note", m, v); }
const shown = () => (props.noteOnly ? props.marks.filter((m) => m.type === "note") : props.marks);
const removeText = (m: VMark) => (m.type === "unknown" ? (m.ukKind === "sentence" ? "取消难句（移出句库）" : "取消“不会”（移出单词本）") : m.type === "note" ? "删除批注" : `清除${markLabel(m)}`);

let ro: ResizeObserver | null = null;
onMounted(() => {
  reposition();
  nextTick(() => {
    reposition();
    const ta = root.value?.querySelector<HTMLTextAreaElement>("textarea");
    if (ta) { ta.focus({ preventScroll: true }); ta.setSelectionRange(ta.value.length, ta.value.length); }
    else root.value?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  });
  window.addEventListener("resize", reposition);
  window.addEventListener("orientationchange", reposition);
  window.visualViewport?.addEventListener("resize", reposition);
  window.visualViewport?.addEventListener("scroll", reposition);
  if (typeof ResizeObserver !== "undefined" && root.value) {
    ro = new ResizeObserver(reposition);
    ro.observe(root.value);
  }
});
onBeforeUnmount(() => {
  ro?.disconnect();
  ro = null;
  window.removeEventListener("resize", reposition);
  window.removeEventListener("orientationchange", reposition);
  window.visualViewport?.removeEventListener("resize", reposition);
  window.visualViewport?.removeEventListener("scroll", reposition);
});
watch(
  () => [props.x, props.y, props.top, props.bottom, props.marks.length, props.noteOnly],
  () => {
    reposition();
    nextTick(reposition);
  }
);
</script>

<template>
  <div ref="root" class="pop mark-pop" role="dialog" aria-label="这里的标注" :style="{ left: pos.left + 'px', top: pos.top + 'px' }" @keydown.esc.stop="emit('close')">
    <template v-for="m in shown()" :key="m.id">
      <div v-if="m.type === 'note' && m.readonly" class="mp-note mp-note-ro">
        <div class="mp-head"><Icon name="note" size="sm" /><b>做题时的笔记</b><span class="mp-ro-badge">只读</span><span class="mp-quote ellipsis">“{{ m.text }}”</span></div>
        <p class="mp-ro-body">{{ m.note?.trim() || "（没有写内容）" }}</p>
        <div class="mp-foot">
          <span class="muted">交卷快照</span>
          <span class="grow" />
          <button v-if="showJumpNotes" type="button" class="btn ghost sm" @click="emit('jumpNotes', m)">查看笔记列表</button>
          <button type="button" class="btn ghost sm" @click="emit('close')">关闭</button>
        </div>
      </div>
      <div v-else-if="m.type === 'note'" class="mp-note">
        <div class="mp-head"><Icon name="note" size="sm" /><b>批注</b><span class="mp-quote ellipsis">“{{ m.text }}”</span></div>
        <textarea class="textarea" rows="3" placeholder="写下你的想法…" aria-label="批注内容" :value="drafts[m.id]" @input="edit(m, ($event.target as HTMLTextAreaElement).value)" />
        <div class="mp-foot"><span class="muted">自动保存</span><span class="grow" /><button type="button" class="btn ghost sm" @click="emit('remove', m)"><Icon name="trash" size="sm" />删除批注</button></div>
      </div>
      <button v-else type="button" class="menu-item mp-item" :class="{ uk: m.type === 'unknown' }" :aria-label="m.type === 'unknown' && m.ukKind !== 'sentence' ? '取消不会标记' : removeText(m)" @click="emit('remove', m)">
        <i class="mp-swatch" :class="m.type === 'highlight' ? `c-${m.color || 'yellow'}` : m.type === 'unknown' ? (m.ukKind === 'sentence' ? 'uks' : 'uk') : m.type" />
        <span class="grow">{{ removeText(m) }}</span><Icon name="x" size="sm" />
      </button>
    </template>
  </div>
</template>
