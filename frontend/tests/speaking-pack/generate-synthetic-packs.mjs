#!/usr/bin/env node
/**
 * 合成口语题包生成器（完全原创，仅用于离线自动化验收与边界测试）。
 *
 * 声明：本文件生成的所有 Part 1、Part 2-3 话题、题目、示范回答与词汇均属
 * 原创合成数据，不来自任何真实商业题库或原平台；通过本合成题包的测试
 * 仅验证 speakpack 逻辑与原测试执行链路，不等同于真实商业题库验收通过。
 *
 * 用法（CLI）：
 *   node tests/speaking-pack/generate-synthetic-packs.mjs --out <目标目录> [--json] [--quiet]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SYNTHETIC_MARKER = "synthetic-speaking-packs-38-v1";

export function buildSyntheticSpeakingPacks() {
  const part1Topics = [
    {
      id: "syn-p1-morning-habits",
      part: 1,
      title: "Morning habits",
      titleZh: "晨间习惯",
      tags: ["daily", "health"],
      questions: [
        {
          id: "syn-p1-morning-q1",
          text: "What is the first thing you usually do after waking up?",
          textZh: "你醒来后通常做的第一件事是什么？",
          audio: "media:syn-p1-morning-q1.mp3",
          sample: {
            band: "7.0",
            text: "Usually I open the curtains straight away and drink a tall glass of warm water before checking any messages. That simple pause keeps my morning calm and stops me from feeling rushed.",
            audio: "media:syn-p1-morning-q1-sample.mp3",
            vocab: [
              { en: "straight away", zh: "立刻、马上", note: "口语自然替换 immediately" },
              { en: "feel rushed", zh: "感到匆忙" }
            ],
            tipsZh: "先给直接动作，再补一句原因即可，避免背模板。"
          }
        },
        {
          id: "syn-p1-morning-q2",
          text: "Do you prefer a slow, quiet morning or an active start to the day?",
          textZh: "你更喜欢安静缓慢的早晨，还是充满活力的开局？",
          audio: "media:syn-p1-morning-q2.mp3",
          sample: {
            band: "7.0",
            text: "On weekdays I lean towards a quiet start because my schedule gets busy quite quickly after nine. Having twenty peaceful minutes with oatmeal and tea helps me focus far better.",
            vocab: [
              { en: "lean towards", zh: "倾向于" },
              { en: "peaceful minutes", zh: "宁静的片刻" }
            ],
            tipsZh: "可以用工作日和周末对比展开。"
          }
        },
        {
          id: "syn-p1-morning-q3",
          text: "Has your morning routine changed much over the past few years?",
          textZh: "过去几年你的晨间作息变化大吗？",
          audio: "media:syn-p1-morning-q3.mp3",
          sample: {
            band: "7.0",
            text: "Quite a bit, actually. When I was a full-time student, I used to hit snooze three times and dash out the door, whereas now I prepare my bag the night before so mornings run smoothly.",
            vocab: [
              { en: "hit snooze", zh: "按贪睡键" },
              { en: "dash out the door", zh: "匆忙冲出门" }
            ],
            tipsZh: "注意过去习惯用 used to，现在用一般现在时对比。"
          }
        },
        {
          id: "syn-p1-morning-q4",
          text: "Is breakfast an important meal for you?",
          textZh: "早餐对你来说重要吗？",
          audio: "media:syn-p1-morning-q4.mp3",
          sample: {
            band: "7.0",
            text: "Definitely, because if I skip breakfast I lose concentration well before midday. Even on tight mornings I grab a boiled egg and a banana rather than running on coffee alone.",
            vocab: [
              { en: "skip breakfast", zh: "不吃早餐" },
              { en: "run on coffee alone", zh: "只靠咖啡硬撑" }
            ],
            tipsZh: "举例具体食物会让回答更有画面感。"
          }
        }
      ]
    },
    {
      id: "syn-p1-local-markets",
      part: 1,
      title: "Local markets",
      titleZh: "社区集市",
      tags: ["shopping", "food", "city"],
      questions: [
        {
          id: "syn-p1-markets-q1",
          text: "Are there any fresh-food markets near where you live?",
          textZh: "你住的附近有生鲜集市吗？",
          audio: "media:syn-p1-markets-q1.mp3",
          sample: {
            band: "7.0",
            text: "Yes, there’s a lively neighbourhood market just two blocks from my flat—mostly small family stalls selling seasonal greens, tofu, and hand-pulled noodles. It’s much friendlier than a huge supermarket.",
            vocab: [
              { en: "seasonal greens", zh: "时令蔬菜" },
              { en: "family stalls", zh: "家庭摊位" }
            ],
            tipsZh: "具体说清距离和摊位特色。"
          }
        },
        {
          id: "syn-p1-markets-q2",
          text: "What do people usually buy at street markets in your town?",
          textZh: "你们那里的街头集市大家常买什么？",
          sample: {
            band: "7.0",
            text: "Mostly everyday groceries like fruit, herbs, and fresh fish, though weekend stalls also carry potted plants and handmade snacks. Shoppers love comparing produce up close before choosing.",
            vocab: [
              { en: "everyday groceries", zh: "日常杂货食材" },
              { en: "compare produce up close", zh: "近距离挑选农产品" }
            ],
            tipsZh: "用 mostly… though… 形成层次。"
          }
        },
        {
          id: "syn-p1-markets-q3",
          text: "Do you prefer shopping at small markets or large supermarkets?",
          textZh: "你更喜欢去小集市还是大型超市？",
          sample: {
            band: "7.5",
            text: "It depends on what I need: for crisp vegetables I always pick the open-air market, while for household supplies I go to a supermarket where everything is clearly labelled and quick to pay for.",
            vocab: [
              { en: "open-air market", zh: "露天集市" },
              { en: "clearly labelled", zh: "标价清晰" }
            ],
            tipsZh: "分场景回答既自然又能展示连接词。"
          }
        },
        {
          id: "syn-p1-markets-q4",
          text: "Do you think traditional markets will remain popular in the future?",
          textZh: "你觉得传统集市未来还会受欢迎吗？",
          sample: {
            band: "7.5",
            text: "I think the well-maintained ones will definitely survive, especially those that add clean seating and cashless payments. People still value face-to-face chats with vendors who know their regular customers.",
            vocab: [
              { en: "well-maintained", zh: "维护良好的" },
              { en: "face-to-face chats", zh: "面对面寒暄" }
            ],
            tipsZh: "说明前提条件比绝对表态更地道。"
          }
        },
        {
          id: "syn-p1-markets-q5",
          text: "Have you ever visited a night market while travelling?",
          textZh: "你旅行时逛过夜市吗？",
          sample: {
            band: "7.0",
            text: "Yes, whenever I visit a coastal city I look for its night market on the first evening. Sampling small portions from three or four stalls is a fun, affordable way to understand local flavours.",
            vocab: [
              { en: "sample small portions", zh: "尝几份小份小吃" },
              { en: "local flavours", zh: "当地风味" }
            ],
            tipsZh: "用经历细节撑起 2–3 句即可。"
          }
        }
      ]
    },
    {
      id: "syn-p1-rainy-days",
      part: 1,
      title: "Rainy days",
      titleZh: "雨天",
      tags: ["nature", "daily"],
      questions: [
        {
          id: "syn-p1-rain-q1",
          text: "Does it rain often in your hometown?",
          textZh: "你家乡常下雨吗？",
          sample: {
            band: "6.5",
            text: "Mostly in late spring and summer, when brief afternoon showers are very common.",
            vocab: [{ en: "brief afternoon showers", zh: "短暂的午后阵雨" }],
            tipsZh: "简短自然也可以，不必强行凑长句。"
          }
        },
        {
          id: "syn-p1-rain-q2",
          text: "How do you feel when it rains on a weekend?",
          textZh: "周末下雨时你感觉如何？",
          sample: {
            band: "7.0",
            text: "I actually enjoy it as long as I have no outdoor plans—the sound of rain on the window makes reading at home feel extra cosy.",
            vocab: [{ en: "extra cosy", zh: "格外惬意舒适" }]
          }
        },
        {
          id: "syn-p1-rain-q3",
          text: "Do you usually carry an umbrella or wear a raincoat?",
          textZh: "你平时更常带伞还是穿雨衣？",
          sample: {
            band: "6.5",
            text: "A compact folding umbrella is my usual choice because it fits easily into my backpack.",
            vocab: [{ en: "compact folding umbrella", zh: "轻便折叠伞" }]
          }
        },
        {
          id: "syn-p1-rain-q4",
          text: "Has bad weather ever changed your travel plans?",
          textZh: "坏天气曾打乱过你的出行计划吗？",
          sample: {
            band: "7.0",
            text: "Once a heavy downpour cancelled our mountain hike, so we visited a small ceramics museum instead and still had a memorable afternoon.",
            vocab: [{ en: "heavy downpour", zh: "倾盆大雨" }]
          }
        }
      ]
    },
    {
      id: "syn-p1-public-libraries",
      part: 1,
      title: "Public libraries",
      titleZh: "公共图书馆",
      tags: ["education", "place", "city"],
      questions: [
        {
          id: "syn-p1-lib-q1",
          text: "How often do you visit a public library these days, and what usually brings you there?",
          textZh: "你最近多久去一次公共图书馆，通常是为了做什么？",
          audio: "media:syn-p1-lib-q1.mp3",
          sample: {
            band: "7.5",
            text: "Roughly twice a month, usually on Sunday afternoons when I want a quiet desk away from household distractions and phone notifications. Even when I bring my own reference books, the calm atmosphere keeps me focused and productive.",
            vocab: [
              { en: "household distractions", zh: "家里的干扰" },
              { en: "keep me focused and productive", zh: "让我保持专注高效" },
              { en: "bring my own reference books", zh: "自带参考书籍" },
              { en: "calm reading atmosphere", zh: "安静的阅读氛围" }
            ],
            tipsZh: "说清频率与真实动机。"
          }
        },
        {
          id: "syn-p1-lib-q2",
          text: "What kinds of community services do modern public libraries offer besides lending printed books?",
          textZh: "除了借纸质书，现代公共图书馆还提供哪些社区服务？",
          sample: {
            band: "7.5",
            text: "Quite a wide range nowadays—free Wi-Fi, quiet study booths, digital magazine subscriptions, and weekend storytelling talks for local families. Some branches even lend audio language courses and host beginner coding clubs.",
            vocab: [
              { en: "quiet study booths", zh: "安静自习隔间" },
              { en: "digital magazine subscriptions", zh: "电子杂志订阅资源" },
              { en: "weekend storytelling talks", zh: "周末故事讲座" },
              { en: "beginner coding clubs", zh: "入门编程兴趣小组" }
            ]
          }
        },
        {
          id: "syn-p1-lib-q3",
          text: "Did you enjoy visiting neighbourhood libraries when you were a primary school student?",
          textZh: "你上小学的时候喜欢去社区图书馆吗？",
          sample: {
            band: "7.0",
            text: "I genuinely loved it, partly because the children’s reading corner had colourful floor cushions and thick illustrated science encyclopaedias. Coming home every Saturday with a stack of five borrowed books felt like carrying real treasure.",
            vocab: [
              { en: "illustrated science encyclopaedias", zh: "带插图的科学百科全书" },
              { en: "a stack of borrowed books", zh: "一摞借来的书" },
              { en: "colourful floor cushions", zh: "彩色地板坐垫" }
            ]
          }
        },
        {
          id: "syn-p1-lib-q4",
          text: "Do you think libraries should be completely silent or allow quiet discussion zones?",
          textZh: "你认为图书馆应该完全安静，还是允许轻声讨论区？",
          sample: {
            band: "7.5",
            text: "Separating the space works best: keeping the upper floors strictly silent for focused readers while reserving glass-walled rooms downstairs for group study and language exchanges.",
            vocab: [
              { en: "strictly silent", zh: "严格安静" },
              { en: "glass-walled rooms", zh: "玻璃隔断房间" }
            ]
          }
        },
        {
          id: "syn-p1-lib-q5",
          text: "Why do some people still prefer reading paper books over e-books?",
          textZh: "为什么有些人仍偏爱纸质书而非电子书？",
          sample: {
            band: "7.5",
            text: "Paper books give your eyes a genuine break from glowing screens, and many readers remember ideas better when they can flip back through physical pages and jot light pencil notes in the margin.",
            vocab: [
              { en: "glowing screens", zh: "发光屏幕" },
              { en: "jot notes in the margin", zh: "在页边空白处记笔记" }
            ]
          }
        },
        {
          id: "syn-p1-lib-q6",
          text: "Should local governments invest more funding in neighbourhood libraries?",
          textZh: "地方政府应该向社区图书馆投入更多资金吗？",
          sample: {
            band: "7.5",
            text: "Yes, because a welcoming library is one of the few indoor public spaces where people of every age can learn, read, or stay cool in summer without being expected to spend money.",
            vocab: [
              { en: "welcoming public space", zh: "友好的公共空间" },
              { en: "people of every age", zh: "各年龄段人群" }
            ]
          }
        }
      ]
    },
    {
      // 缺选填项边界：无 titleZh、无 tags、部分题缺 textZh/audio/sample/vocab/band/tipsZh，且含纯空白 sample.text
      id: "syn-p1-handwritten-notes",
      part: 1,
      title: "Handwritten notes",
      questions: [
        {
          id: "syn-p1-notes-q1",
          text: "Do you still write notes by hand when studying or working?",
          sample: {
            text: "Yes, I keep a slim grid notebook on my desk for daily checklists and quick meeting reminders."
          }
        },
        {
          id: "syn-p1-notes-q2",
          text: "When is typing on a phone or laptop more convenient than writing on paper?",
          sample: null
        },
        {
          id: "syn-p1-notes-q3",
          text: "Do you keep old notebooks after you finish a course or project?",
          sample: {
            text: "Only the tidy ones with reference diagrams; rough scratch pads usually get recycled at the end of the year.",
            vocab: [{ en: "   ", zh: "空白占位测试" }, { en: "scratch pads", zh: "草稿本" }]
          }
        },
        {
          id: "syn-p1-notes-q4",
          text: "Would you like to improve your handwriting?",
          sample: {
            text: "   \n  "
          }
        }
      ]
    },
    {
      // 换行与标点边界：标题/题目/词汇含换行、引号、括号、&、数字范围、大小写与空格重复词
      id: "syn-p1-street-trees",
      part: 1,
      title: "City parks &\nstreet trees",
      titleZh: "城市公园与\n行道树",
      tags: ["nature", "city"],
      questions: [
        {
          id: "syn-p1-trees-q1",
          text: "Do you live close to a green park\nor tree-lined avenue?",
          textZh: "你住处附近有绿地公园或林荫大道吗？",
          sample: {
            band: "7.0",
            text: "Yes, a 10–15 minute walk takes me to a riverside \"pocket park\" with shaded benches (e.g., under tall plane trees). I go there almost every evening after dinner.",
            vocab: [
              { en: "tree-lined avenue\n", zh: "林荫大道" },
              { en: "  pocket park  ", zh: "口袋公园" },
              { en: "Pocket Park", zh: "重复大小写去重测试" }
            ],
            tipsZh: "注意标点、缩写与口语自然停顿。"
          }
        },
        {
          id: "syn-p1-trees-q2",
          text: "What activities do local residents usually do in public parks?",
          textZh: "附近居民通常在公园里做什么活动？",
          sample: {
            band: "7.0",
            text: "Early in the morning you see joggers, tai chi groups, and dog walkers; by late afternoon families gather near the playground while older neighbours play chess.",
            vocab: [{ en: "gather near the playground", zh: "在游乐场附近聚集" }]
          }
        },
        {
          id: "syn-p1-trees-q3",
          text: "Why are street trees important in crowded cities?",
          textZh: "为什么行道树在拥挤的城市里很重要？",
          sample: {
            band: "7.5",
            text: "They lower summer pavement temperatures noticeably, soften traffic noise, and make ordinary walks to the bus stop feel much more pleasant.",
            vocab: [
              { en: "soften traffic noise", zh: "缓冲交通噪音" },
              { en: "pavement temperatures", zh: "路面温度" }
            ]
          }
        },
        {
          id: "syn-p1-trees-q4",
          text: "Have you ever helped plant a tree or look after a community garden?",
          textZh: "你参加过植树或照料社区花园吗？",
          sample: {
            band: "7.0",
            text: "In high school my class joined a spring planting day along a canal bank; seeing those saplings turn into sturdy shade trees years later felt genuinely rewarding.",
            vocab: [{ en: "sturdy shade trees", zh: "结实的遮荫树" }]
          }
        }
      ]
    },
    {
      id: "syn-p1-audio-podcasts",
      part: 1,
      title: "Podcasts and radio",
      titleZh: "播客与广播",
      tags: ["media", "technology"],
      questions: [
        {
          id: "syn-p1-pod-q1",
          text: "Do you listen to podcasts or radio programmes regularly?",
          textZh: "你经常听播客或广播节目吗？",
          sample: {
            band: "7.5",
            text: "Yes, almost every weekday during my 30-minute commute, mostly short history and science episodes (e.g., interviews with researchers). Listening lets me learn without staring at a phone screen.",
            vocab: [
              { en: "30-minute commute", zh: "三十分钟通勤" },
              { en: "staring at a screen", zh: "盯着屏幕" }
            ],
            tipsZh: "结合通勤场景解释听觉媒体的优势。"
          }
        },
        {
          id: "syn-p1-pod-q2",
          text: "What kind of audio topics and storytelling formats hold your attention best during a busy week?",
          textZh: "在忙碌的一周里，哪类音频主题和讲述形式最能吸引你？",
          sample: {
            band: "7.5",
            text: "Conversational storytelling and thoughtful urban-design documentaries—when two well-prepared hosts bounce practical ideas off each other and interview real practitioners, even a fairly technical subject feels lively, grounded, and approachable.",
            vocab: [
              { en: "bounce practical ideas off each other", zh: "互相碰撞实用想法" },
              { en: "lively, grounded, and approachable", zh: "生动扎实又易懂" },
              { en: "well-prepared hosts", zh: "准备充分的主播" }
            ]
          }
        },
        {
          id: "syn-p1-pod-q3",
          text: "Do you prefer listening to long-form audio episodes alone or sharing favourite recommendations with friends?",
          textZh: "你更喜欢独自收听长音频单集，还是和朋友分享推荐？",
          sample: {
            band: "7.0",
            text: "Usually I listen alone with comfortable earphones while folding laundry, preparing vegetables, or walking home after work, though I often forward standout episodes to two close friends so we can compare reactions over lunch.",
            vocab: [
              { en: "standout long-form episodes", zh: "出彩的长篇单集" },
              { en: "compare reactions over lunch", zh: "午饭时交流听后感" }
            ]
          }
        },
        {
          id: "syn-p1-pod-q4",
          text: "Why have podcasts become more popular with younger listeners?",
          textZh: "为什么播客在年轻听众中越来越受欢迎？",
          sample: {
            band: "7.5",
            text: "On-demand playback fits fragmented schedules: you can pause mid-sentence, adjust playback speed, and find niche topics that traditional radio stations rarely cover.",
            vocab: [
              { en: "fragmented schedules", zh: "碎片化日程" },
              { en: "niche topics", zh: "小众主题" }
            ]
          }
        }
      ]
    },
    {
      // 被原 speakpack.test.ts 的 mock() 直接引用为 p1[7]
      id: "syn-p1-neighbourhood-cafes",
      part: 1,
      title: "Neighbourhood cafés",
      titleZh: "街区咖啡馆",
      tags: ["food", "place", "daily"],
      questions: [
        {
          id: "syn-p1-cafe-q1",
          text: "Do you often spend time in cafés or tea houses?",
          textZh: "你常去咖啡馆或茶馆吗？",
          audio: "media:syn-p1-cafe-q1.mp3",
          sample: {
            band: "7.0",
            text: "About once or twice a week, mainly to catch up with friends or read for an hour on Saturday mornings. I prefer independent corner cafés over loud chain stores.",
            vocab: [
              { en: "catch up with friends", zh: "和朋友叙旧" },
              { en: "independent corner cafés", zh: "街角独立咖啡馆" }
            ],
            tipsZh: "先给频率，再点出偏好的场所类型。"
          }
        },
        {
          id: "syn-p1-cafe-q2",
          text: "What makes a café comfortable to sit in for a long time?",
          textZh: "什么会让一家咖啡馆适合久坐？",
          audio: "media:syn-p1-cafe-q2.mp3",
          sample: {
            band: "7.5",
            text: "Good natural light, supportive chairs, and background music kept at a gentle volume. When tables are spaced far enough apart, you can chat or read without overhearing every word next to you.",
            vocab: [
              { en: "gentle volume", zh: "柔和的音量" },
              { en: "spaced far enough apart", zh: "桌距足够宽" }
            ]
          }
        },
        {
          id: "syn-p1-cafe-q3",
          text: "Why do many students and remote workers like working in cafés?",
          textZh: "为什么很多学生和远程办公者喜欢在咖啡馆工作？",
          sample: {
            band: "7.5",
            text: "A change of scenery breaks the monotony of working from a bedroom desk, and the low ambient buzz somehow makes it easier to stay focused than total silence at home.",
            vocab: [
              { en: "a change of scenery", zh: "换个环境" },
              { en: "low ambient buzz", zh: "轻柔的环境白噪音" }
            ]
          }
        },
        {
          id: "syn-p1-cafe-q4",
          text: "Do you usually order the same drink or try new items on the menu?",
          textZh: "你通常会点同一款饮品，还是尝试菜单新品？",
          sample: {
            band: "7.0",
            text: "Most days I stick to an unsweetened oat latte, but if a café features a seasonal citrus cold brew I’m happy to try something different.",
            vocab: [
              { en: "stick to", zh: "坚持点某样" },
              { en: "seasonal feature", zh: "季节限定款" }
            ]
          }
        },
        {
          id: "syn-p1-cafe-q5",
          text: "Have cafés in your area changed much in recent years?",
          textZh: "近年来你附近的咖啡馆变化大吗？",
          sample: {
            band: "7.5",
            text: "Yes, many tiny takeaway windows have popped up near subway exits alongside larger bakery-cafés that stay open late as relaxed evening hangout spots.",
            vocab: [
              { en: "pop up", zh: "陆续冒出来" },
              { en: "relaxed hangout spot", zh: "轻松的聚会去处" }
            ]
          }
        }
      ]
    },
    {
      id: "syn-p1-weekend-cooking",
      part: 1,
      title: "Weekend cooking",
      titleZh: "周末下厨",
      tags: ["food", "hobby", "family"],
      questions: [
        {
          id: "syn-p1-cook-q1",
          text: "Do you enjoy cooking homemade meals slowly on weekends rather than ordering delivery?",
          textZh: "你喜欢周末慢慢在家做饭而不是点外卖吗？",
          sample: {
            band: "7.0",
            text: "Yes, cooking slowly on a quiet Saturday afternoon feels genuinely therapeutic compared with rushing through simple weekday dinners after a long commute. Trying a new seasonal soup or stir-fry is a relaxing way to unwind.",
            vocab: [
              { en: "feel genuinely therapeutic", zh: "感觉很解压治愈" },
              { en: "seasonal home-cooked soup", zh: "时令家常汤" }
            ]
          }
        },
        {
          id: "syn-p1-cook-q2",
          text: "Who taught you the first family dishes you learned to make from scratch?",
          textZh: "是谁教你从零开始做最早学会的那几道家常菜？",
          sample: {
            band: "7.0",
            text: "My grandmother patiently showed me how to season clear broth and fold hand-rolled dumplings when I was about twelve, and later I picked up quicker one-pan weekday recipes from reliable cooking channels.",
            vocab: [
              { en: "season clear broth", zh: "给清汤底调味" },
              { en: "quicker one-pan weekday recipes", zh: "快手一锅工作日菜谱" }
            ]
          }
        },
        {
          id: "syn-p1-cook-q3",
          text: "What is the hardest part of planning and cooking a full meal for several friends?",
          textZh: "为几位朋友筹备并烹制一桌完整饭菜最难的部分是什么？",
          sample: {
            band: "7.5",
            text: "Timing every stove burner carefully so all the hot dishes arrive at the table together, while also remembering each guest’s spice tolerance, dietary preferences, and potential food allergies.",
            vocab: [
              { en: "spice tolerance", zh: "吃辣程度" },
              { en: "dietary preferences and allergies", zh: "饮食偏好与过敏忌口" }
            ]
          }
        },
        {
          id: "syn-p1-cook-q4",
          text: "Do you prefer following a written recipe closely or improvising?",
          textZh: "你更喜欢严格按食谱做，还是自由发挥？",
          sample: {
            band: "7.5",
            text: "For baking I measure every gram carefully because ratios matter, whereas for savoury stir-fries I happily swap vegetables depending on what’s left in the fridge.",
            vocab: [
              { en: "measure every gram", zh: "精确称重" },
              { en: "improvise with leftovers", zh: "用剩余食材即兴发挥" }
            ]
          }
        }
      ]
    }
  ];

  const part23Topics = [
    {
      id: "syn-p2-repaired-object",
      part: 2,
      title: "A broken item you repaired",
      titleZh: "一件你修好的旧物",
      tags: ["objects", "experience"],
      cueCard: {
        prompt: "Describe an everyday item that broke and that you managed to repair yourself",
        promptZh: "描述一件坏掉后你自己设法修好的日常物品",
        bullets: [
          "You should say:",
          "what the item was and how long you had owned it",
          "how it became damaged",
          "what steps you took to fix it",
          "and explain how you felt once it worked again"
        ],
        bulletsZh: [
          "它是什么物品、你用了多久",
          "它是怎么损坏的",
          "你采取了哪些步骤修理它",
          "并解释它恢复正常时你的感受"
        ],
        followUp: "Do you usually try to repair broken things before replacing them?",
        audio: "media:syn-p2-repaired-cue.mp3",
        sample: {
          band: "7.5",
          text: "I’d like to talk about a brushed-steel desk lamp that I bought during my second year at university and still keep beside my computer today.\n\nOne winter evening the toggle switch suddenly jammed and the light flickered off completely. Because the metal shade was still in great condition, throwing the whole lamp away felt wasteful.\n\nThe next weekend I unplugged it, watched two careful repair tutorials, and picked up a matching replacement switch from a tiny hardware shop. Using a small screwdriver and electrical tape, I rewired the two terminals patiently and checked the insulation twice.\n\nWhen the warm bulb lit up again on the first click, I felt a quiet sense of pride—not just for saving money, but for proving I didn’t have to treat durable objects as disposable.",
          vocab: [
            { en: "brushed-steel desk lamp", zh: "拉丝金属台灯" },
            { en: "toggle switch", zh: "拨动开关" },
            { en: "quiet sense of pride", zh: "踏实的自豪感" },
            { en: "treat objects as disposable", zh: "把物件当成一次性的" }
          ],
          tipsZh: "按“物件背景 → 损坏经过 → 修理步骤 → 收获感受”四段展开最自然。"
        }
      },
      part3: [
        {
          id: "syn-p2-repaired-p3-1",
          text: "Why do many consumers today replace broken appliances instead of repairing them?",
          textZh: "为什么如今很多消费者坏了电器就换新而不修理？",
          sample: {
            band: "7.5",
            text: "Often the quote for labour and spare parts comes close to the price of a brand-new model, and sealed designs make it hard for ordinary owners to open devices safely.",
            vocab: [
              { en: "spare parts", zh: "替换零件" },
              { en: "sealed designs", zh: "一体化封闭设计" }
            ]
          }
        },
        {
          id: "syn-p2-repaired-p3-2",
          text: "Should manufacturers be legally required to make household products easier to repair?",
          textZh: "法律是否应该要求制造商把家用产品设计得更易维修？",
          sample: {
            band: "7.5",
            text: "Yes, clearer right-to-repair standards—such as replaceable batteries and published repair manuals—would cut electronic waste significantly without stopping companies from innovating.",
            vocab: [
              { en: "right-to-repair standards", zh: "维修权标准" },
              { en: "electronic waste", zh: "电子垃圾" }
            ]
          }
        },
        {
          id: "syn-p2-repaired-p3-3",
          text: "What practical repair skills are most useful for young adults to learn?",
          textZh: "年轻人学哪些实用维修技能最有帮助？",
          sample: {
            band: "7.0",
            text: "Basic sewing, bicycle tyre patching, and simple household maintenance like tightening loose hinges or unblocking a sink save both time and call-out fees.",
            vocab: [
              { en: "tyre patching", zh: "补自行车胎" },
              { en: "call-out fees", zh: "上门维修费" }
            ]
          }
        },
        {
          id: "syn-p2-repaired-p3-4",
          text: "How do community repair cafés benefit a neighbourhood?",
          textZh: "社区维修角如何让邻里受益？",
          sample: {
            band: "7.5",
            text: "Besides keeping usable items out of landfill, they bring retired technicians and younger residents together to swap skills over a cup of tea.",
            vocab: [{ en: "out of landfill", zh: "免于进入垃圾填埋场" }]
          }
        }
      ]
    },
    {
      // 缺选填项边界：无 titleZh/promptZh/bulletsZh/tags/audio/followUp；bullets 无 "You should say:" 开头；部分 Part 3 无 sample
      id: "syn-p2-quiet-courtyard",
      part: 2,
      title: "A quiet outdoor place",
      cueCard: {
        prompt: "Describe a peaceful outdoor spot where you like to pause and clear your mind",
        bullets: [
          "where this outdoor spot is located",
          "when you first discovered it",
          "what you usually see or hear there",
          "and explain why it helps you relax"
        ],
        sample: {
          text: "There is a shaded stone courtyard behind our district’s old botanical conservatory that barely gets any foot traffic on weekday mornings.\n\nI stumbled across it while taking a shortcut during a busy exam month, and the gentle sound of its small lotus pond immediately slowed my breathing."
        }
      },
      part3: [
        {
          id: "syn-p2-courtyard-p3-1",
          text: "Why do urban residents need quiet green corners close to home?",
          sample: {
            text: "Short, everyday contact with trees and birdsong lowers mental fatigue far more consistently than a single long holiday once a year."
          }
        },
        {
          id: "syn-p2-courtyard-p3-2",
          text: "Are modern cities becoming too noisy for people to rest well?",
          sample: null
        },
        {
          id: "syn-p2-courtyard-p3-3",
          text: "How can architects design residential areas that feel calm even in dense neighbourhoods?",
          sample: null
        },
        {
          id: "syn-p2-courtyard-p3-4",
          text: "Do different age groups look for different qualities in outdoor spaces?",
          sample: {
            text: "Young families often look for safe, open play areas, whereas older adults tend to value level walkways, frequent seating, and shaded spots out of the midday sun.",
            vocab: [{ en: "level walkways", zh: "平整步行道" }]
          }
        }
      ]
    },
    {
      // 换行、标点、缩写与内联 "You should say: ..." 边界
      id: "syn-p2-community-workshop",
      part: 2,
      title: "A practical workshop\nyou attended",
      titleZh: "一次你参加过的\n实用技能工作坊",
      tags: ["education", "experience"],
      cueCard: {
        prompt: "Describe a hands-on community workshop\nthat taught you something unexpected",
        promptZh: "描述一次教你意外技能的社区实操工作坊",
        bullets: [
          "You should say: what practical skill the workshop focused on",
          "who led the session\nand how it was organised",
          "what part challenged you most",
          "and explain how you have used that skill since"
        ],
        followUp: "Would you join another hands-on workshop\nwith friends next month?",
        sample: {
          band: "7.5",
          text: "Last autumn I attended a weekend bookbinding workshop led by Dr. Patel at our neighbourhood arts centre—a cosy studio tucked above a small print shop.\n\nInstead of lecturing from slides, she walked us through folding archival paper, stitching signatures (e.g., linen thread and bone folders), and trimming clean spines.\n\nThe trickiest step was keeping the thread tension even across six signatures so the notebook would open completely flat without wobbling.\n\nSince then I’ve bound three pocket sketchbooks as birthday gifts, and every time I open one I appreciate how much craft sits behind an ordinary book.",
          vocab: [
            { en: "hands-on workshop", zh: "动手实操工作坊" },
            { en: "archival paper\n", zh: "无酸收藏纸" },
            { en: "thread tension", zh: "走线松紧度" }
          ],
          tipsZh: "范文里故意包含 Dr. Patel、e.g.、破折号与多段结构，验证摘要提取与排版不截断。"
        }
      },
      part3: [
        {
          id: "syn-p2-workshop-p3-1",
          text: "Why are short, hands-on adult workshops\nbecoming popular in many cities?",
          textZh: "为什么短期成人实操工作坊在很多城市越来越流行？",
          sample: {
            band: "7.5",
            text: "After spending forty hours a week on digital screens, adults crave tangible projects—making a ceramic mug or binding a notebook—where they can see real progress in a single afternoon.",
            vocab: [{ en: "tangible projects", zh: "看得见摸得着的成品项目" }]
          }
        },
        {
          id: "syn-p2-workshop-p3-2",
          text: "Is learning a craft in person better than following online video tutorials?",
          textZh: "线下学手作比看线上视频教程更好吗？",
          sample: {
            band: "7.5",
            text: "Online videos are convenient for quick reminders, yet an in-person instructor spots tiny posture or grip mistakes immediately before they become habits.",
            vocab: [{ en: "spot mistakes immediately", zh: "立刻发现细微错误" }]
          }
        },
        {
          id: "syn-p2-workshop-p3-3",
          text: "Should workplaces encourage employees to take creative courses outside their job role?",
          textZh: "公司是否应该鼓励员工学习本职之外的创意课程？",
          sample: {
            band: "7.5",
            text: "Yes, stepping outside routine tasks often sparks fresh problem-solving habits and reduces burnout—especially when teams can choose topics freely rather than treating it as mandatory training.",
            vocab: [{ en: "reduce burnout", zh: "缓解职业倦怠" }]
          }
        },
        {
          id: "syn-p2-workshop-p3-4",
          text: "How can local cultural centres keep craft workshops affordable for students?",
          textZh: "地方文化中心如何让手作工坊对学生保持平价？",
          sample: {
            band: "7.0",
            text: "Sharing reusable tools, partnering with local schools for venue space, and offering subsidised off-peak seats can bring material costs down considerably.",
            vocab: [{ en: "subsidised off-peak seats", zh: "非高峰补贴名额" }]
          }
        }
      ]
    },
    {
      // 被原 speakpack.test.ts 直接引用为 p2[3]（用于 mock() 与 part2-3-card.md）
      id: "syn-p2-scenic-rail-journey",
      part: 2,
      title: "A scenic rail journey",
      titleZh: "一次风景优美的火车旅行",
      tags: ["travel", "transport", "experience"],
      cueCard: {
        prompt: "Describe a memorable train journey you took through an interesting landscape",
        promptZh: "描述一次你穿越迷人风景的难忘火车旅行",
        bullets: [
          "You should say:",
          "where the journey began and ended",
          "who you travelled with",
          "what sights stood out along the route",
          "and explain why this journey stayed in your memory"
        ],
        bulletsZh: [
          "这趟旅程的起点和终点在哪里",
          "你和谁同行",
          "沿途哪些景色让你印象深刻",
          "并解释为什么这趟旅程一直留在记忆里"
        ],
        followUp: "Would you like to take a longer overnight train trip in the future?",
        audio: "media:syn-p2-rail-cue.mp3",
        sample: {
          band: "7.5",
          text: "One of my favourite travel memories is a four-hour regional train ride from a coastal harbour town up into a misty tea-growing valley last October.\n\nI travelled with my younger cousin, and we deliberately booked window seats on the slower daytime train instead of taking the expressway bus so we could watch the scenery shift.\n\nFor the first hour the track hugged rocky cliffs overlooking fishing boats, and then the train climbed through terraced green hills where small stone bridges crossed narrow streams. Every tiny station had its own hand-painted sign and local snack vendors.\n\nThat ride stayed with me because it turned transit itself into the highlight of the weekend—no traffic jams, plenty of space to talk, and a slow rhythm that made arriving feel unhurried.",
          audio: "media:syn-p2-rail-sample.mp3",
          vocab: [
            { en: "regional train ride", zh: "区域慢车旅程" },
            { en: "terraced green hills", zh: "层叠梯田青山" },
            { en: "turn transit into the highlight", zh: "把路途本身变成亮点" },
            { en: "unhurried rhythm", zh: "不紧不慢的节奏" }
          ],
          tipsZh: "紧扣沿途景观变化与乘车体验，自然引出 Part 3 的公共交通与慢旅行话题。"
        }
      },
      part3: [
        {
          id: "syn-p2-rail-p3-1",
          text: "Why do some travellers prefer taking trains over short-haul flights?",
          textZh: "为什么有些旅行者宁愿坐火车也不坐短途飞机？",
          audio: "media:syn-p2-rail-p3-1.mp3",
          sample: {
            band: "7.5",
            text: "City-centre stations save long airport transfers and strict security queues, and passengers can walk around, work reliably, or enjoy changing views rather than staring at clouds.",
            vocab: [
              { en: "short-haul flights", zh: "短途航班" },
              { en: "airport transfers", zh: "机场接驳交通" }
            ]
          }
        },
        {
          id: "syn-p2-rail-p3-2",
          text: "How does investing in high-speed rail affect smaller towns along the line?",
          textZh: "投资高铁对沿线小城镇会带来什么影响？",
          sample: {
            band: "7.5",
            text: "Faster connections boost weekend tourism and let skilled workers commute to larger hubs without relocating, though towns also need affordable local housing so rising prices do not push long-term residents out.",
            vocab: [
              { en: "commute to larger hubs", zh: "通勤到大型枢纽城市" },
              { en: "long-term residents", zh: "老居民" }
            ]
          }
        },
        {
          id: "syn-p2-rail-p3-3",
          text: "Do you think \"slow travel\" is becoming more appealing to modern holidaymakers?",
          textZh: "你觉得“慢旅行”对现代度假者更有吸引力了吗？",
          sample: {
            band: "7.5",
            text: "Yes, many people feel exhausted after cramming six landmarks into two days, so staying longer in one neighbourhood and travelling overland feels far more restorative.",
            vocab: [
              { en: "cram landmarks into two days", zh: "两天硬塞六个景点" },
              { en: "far more restorative", zh: "更能恢复精力" }
            ]
          }
        },
        {
          id: "syn-p2-rail-p3-4",
          text: "What improvements would encourage more commuters to switch from private cars to public rail?",
          textZh: "哪些改进能鼓励更多通勤者放弃私家车改乘轨道交通？",
          sample: {
            band: "7.5",
            text: "Predictable off-peak frequencies, seamless bus-to-rail ticketing, and safe bicycle parking outside stations matter far more than flashy station architecture.",
            vocab: [
              { en: "seamless ticketing", zh: "无缝联程票务" },
              { en: "predictable frequencies", zh: "稳定可预期的发车频次" }
            ]
          }
        },
        {
          id: "syn-p2-rail-p3-5",
          text: "Could autonomous electric vehicles ever replace intercity trains completely?",
          textZh: "自动驾驶电动车将来能完全取代城际列车吗？",
          sample: {
            band: "7.5",
            text: "Unlikely on dense corridors, because a single train carries hundreds of passengers on a dedicated track with far less road congestion and lower energy use per kilometre.",
            vocab: [
              { en: "dense corridors", zh: "高密度客流走廊" },
              { en: "dedicated track", zh: "专用轨道" }
            ]
          }
        }
      ]
    },
    {
      // 无任何示范回答与词汇边界：验证无 sample 时不生成空的 Examiner notes 区块
      id: "syn-p2-minimal-no-notes",
      part: 2,
      title: "A useful mobile tool",
      titleZh: "一个实用的手机工具",
      tags: ["technology", "daily"],
      cueCard: {
        prompt: "Describe a simple mobile app or tool that saves you time each week",
        bullets: [
          "You should say:",
          "what the tool does",
          "how you first heard about it",
          "how often you rely on it",
          "and explain why it works well for you"
        ],
        sample: null
      },
      part3: [
        {
          id: "syn-p2-tool-p3-1",
          text: "Do productivity apps genuinely save time, or do they sometimes add clutter?",
          sample: null
        },
        {
          id: "syn-p2-tool-p3-2",
          text: "Why do older users sometimes find newly redesigned apps frustrating?",
          sample: null
        },
        {
          id: "syn-p2-tool-p3-3",
          text: "Should software developers offer simpler offline modes for everyday utilities?",
          sample: null
        }
      ]
    },
    {
      // 缺 Part 3 + 空白 followUp + 空白 bullet 边界
      id: "syn-p2-card-only-no-p3",
      part: 2,
      title: "A helpful neighbour",
      titleZh: "一位热心的邻居",
      tags: ["people", "daily"],
      cueCard: {
        prompt: "Describe a neighbour who helped you or your family solve a practical problem",
        bullets: [
          "You should say:",
          "who this neighbour is",
          "   ",
          "what problem came up",
          "and explain how their kindness affected your relationship"
        ],
        followUp: "   ",
        sample: {
          band: "7.0",
          text: "Our downstairs neighbour, Auntie Zhou, rescued us when a kitchen pipe began dripping while my parents were away for two days.\n\nShe lent me a proper pipe wrench, helped shut off the main valve calmly, and recommended a reliable local plumber who fixed the washer that same evening.",
          vocab: [
            { en: "shut off the main valve", zh: "关掉总水阀" },
            { en: "reliable local plumber", zh: "靠谱的本地水管工" }
          ]
        }
      },
      part3: []
    },
    {
      // 有效长卡（高密度、完整有效内容；位于 p2[6]，同时被原 speakpack.test.ts 的 k=6 组合命中）
      id: "syn-p2-long-urban-renovation",
      part: 2,
      title: "A historic neighbourhood that was thoughtfully renovated",
      titleZh: "一片被用心翻新的历史街区",
      tags: ["city", "place", "culture", "society"],
      cueCard: {
        prompt: "Describe a historic neighbourhood or old street in a city that was thoughtfully renovated without losing its local character",
        promptZh: "描述一座城市里经过用心翻新、同时保留了本土风貌的历史街区或老街",
        bullets: [
          "You should say:",
          "where this historic neighbourhood is located and what it looked like in the past",
          "what physical and community changes were introduced during the renovation",
          "how local residents, shopkeepers, and visitors use the area today",
          "what details impressed you most when you walked through it",
          "and explain how the renovation balanced architectural preservation with everyday usefulness"
        ],
        bulletsZh: [
          "这片历史街区的位置以及过去的样貌",
          "翻新过程中引入了哪些硬件与社区改造",
          "如今当地居民、店主和游客如何使用这片区域",
          "你走过那里时印象最深的细节",
          "并解释这次翻新如何平衡了建筑保护与日常实用性"
        ],
        followUp: "Do you think more old districts in your city should follow a similar low-key renovation approach?",
        audio: "media:syn-p2-renovation-cue.mp3",
        sample: {
          band: "8.0",
          text: "I’d like to describe the Old Canal Warehouse Quarter in the southern part of my hometown, a network of narrow brick lanes and courtyard workshops that dates back almost a century. Ten years ago the drainage was poor, overhead cables tangled between balconies, and many ground-floor rooms stood half-empty because young families had moved to newer apartment blocks.\n\nRather than demolishing the alleys for a glossy shopping mall, the municipal planning team worked with conservation architects and long-standing residents over three careful phases. They buried power lines underground, repaired timber roof beams with reclaimed tiles, installed discreet rainwater gardens along the cobblestones, and added step-free ramps so older neighbours with shopping trolleys could move around comfortably.\n\nWhat impressed me most when I revisited last spring was that everyday neighbourhood life had remained intact instead of being replaced by identical souvenir chains. A third-generation cobbler and a morning soy-milk stall still occupy their corner storefronts at capped rents, right alongside an independent bookshop, a small community exhibition room, and shaded public benches overlooking the canal.\n\nIn my view, the renovation succeeded because it treated heritage as a living neighbourhood rather than a static museum exhibit. Preserving human-scale facades while quietly upgrading plumbing, accessibility, and public seating proved that historical preservation and practical modern living can reinforce each other.",
          audio: "media:syn-p2-renovation-sample.mp3",
          vocab: [
            { en: "municipal planning team", zh: "市政规划团队" },
            { en: "conservation architects", zh: "历史建筑保护建筑师" },
            { en: "reclaimed tiles", zh: "回收旧瓦片" },
            { en: "discreet rainwater gardens", zh: "低调融入的雨水花园" },
            { en: "step-free ramps", zh: "无障碍缓坡" },
            { en: "capped rents", zh: "封顶保护租金" },
            { en: "human-scale facades", zh: "宜人尺度的建筑立面" },
            { en: "living neighbourhood", zh: "鲜活的生活社区" },
            { en: "static museum exhibit", zh: "静止的博物馆展品" },
            { en: "reinforce each other", zh: "相辅相成" }
          ],
          tipsZh: "长卡范文分四段覆盖全部五个要点，同时作为长度与考官备注预算裁剪边界。"
        }
      },
      part3: [
        {
          id: "syn-p2-reno-p3-1",
          text: "Why do some urban renewal projects unintentionally make historic districts feel overly commercialised and identical to each other?",
          textZh: "为什么一些城市更新项目会无意间让历史街区显得过度商业化且千篇一律？",
          sample: {
            band: "8.0",
            text: "When developers measure success purely by short-term retail rent, only large national franchises can afford the newly renovated storefronts. As a result, unique neighbourhood crafts and family eateries get priced out, leaving visitors with the same snack stalls and photo backdrops they could see in twenty other cities.",
            vocab: [
              { en: "short-term retail rent", zh: "短期商铺租金" },
              { en: "national franchises", zh: "全国连锁品牌" },
              { en: "get priced out", zh: "因高租金被挤出" },
              { en: "photo backdrops", zh: "网红打卡背景墙" }
            ]
          }
        },
        {
          id: "syn-p2-reno-p3-2",
          text: "How should city planners decide which old buildings deserve strict preservation and which ones can be adapted for modern use?",
          textZh: "城市规划者应如何判断哪些老建筑值得严格保护，哪些可以改造供现代使用？",
          sample: {
            band: "8.0",
            text: "A transparent grading framework helps: rare architectural landmarks and buildings tied to shared civic memory warrant strict conservation, whereas structurally sound everyday warehouses or former factories often thrive through adaptive reuse as libraries, studio spaces, or affordable housing.",
            vocab: [
              { en: "transparent grading framework", zh: "透明分级评估体系" },
              { en: "civic memory", zh: "城市集体记忆" },
              { en: "adaptive reuse", zh: "适应性再利用" },
              { en: "structurally sound", zh: "结构稳固的" }
            ]
          }
        },
        {
          id: "syn-p2-reno-p3-3",
          text: "What role should long-term local residents play when governments design plans to upgrade an older neighbourhood?",
          textZh: "政府制定老旧街区改造方案时，长期居住的当地居民应该扮演什么角色？",
          sample: {
            band: "8.0",
            text: "Residents should be consulted early rather than shown finished blueprints at the last minute, because they know daily pain points—like poorly lit alleys, flooding corners, or missing clinic access—that outside consultants easily overlook during brief site visits.",
            vocab: [
              { en: "finished blueprints", zh: "定稿蓝图" },
              { en: "daily pain points", zh: "日常痛点" },
              { en: "outside consultants", zh: "外部顾问" },
              { en: "brief site visits", zh: "短暂实地踏勘" }
            ]
          }
        },
        {
          id: "syn-p2-reno-p3-4",
          text: "Is funding architectural heritage harder to justify when a city still faces shortages in public transport or healthcare?",
          textZh: "当城市在公共交通或医疗方面仍有缺口时，为建筑遗产拨款是否更难自圆其说？",
          sample: {
            band: "8.0",
            text: "It doesn’t have to be an either-or trade-off if renovation projects serve everyday public needs at the same time. Turning a decaying historic hall into a community health hub or a shaded transit plaza stretches public funds further while keeping local identity alive.",
            vocab: [
              { en: "either-or trade-off", zh: "非此即彼的取舍" },
              { en: "stretch public funds", zh: "让公共资金发挥更大效益" },
              { en: "local identity", zh: "本土认同感" },
              { en: "decaying historic hall", zh: "年久失修的历史礼堂" }
            ]
          }
        },
        {
          id: "syn-p2-reno-p3-5",
          text: "How can heritage tourism bring steady income to an old district without overwhelming its narrow infrastructure and quiet residential streets?",
          textZh: "遗产旅游如何在为老街区带来稳定收入的同时，不压垮狭窄的基础设施和安静的居民街巷？",
          sample: {
            band: "8.0",
            text: "Spreading visitor interest beyond a single crowded main street, encouraging timed bookings for fragile courtyards, and enforcing quiet evening hours protect residents’ sleep while guiding tourists towards small-group walking tours and craft workshops that generate higher local value per visitor.",
            vocab: [
              { en: "timed courtyard bookings", zh: "古院分时段预约" },
              { en: "quiet evening hours", zh: "夜间静音时段" },
              { en: "small-group walking tours", zh: "小团深度步行导览" },
              { en: "overwhelm narrow infrastructure", zh: "压垮老街狭窄基础设施" },
              { en: "higher local value per visitor", zh: "更高的单客本地留存价值" }
            ]
          }
        },
        {
          id: "syn-p2-reno-p3-6",
          text: "Do younger generations care as much about historic streets and traditional architectural craftsmanship as older citizens do?",
          textZh: "年轻一代是否像年长市民一样关心历史街区和传统建筑工艺？",
          sample: {
            band: "8.0",
            text: "Many young people care deeply, though often for slightly different reasons: while older citizens feel personal nostalgia for childhood landmarks, younger residents are drawn to walkable human-scale streets, independent neighbourhood cafés, and tactile visual craftsmanship that contrasts sharply with repetitive glass high-rises.",
            vocab: [
              { en: "personal childhood nostalgia", zh: "个人童年怀旧情结" },
              { en: "walkable human-scale streets", zh: "宜人尺度的步行街道" },
              { en: "tactile visual craftsmanship", zh: "有触感的视觉工艺细节" },
              { en: "repetitive glass high-rises", zh: "千篇一律的玻璃高楼" },
              { en: "independent neighbourhood cafés", zh: "社区独立咖啡馆" }
            ]
          }
        },
        {
          id: "syn-p2-reno-p3-7",
          text: "What lessons can rapidly growing cities learn from older urban districts when designing brand-new residential neighbourhoods from scratch?",
          textZh: "快速扩张的城市从零规划新住宅区时，可以从老城区学到哪些经验？",
          sample: {
            band: "8.0",
            text: "Older districts show that mixed-use blocks—where bakeries, clinics, schools, and shaded pocket squares sit within a five-minute walk of apartments—create natural street safety and daily community ties that wide car-dominated avenues rarely achieve.",
            vocab: [
              { en: "mixed-use residential blocks", zh: "混合功能居住街区" },
              { en: "shaded pocket squares", zh: "林荫口袋广场" },
              { en: "natural street safety", zh: "自然街区安全感" },
              { en: "car-dominated avenues", zh: "汽车主导的宽马路" },
              { en: "daily community ties", zh: "日常社区联结" }
            ]
          }
        }
      ]
    }
  ];

  return {
    metadata: {
      marker: SYNTHETIC_MARKER,
      synthetic: true,
      warning:
        "SYNTHETIC FIXTURE ONLY — original non-commercial test data. Passing tests with this directory verifies speakpack logic and test harness wiring, NOT real commercial question bank acceptance.",
      part1Count: part1Topics.length,
      part23Count: part23Topics.length,
      packs: ["speaking-part1", "speaking-part2-3"]
    },
    part1Topics,
    part23Topics
  };
}

export function writeSyntheticSpeakingPacks(outDir) {
  const target = resolve(outDir);
  const { metadata, part1Topics, part23Topics } = buildSyntheticSpeakingPacks();

  const p1Dir = join(target, "speaking-part1", "content", "speaking");
  const p2Dir = join(target, "speaking-part2-3", "content", "speaking");
  mkdirSync(p1Dir, { recursive: true });
  mkdirSync(p2Dir, { recursive: true });

  const p1Path = join(p1Dir, "topics.json");
  const p2Path = join(p2Dir, "topics.json");
  const markerPath = join(target, "SYNTHETIC-PACK.json");

  writeFileSync(p1Path, JSON.stringify({ topics: part1Topics }, null, 2) + "\n", "utf8");
  writeFileSync(p2Path, JSON.stringify({ topics: part23Topics }, null, 2) + "\n", "utf8");
  writeFileSync(markerPath, JSON.stringify(metadata, null, 2) + "\n", "utf8");

  return {
    outDir: target,
    p1Path,
    p2Path,
    markerPath,
    metadata
  };
}

function parseArgs(argv) {
  let out = "";
  let json = false;
  let quiet = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--out" && argv[i + 1]) {
      out = argv[++i];
    } else if (a.startsWith("--out=")) {
      out = a.slice("--out=".length);
    } else if (a === "--json") {
      json = true;
    } else if (a === "--quiet") {
      quiet = true;
    } else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: node tests/speaking-pack/generate-synthetic-packs.mjs --out <dir> [--json] [--quiet]\n" +
          "Generates original synthetic speaking-part1 and speaking-part2-3 packs for SPEAK_PACKS."
      );
      process.exit(0);
    }
  }
  return { out, json, quiet };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const { out, json, quiet } = parseArgs(process.argv.slice(2));
  if (!out) {
    console.error("Missing required argument: --out <dir>");
    process.exit(2);
  }
  const result = writeSyntheticSpeakingPacks(out);
  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (!quiet) {
    console.log(result.outDir);
  }
}
