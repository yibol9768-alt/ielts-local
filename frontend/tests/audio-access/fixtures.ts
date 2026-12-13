import type { RunQ, Sample, Topic } from "@/lib/speaking";

export const AUDIO_URLS = {
  sample12s: "/media/synthetic/sample-12s.wav",
  sampleAlt10s: "/media/synthetic/sample-alt-10s.wav",
  short06s: "/media/synthetic/sample-short-06s.wav",
  broken404: "/media/synthetic/broken-404.wav",
  corruptWav: "/media/synthetic/corrupt.wav"
} as const;

export const SYNTHETIC_SAMPLE_VALID: Sample = {
  band: "7.5",
  audio: AUDIO_URLS.sample12s,
  text:
    "I would like to describe a riverside timber pavilion in my hometown that blends traditional craftsmanship with modern acoustics.\n\n" +
    "Whenever I feel drained after long study sessions, sitting by the shaded courtyard helps me unwind and gather my thoughts.",
  vocab: [
    {
      en: "traditional craftsmanship",
      zh: "传统工艺",
      note: "适合描述建筑细节与文化质感"
    },
    {
      en: "unwind and gather my thoughts",
      zh: "放松身心并整理思绪",
      note: "比 relax 更自然具体"
    }
  ],
  tipsZh: "先交代地点与视觉特征，再用具体场景说明它对你的情绪价值，避免空泛形容词。"
};

export const SYNTHETIC_SAMPLE_BROKEN_404: Sample = {
  ...SYNTHETIC_SAMPLE_VALID,
  band: "7.0",
  audio: AUDIO_URLS.broken404
};

export const SYNTHETIC_SAMPLE_CORRUPT: Sample = {
  ...SYNTHETIC_SAMPLE_VALID,
  band: "7.0",
  audio: AUDIO_URLS.corruptWav
};

export const SYNTHETIC_TOPIC_AUDIO: Topic = {
  id: "p2-audio-dark",
  part: 2,
  title: "An Architectural Landmark Combining Historic Timber Craftsmanship and Community Acoustics",
  titleZh: "一座融合历史木构工艺与社区声学的建筑地标",
  tags: ["place", "culture"],
  cueCard: {
    prompt: "Describe an architectural landmark in your city that people enjoy visiting.",
    promptZh: "描述你所在城市里人们喜欢去的一座建筑地标。",
    bullets: [
      "You should say:",
      "where this landmark is located",
      "what it looks like and how it is used",
      "and explain why you find it memorable"
    ],
    bulletsZh: [
      "这座地标在哪里",
      "它的外观与日常用途",
      "解释为什么它令你难忘"
    ],
    followUp: "Do older and younger visitors enjoy this place in different ways?",
    audio: "media:synthetic/sample-alt-10s.wav",
    sample: {
      ...SYNTHETIC_SAMPLE_VALID,
      audio: "media:synthetic/sample-12s.wav"
    }
  },
  part3: [
    {
      id: "q1",
      text: "How should cities balance preserving historic architecture with building modern public facilities?",
      textZh: "城市应如何在保护历史建筑与建设现代公共设施之间取得平衡？",
      audio: "media:synthetic/sample-alt-10s.wav",
      sample: {
        ...SYNTHETIC_SAMPLE_VALID,
        audio: "media:synthetic/sample-12s.wav"
      }
    }
  ]
};

export const SYNTHETIC_RUN_QUEUE: RunQ[] = [
  {
    key: "p2-audio-dark:cue",
    part: 2,
    topic: "历史木构建筑地标",
    topicEn: SYNTHETIC_TOPIC_AUDIO.title,
    topicId: SYNTHETIC_TOPIC_AUDIO.id,
    text: SYNTHETIC_TOPIC_AUDIO.cueCard!.prompt,
    textZh: SYNTHETIC_TOPIC_AUDIO.cueCard!.promptZh,
    audio: AUDIO_URLS.sampleAlt10s,
    cue: {
      ...SYNTHETIC_TOPIC_AUDIO.cueCard!,
      audio: AUDIO_URLS.sampleAlt10s,
      sample: SYNTHETIC_SAMPLE_VALID
    },
    sample: SYNTHETIC_SAMPLE_VALID
  }
];

export const SYNTHETIC_AI_ACTIONS = [
  { label: "帮我升级这套建筑描述的高分表达与自然衔接", path: "/chat", body: { messages: [{ role: "user", content: "升级表达" }] } },
  { label: "模拟考官追问", path: "/chat", body: { messages: [{ role: "user", content: "模拟追问" }] } }
];
