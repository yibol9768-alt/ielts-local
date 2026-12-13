<script setup lang="ts">
// 精读页选区浮层：标注（5 色高亮 / 下划线 / 波浪线 / 批注 / 清除）+ 词卡（音标、词性、释义、例句）+「不会」（单词进单词本、整句进句库）。
// 所有动作一键生效、不弹窗；再点一次同一个按钮就是取消。
import { computed } from "vue";
import Icon from "@/components/ui/Icon.vue";
import type { Entry } from "@/lib/vocab/store";
import { vs } from "@/lib/vocab/store";
import { speak } from "@/lib/vocab/speech";
import { mediaUrl } from "@/lib/api";
import { HL_COLORS, type HlColor } from "./study";

const props = defineProps<{
  x: number; y: number; below?: boolean;
  phrase: string | null; entry: Entry | null; wordUk: boolean;
  sentCount: number; sentUk: boolean; sbAvailable: boolean; sentFocus: boolean;
  on: { hl: HlColor | null; ul: boolean; wavy: boolean; note: boolean; any: boolean };
}>();
const emit = defineEmits<{ hl: [c: HlColor]; ul: []; wavy: []; note: []; clear: []; word: []; sentence: [] }>();

const W = 340;
const style = computed(() => {
  const left = Math.min(Math.max(12, props.x - W / 2), innerWidth - W - 12);
  return props.below ? { left: left + "px", top: props.y + 10 + "px", width: W + "px" } : { left: left + "px", bottom: innerHeight - props.y + 10 + "px", width: W + "px" };
});
const senses = computed(() => (props.entry?.senses || []).slice(0, 3));
const example = computed(() => props.entry?.examples?.[0] || null);
const phon = computed(() => { const p = props.entry?.phonetic; return p ? `/${p.replace(/^\/|\/$/g, "")}/` : ""; });
function say() {
  const e = props.entry; const acc = vs.settings.accent || "en-GB";
  speak(e?.headword || props.phrase || "", { url: mediaUrl(e?.audio?.[acc]?.url || e?.audio?.["en-GB"]?.url || null), accent: acc }).catch(() => null);
}
</script>

<template>
  <Teleport to="body">
    <div class="pop ir-pop" :style="style" role="dialog" aria-label="标注与查词" @mousedown.prevent>
      <div class="ir-pop-tools">
        <button v-for="c in HL_COLORS" :key="c.key" class="ir-dot" :class="[`ir-dot-${c.key}`, { on: on.hl === c.key }]" :title="on.hl === c.key ? `取消${c.label}色高亮` : `${c.label}色高亮`" :aria-pressed="on.hl === c.key" @click="emit('hl', c.key)" />
        <span class="ir-pop-sep" />
        <button class="ir-tool" :class="{ on: on.ul }" :aria-pressed="on.ul" :title="on.ul ? '取消下划线' : '下划线'" @click="emit('ul')"><span class="ir-glyph ir-glyph-ul">U</span></button>
        <button class="ir-tool" :class="{ on: on.wavy }" :aria-pressed="on.wavy" :title="on.wavy ? '取消波浪线' : '波浪线'" @click="emit('wavy')"><span class="ir-glyph ir-glyph-wv">U</span></button>
        <button class="ir-tool" :class="{ on: on.note }" :title="on.note ? '查看批注' : '加批注'" @click="emit('note')"><Icon name="note" size="sm" /></button>
        <button v-if="on.any" class="ir-tool" title="清除这里的标注" @click="emit('clear')"><Icon name="x" size="sm" /></button>
      </div>

      <div v-if="phrase" class="ir-pop-word">
        <div class="ir-pw-head">
          <b class="serif">{{ entry?.headword || phrase }}</b>
          <span v-if="phon" class="ir-pw-ph">{{ phon }}</span>
          <button class="btn ghost sm icon" aria-label="朗读" title="朗读" @click="say"><Icon name="vol" size="sm" /></button>
        </div>
        <template v-if="entry">
          <p v-for="(x, i) in senses" :key="i" class="ir-pw-sense"><em>{{ x.partOfSpeech }}</em>{{ x.zh }}</p>
          <div v-if="example" class="ir-pw-ex"><p class="serif">{{ example.en }}</p><p>{{ example.zh }}</p></div>
        </template>
        <p v-else class="ir-pw-miss">{{ vs.books.length ? "已装的词书里没有这个词，仍可加入单词本。" : "还没有安装词书，释义暂缺，仍可加入单词本。" }}</p>
        <button class="ir-uk-btn" :class="{ on: wordUk }" :aria-pressed="wordUk" @click="emit('word')">
          <Icon :name="wordUk ? 'check' : 'plus'" size="sm" />{{ wordUk ? "已加入单词本 · 点击取消" : "不会 · 加入单词本" }}
        </button>
      </div>

      <div class="ir-pop-sent" :class="{ lead: sentFocus || !phrase }">
        <button class="ir-uk-btn" :class="{ on: sentUk, sec: !!phrase && !sentFocus, off: !sbAvailable }" :aria-pressed="sentUk" @click="emit('sentence')">
          <Icon :name="sentUk ? 'check' : 'text'" size="sm" />
          <template v-if="sentUk">已在句库 · 点击取消</template>
          <template v-else>{{ sentCount > 1 ? `这 ${sentCount} 句不会` : "整句不会" }} · 加入句库</template>
        </button>
        <p v-if="!sbAvailable" class="ir-pop-hint">学习接口暂不可用，暂时存不了整句</p>
      </div>
    </div>
  </Teleport>
</template>
