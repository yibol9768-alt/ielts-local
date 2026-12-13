/**
 * 53-reading-continuity: 100% Original Synthetic 3-Passage Long IELTS Reading Fixture & Auto-Grader
 *
 * Strictly synthetic original text (no commercial test bank content, no external URLs).
 * Structure mirrors a full 40-question IELTS Academic Reading exam:
 *   - Part 1 (Q1–Q13): 8 long paragraphs (A–H), ~950+ words, fill-in-the-blank (Q1–Q6) + TRUE/FALSE/NOT GIVEN (Q7–Q13)
 *                      Repeated phrases: "thermal equilibrium" (x4), "sediment capture" (x3)
 *   - Part 2 (Q14–Q26): 8 long paragraphs (A–H), ~1000+ words,
 *                       projected reading_heading matching (Q14–Q19 above Paras A–F) +
 *                       reusable letter matching (Q20–Q23) + multiple-choice pair (Q24–Q25) + MCQ (Q26)
 *                       Repeated phrases: "adaptive resilience" (x3), "moisture gradient" (x3)
 *   - Part 3 (Q27–Q40): 8 long paragraphs (A–H), ~1050+ words,
 *                       paragraph information contain/MapGrid (Q27–Q32) + YES/NO/NOT GIVEN (Q33–Q36) +
 *                       table/notes fill-in-the-blank (Q37–Q40)
 *                       Repeated phrases: "acoustic signature" (x3), "benthic corridor" (x3)
 */

function makeArticleJson(title, paraDefs) {
  let si = 0;
  const segments = paraDefs.map((p) => {
    const sentences = p.sentences.map((text, idx) => {
      const fullText = idx === 0 && p.label ? `${p.label}  ${text}` : text;
      const item = { sentence_index: si, text: fullText };
      si += 1;
      return item;
    });
    return {
      text: sentences.map((s) => s.text).join(" "),
      sentences
    };
  });
  return { title, segments };
}

function makeTranslations(articleJson, prefix) {
  const out = [];
  for (const seg of articleJson.segments) {
    for (const s of seg.sentences) {
      out.push({
        sentenceIndex: s.sentence_index,
        zhText: `${prefix}第 ${s.sentence_index + 1} 句合成译文：${s.text.slice(0, 34)}…`
      });
    }
  }
  return out;
}

