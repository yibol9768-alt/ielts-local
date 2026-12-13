/**
 * Synthetic 4-Part IELTS Listening exam & review fixtures:
 * - Long timed transcripts with word-level timestamps, Mrs./Dr. abbreviation cases, and Chinese translations
 * - 16 questions across 4 Parts (fill-blank, single-choice, multiple-choice)
 * - Partial-missing-audio unit for verifying missing-audio handling & Web wording
 */

function buildTimedArticle(title, sentenceSpecs) {
  const paragraphs = [];
  let paraSentences = [];
  let paraWords = [];

  for (let i = 0; i < sentenceSpecs.length; i++) {
    const sp = sentenceSpecs[i];
    const tokens = sp.text.split(/\s+/).filter(Boolean);
    const dur = Math.max(0.2, sp.end - sp.start);
    const step = dur / Math.max(1, tokens.length);
    const words = tokens.map((tok, wi) => ({
      text: (wi === 0 ? "" : " ") + tok,
      start_time: Number((sp.start + wi * step).toFixed(3)),
      end_time: Number((sp.start + (wi + 1) * step - 0.02).toFixed(3)),
      sentence_index: sp.index
    }));
    paraSentences.push({
      sentence_index: sp.index,
      text: sp.text,
      start_time: sp.start,
      end_time: sp.end
    });
    paraWords.push(...words);
    if (paraSentences.length === 4 || i === sentenceSpecs.length - 1) {
      paragraphs.push({
        start_time: paraSentences[0].start_time,
        end_time: paraSentences[paraSentences.length - 1].end_time,
        sentences: paraSentences,
        words: paraWords
      });
      paraSentences = [];
      paraWords = [];
    }
  }
  return { title, segments: paragraphs };
}

function makePartSentences(partNum, totalSec) {
  const baseTexts = [
    [
      "Good morning, welcome to the Harbour Library volunteer desk.",
      "Could I check your membership number and preferred shift first?",
      "Sure, my family name is Brooks and I live on Cedar Street.",
      "The community orientation starts at nine thirty on Thursday.",
      "Our first coordinator is Mrs.",
      "Oliver, who manages the reading room schedules.",
      "Volunteers should collect a blue lanyard from reception.",
      "The quiet archive wing closes promptly at five fifteen.",
      "Parking behind the main courtyard is free for bicycle riders.",
      "Please leave large backpacks in the lower locker hall.",
      "Each weekend workshop lasts forty five minutes in total.",
      "Thank you for registering with the civic archive programme."
    ],
    [
      "Today we are touring the restored Riverfront Botanical Conservatory.",
      "The original glasshouse opened in eighteen ninety two.",
      "Visitors enter through the southern palm courtyard beside the pond.",
      "During spring the tropical fern gallery stays humid all day.",
      "The audio guide desk sits directly opposite the ticket kiosk.",
      "Look up toward the timber dome to spot the solar vents.",
      "A new rainwater cistern supplies ninety percent of irrigation.",
      "Guided family walks depart from the stone bridge every hour.",
      "The orchid nursery is reserved for accredited botanical researchers.",
      "Light refreshments are served on the shaded terrace overlooking boats.",
      "School groups should book at least fourteen days in advance.",
      "Before leaving, check the seasonal seed exchange cabinet."
    ],
    [
      "Have you finished reviewing our urban acoustics survey draft yet?",
      "Almost, though Dr.",
      "Patel suggested trimming the background section to two pages.",
      "Our sensors recorded lower evening noise along the tram corridor.",
      "The narrow brick alleyways reflected traffic echoes much longer.",
      "Residents rated leafy courtyard benches as the calmest spaces.",
      "We should compare weekday peak readings against Sunday mornings.",
      "The microphone calibration drift affected only the harbour station.",
      "Let us replace that chart with a clearer decibel distribution table.",
      "Next week we can interview three municipal transport planners.",
      "Remember to append the raw weather wind logs to appendix two.",
      "That will strengthen our methodology before Friday's seminar."
    ],
    [
      "In this lecture we examine ancient coastal salt production methods.",
      "Archaeologists uncovered clay evaporation pans along tidal marshes.",
      "Workers channelled seawater into shallow basins during spring tides.",
      "Gentle summer winds accelerated crystallization without wood fuel.",
      "Once harvested, coarse salt blocks were traded inland by river barge.",
      "Preserving fish and winter dairy depended heavily on steady supplies.",
      "Chemical residue analysis reveals distinct mineral traces by region.",
      "Over time timber boiling huts replaced open ponds in wetter climates.",
      "Local tax ledgers show salt revenue funded regional road repairs.",
      "Coastal erosion later buried several medieval drying terraces.",
      "Modern restoration teams use drone photogrammetry to map the dykes.",
      "These sites illustrate how everyday commodities shaped early trade."
    ]
  ][partNum - 1];

  const count = baseTexts.length;
  // Leave a small 0.6s intro gap before sentence 0 and small gaps between sentences
  // so scrubbing into a gap is deterministically testable!
  const leadGap = 0.6;
  const usable = Math.max(2.0, totalSec - leadGap - 0.3);
  const slot = usable / count;
  const specs = baseTexts.map((text, idx) => {
    const start = Number((leadGap + idx * slot).toFixed(2));
    const end = Number((leadGap + (idx + 1) * slot - Math.min(0.08, slot * 0.12)).toFixed(2));
    return { index: idx, text, start, end };
  });
  return specs;
}

