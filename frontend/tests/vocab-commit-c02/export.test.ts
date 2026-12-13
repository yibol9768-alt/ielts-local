// @vitest-environment jsdom
// C02 商业级词汇导出与 CSV 注入防护单测（含 Anki CSV、Anki TSV、Markdown 讲义与 VocabWords.vue 导出交互）
import { createApp, h, nextTick } from "vue";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildVocabAnkiTsv,
  buildVocabCsv,
  buildVocabMarkdown,
  escapeCsvCell,
  escapeTsvCell,
  makeExportFilename,
  sanitizeCsvFormula,
  UTF8_BOM,
  type VocabExportItem
} from "@/lib/vocab/export";
import type { Entry } from "@/lib/vocab/store";

const sampleEntries: Entry[] = [
  {
    id: "v-almond",
    headword: "almond",
    phonetic: "ˈɑːmənd",
    senses: [
      { partOfSpeech: "n", zh: "杏仁；扁桃仁", ieltsCommon: true },
      { partOfSpeech: "adj", zh: "杏仁形的" }
    ],
    examples: [
      { id: "ex1", en: "She added roasted almonds to the salad.", zh: "她在沙拉里加了烤杏仁。" }
    ],
    mnemonic: { text: "al + mond：联想“圆圆的杏仁”" },
    collocations: [{ en: "almond milk", zh: "杏仁奶" }],
    ielts: { rank: 120, level: "Band 6.5" }
  },
  {
    id: "v-formula",
    headword: "=CMD|'/C calc'!A0",
    phonetic: "ˈfɔːmjələ",
    senses: [{ partOfSpeech: "n", zh: "+SUM(A1:A2), \"危险\"释义" }],
    examples: [{ id: "ex2", en: "-2+3=1 | pipe test\nsecond line", zh: "@HYPERLINK(\"http://evil\")" }],
    mnemonic: { text: "\t=1+1 助记" }
  }
];

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("C02 词汇导出格式与 CSV 公式注入防护", () => {
  it("sanitizeCsvFormula / escapeCsvCell 防御 = + - @ 制表符 回车与前导空格公式注入", () => {
    expect(sanitizeCsvFormula("=SUM(A1:A10)")).toBe("'=SUM(A1:A10)");
    expect(sanitizeCsvFormula("+1+1")).toBe("'+1+1");
    expect(sanitizeCsvFormula("-2+3")).toBe("'-2+3");
    expect(sanitizeCsvFormula("@SUM(1+1)")).toBe("'@SUM(1+1)");
    expect(sanitizeCsvFormula("\t=1+1")).toBe("'\t=1+1");
    expect(sanitizeCsvFormula("  =HYPERLINK(\"http://x\")")).toBe("'  =HYPERLINK(\"http://x\")");
    // 正常单词与音标不被误伤
    expect(sanitizeCsvFormula("almond")).toBe("almond");
    expect(sanitizeCsvFormula("/ˈɑːmənd/")).toBe("/ˈɑːmənd/");
    // RFC 4180 引号和逗号转义
    expect(escapeCsvCell('a, "b"\nc')).toBe('"a, ""b""\nc"');
    expect(escapeCsvCell('=1+1, "quote"')).toBe('"\'=1+1, ""quote"""');
  });

  it("buildVocabCsv 生成带 UTF-8 BOM 的 Anki/Excel CSV，字段完整且中和恶意公式", () => {
    const items: VocabExportItem[] = [
      { word: "almond", entry: sampleEntries[0], statusLabel: "学习中", wrongLabel: "答错 2 次" },
      { word: "=CMD|'/C calc'!A0", entry: sampleEntries[1], statusLabel: "未学" }
    ];
    const csv = buildVocabCsv(items, { title: "错词本", bookTitle: "雅思核心词", scopeKey: "wrong" });
    expect(csv.startsWith(UTF8_BOM)).toBe(true);
    const body = csv.slice(UTF8_BOM.length).trim().split("\r\n");
    expect(body[0]).toBe("Word,Phonetic,Meaning,Example,Mnemonic,Tags");
    expect(body[1]).toContain("almond,/ˈɑːmənd/,");
    expect(body[1]).toContain("n. 杏仁；扁桃仁（雅思常考）");
    expect(body[1]).toContain("She added roasted almonds to the salad.");
    expect(body[1]).toContain("al + mond");
    expect(body[1]).toContain("IELTS ielts::错词本 book::雅思核心词 level::Band_6.5 学习中 错词");

    // 恶意公式行每个单元格都已被单引号中和
    const dangerRow = csv.slice(csv.indexOf("'=CMD"));
    expect(dangerRow.startsWith("'=CMD")).toBe(true);
    expect(csv).not.toMatch(/\r\n[=+\-@]/);
    expect(escapeTsvCell("=1+1\tcol2\nline2")).toBe("'=1+1 col2 ; line2");
  });

  it("buildVocabAnkiTsv 生成带 Anki 元头与 UTF-8 BOM 的 6 列制表符文件", () => {
    const items: VocabExportItem[] = [
      { word: "almond", entry: sampleEntries[0], statusLabel: "掌握" },
      { word: "=CMD|'/C calc'!A0", entry: sampleEntries[1], statusLabel: "未学" }
    ];
    const tsv = buildVocabAnkiTsv(items, { title: "已掌握", bookTitle: "核心词书", scopeKey: "mastered" });
    expect(tsv.startsWith(UTF8_BOM)).toBe(true);
    const lines = tsv.slice(UTF8_BOM.length).trim().split("\n");
    expect(lines[0]).toBe("#separator:tab");
    expect(lines[1]).toBe("#html:false");
    expect(lines[2]).toBe("#tags column:6");
    expect(lines[3]).toBe("#columns:Word\tPhonetic\tMeaning\tExample\tMnemonic\tTags");
    // 每条卡片严格 6 列（5 个 Tab），换行已折叠
    const row1 = lines[4].split("\t");
    const row2 = lines[5].split("\t");
    expect(row1).toHaveLength(6);
    expect(row2).toHaveLength(6);
    expect(row1[0]).toBe("almond");
    expect(row2[0].startsWith("'=CMD")).toBe(true);
    expect(row2[3]).not.toContain("\n");
  });

  it("buildVocabMarkdown 生成排版清晰的 Notion/Obsidian 学习讲义（转义表格竖线，支持精读出处）", () => {
    const items: VocabExportItem[] = [
      {
        word: "almond",
        entry: sampleEntries[0],
        statusLabel: "学习中",
        wrongLabel: "答错 1 次",
        star: { at: "2026-12-12T00:00:00Z", word: "almond", source: { title: "C18 T1 P1", text: "Almonds thrive in dry climates." } }
      },
      { word: "pipe|word", entry: sampleEntries[1], statusLabel: "未学" }
    ];
    const md = buildVocabMarkdown(items, {
      title: "生词本",
      bookTitle: "雅思核心词",
      scopeKey: "star",
      exportedAt: new Date("2026-12-12T08:00:00Z")
    });
    expect(md).toContain("# 雅思词汇学习讲义 · 生词本");
    expect(md).toContain("词书：雅思核心词");
    expect(md).toContain("共 2 词");
    expect(md).toContain("## 速查总表");
    expect(md).toContain("## 逐词精讲");
    expect(md).toContain("### 1. almond `/ˈɑːmənd/`");
    expect(md).toContain("`雅思常考`");
    expect(md).toContain("> She added roasted almonds to the salad.");
    expect(md).toContain("**常用搭配**：**almond milk**（杏仁奶）");
    expect(md).toContain("**精读出处**（C18 T1 P1）");
    // 表格单元格中的竖线被转义，避免破坏 Markdown 表格列
    expect(md).toContain("\\|");
    expect(makeExportFilename("wrong", "csv", new Date("2026-12-12T08:00:00Z"))).toBe("ielts-vocab-wrong-2026-12-12.csv");
    expect(makeExportFilename("star", "anki-tsv", new Date("2026-12-12T08:00:00Z"))).toBe("ielts-vocab-star-2026-12-12.tsv");
    expect(makeExportFilename("mastered", "markdown", new Date("2026-12-12T08:00:00Z"))).toBe("ielts-vocab-mastered-2026-12-12.md");
  });

  it("VocabWords.vue 按当前筛选（全部词书/生词本/错词本/已掌握）一键导出触发下载", async () => {
    vi.resetModules();
    const store = await import("@/lib/vocab/store");
    const VocabWords = (await import("@/views/VocabWords.vue")).default;

    // 预置内存词书、生词、错词与已掌握数据（阻止真实网络加载）
    store.vs.loaded = true;
    store.vs.books = [{
      packId: "bk-1",
      version: "1.0.0",
      enabled: true,
      vocabVersion: 2,
      book: { id: "bk-1", title: "测试核心词", entryCount: 2 }
    }];
    store.vs.settings.book = "bk-1";
    store.vs.entries["bk-1"] = [sampleEntries[0], { ...sampleEntries[1], id: "v-beacon", headword: "beacon", senses: [{ partOfSpeech: "n", zh: "灯塔" }] }];
    store.vs.byId = Object.fromEntries(store.vs.entries["bk-1"].map((e) => [e.id, e]));
    store.vs.cards = {
      "v-almond": { id: "v-almond", book: "bk-1", s: 3, d: 5, reps: 2, lapses: 1, state: 2, due: new Date().toISOString(), last: new Date().toISOString(), wrong: 2 },
      "v-beacon": { id: "v-beacon", book: "bk-1", s: 30, d: 4, reps: 5, lapses: 0, state: 2, due: new Date(Date.now() + 86400000).toISOString(), last: new Date().toISOString() }
    };
    store.vs.stars = { "v-almond": { at: "2026-12-12T00:00:00Z", word: "almond" } };
    store.vs.stamp++;
    store.vs.cardsRev++;

    const downloaded: Array<{ download: string; href: string }> = [];
    const blobStore = new Map<string, Blob>();
    const origCreateObjectURL = (URL as any).createObjectURL;
    const origRevokeObjectURL = (URL as any).revokeObjectURL;
    (URL as any).createObjectURL = (b: any) => {
      const u = `blob:test-${blobStore.size}`;
      blobStore.set(u, b);
      return u;
    };
    (URL as any).revokeObjectURL = () => {};
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      downloaded.push({ download: this.download, href: this.href });
    });
    const readBlobBytes = (b: Blob) => new Promise<Uint8Array>((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(new Uint8Array(fr.result as ArrayBuffer));
      fr.onerror = () => reject(fr.error);
      fr.readAsArrayBuffer(b);
    });

    const host = document.createElement("div");
    document.body.appendChild(host);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/vocab", component: { render: () => h("div", "home") } },
        { path: "/vocab/words", component: VocabWords }
      ]
    });
    await router.push("/vocab/words?tab=wrong");
    await router.isReady();
    const app = createApp({ render: () => h(RouterView) });
    app.use(router);
    app.mount(host);
    await nextTick();

    const exportBtn = host.querySelector<HTMLButtonElement>("button.vw-export-btn")!;
    expect(exportBtn).toBeTruthy();
    expect(exportBtn.disabled).toBe(false);
    expect(exportBtn.textContent).toContain("1");

    exportBtn.click();
    await nextTick();
    const opts = [...host.querySelectorAll<HTMLButtonElement>("button.vw-export-opt")];
    expect(opts).toHaveLength(3);
    opts[0].click(); // CSV
    await nextTick();

    exportBtn.click();
    await nextTick();
    host.querySelectorAll<HTMLButtonElement>("button.vw-export-opt")[2].click(); // Markdown
    await nextTick();

    expect(downloaded).toHaveLength(2);
    expect(downloaded[0].download).toMatch(/^ielts-vocab-wrong-.*\.csv$/);
    expect(downloaded[1].download).toMatch(/^ielts-vocab-wrong-.*\.md$/);

    const csvBytes = await readBlobBytes(blobStore.get("blob:test-0")!);
    expect(Array.from(csvBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const csvText = new TextDecoder("utf-8", { ignoreBOM: true }).decode(csvBytes);
    expect(csvText.startsWith(UTF8_BOM)).toBe(true);
    expect(csvText).toContain("almond");
    expect(csvText).not.toContain("beacon");

    const mdBytes = await readBlobBytes(blobStore.get("blob:test-1")!);
    const mdText = new TextDecoder("utf-8").decode(mdBytes);
    expect(mdText).toContain("# 雅思词汇学习讲义 · 错词本");
    expect(mdText).toContain("almond");

    (URL as any).createObjectURL = origCreateObjectURL;
    (URL as any).revokeObjectURL = origRevokeObjectURL;
    app.unmount();
    host.remove();
  });
});