export function buildLongReadingExamData() {
  // ---------------- Part 1: Tidal Saltmarshes and Coastal Thermal Equilibrium ----------------
  const p1Paras = [
    {
      label: "A",
      sentences: [
        "Along temperate estuaries, intertidal saltmarshes operate as living buffers that absorb storm surges long before waves reach artificial sea walls.",
        "Field hydrologists studying northern bays have noticed that dense cordgrass meadows help preserve coastal thermal equilibrium even during abrupt late-summer heatwaves.",
        "Because tidal creeks flood and drain twice daily, suspended mineral grains settle gently among tangled root networks rather than washing out onto the continental shelf.",
        "Early nineteenth-century cartographers dismissed these low-lying flats as unproductive mud, overlooking the complex biological engineering hidden beneath the surface.",
        "Modern remote sensing now confirms that healthy marsh plains accumulate elevation rapidly enough to keep pace with moderate sea-level rise."
      ]
    },
    {
      label: "B",
      sentences: [
        "The key mechanical process driving vertical growth is steady sediment capture inside vegetated channels.",
        "Whenever incoming tides slow down against upright stems, fine clay and silt particles drop out of suspension and form thin laminated layers.",
        "Over several decades, these seasonal deposits compress into resilient peat beds that store substantial quantities of organic carbon.",
        "By contrast, bare mudflats lacking perennial grasses lose almost half of their deposited silt during autumn gales.",
        "Restoration ecologists therefore prioritize re-establishing pioneer halophytes before investing in expensive concrete breakwaters."
      ]
    },
    {
      label: "C",
      sentences: [
        "Microbial communities living inside waterlogged marsh soils exhibit a surprisingly slow rate of decomposition compared with inland grasslands.",
        "Low oxygen concentrations prevent aerobic bacteria from rapidly breaking down buried root fibers, turning marsh platforms into long-term carbon vaults.",
        "In 2019, a joint survey led by Dr. Hannah Okafor sampled thirty-two estuarine cores across three coastal provinces.",
        "Her measurements revealed that undisturbed marshes retained nearly four times as much carbon per hectare as adjacent agricultural pastures.",
        "However, when drainage ditches were cut for grazing livestock, exposed peat oxidized swiftly and released centuries of stored carbon."
      ]
    },
    {
      label: "D",
      sentences: [
        "Temperature sensors embedded at depths of ten and forty centimeters demonstrate how vegetation canopy moderates subsurface warming.",
        "Under peak afternoon sun, shaded marsh creeks maintain thermal equilibrium far more consistently than nearby rock revetments, which radiate stored heat back into shallow pools.",
        "Juvenile flatfish and burrowing crabs rely on this buffered microclimate to survive low-tide exposure without physiological stress.",
        "When experimental plots were stripped of canopy cover, sediment temperatures jumped by almost seven degrees Celsius within ninety minutes.",
        "Such spikes altered crab foraging schedules and reduced larval survival throughout the following lunar cycle."
      ]
    },
    {
      label: "E",
      sentences: [
        "Upstream dam construction has unexpectedly reshaped coastal budgets by trapping coarse river sand hundreds of kilometers inland.",
        "With fewer particles reaching river mouths, estuaries depend heavily on local sediment capture recycled from nearshore sandbars.",
        "Coastal engineers in the Severn and Humber basins experimented with beneficial dredging, pumping clean harbor silt onto eroding marsh edges.",
        "Within three winters, treated plots regained twelve centimeters of vertical elevation and attracted nesting waders that had vanished a decade earlier.",
        "Critics initially worried that dredged material might smother existing seed banks, yet controlled thin-layer placement allowed shoots to emerge by spring."
      ]
    },
    {
      label: "F",
      sentences: [
        "Urban planners are increasingly evaluating managed realignment, a policy that deliberately breaches outdated farm embankments to let tidal water reclaim former floodplains.",
        "Long-term monitoring at Alkborough Flats indicates that re-flooded basins lower peak estuarine water levels by up to fifteen centimeters during spring tides.",
        "Equally important, expanded marsh area restores regional thermal equilibrium along industrial waterfronts where cooling-water discharges once elevated river temperatures.",
        "Local landowners initially opposed surrendering arable fields, prompting regional authorities to offer multi-year stewardship payments and salt-marsh grazing leases.",
        "Public boardwalks and bird hides constructed along the new perimeter later generated modest ecotourism revenue for surrounding villages."
      ]
    },
    {
      label: "G",
      sentences: [
        "Salinity fluctuations create distinct ecological bands stretching from frequently submerged pioneer zones to rarely flooded upper terraces.",
        "Each vegetation band contributes differently to wave attenuation and sediment capture, forming a stepped hydraulic profile that dissipates energy gradually.",
        "Laboratory flume tests show that flexible stems bend under extreme swells without snapping, preserving drag forces across the entire tidal cycle.",
        "Rigid artificial baffles, on the other hand, concentrate scour around their foundations and frequently require costly structural repairs after winter storms.",
        "Combining hybrid oyster reefs seaward of living marsh benches appears to double shoreline longevity in high-energy bays."
      ]
    },
    {
      label: "H",
      sentences: [
        "Looking ahead to mid-century climate projections, researchers warn that marshes hemmed in by coastal highways face a squeeze between rising tides and immovable pavement.",
        "Where inland migration corridors remain open, saltmarshes can shift landward while preserving both biodiversity and local thermal equilibrium.",
        "Satellite altimetry combined with autonomous tide gauges now enables municipal teams to map vulnerable pinch points years in advance.",
        "Policy analysts argue that reserving narrow buffer strips today costs a fraction of emergency flood compensation tomorrow.",
        "Ultimately, treating saltmarshes as essential civic infrastructure rather than wasteland marks a decisive shift in coastal adaptation."
      ]
    }
  ];
  const p1Article = makeArticleJson("Tidal Saltmarshes and Coastal Thermal Equilibrium", p1Paras);

  // ---------------- Part 2: Urban Timber Skyscrapers and Adaptive Resilience ----------------
  const p2Paras = [
    {
      label: "A",
      sentences: [
        "For more than a century, high-rise construction has depended almost exclusively on reinforced concrete and structural steel, two materials responsible for a substantial share of global industrial emissions.",
        "Architects advocating mass timber towers contend that engineered wood products can deliver comparable structural stiffness alongside remarkable adaptive resilience in dense cities.",
        "Unlike traditional lumber milled from single logs, cross-laminated timber bonds kiln-dried spruce or pine lamellas at alternating ninety-degree angles under intense hydraulic pressure.",
        "This orthogonal layering neutralizes timber's natural tendency to warp along the grain, yielding monolithic panels light enough to crane into place swiftly.",
        "As a result, upper floors of hybrid timber towers often require smaller concrete foundations than conventional skyscrapers of identical height."
      ]
    },
    {
      label: "B",
      sentences: [
        "Building physicists pay close attention to how tall wooden frames respond to seasonal humidity shifts across continental climates.",
        "During dry winter heating seasons, an interior-to-exterior moisture gradient develops across facade assemblies, causing slight predictable shrinkage in exposed beams.",
        "To prevent plaster cracking or jammed window frames, structural engineers incorporate slip joints and vertical steel rods that automatically compensate for millimeter-scale settling.",
        "Wireless hygrometers embedded inside core columns transmit real-time readings to facility managers throughout the first five years of occupancy.",
        "Longitudinal datasets from Oslo and Vienna confirm that once panels equilibrate with indoor air, dimensional movement stabilizes within tight engineering tolerances."
      ]
    },
    {
      label: "C",
      sentences: [
        "Public skepticism toward tall timber buildings usually centers on fire safety, rooted in memories of nineteenth-century urban conflagrations.",
        "Yet full-scale furnace tests conducted by Professor Kenji Watanabe demonstrate that thick mass timber behaves very differently from light residential stick framing.",
        "When exposed to intense flame, the outer surface forms an insulating char layer at a predictable rate of roughly 0.65 millimeters per minute.",
        "This charred crust shields the structural core underneath, enabling load-bearing columns to retain integrity for over two hours without sudden buckling.",
        "Modern fire codes nonetheless mandate concealed sprinkler mains, non-combustible stairwell shafts, and sealed compartment joints between stories."
      ]
    },
    {
      label: "D",
      sentences: [
        "Acoustic performance presents a subtler engineering hurdle because lightweight wooden floors transmit low-frequency footfall vibrations more readily than dense concrete slabs.",
        "Consultants led by Dr. Ingrid Lindholm solved this problem by topping timber decks with thin gravel ballast layers and elastomeric acoustic mats.",
        "Crucially, designers must ensure that soundproofing membranes do not trap vapor and disrupt the wall assembly's natural moisture gradient.",
        "Post-occupancy surveys in Vancouver's eighteen-story Brock Commons residence reported acoustic satisfaction scores matching nearby concrete dormitories.",
        "Tenants also praised the visible ceiling soffits for creating a calmer acoustic and visual atmosphere in study lounges."
      ]
    },
    {
      label: "E",
      sentences: [
        "Prefabrication transforms construction logistics on cramped urban parcels where laydown space is scarce.",
        "Factories cut window openings, service chases, and steel connector pockets using computer-guided routers accurate to less than half a millimeter.",
        "Because components arrive numbered in strict assembly sequence, crews can erect two full stories per week with dramatically reduced neighborhood noise and truck congestion.",
        "Urban economists note that modular timber grids also confer long-term adaptive resilience, allowing office floors to convert smoothly into housing without jackhammering concrete.",
        "At end of life, bolted beams can be unfastened, re-graded, and reused in secondary structures rather than crushed into landfill rubble."
      ]
    },
    {
      label: "F",
      sentences: [
        "Environmental researchers emphasize that the climate dividend of mass timber depends entirely on responsible forestry certification.",
        "If rising urban demand accelerates clear-cutting of old-growth boreal stands, soil carbon losses could offset the carbon sequestered inside city buildings for decades.",
        "Dr. Mateo Alvarez compared supply chains across Scandinavia, British Columbia, and Central Europe, finding wide disparities in replanting density and transport emissions.",
        "His lifecycle models show the largest net benefit when mills source thinned small-diameter logs from managed plantations within four hundred kilometers of the construction site.",
        "Transparent digital timber passports are now being piloted so municipal permitting offices can audit harvest provenance before approving green-building incentives."
      ]
    },
    {
      label: "G",
      sentences: [
        "Insurance underwriters and municipal code boards have historically lagged behind laboratory research, imposing conservative height caps of six or eight stories.",
        "In 2021, updated international model building codes created three new tall-wood categories permitting encapsulated mass timber structures up to eighteen stories high.",
        "Even with code reform, contractors report that specialized weather-protection canopies remain essential during assembly to control any temporary moisture gradient caused by rainstorms.",
        "Dr. Priya Nair's cost audit of fourteen European projects found that while raw timber panels cost slightly more upfront, shortened financing periods trimmed total delivery costs by nearly six percent.",
        "As regional laminating plants scale up production, supply bottlenecks that once inflated lead times are gradually easing."
      ]
    },
    {
      label: "H",
      sentences: [
        "Rather than replacing steel and concrete outright, most structural specialists envision hybrid towers pairing each material where it performs best.",
        "Concrete podiums resist ground moisture and floodwater, steel bracing counters extreme wind sway, and timber upper floors slash embodied carbon while enhancing adaptive resilience.",
        "University engineering faculties are now revising curricula so graduate designers learn anisotropic timber mechanics alongside classic metallurgy.",
        "Municipal planners in Zurich, Portland, and Melbourne have already designated low-carbon timber districts to test district-scale prefabrication.",
        "Whether timber skyscrapers become commonplace will ultimately depend on balancing forest stewardship with rapid urban housing demand."
      ]
    }
  ];
  const p2Article = makeArticleJson("Urban Timber Skyscrapers and Adaptive Resilience", p2Paras);

  // ---------------- Part 3: Acoustic Cartography of Deep-Ocean Trenches ----------------
  const p3Paras = [
    {
      label: "A",
      sentences: [
        "More than three-quarters of Earth's abyssal seabed remained mapped at coarser resolution than the surface of Mars until autonomous sonar fleets entered routine service.",
        "Because visible light attenuates completely within a few hundred meters of the ocean surface, cartographers rely on sound waves to chart trenches plunging beyond six thousand meters.",
        "Traditional hull-mounted multibeam echosounders emit wide fans of acoustic pulses from research ships, yet spreading beams blur fine ridges and hydrothermal chimneys at extreme depths.",
        "To resolve meter-scale geology, oceanographers deploy untethered underwater gliders that cruise just forty meters above the seafloor.",
        "Operating beyond direct radio reach, these vehicles navigate using inertial gyroscopes calibrated against seabed acoustic beacons."
      ]
    },
    {
      label: "B",
      sentences: [
        "Every geological substrate reflects sound differently, producing a distinctive acoustic signature that reveals far more than simple depth contours.",
        "Hard basalt outcrops scatter high-frequency echoes sharply back toward the receiver, whereas soft pelagic ooze absorbs energy and returns muted, stretched waveforms.",
        "By combining backscatter intensity with bathymetric elevation, geophysicists can distinguish freshly erupted lava flows from ancient sediment-draped fault scarps.",
        "Early interpretation software frequently misclassified steep canyon walls as dense rock because grazing angles distorted echo strength.",
        "Modern angle-corrected algorithms compensate for seabed slope in real time, cutting classification error rates by nearly two-thirds."
      ]
    },
    {
      label: "C",
      sentences: [
        "Deep-sea biologists quickly recognized that high-resolution acoustic maps could pinpoint hidden ecological oases without disturbing fragile organisms.",
        "Narrow tectonic fissures often funnel nutrient-rich bottom currents along a sheltered benthic corridor that supports dense gardens of glass sponges and stalked crinoids.",
        "Before autonomous mapping, researchers relied on towed trawls that scraped indiscriminate swaths of seafloor and damaged slow-growing cold-water corals.",
        "Guided by acoustic terrain models, remotely operated cameras can now hover centimeters above targeted ledges while leaving surrounding habitats untouched.",
        "In the Kermadec Trench, this targeted approach uncovered three previously undocumented species of translucent snailfish."
      ]
    },
    {
      label: "D",
      sentences: [
        "Water column physics complicates deep cartography because sound velocity varies with temperature, salinity, and crushing hydrostatic pressure.",
        "Unmeasured thermoclines bend acoustic rays along curved paths, introducing systematic depth artifacts that make flat abyssal plains appear bowl-shaped.",
        "Survey vessels periodically drop expendable conductivity-temperature-depth probes to rebuild vertical sound-speed profiles every six hours.",
        "When internal ocean waves sweep across trench rims, however, water-layer boundaries oscillate faster than shipboard probes can track.",
        "Next-generation autonomous fleets share compact environmental sensors across coordinated swarms, updating regional velocity models continuously."
      ]
    },
    {
      label: "E",
      sentences: [
        "Beyond mapping static geology, passive hydrophone arrays listen continuously for low-frequency rumbles generated by submarine landslides and trench earthquakes.",
        "Each geological event leaves a characteristic acoustic signature that travels thousands of kilometers through the deep sound channel with minimal energy loss.",
        "In 2022, an experimental listening station moored off northern Chile detected a silent turbidity current racing down a canyon twenty minutes before it severed a telecommunications cable.",
        "Marine insurers and submarine cable consortia now co-fund acoustic early-warning networks to route future fiber links around unstable slopes.",
        "Acoustic monitoring also tracks migrating beaked whales, enabling survey operators to pause high-power sonar pings whenever marine mammals enter the corridor."
      ]
    },
    {
      label: "F",
      sentences: [
        "Expanding commercial interest in polymetallic nodules has intensified debate over how acoustic surveys should be governed in international waters.",
        "Mining prototypes kick up dense sediment plumes that can drift for tens of kilometers along a deep benthic corridor, potentially clogging the filter-feeding organs of distant fauna.",
        "Environmental lawyers contend that baseline acoustic habitat inventories must be published openly years before any extraction permits are considered.",
        "Industry representatives counter that proprietary high-frequency datasets represent substantial private investment and fear competitors could exploit open archives.",
        "A compromise framework proposed by international oceanographers separates raw commercial mineral assays from public bathymetric and ecological habitat layers."
      ]
    },
    {
      label: "G",
      sentences: [
        "Power endurance remains the primary engineering constraint limiting autonomous trench exploration.",
        "Lithium-ion battery packs must be housed inside titanium spheres or pressure-compensated oil bladders capable of withstanding six hundred atmospheres.",
        "To extend mission range from days to months, engineers are testing seabed docking stations linked to surface wave-energy buoys that recharge gliders inductively.",
        "Once recharged, gliders upload compressed terrain tiles via optical modems before resuming patrols along each mapped benthic corridor.",
        "Field trials in Monterey Canyon demonstrated ninety-two percent docking reliability even during moderate bottom-current surges."
      ]
    },
    {
      label: "H",
      sentences: [
        "Global initiatives such as Seabed 2030 have already expanded high-resolution coverage from roughly six percent of the ocean floor to more than a quarter within a single decade.",
        "As machine-learning classifiers grow adept at decoding subtle variations in each returned acoustic signature, cartography is evolving from static contour drawing into dynamic ocean forecasting.",
        "Detailed trench models improve tsunami propagation warnings by capturing how underwater ridges steer wave energy toward coastal harbors.",
        "At the same time, scientists caution that technological triumph should not foster complacency about deep-sea fragility.",
        "Charting the deepest trenches reminds humanity that Earth's largest biome operates on geological timescales far slower than industrial ambition."
      ]
    }
  ];
  const p3Article = makeArticleJson("Acoustic Cartography of Deep-Ocean Trenches", p3Paras);

  // ---------------- Answer Keys & Questions ----------------
  const answerKey = {
    // Part 1: Fill-in-the-blank (Q1–Q6)
    "1": "cordgrass",
    "2": "silt|clay",
    "3": "oxygen",
    "4": "revetments",
    "5": "dredging",
    "6": "realignment",
    // Part 1: TRUE/FALSE/NOT GIVEN (Q7–Q13)
    "7": "A",  // TRUE
    "8": "B",  // FALSE
    "9": "C",  // NOT GIVEN
    "10": "A", // TRUE
    "11": "B", // FALSE
    "12": "A", // TRUE
    "13": "C", // NOT GIVEN
    // Part 2: Reading Headings projected (Q14–Q19 -> Paras A–F)
    "14": "iv",
    "15": "ii",
    "16": "vii",
    "17": "i",
    "18": "v",
    "19": "viii",
    // Part 2: Matching Researchers reusable (Q20–Q23)
    "20": "A", // Watanabe
    "21": "B", // Lindholm
    "22": "C", // Alvarez
    "23": "D", // Nair
    // Part 2: Multiple-choice pair (Q24–Q25)
    "24": "B",
    "25": "D",
    // Part 2: Single-choice MCQ (Q26)
    "26": "C",
    // Part 3: Contain / MapGrid (Q27–Q32)
    "27": "B",
    "28": "C",
    "29": "D",
    "30": "E",
    "31": "F",
    "32": "G",
    // Part 3: YES/NO/NOT GIVEN (Q33–Q36)
    "33": "A", // YES
    "34": "B", // NO
    "35": "C", // NOT GIVEN
    "36": "A", // YES
    // Part 3: Table/Notes fill-in-the-blank (Q37–Q40)
    "37": "gyroscopes",
    "38": "probes",
    "39": "titanium",
    "40": "tsunami"
  };

  const tfngOpts = [
    { optionNum: "A", option: "TRUE" },
    { optionNum: "B", option: "FALSE" },
    { optionNum: "C", option: "NOT GIVEN" }
  ];
  const ynngOpts = [
    { optionNum: "A", option: "YES" },
    { optionNum: "B", option: "NO" },
    { optionNum: "C", option: "NOT GIVEN" }
  ];
  const headingOpts = [
    { optionNum: "i", option: "Overcoming low-frequency floor vibration without trapping vapor" },
    { optionNum: "ii", option: "Managing humidity-driven expansion and shrinkage in tall wood frames" },
    { optionNum: "iii", option: "Why concrete podiums are no longer required in coastal cities" },
    { optionNum: "iv", option: "Cross-layered timber as a lighter alternative to steel and concrete" },
    { optionNum: "v", option: "Factory precision that speeds assembly and supports future reuse" },
    { optionNum: "vi", option: "Eliminating all municipal sprinkler systems through char testing" },
    { optionNum: "vii", option: "How surface charring protects heavy timber columns during fires" },
    { optionNum: "viii", option: "Forestry certification and transport distance in lifecycle carbon gains" },
    { optionNum: "ix", option: "Comparing historical nineteenth-century sawmill machinery" }
  ];
  const researcherOpts = [
    { optionNum: "A", option: "Professor Kenji Watanabe" },
    { optionNum: "B", option: "Dr. Ingrid Lindholm" },
    { optionNum: "C", option: "Dr. Mateo Alvarez" },
    { optionNum: "D", option: "Dr. Priya Nair" }
  ];
  const multi2425Opts = [
    { optionNum: "A", option: "They forbid the use of steel fasteners on upper stories." },
    { optionNum: "B", option: "Factory cutting reduces neighborhood construction noise and truck trips." },
    { optionNum: "C", option: "They completely eliminate the need for weather canopies during rain." },
    { optionNum: "D", option: "Modular bolted grids allow offices to convert into housing later." },
    { optionNum: "E", option: "Raw timber panels are always cheaper upfront than standard concrete." }
  ];
  const paraLetterOpts = ["A", "B", "C", "D", "E", "F", "G", "H"].map((c) => ({ optionNum: c, option: c }));

  const exam = {
    id: "reading-long-3p",
    unitId: "reading-long-3p",
    title: "Synthetic Long Reading Test — 3 Passages",
    channel: "reading",
    parts: [
      {
        id: "rp-1",
        partNum: "Passage 1",
        label: "Passage 1",
        title: "Tidal Saltmarshes and Coastal Thermal Equilibrium",
        subtitle: "How vegetated estuarine plains buffer waves, lock away carbon, and moderate shoreline heat",
        partDescription: "Questions 1–13 · Spend about 20 minutes on Passage 1",
        articleJson: p1Article,
        groups: [
          {
            id: "rg-1a",
            type: "fill-in-the-blank",
            questionSubtype: "reading_summary",
            qRange: "Questions 1-6",
            typeDescription: "<p>Complete the summary below. Choose <strong>ONE WORD ONLY</strong> from Passage 1 for each answer.</p>",
            title2: "Coastal Saltmarsh Processes",
            contentHtml:
              "<p>Dense <input placeholder=\"1\"> meadows stabilize estuarine temperatures and maintain thermal equilibrium during summer heatwaves. " +
              "When tidal currents slow among upright stems, suspended clay and <input placeholder=\"2\"> settle onto the marsh platform, " +
              "reinforcing coastal thermal equilibrium across adjacent creeks.</p>" +
              "<p>Inside waterlogged marsh soils, low <input placeholder=\"3\"> levels slow down bacterial decay so buried roots remain preserved. " +
              "During hot afternoons, shaded creeks stay cooler than artificial rock <input placeholder=\"4\"> nearby.</p>" +
              "<p>Where upstream dams starve river mouths of sand, beneficial <input placeholder=\"5\"> can rebuild vertical marsh height. " +
              "In addition, managed <input placeholder=\"6\"> breaches outdated embankments to reduce peak spring-tide water levels.</p>",
            questions: [
              { id: "rq-1", qNumber: "1", sentenceIndex: "1", analyses: [{ labelsOne: "定位与解析", content: "A 段第 2 句指出 dense **cordgrass** meadows 有助维持沿海热平衡。" }] },
              { id: "rq-2", qNumber: "2", sentenceIndex: "6", analyses: [{ labelsOne: "定位与解析", content: "B 段第 2 句提到 fine clay and **silt** particles 沉降形成层状沉积。" }] },
              { id: "rq-3", qNumber: "3", sentenceIndex: "11", analyses: [{ labelsOne: "定位与解析", content: "C 段第 2 句说明 Low **oxygen** concentrations 抑制好氧菌分解。" }] },
              { id: "rq-4", qNumber: "4", sentenceIndex: "16", analyses: [{ labelsOne: "定位与解析", content: "D 段第 2 句将阴凉潮沟与附近 rock **revetments** 作对比。" }] },
              { id: "rq-5", qNumber: "5", sentenceIndex: "22", analyses: [{ labelsOne: "定位与解析", content: "E 段第 3 句介绍 beneficial **dredging** 把洁净港淤泵送至受侵蚀沼泽边缘。" }] },
              { id: "rq-6", qNumber: "6", sentenceIndex: "25", analyses: [{ labelsOne: "定位与解析", content: "F 段第 1 句明确提出 managed **realignment** 政策。" }] }
            ]
          },
          {
            id: "rg-1b",
            type: "single-choice",
            questionSubtype: "reading_judgment",
            optionLayoutHorizontal: true,
            qRange: "Questions 7-13",
            typeDescription: "<p>Do the following statements agree with the information given in Passage 1? Choose <strong>TRUE</strong>, <strong>FALSE</strong>, or <strong>NOT GIVEN</strong>.</p>",
            questions: [
              { id: "rq-7", qNumber: "7", question: "Nineteenth-century mapmakers underestimated the ecological value of intertidal saltmarshes.", options: tfngOpts, sentenceIndex: "3", analyses: [{ labelsOne: "解析", content: "A 段第 4 句指出 19 世纪制图师将其视为无用泥滩，忽略了其中的生态工程，与题干一致（TRUE）。" }] },
              { id: "rq-8", qNumber: "8", question: "Bare mudflats retain more deposited silt during autumn storms than vegetated marshes.", options: tfngOpts, sentenceIndex: "8", analyses: [{ labelsOne: "解析", content: "B 段第 4 句指出缺乏草本的裸露泥滩在秋风暴中会流失近半淤泥，与题干相反（FALSE）。" }] },
              { id: "rq-9", qNumber: "9", question: "Dr. Hannah Okafor's 2019 survey was funded primarily by private fishing cooperatives.", options: tfngOpts, sentenceIndex: "12", analyses: [{ labelsOne: "解析", content: "C 段第 3 句只提及调查规模和负责人，未提及资金来源（NOT GIVEN）。" }] },
              { id: "rq-10", qNumber: "10", question: "Removing plant canopy in test plots led to rapid warming of the underlying sediment.", options: tfngOpts, sentenceIndex: "18-19", analyses: [{ labelsOne: "解析", content: "D 段第 4–5 句表明去除冠层后 90 分钟内沉积物温度飙升近 7°C（TRUE）。" }] },
              { id: "rq-11", qNumber: "11", question: "Thin-layer silt placement prevented marsh shoots from growing back the next spring.", options: tfngOpts, sentenceIndex: "24", analyses: [{ labelsOne: "解析", content: "E 段第 5 句指出薄层铺设让嫩芽在次年春季顺利萌发，与题干矛盾（FALSE）。" }] },
              { id: "rq-12", qNumber: "12", question: "Flexible marsh vegetation suffers less foundation scour in winter storms than rigid artificial baffles.", options: tfngOpts, sentenceIndex: "32-33", analyses: [{ labelsOne: "解析", content: "G 段第 3–4 句对比柔韧茎秆与刚性人工挡板的冲刷情况（TRUE）。" }] },
              { id: "rq-13", qNumber: "13", question: "Autonomous tide gauges are significantly cheaper to maintain than satellite altimetry missions.", options: tfngOpts, sentenceIndex: "37", analyses: [{ labelsOne: "解析", content: "H 段第 3 句仅说明两者结合使用，未比较维护成本（NOT GIVEN）。" }] }
            ]
          }
        ]
      },
      {
        id: "rp-2",
        partNum: "Passage 2",
        label: "Passage 2",
        title: "Urban Timber Skyscrapers and Adaptive Resilience",
        subtitle: "Engineered mass timber, structural acoustics, and forestry accountability in tall buildings",
        partDescription: "Questions 14–26 · Spend about 20 minutes on Passage 2",
        articleJson: p2Article,
        groups: [
          {
            id: "rg-2a",
            type: "matching",
            questionSubtype: "reading_heading",
            qRange: "Questions 14-19",
            title2: "List of Headings",
            typeDescription: "<p>Passage 2 has eight paragraphs, A–H. Choose the correct heading for paragraphs <strong>A–F</strong> from the list of headings below.</p>",
            reuse: "0",
            options: headingOpts,
            questions: [
              { id: "rq-14", qNumber: "14", headingParagraphIndex: 1, sentenceIndex: "0-4", analyses: [{ labelsOne: "解析", content: "A 段介绍正交胶合木作为钢混之外更轻量的结构替代方案，对应 iv。" }] },
              { id: "rq-15", qNumber: "15", headingParagraphIndex: 2, sentenceIndex: "5-9", analyses: [{ labelsOne: "解析", content: "B 段讨论季节湿度梯度引起的木构伸缩及滑动节点应对，对应 ii。" }] },
              { id: "rq-16", qNumber: "16", headingParagraphIndex: 3, sentenceIndex: "10-14", analyses: [{ labelsOne: "解析", content: "C 段阐述炭化层在火灾中保护大截面木柱内核的机理，对应 vii。" }] },
              { id: "rq-17", qNumber: "17", headingParagraphIndex: 4, sentenceIndex: "15-19", analyses: [{ labelsOne: "解析", content: "D 段讲解压载层与隔音垫如何在不阻滞水汽梯度的前提下解决低频脚步声，对应 i。" }] },
              { id: "rq-18", qNumber: "18", headingParagraphIndex: 5, sentenceIndex: "20-24", analyses: [{ labelsOne: "解析", content: "E 段聚焦工厂预制加速施工以及螺栓网格带来的改造与复用，对应 v。" }] },
              { id: "rq-19", qNumber: "19", headingParagraphIndex: 6, sentenceIndex: "25-29", analyses: [{ labelsOne: "解析", content: "F 段强调林业认证与运输距离决定全生命周期减碳净收益，对应 viii。" }] }
            ]
          },
          {
            id: "rg-2b",
            type: "matching",
            questionSubtype: "reading_matching",
            qRange: "Questions 20-23",
            title2: "Researchers",
            typeDescription: "<p>Look at the following statements (Questions 20–23) and the list of researchers below. Match each statement with the correct researcher, <strong>A–D</strong>. <em>NB You may use any letter more than once.</em></p>",
            reuse: "1",
            nb: "1",
            options: researcherOpts,
            contentHtml:
              "<p><strong>20</strong> Thick timber columns resist fire longer than light residential framing because surface char insulates the core. <input placeholder=\"20\"></p>" +
              "<p><strong>21</strong> Gravel ballast and acoustic mats reduce low-frequency footfall noise in timber floors. <input placeholder=\"21\"></p>" +
              "<p><strong>22</strong> Sourcing thinned plantation logs within 400 km maximizes net climate gains. <input placeholder=\"22\"></p>" +
              "<p><strong>23</strong> Shorter construction financing windows can lower overall project delivery costs by nearly six percent. <input placeholder=\"23\"></p>",
            questions: [
              { id: "rq-20", qNumber: "20", sentenceIndex: "11-13", analyses: [{ labelsOne: "解析", content: "C 段第 2–4 句为 Professor Kenji Watanabe 的耐火试验结论（A）。" }] },
              { id: "rq-21", qNumber: "21", sentenceIndex: "16", analyses: [{ labelsOne: "解析", content: "D 段第 2 句对应 Dr. Ingrid Lindholm 的隔声方案（B）。" }] },
              { id: "rq-22", qNumber: "22", sentenceIndex: "27-28", analyses: [{ labelsOne: "解析", content: "F 段第 3–4 句对应 Dr. Mateo Alvarez 的供应链模型（C）。" }] },
              { id: "rq-23", qNumber: "23", sentenceIndex: "33", analyses: [{ labelsOne: "解析", content: "G 段第 4 句对应 Dr. Priya Nair 对欧洲 14 个项目的成本审计（D）。" }] }
            ]
          },
          {
            id: "rg-2c",
            type: "multiple-choice",
            questionSubtype: "reading_multi",
            qRange: "Questions 24-25",
            typeDescription: "<p>Choose <strong>TWO</strong> letters, <strong>A–E</strong>.</p>",
            questions: [
              { id: "rq-24", qNumber: "24", question: "Which TWO advantages of prefabricated modular timber construction are mentioned in Paragraph E?", options: multi2425Opts, sentenceIndex: "22-23", analyses: [{ labelsOne: "解析", content: "E 段第 3–4 句同时指出减少周边噪音与卡车拥堵（B）及办公楼可平滑改住宅（D）。" }] },
              { id: "rq-25", qNumber: "25", question: "Which TWO advantages of prefabricated modular timber construction are mentioned in Paragraph E?", options: multi2425Opts, sentenceIndex: "22-23", analyses: [{ labelsOne: "解析", content: "与第 24 题构成双选组，第二项优势为模块化网格便于功能改造（D）。" }] }
            ]
          },
          {
            id: "rg-2d",
            type: "single-choice",
            questionSubtype: "reading_single",
            qRange: "Question 26",
            typeDescription: "<p>Choose the correct letter, <strong>A, B, C or D</strong>.</p>",
            questions: [
              {
                id: "rq-26",
                qNumber: "26",
                question: "According to Paragraph H, what vision do most structural specialists hold for future tall buildings?",
                options: [
                  { optionNum: "A", option: "Replacing every concrete foundation with treated pine stilts" },
                  { optionNum: "B", option: "Restricting timber towers to rural regions outside metropolitan centers" },
                  { optionNum: "C", option: "Combining concrete podiums, steel bracing, and timber upper floors" },
                  { optionNum: "D", option: "Abandoning metallurgy training in university civil engineering programs" }
                ],
                sentenceIndex: "35-36",
                analyses: [{ labelsOne: "解析", content: "H 段第 1–2 句明确主张混合结构：混凝土裙房、钢支撑与上部木结构结合（C）。" }]
              }
            ]
          }
        ]
      },
      {
        id: "rp-3",
        partNum: "Passage 3",
        label: "Passage 3",
        title: "Acoustic Cartography of Deep-Ocean Trenches",
        subtitle: "Autonomous sonar gliders, substrate backscatter, and governance in abyssal waters",
        partDescription: "Questions 27–40 · Spend about 20 minutes on Passage 3",
        articleJson: p3Article,
        groups: [
          {
            id: "rg-3a",
            type: "contain",
            questionSubtype: "reading_contain",
            qRange: "Questions 27-32",
            typeDescription: "<p>Passage 3 has eight paragraphs, A–H. Which paragraph contains the following information? Choose the correct letter, <strong>A–H</strong>.</p>",
            options: paraLetterOpts,
            questions: [
              { id: "rq-27", qNumber: "27", question: "Why sloping canyon walls used to confuse automated seabed classification software", options: paraLetterOpts, sentenceIndex: "8-9", analyses: [{ labelsOne: "解析", content: "B 段第 4–5 句解释掠射角畸变曾导致算法误判陡峭峡谷壁（B）。" }] },
              { id: "rq-28", qNumber: "28", question: "The discovery of three previously unrecorded deep-sea fish species using non-invasive cameras", options: paraLetterOpts, sentenceIndex: "13-14", analyses: [{ labelsOne: "解析", content: "C 段第 4–5 句记录在克马德克海沟发现三种透明狮子鱼（C）。" }] },
              { id: "rq-29", qNumber: "29", question: "How fluctuating water layers can make flat seabed plains look artificially curved", options: paraLetterOpts, sentenceIndex: "16-18", analyses: [{ labelsOne: "解析", content: "D 段第 2–4 句说明未测温跃层弯折声线造成盆状深度伪影（D）。" }] },
              { id: "rq-30", qNumber: "30", question: "An acoustic warning that preceded damage to an undersea communications line", options: paraLetterOpts, sentenceIndex: "22", analyses: [{ labelsOne: "解析", content: "E 段第 3 句提到智利北部监听站提前 20 分钟探测到切断海缆的浊流（E）。" }] },
              { id: "rq-31", qNumber: "31", question: "A proposed compromise dividing commercial mineral data from public habitat maps", options: paraLetterOpts, sentenceIndex: "29", analyses: [{ labelsOne: "解析", content: "F 段第 5 句给出区分商业矿产数据与公开生境图层的折中框架（F）。" }] },
              { id: "rq-32", qNumber: "32", question: "Underwater docking trials that achieved high reliability despite shifting bottom currents", options: paraLetterOpts, sentenceIndex: "34", analyses: [{ labelsOne: "解析", content: "G 段第 5 句指出蒙特雷峡谷试验对接成功率达 92%（G）。" }] }
            ]
          },
          {
            id: "rg-3b",
            type: "single-choice",
            questionSubtype: "reading_judgment",
            optionLayoutHorizontal: true,
            qRange: "Questions 33-36",
            typeDescription: "<p>Do the following statements agree with the claims of the writer in Passage 3? Choose <strong>YES</strong>, <strong>NO</strong>, or <strong>NOT GIVEN</strong>.</p>",
            questions: [
              { id: "rq-33", qNumber: "33", question: "Hull-mounted shipboard sonar struggles to capture fine geological details at trench depths.", options: ynngOpts, sentenceIndex: "2", analyses: [{ labelsOne: "解析", content: "A 段第 3 句说明船载多波束在极深海域会模糊细脊与热液烟囱（YES）。" }] },
              { id: "rq-34", qNumber: "34", question: "Soft pelagic ooze produces sharper high-frequency sonar reflections than hard basalt.", options: ynngOpts, sentenceIndex: "6", analyses: [{ labelsOne: "解析", content: "B 段第 2 句指出硬玄武岩强烈散射、软沉积吸收能量，与题干相反（NO）。" }] },
              { id: "rq-35", qNumber: "35", question: "Every submarine cable operator is legally obliged to share acoustic whale alerts worldwide.", options: ynngOpts, sentenceIndex: "23-24", analyses: [{ labelsOne: "解析", content: "E 段仅提到企业合资预警和暂停声呐，未提全球法律强制共享义务（NOT GIVEN）。" }] },
              { id: "rq-36", qNumber: "36", question: "Mapping deep trenches highlights how slowly abyssal ecosystems operate compared with industrial projects.", options: ynngOpts, sentenceIndex: "39", analyses: [{ labelsOne: "解析", content: "H 段末句直接呼应这一结论（YES）。" }] }
            ]
          },
          {
            id: "rg-3c",
            type: "fill-in-the-blank",
            questionSubtype: "reading_table",
            qRange: "Questions 37-40",
            typeDescription: "<p>Complete the technical notes below. Choose <strong>ONE WORD ONLY</strong> from Passage 3 for each answer.</p>",
            title2: "Deep-Trench Survey Systems",
            contentHtml:
              "<table><tbody>" +
              "<tr><th>Navigation</th><td>Untethered gliders rely on inertial <input placeholder=\"37\"> calibrated against seabed acoustic beacons.</td></tr>" +
              "<tr><th>Calibration</th><td>Ships release expendable <input placeholder=\"38\"> every six hours to measure temperature and salinity layers.</td></tr>" +
              "<tr><th>Power</th><td>Battery packs sit inside <input placeholder=\"39\"> spheres built to survive six hundred atmospheres.</td></tr>" +
              "<tr><th>Forecasting</th><td>Detailed ridge topography sharpens coastal <input placeholder=\"40\"> propagation warnings.</td></tr>" +
              "</tbody></table>",
            questions: [
              { id: "rq-37", qNumber: "37", sentenceIndex: "4", analyses: [{ labelsOne: "解析", content: "A 段第 5 句提到 inertial **gyroscopes**。" }] },
              { id: "rq-38", qNumber: "38", sentenceIndex: "17", analyses: [{ labelsOne: "解析", content: "D 段第 3 句提到 expendable conductivity-temperature-depth **probes**。" }] },
              { id: "rq-39", qNumber: "39", sentenceIndex: "31", analyses: [{ labelsOne: "解析", content: "G 段第 2 句指出电池封装在 **titanium** spheres 或充油囊中。" }] },
              { id: "rq-40", qNumber: "40", sentenceIndex: "37", analyses: [{ labelsOne: "解析", content: "H 段第 3 句指出精细海沟模型可改善 **tsunami** 传播预警。" }] }
            ]
          }
        ]
      }
    ]
  };

  const translationsByPart = {
    "rp-1": makeTranslations(p1Article, "【P1】"),
    "rp-2": makeTranslations(p2Article, "【P2】"),
    "rp-3": makeTranslations(p3Article, "【P3】")
  };

  return { exam, answerKey, translationsByPart };
}

