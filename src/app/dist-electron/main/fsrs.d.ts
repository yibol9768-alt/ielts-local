export declare const RETENTION = 0.9;
export type Rating = 1 | 2 | 3 | 4;
export interface Card {
    id: string;
    book: string;
    s: number;
    d: number;
    reps: number;
    lapses: number;
    state: 0 | 1 | 2 | 3;
    due: string;
    last: string | null;
    mastered?: boolean;
    addedAt?: string;
    learnedAt?: string;
    /** 客观答错次数（选错、拼错）；自评“不认识”另记 unsure，两者都不由 FSRS 评分推算 */
    wrong?: number;
    unsure?: number;
}
export declare function retrievability(days: number, s: number): number;
export declare function intervalDays(s: number, r?: number): number;
export declare function newCard(id: string, book: string, now?: number): Card;
export declare function elapsedDays(c: Card, now?: number): number;
export declare function review(c: Card, g: Rating, now?: number): Card;
/** 一个词“掌握”的口径：稳定性 ≥ 21 天，或已斩 */
export declare const isMastered: (c?: Card) => boolean;
