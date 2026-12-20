/**
 * 画面の動きの定数（基準値ではない）。
 */

export const UI = {
  /** 入力が変わってから探索し直すまでの待ち時間 [ms]（仕様 8） */
  searchDebounceMs: 300,
  /** 計算中・古い結果の配置の不透明度（仕様 8：前の結果を薄く表示する） */
  staleOpacity: 0.4,
  /** 区画の番号を地図に出すズームの下限 */
  stallLabelMinZoom: 19,
  /** 一度に出す区画の番号の上限（画面に見えている区画だけを出す） */
  stallLabelMax: 400,
} as const;
