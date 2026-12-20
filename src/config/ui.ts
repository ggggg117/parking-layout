/**
 * 画面の動きの定数（基準値ではない）。
 */

export const UI = {
  /** 入力が変わってから探索し直すまでの待ち時間 [ms]（仕様 8） */
  searchDebounceMs: 300,
  /** 計算中・古い結果の配置の不透明度（仕様 8：前の結果を薄く表示する） */
  staleOpacity: 0.4,
  /** 敷地へ地図を寄せるときの余白 [px] と、下に足す編集のツールバーの分 [px] */
  fitPaddingPx: 80,
  fitToolbarPx: 56,
  /** 区画の番号を地図に出すズームの下限 */
  stallLabelMinZoom: 19,
  /** 一度に出す区画の番号の上限（画面に見えている区画だけを出す） */
  stallLabelMax: 400,
  /** 出入口の番号の印の半径 [px]（styles.css の .entrance-handle：22px ＋ 枠 2px） */
  entranceMarkerRadiusPx: 13,
  /** ラベルと印のすき間 [px] */
  labelGapPx: 4,
  /** 辺の長さのラベルの大きさの目安 [px]（1 文字の幅・左右の余白・高さ） */
  edgeLabelCharPx: 7,
  edgeLabelPadPx: 12,
  edgeLabelHeightPx: 20,
  /** 頂点の内角のラベルの大きさの目安 [px]（styles.css の .map-label.angle：11px の文字） */
  angleLabelCharPx: 6.5,
  angleLabelPadPx: 10,
  angleLabelHeightPx: 17,
} as const;
