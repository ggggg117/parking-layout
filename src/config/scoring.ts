/**
 * 評価関数の重み（仕様 7.7、DECISIONS Q6）。
 *
 *   scoreVector = [総台数, −行き止まりの数, −加重和]   （辞書式に比較）
 *   加重和 = walk·平均歩行距離/√敷地面積 + front·(1 − 正面側の割合)
 *          + rowCv·列の台数の変動係数 + accessibleCrossings·車いす区画から入口までの車路の横断数の平均
 *
 * 値は仮の値（仕様に値がない）。設定の画面「5. 設定」で変えられる（DECISIONS M5-8）。TODO: 要確認
 */

export interface ScoringWeights {
  /** 3. 区画から建物入口までの平均歩行距離（√敷地面積で割って正規化） */
  walk: number;
  /** 4. 建物の正面側に面した区画の割合（1 − 割合） */
  front: number;
  /** 5. 列の長さのばらつき（列ごとの台数の変動係数） */
  rowCv: number;
  /** 6. 車いす使用者用区画から入口までの経路が車路を横切る回数の平均（Q6 で新設） */
  accessibleCrossings: number;
}

export const SCORING: ScoringWeights = {
  walk: 1.0,
  front: 0.5,
  rowCv: 0.3,
  accessibleCrossings: 0.5,
};
