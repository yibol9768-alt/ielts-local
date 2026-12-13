<script setup lang="ts">
import { ref, watch } from "vue";
import { dateTime, fmtBand } from "@/lib/format";
import { speakingAudioUrl, type SpeakingRecord } from "@/lib/speakingRecords";

const props = defineProps<{ records: SpeakingRecord[]; limit?: number }>();
const limit = ref(props.limit ?? 20);
watch(() => props.records, () => { limit.value = props.limit ?? 20; });

function recordLabel(record: SpeakingRecord): string {
  const q = String(record.question || "").trim();
  if (q) return q;
  const qid = String(record.questionId || "").trim();
  if (qid) {
    const m = qid.match(/:(cue|q(\d+)|p3-(\d+))$/i);
    if (m) {
      if (m[1].toLowerCase() === "cue") return record.part ? `Part ${record.part} · 话题题卡` : "话题题卡";
      const num = m[2] || m[3];
      if (num) return record.part ? `Part ${record.part} · 第 ${num} 题` : `第 ${num} 题`;
    }
    return record.part ? `Part ${record.part} · 题目 ${qid}` : `口语题目 ${qid}`;
  }
  if (record.topicId) return record.part ? `Part ${record.part} · 话题 ${record.topicId}` : `话题 ${record.topicId}`;
  return record.part ? `Part ${record.part} 口语练习` : "口语练习记录";
}
</script>

<template>
  <div class="spk-answer-history">
    <template v-for="(record, i) in records.slice(0, limit)" :key="record.id || `${record.at}:${record.question || record.questionId || ''}:${i}`">
      <details v-if="record.transcript || record.audioRef" class="spk-answer-record">
        <summary class="spk-answer-summary">
          <span v-if="record.part" class="tag">Part {{ record.part }}</span>
          <b class="grow">{{ recordLabel(record) }}</b>
          <time class="muted num" :datetime="record.at">{{ dateTime(record.at) }}</time>
          <span class="num">{{ record.band != null ? `约 ${fmtBand(record.band)}` : "未评分" }}</span>
        </summary>
        <p v-if="record.transcript" lang="en">{{ record.transcript }}</p>
        <audio v-if="record.audioRef" :src="speakingAudioUrl(record.audioRef)" controls preload="none" aria-label="回放口语作答" />
      </details>
      <div v-else class="spk-answer-summary spk-answer-record">
        <span v-if="record.part" class="tag">Part {{ record.part }}</span>
        <b class="grow">{{ recordLabel(record) }}</b>
        <time class="muted num" :datetime="record.at">{{ dateTime(record.at) }}</time>
        <span class="num">{{ record.band != null ? `约 ${fmtBand(record.band)}` : record.legacy ? "练过" : "未评分" }}</span>
      </div>
    </template>
    <button v-if="records.length > limit" type="button" class="btn sm" @click="limit += 20">更多记录</button>
  </div>
</template>

<style scoped>
.spk-answer-record + .spk-answer-record { border-top: 1px solid var(--c-divider); }
.spk-answer-summary { display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; padding: 9px 0; }
summary.spk-answer-summary { cursor: pointer; }
summary.spk-answer-summary::before { content: '+'; color: var(--c-text-3); }
details[open] summary::before { content: '−'; }
.spk-answer-record p { white-space: pre-wrap; overflow-wrap: anywhere; margin: 2px 0 10px; }
.spk-answer-record audio { max-width: 100%; margin-bottom: 8px; }
</style>