export function buildMultiPartListeningData({ durations = [8, 10, 12, 9], missingPart2Audio = false } = {}) {
  const partMeta = [
    {
      id: "lp-1",
      partNum: "1",
      label: "Part 1",
      title: "Harbour Library Volunteer Registration",
      desc: "Questions 1–4 · Complete the form and choose the correct letter.",
      audioUrl: "media:listening/part1.wav",
      qs: [
        { q: "1", type: "fill", stem: "Street name:", right: "Cedar", si: "2", ana: "说话人明确说 I live on **Cedar** Street。" },
        { q: "2", type: "fill", stem: "Coordinator surname (Mrs.):", right: "Oliver", si: "4-5", ana: "原文称谓缩写跨句：Our first coordinator is **Mrs. Oliver**。" },
        { q: "3", type: "choice", stem: "What should volunteers collect from reception?", right: "B", si: "6", opts: [["A", "A green badge"], ["B", "A blue lanyard"], ["C", "A locker key"]], ana: "原文提到 collect a **blue lanyard** from reception。" },
        { q: "4", type: "fill", stem: "Weekend workshop length (minutes):", right: "45|forty five", si: "10", ana: "原文明确给出 **forty five** minutes。" }
      ]
    },
    {
      id: "lp-2",
      partNum: "2",
      label: "Part 2",
      title: "Riverfront Botanical Conservatory Tour",
      desc: "Questions 5–8 · Answer the tour questions below.",
      audioUrl: missingPart2Audio ? "" : "media:listening/part2.wav",
      qs: [
        { q: "5", type: "fill", stem: "Year original glasshouse opened:", right: "1892|eighteen ninety two", si: "1", ana: "原文说明 opened in **eighteen ninety two**。" },
        { q: "6", type: "choice", stem: "Where is the audio guide desk located?", right: "A", si: "4", opts: [["A", "Opposite the ticket kiosk"], ["B", "Inside the fern gallery"], ["C", "Beside the stone bridge"]], ana: "原文指出 directly **opposite the ticket kiosk**。" },
        { q: "7", type: "fill", stem: "Percentage of irrigation from rainwater cistern:", right: "90|ninety", si: "6", ana: "原文说 supplies **ninety** percent of irrigation。" },
        { q: "8", type: "choice", stem: "Who may enter the orchid nursery?", right: "C", si: "8", opts: [["A", "All ticket holders"], ["B", "School groups"], ["C", "Accredited botanical researchers"]], ana: "原文限定 reserved for **accredited botanical researchers**。" }
      ]
    },
    {
      id: "lp-3",
      partNum: "3",
      label: "Part 3",
      title: "Urban Acoustics Research Seminar",
      desc: "Questions 9–12 · Follow the students' discussion.",
      audioUrl: "media:listening/part3.wav",
      qs: [
        { q: "9", type: "fill", stem: "Supervisor name (Dr.):", right: "Patel", si: "1-2", ana: "原文提到 **Dr. Patel** 建议精简背景部分。" },
        { q: "10", type: "choice", stem: "Which area was rated calmest by residents?", right: "B", si: "5", opts: [["A", "Tram corridor"], ["B", "Leafy courtyard benches"], ["C", "Harbour station"]], ana: "原文说明 rated **leafy courtyard benches** as the calmest spaces。" },
        { q: "11", type: "fill", stem: "Station affected by calibration drift:", right: "harbour", si: "7", ana: "原文指出 affected only the **harbour** station。" },
        { q: "12", type: "fill", stem: "Number of transport planners to interview:", right: "3|three", si: "9", ana: "原文提到 interview **three** municipal transport planners。" }
      ]
    },
    {
      id: "lp-4",
      partNum: "4",
      label: "Part 4",
      title: "Ancient Coastal Salt Production",
      desc: "Questions 13–16 · Complete the lecture notes.",
      audioUrl: "media:listening/part4.wav",
      qs: [
        { q: "13", type: "fill", stem: "Evaporation pans were made of:", right: "clay", si: "1", ana: "原文提到 uncovered **clay** evaporation pans。" },
        { q: "14", type: "choice", stem: "How were coarse salt blocks transported inland?", right: "A", si: "4", opts: [["A", "By river barge"], ["B", "By pack horse"], ["C", "By coastal cart"]], ana: "原文说明 traded inland **by river barge**。" },
        { q: "15", type: "fill", stem: "Salt revenue funded regional ____ repairs:", right: "road", si: "8", ana: "原文说明 funded regional **road** repairs。" },
        { q: "16", type: "fill", stem: "Modern teams map the dykes using drone ____:", right: "photogrammetry", si: "10", ana: "原文指出 use drone **photogrammetry** to map the dykes。" }
      ]
    }
  ];

  const translationsByPart = {};
  const parts = partMeta.map((pm, idx) => {
    const specs = makePartSentences(idx + 1, durations[idx] || 8);
    const articleJson = buildTimedArticle(pm.title, specs);
    translationsByPart[pm.id] = specs.map((sp) => ({
      sentenceIndex: sp.index,
      zhText: `[${pm.label} 第${sp.index + 1}句译文] ${sp.text.slice(0, 48)}`
    }));

    const fillQs = pm.qs.filter((x) => x.type === "fill");
    const choiceQs = pm.qs.filter((x) => x.type === "choice");

    const groups = [];
    if (fillQs.length) {
      const htmlRows = fillQs
        .map((q) => `<p><strong>${q.q}</strong> ${q.stem} <input placeholder="${q.q}"></p>`)
        .join("");
      groups.push({
        id: `${pm.id}-g-fill`,
        type: "fill-in-the-blank",
        questionSubtype: "listening_fill_blank",
        qRange: `Questions ${fillQs.map((q) => q.q).join(", ")}`,
        typeDescription: "Write <strong>ONE WORD AND/OR A NUMBER</strong> for each answer.",
        contentHtml: `<div class="notes-box">${htmlRows}</div>`,
        questionIds: fillQs.map((q) => `q-${q.q}`),
        questions: fillQs.map((q) => ({
          id: `q-${q.q}`,
          qNumber: q.q,
          question: q.stem,
          rightAnswer: q.right,
          sentenceIndex: q.si,
          analyses: [{ labelsOne: "定位与解析", content: q.ana, displayOrder: 1 }]
        }))
      });
    }
    if (choiceQs.length) {
      groups.push({
        id: `${pm.id}-g-choice`,
        type: "single-choice",
        questionSubtype: "listening_single_choice",
        qRange: `Questions ${choiceQs.map((q) => q.q).join(", ")}`,
        typeDescription: "Choose the correct letter, <strong>A, B or C</strong>.",
        questionIds: choiceQs.map((q) => `q-${q.q}`),
        questions: choiceQs.map((q) => ({
          id: `q-${q.q}`,
          qNumber: q.q,
          question: q.stem,
          rightAnswer: q.right,
          sentenceIndex: q.si,
          options: q.opts.map(([optionNum, option]) => ({ optionNum, option })),
          analyses: [{ labelsOne: "定位与解析", content: q.ana, displayOrder: 1 }]
        }))
      });
    }

    return {
      id: pm.id,
      partNum: pm.partNum,
      label: pm.label,
      title: pm.title,
      partDescription: pm.desc,
      audioUrl: pm.audioUrl,
      partEndCheckAudioEnabled: idx < 3,
      articleJson,
      groups
    };
  });

  return {
    exam: {
      unitId: missingPart2Audio ? "listen-partial-missing" : "listen-multi-4p",
      channel: "listening",
      title: missingPart2Audio ? "Synthetic Partial Listening Test" : "Synthetic 4-Part Listening Test",
      parts
    },
    translationsByPart
  };
}

