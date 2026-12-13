export interface Album { id: string; title: string; channel: string; unitCount?: number; entryMode?: string; groupCode?: string; hidden?: boolean; displayOrder?: number; completedUnitCount?: number }
export interface QuestionType { type: string; subtype?: string | null }
export interface UnitRow {
  id: string; title: string; titleZh?: string | null; channel: string; partId?: string; partNo?: string; albumId?: string;
  parts?: { partId: string; partNo: string; questionTypes?: QuestionType[] }[];
  averageAccuracy?: number | null; myAccuracy?: number | null; progressStatus?: string | null; resultId?: string | null; lastAttemptAt?: string | null;
  entryMode?: string; sectionTabKeys?: string[]; sevenDayReportTotal?: number; displayOrder?: number;
}
export interface SectionTab { key: string; label: string; count: number; displayOrder?: number }
export interface AlbumUnits { list: UnitRow[]; sectionTabs?: SectionTab[]; sectionTabMode?: string }

export interface Option { id?: string; optionNum: string; option?: string; optionContent?: string }
export interface Analysis { labelsOne?: string | null; labelsTwo?: string | null; content?: string; displayOrder?: number }
export interface Question {
  id: string; qNumber: string; type?: string; question?: string | null; options?: Option[]; headingParagraphIndex?: string | number | null;
  sentenceIndex?: string | null; analyses?: Analysis[];
  // 解析页
  userAnswer?: string; rightAnswer?: string | null; state?: string | null; bookmarked?: boolean;
}
export interface Group {
  id: string; type: string; questionSubtype?: string | null; qRange?: string; typeDescription?: string | null; description?: string | null;
  title1?: string | null; title2?: string | null; contentHtml?: string | null; image?: string | null; imageUrl?: string | null;
  options?: Option[]; questions: Question[]; questionIds?: string[]; nb?: string | number; reuse?: string | number; optionLayoutHorizontal?: boolean | string;
}
export interface Part {
  id: string; partNum?: string; label?: string; title?: string; subtitle?: string | null; description?: string | null; partDescription?: string | null;
  audioUrl?: string | null; article?: string | null; articleJson?: string | object | null; groups: Group[]; channel?: string;
  partEndCheckAudioEnabled?: boolean; originalUnitId?: string;
}
export interface Exam { id?: string; title?: string; channel: string; parts: Part[] }

export interface Sentence { index: number; text: string; start?: number; end?: number; words?: Word[] }
export interface Word { text: string; start: number; end: number; si: number }
export interface Paragraph { sentences: Sentence[]; label?: string; speaker?: string; start?: number; end?: number }
export interface Article { title?: string; paragraphs: Paragraph[]; timed: boolean }

export interface Annotation {
  type: "highlight" | "note" | "unknown" | "underline" | "wavy"; id: string; partId: string; noteContent?: string; createdAt?: string;
  /** 高亮颜色键（与精读页共用 intensive/study.ts 的 HL_COLORS），缺省为黄 */
  color?: string;
  /** 「不会」：word = 进单词本的词/短语；sentence = 进句库的整句（si 为句号，cardId 为句库卡片 id） */
  ukKind?: "word" | "sentence"; si?: number; cardId?: string;
  rangeInfo: { start: number; end: number; text: string; area: "text" | "question"; rootScope: string };
}
export interface ReviewData {
  attempt: { id: string; elapsedSeconds: number | null; correctCount: number; totalCount: number; accuracy: number; createdAt: string; submittedAt: string; unitId: string; channel: string };
  parts: Part[]; details: { questionId: string; qNumber: string; state: string | null; userAnswer: string; rightAnswer: string | null; bookmarked: boolean; partId: string }[];
  annotationSnapshot?: { annotations?: Annotation[] };
  unit: { id: string; title?: string; titleZh?: string | null; channel?: string };
  result: { channel: string; unitId: string };
}
