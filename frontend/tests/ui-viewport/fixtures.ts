import type { Grade } from "@/lib/ai";
import type { RunQ, Topic } from "@/lib/speaking";

export const LONG_UNBREAKABLE_WORD =
  "SupercalifragilisticexpialidociousInterdisciplinaryTelecommunicationsInfrastructure";

export const LONG_CODE_TOKEN =
  "antidisestablishmentarianism_hyperconnectivity_observability_pipeline_v2026";

export const SYNTHETIC_TOPIC: Topic = {
  id: "p2-long-card",
  part: 2,
  title: `An unusual architectural landmark with ${LONG_UNBREAKABLE_WORD}`,
  titleZh: "城市里一座兼具历史与现代功能的超长标题建筑地标测试",
  tags: ["place", "culture", "city", "architecture"],
  questions: [],
  cueCard: {
    prompt:
      "Describe an unforgettable public building or architectural landmark in your metropolitan region that significantly transformed local community life and international tourism",
    promptZh:
      "描述你所在大都市区域内一座深刻改变了当地社区生活并吸引大量国际游客的难忘公共建筑或城市地标",
    bullets: [
      "You should say:",
      `where it is situated and why its ${LONG_UNBREAKABLE_WORD} exterior stands out`,
      "when it was constructed, who designed it, and what multifaceted cultural purposes it serves today",
      "how frequently you visit the surrounding plaza or pass by it during your weekday commute",
      "what unexpected challenges residents experienced during its renovation and how they responded",
      "and explain why you believe this extraordinary landmark genuinely represents the evolving character of your city"
    ],
    bulletsZh: [
      "你应该说明：",
      "它位于哪里，以及为什么它的独特外观在整片城区里格外醒目",
      "它何时建成、由谁设计，以及如今承担哪些多元文化与公共活动用途",
      "你在工作日通勤或周末休闲时多久会经过或造访这片广场",
      "翻新改造期间居民曾遇到哪些意想不到的困扰以及大家如何应对",
      "并解释为什么你认为这座建筑真正代表了城市不断演进的气质"
    ],
    followUp:
      `Do most long-term residents feel genuinely proud of futuristic projects featuring ${LONG_UNBREAKABLE_WORD}?`,
    sample: {
      band: "7.5",
      text:
        `One landmark that immediately springs to mind is the riverside cultural pavilion near the old harbour. Its cantilevered timber roof and ${LONG_UNBREAKABLE_WORD} acoustic façade turn a formerly industrial pier into an inviting civic living room.\n\nWhenever friends visit from abroad, I bring them here at dusk because the promenade offers both quiet reading terraces and lively street music.`,
      vocab: [
        {
          en: "springs to mind",
          zh: "立刻浮现在脑海",
          note: "口语 Part 2 开篇自然引出例子的高频短语"
        },
        {
          en: "civic living room",
          zh: "城市公共客厅",
          note: "形容开放、包容的公共文化空间，比喻地道"
        },
        {
          en: LONG_UNBREAKABLE_WORD,
          zh: "超长无空格复合词溢出测试",
          note: "用于验证窄屏下长词折行而不撑破容器"
        }
      ],
      tipsZh:
        "先用一句话点出地标名称与方位，再按“外观特色 → 个人经历 → 城市意义”三层推进，避免只堆砌形容词。"
    }
  },
  part3: [
    {
      id: "p3-q1",
      text:
        `Should municipal governments continue funding historic preservation when ${LONG_UNBREAKABLE_WORD} maintenance costs escalate dramatically over decades?`,
      textZh: "当历史建筑长达数十年的维护成本急剧攀升时，市政府是否仍应持续拨款保护？",
      sample: {
        band: "7.5",
        text:
          "I believe preservation should be balanced carefully with adaptive reuse so that heritage structures generate civic and educational value rather than becoming stagnant museum pieces."
      }
    },
    {
      id: "p3-q2",
      text:
        "How does the architectural layout of public libraries and transit hubs influence spontaneous social interaction among different age groups?",
      textZh: "公共图书馆与交通枢纽的建筑布局如何影响不同年龄群体之间的自发社交互动？",
      sample: {
        band: "8.0",
        text:
          "Thoughtfully designed shared seating, clear sightlines, and barrier-free walkways gently encourage brief everyday conversations between students, commuters, and older residents."
      }
    }
  ]
};