export function gradeReadingSubmission(exam, answerKey, submission, resultId) {
  const submittedAnswers = new Map();
  const submittedBookmarks = new Map();
  for (const p of submission.parts || []) {
    for (const g of p.groups || []) {
      for (const q of g.questions || []) {
        const n = String(q.qNumber);
        submittedAnswers.set(n, String(q.userAnswer ?? "").trim());
        submittedBookmarks.set(n, Boolean(q.bookmarked));
      }
    }
  }

  let correctCount = 0;
  let totalCount = 0;
  const details = [];

  const gradedParts = exam.parts.map((p) => ({
    ...p,
    groups: p.groups.map((g) => {
      // Handle multiple-choice pair order-independently just like IELTS grading
      const isMulti = g.type === "multiple-choice" && g.questions.length > 1;
      const multiRightSet = isMulti
        ? new Set(g.questions.map((q) => String(answerKey[String(q.qNumber)] || "").trim().toUpperCase()).filter(Boolean))
        : null;
      const usedMulti = new Set();

      return {
        ...g,
        questions: g.questions.map((q) => {
          const n = String(q.qNumber);
          const userAnswer = submittedAnswers.get(n) ?? "";
          const bookmarked = submittedBookmarks.get(n) ?? false;
          const rightAnswer = answerKey[n] ?? null;
          let state = null;
          if (rightAnswer != null) {
            totalCount += 1;
            if (!userAnswer) {
              state = "0";
            } else if (isMulti && multiRightSet) {
              const up = userAnswer.toUpperCase();
              if (multiRightSet.has(up) && !usedMulti.has(up)) {
                usedMulti.add(up);
                state = "1";
                correctCount += 1;
              } else {
                state = "2";
              }
            } else {
              const alts = String(rightAnswer).split("|").map((x) => x.trim().toLowerCase());
              if (alts.includes(userAnswer.toLowerCase())) {
                state = "1";
                correctCount += 1;
              } else {
                state = "2";
              }
            }
          }
          details.push({
            questionId: q.id,
            qNumber: n,
            state,
            userAnswer,
            rightAnswer,
            bookmarked,
            partId: p.id
          });
          return { ...q, userAnswer, rightAnswer, state, bookmarked };
        })
      };
    })
  }));

  const elapsedSeconds = submission.timer?.startedAt
    ? Math.max(1, Math.round((Date.now() - Date.parse(submission.timer.startedAt)) / 1000) - (submission.pausedSeconds || 0))
    : 420;

  return {
    attempt: {
      id: resultId,
      elapsedSeconds,
      correctCount,
      totalCount,
      accuracy: totalCount ? Number((correctCount / totalCount).toFixed(4)) : 0,
      createdAt: new Date().toISOString(),
      submittedAt: new Date().toISOString(),
      unitId: exam.unitId || exam.id,
      channel: "reading"
    },
    parts: gradedParts,
    details,
    annotationSnapshot: submission.annotationSnapshot || { annotations: [] },
    unit: {
      id: exam.unitId || exam.id,
      title: exam.title,
      channel: "reading"
    },
    result: {
      channel: "reading",
      unitId: exam.unitId || exam.id
    }
  };
}
