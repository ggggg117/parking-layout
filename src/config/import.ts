/**
 * 図面（DXF）の読み込みの決め事（法規の基準値ではない。設計書 M7 §3、DECISIONS M7-E〜J）。
 */

export type LengthUnit = 'mm' | 'cm' | 'm';

export interface ImportParams {
  /** 端点を同じ点とみなす距離 [m]（§3.4）。閉じた図形の始点と終点、重なった頂点にも使う */
  joinTolM: number;
  /** 円弧を折れ線にするときの、弦と円弧の最大の隙間（弦の高さ）の上限 [m]（§3.3） */
  arcChordHeightM: number;
  /** 1 つの円弧（円）を分ける数の上限（大きすぎる円で頂点が増えすぎないように） */
  arcMaxSegments: number;
  /** 円を分ける数の下限 */
  circleMinSegments: number;
  /** ブロックの入れ子の段数の上限（§3.2） */
  insertMaxDepth: number;
  /** 読む線・文字の数の上限（大きな配列の INSERT などで止まらないように） */
  maxPrimitives: number;
  /** 面積がないとみなす面積 [m²]（§3.5） */
  zeroAreaM2: number;
  /** 単位の判断に使う「敷地らしい大きさ」：いちばん大きい図形の長い辺 [m]（§3.6） */
  siteSizeMinM: number;
  siteSizeMaxM: number;
  /** 単位を判断するときに試す順（Jw_cad・AutoCAD の図面は mm が多いので mm から） */
  unitTryOrder: readonly LengthUnit[];
  /** 選べる単位と、1 単位の長さ [m] */
  metersPerUnit: Readonly<Record<LengthUnit, number>>;
  /** $INSUNITS の値と単位（mm・cm・m 以外は「確かめてもらう」扱い） */
  insunits: Readonly<Record<number, LengthUnit>>;
  /** 選べる縮尺の分母（DECISIONS M7-F。既定値は 1） */
  scaleDenominators: readonly number[];
  /** 図形の中心が原点からこの距離以上なら、平面直角座標の図面と見なす [m]（§6「数 km 以上」） */
  planeMinOffsetM: number;
  /**
   * 平面直角座標の東西の範囲の目安 [m]（系の原点の子午線から。DECISIONS M7-G）。
   * そのまま置くとこれを超え、X・Y を入れ替えると入る場合は、入れ替えを示す
   */
  zoneMaxEastM: number;
  /**
   * X・Y を入れ替えると今の敷地（なければ地図の中心）にこの割合以下の距離まで近づく場合は、入れ替えを示す
   */
  swapCloserRatio: number;
  /** これより大きいファイルは、時間がかかることを知らせる [byte]（§9-6） */
  largeFileBytes: number;
  /**
   * 2 点合わせ（M7-3）：地図上の 2 点の距離と図面の 2 点の距離の比が、1 からこの割合より離れていたら
   * 「単位か縮尺が違う可能性があります」と知らせる（DECISIONS M7-H）
   */
  alignScaleWarnRatio: number;
  /** 2 点合わせで、図面の点を図形の頂点に吸い付ける距離 [px]（画面上） */
  alignSnapPx: number;
  /** 位置合わせの回転のハンドルを、図形のいちばん遠い頂点からこの割合と距離 [m] の大きいほうだけ外に置く */
  alignHandleGapRatio: number;
  alignHandleMinGapM: number;
  /** 確定するときに系を換える場合、向きを求めるために使う長さ [m] */
  alignRezoneProbeM: number;
  /** 位置合わせのとき、使わない線を薄く出す点の数の上限（多すぎる図面では出さない。動かすたびに描き直すため） */
  alignContextMaxPoints: number;
  /**
   * レイヤーの名前から割り当ての初期値を決める言葉（大文字・小文字を区別しない。上から順に調べる）。
   * どれにも当たらないレイヤーは「使わない」
   */
  layerKeywords: ReadonlyArray<{
    assign: 'exclusion' | 'building' | 'site';
    words: readonly string[];
  }>;
}

export const IMPORT: ImportParams = {
  joinTolM: 0.001,
  arcChordHeightM: 0.001,
  arcMaxSegments: 4096,
  circleMinSegments: 16,
  insertMaxDepth: 16,
  maxPrimitives: 200_000,
  zeroAreaM2: 1e-4,
  siteSizeMinM: 5,
  siteSizeMaxM: 2000,
  unitTryOrder: ['mm', 'm', 'cm'],
  metersPerUnit: { mm: 0.001, cm: 0.01, m: 1 },
  insunits: { 4: 'mm', 5: 'cm', 6: 'm' },
  scaleDenominators: [1, 50, 100, 200, 250, 300, 500, 600, 1000],
  planeMinOffsetM: 2000,
  zoneMaxEastM: 200_000,
  swapCloserRatio: 0.25,
  largeFileBytes: 20 * 1024 * 1024,
  alignScaleWarnRatio: 0.01,
  alignSnapPx: 24,
  alignHandleGapRatio: 0.15,
  alignHandleMinGapM: 3,
  alignRezoneProbeM: 100,
  alignContextMaxPoints: 20_000,
  layerKeywords: [
    { assign: 'exclusion', words: ['植栽', '緑', '設備', 'キュービクル', 'PLANT', 'GREEN'] },
    { assign: 'building', words: ['建物', 'BLDG', 'BUILDING'] },
    { assign: 'site', words: ['敷地', '境界', 'SITE', 'BOUNDARY'] },
  ],
};