export const SYNTHETIC_QUEUE: RunQ[] = [
  {
    key: "p2-long-card:cue",
    part: 2,
    topic: "城市里一座兼具历史与现代功能的超长标题建筑地标测试",
    topicId: "p2-long-card",
    topicEn: SYNTHETIC_TOPIC.title,
    text: SYNTHETIC_TOPIC.cueCard!.prompt,
    cue: SYNTHETIC_TOPIC.cueCard,
    sample: SYNTHETIC_TOPIC.cueCard!.sample
  },
  {
    key: "p1-long:q1",
    part: 1,
    topic: "Hometown & Public Spaces",
    topicId: "p2-long-card",
    topicEn: "Hometown & Public Spaces",
    text:
      `What kind of public places in your neighbourhood do you enjoy visiting after a demanding day of ${LONG_UNBREAKABLE_WORD}?`,
    textZh: "在忙碌的一天之后，你最喜欢去社区附近哪类公共场所放松？",
    sample: {
      band: "7.0",
      text:
        "I usually head to a small botanical courtyard ten minutes from my apartment because the shaded benches and quiet water fountain help me unwind quickly.",
      vocab: [{ en: "unwind quickly", zh: "很快放松下来" }],
      tipsZh: "先直接回答地点，再补充距离和让你放松的具体感官细节。"
    }
  }
];

export const SYNTHETIC_TRANSCRIPT =
  `I come from a small nice city near the sea and I really like the ${LONG_UNBREAKABLE_WORD} cultural hall because it is very good for everyone.`;

export const SYNTHETIC_GRADE: Grade = {
  overallBand: 6.5,
  bandRange: { low: 6.0, high: 7.0 },
  scores: {
    fluencyAndCoherence: 6.5,
    lexicalResource: 6.5,
    grammaticalRangeAndAccuracy: 6.0,
    pronunciation: null
  },
  annotations: [
    {
      start: 0,
      end: 11,
      type: "vocabulary",
      comment: "口语开篇表达偏直白，可以更自然地道。",
      suggestion: "I was born and raised in"
    },
    {
      start: 14,
      end: 29,
      type: "vocabulary",
      comment: "small nice 形容词堆叠偏基础，建议换成更有画面感的词组。",
      suggestion: "a vibrant coastal city"
    },
    {
      start: 56,
      end: 56 + LONG_UNBREAKABLE_WORD.length,
      type: "lexical",
      comment: "超长合成词批注测试：验证触控批注面板内长词折行。",
      suggestion: `renovated ${LONG_UNBREAKABLE_WORD} pavilion`
    }
  ],
  improvementChecklist: [
    "把笼统的 nice / very good 替换为具体细节（如建筑材质、光线或人的活动）。",
    `避免一次性塞入过长生硬词如 ${LONG_UNBREAKABLE_WORD}，拆成自然短语更利于流利度。`,
    "在原因和感受之间加入自然衔接词（for instance / what really stands out is）。"
  ],
  rewrite:
    `I was born and raised in a vibrant coastal city, and what really stands out is our riverside pavilion with its ${LONG_UNBREAKABLE_WORD} acoustic roof where neighbours gather every evening.`,
  disclaimer: "AI 评分仅供参考，不能替代官方考官打分",
  limitations: ["仅基于文字转写评估，未包含发音语调实测"]
};

export const SYNTHETIC_CHAT_MARKDOWN = [
  "#### 表达升级与对比表",
  `请先看 [第 3 句](#sentence-3) 的核心主干，再核对下面超长词 ${LONG_UNBREAKABLE_WORD} 与内联代码 \`${LONG_CODE_TOKEN}\` 的换行效果。`,
  "",
  "| 维度 | 原句问题 | 高分改写示例 | 考官关注点 | 长词测试列 |",
  "| --- | --- | --- | --- | --- |",
  `| 词汇精确度 | small nice city 偏泛泛 | a vibrant coastal city with walkable piers | Lexical Resource | ${LONG_UNBREAKABLE_WORD} |`,
  "| 流利与衔接 | 连续用 and 连接多个分句 | What really stands out is the shaded riverside promenade. | Fluency & Coherence | natural_discourse_marker_chain_example |",
  "| 语法多样性 | 缺少定语从句与强调句 | It is the open courtyard where neighbours unwind after work. | Grammatical Range | complex_subordinate_clause_structure |",
  "",
  "1. 尝试在 [第 5 句](#sentence-5) 后补一个个人亲身经历。",
  "2. 练习用自然停顿替代重复连接词。"
].join("\n");

export const SYNTHETIC_CHAT_ACTIONS = [
  {
    label: "帮我把这段包含超长描述的口语回答改写得更自然且给出三处高分替换",
    path: "/chat",
    body: { messages: [{ role: "user", content: "rewrite" }] }
  },
  {
    label: `模拟考官追问（含长词 ${LONG_UNBREAKABLE_WORD.slice(0, 36)}）`,
    path: "/chat",
    body: { messages: [{ role: "user", content: "followup" }] }
  }
];

export const SYNTHETIC_GPT_HISTORY = [
  {
    id: "gpt-hist-1",
    topicId: "p2-long-card",
    source: "chatgpt",
    title: "城市里一座兼具历史与现代功能的超长标题建筑地标测试",
    at: "2026-12-12T08:30:00.000Z",
    band: 7.0,
    transcript: "Examiner: Describe an unusual landmark... Candidate: I would like to talk about the riverside cultural pavilion."
  }
];