export function gradeSubmission(exam, payload, resultId) {
  const userAns = new Map();
  const userBm = new Map();
  for (const p of payload.parts || []) {
    for (const g of p.groups || []) {
      for (const q of g.questions || []) {
        userAns.set(String(q.qNumber), String(q.userAnswer ?? "").trim());
        userBm.set(String(q.qNumber), Boolean(q.bookmarked));
      }
    }
  }
  let ok = 0;
  let total = 0;
  const parts = exam.parts.map((p) => ({
    ...p,
    groups: p.groups.map((g) => ({
      ...g,
      questions: g.questions.map((q) => {
        total += 1;
        const ua = userAns.get(String(q.qNumber)) ?? "";
        const alts = String(q.rightAnswer || "")
          .split("|")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);
        const isOk = ua !== "" && alts.includes(ua.toLowerCase());
        if (isOk) ok += 1;
        return {
          ...q,
          userAnswer: ua,
          bookmarked: userBm.get(String(q.qNumber)) || false,
          state: isOk ? "1" : "0"
        };
      })
    }))
  }));
  const startedAt = payload.timer?.startedAt ? Date.parse(payload.timer.startedAt) : Date.now() - 60000;
  const pausedSeconds = Number(payload.pausedSeconds || 0);
  const elapsedSeconds = Math.max(5, Math.round((Date.now() - startedAt) / 1000) - pausedSeconds);
  return {
    parts,
    unit: { id: exam.unitId, title: exam.title },
    result: { channel: "listening", unitId: exam.unitId },
    attempt: {
      id: resultId,
      unitId: exam.unitId,
      channel: "listening",
      elapsedSeconds,
      submittedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      correctCount: ok,
      totalCount: total,
      accuracy: total ? ok / total : 0
    },
    annotationSnapshot: payload.annotationSnapshot || { annotations: [] }
  };
}
