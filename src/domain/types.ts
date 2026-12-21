/**
 * ドメイン型（仕様 §3 をベースに、設計書 §3.1 と DECISIONS.md の変更を反映）。
 *
 * 座標はすべて平面直角座標系（JGD2011）の m。x = 東、y = 北（測量の X/Y とは逆）。
 */

import type { Vec2 } from '../geo/vec';

export type { Vec2 };

/** 頂点列。閉じない（最後の頂点と最初の頂点を重ねない）。外周は反時計回り、穴は時計回り。 */
export type Ring = Vec2[];

export type PolygonM = { outer: Ring; holes: Ring[] };

/** 平面直角座標系の系番号（1〜19）。EPSG コード = 6668 + 系番号 */
export type PlaneZone =
  1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19;

export interface Site {
  id: string;
  boundary: PolygonM;
  /** 道路に接する辺の index。辺 i は頂点 i → 頂点 i+1（最後の辺は最後の頂点 → 頂点 0） */
  roadEdges: number[];
  /**
   * 手動で「交差点」の印を付けた頂点の index（出入口の角の判定に使う）。
   * 道路の辺どうしが接する頂点（角地の角）は、印がなくても角とみなす（domain/entrance.ts）。
   */
  intersectionVertices: number[];
  setbackM: number;
  /** 名前は仕様のまま。値は系番号（1〜19）で、EPSG コードではない */
  epsgZone: PlaneZone;
}

export type BuildingSide = 'front' | 'back' | 'left' | 'right';

/** 面ごとの値（正面・背面・左・右） */
export type PerSide<T> = Record<BuildingSide, T>;

/** 建物の入口：外形の辺 edgeIndex の上の点（t は 0〜1、辺の始点が 0） */
export interface BuildingEntrance {
  edgeIndex: number;
  t: number;
}

/**
 * 建物の外形（DECISIONS M7-C）。ローカル座標は center が原点、回転前（rotationDeg = 0 のときの向き）。
 *   - rect：プリセット・数値入力の長方形。widthM はローカル x 方向、depthM はローカル y 方向の長さ。
 *     頂点 0 は (−w/2, −d/2) で反時計回り。辺 0 が −y 側、1 が +x 側、2 が +y 側、3 が −x 側
 *   - polygon：図面などから取り込んだ多角形（反時計回り、穴なし、自己交差なし）
 */
export type BuildingShape =
  { kind: 'rect'; widthM: number; depthM: number } | { kind: 'polygon'; outline: Ring };

/**
 * 建物。center は移動・回転の中心（平面直角座標）、rotationDeg は東から反時計回り（ローカル x 軸の向き）。
 * 入口は外形の辺の上の点。歩行帯の面は入口のある辺を正面として決める（DECISIONS M7-B・M7-C。
 * domain/building.ts の buildingEdgeSides）
 */
export interface Building {
  center: Vec2;
  rotationDeg: number;
  shape: BuildingShape;
  entrance: BuildingEntrance;
  /** 面ごとの歩行帯の幅 [m]（建物の外側へ取る） */
  walkwayM: PerSide<number>;
}

export interface Entrance {
  id: string;
  edgeIndex: number;
  /** 辺上の位置（0〜1）。辺の始点が 0 */
  t: number;
  widthM: number;
  kind: 'in' | 'out' | 'both';
}

export interface Exclusion {
  id: string;
  polygon: Ring;
}

export type StallKind = 'standard' | 'kei' | 'accessible';
export type StallAngle = 90 | 60 | 45;

export interface Stall {
  id: string;
  kind: StallKind;
  /** 4 頂点。角度付きの場合は前辺の幅 P・奥行き D の平行四辺形（DECISIONS Q4） */
  polygon: Ring;
  angleDeg: StallAngle;
  /** 面している車路 */
  aisleId: string;
  /** 属する列（7.6 の詰め直しと 7.7 の列の長さのばらつきに使う） */
  rowId: string;
  number: number;
  /** 手動で編集した区画 */
  locked: boolean;
}

export type AisleKind = 'main' | 'cross' | 'connector';

export interface Aisle {
  id: string;
  kind: AisleKind;
  centerline: Vec2[];
  widthM: number;
  oneWay: boolean;
  /** 一方通行の向き。centerline の順方向が 1 */
  direction?: 1 | -1;
}

export type CrossAisleMode = 'none' | 'oneEnd' | 'both';

export interface CandidateParams {
  /** 0 <= axisDeg < 180 */
  axisDeg: number;
  offsetM: number;
  stallAngleDeg: StallAngle;
  crossAisleMode: CrossAisleMode;
}

export type WarningCode =
  | 'AISLE_BELOW_LEGAL_MIN'
  | 'CONNECTOR_NARROWED'
  | 'ENTRANCE_NARROWED'
  | 'SHARED_PASSAGE_NARROW'
  | 'UNREACHABLE_REMOVED'
  | 'ISLAND_UNREACHABLE'
  | 'PARKING_ACT_TECH_STANDARD'
  | 'PARKING_ACT_NOTIFICATION'
  | 'ENTRANCE_NEAR_CORNER'
  | 'DEAD_END_FIXED'
  | 'TURNING_CUT'
  | 'ACCESSIBLE_SHORTFALL'
  | 'LOCKED_STALL_ORPHAN'
  | 'ONE_WAY_UNSOLVABLE'
  // M4 で追加：出入口から車路まで通路を通せない
  | 'ENTRANCE_UNCONNECTED'
  // M4 で追加：入口または出口として使える出入口がない
  | 'ENTRANCE_DIRECTION_MISSING'
  | 'ZONE_AUTO_FALLBACK'
  | 'PDF_SCALE_NOT_FIT'
  // M2 で追加（入力の確認）
  | 'NO_ROAD_EDGE'
  | 'NO_ENTRANCE'
  | 'BUILDING_OUTSIDE_SITE'
  | 'BUILDABLE_EMPTY'
  | 'FRAGMENTS_DROPPED'
  // M5 で追加（手動編集）：区画の寸法が種類の寸法に足りない
  | 'STALL_TOO_SMALL'
  // M5 で追加（手動編集）：軽自動車の区画が上限の割合を超える
  | 'KEI_RATIO_EXCEEDED';

export interface Warning {
  code: WarningCode;
  severity: 'info' | 'warn' | 'error';
  /** 表示用の日本語 */
  message: string;
  /** 地図上で強調する区画・車路の id */
  targetIds?: string[];
}

export interface Metrics {
  total: number;
  standard: number;
  kei: number;
  accessible: number;
  siteAreaM2: number;
  buildingAreaM2: number;
  /** 区画 ∪ 車路（主車路・横断車路・コネクタ）の面積 */
  parkingAreaM2: number;
  /** parkingAreaM2 ÷ 総台数 */
  m2PerStall: number;
  /** parkingAreaM2 ÷ 敷地面積（駐車場の占有率。建蔽率ではない） */
  coverageRatio: number;
  deadEndCount: number;
  maxWalkToEntranceM: number;
}

export interface LayoutResult {
  id: string;
  stalls: Stall[];
  aisles: Aisle[];
  /** 出入口と車路をつなぐ通路 */
  connectors: Aisle[];
  axisDeg: number;
  offsetM: number;
  stallAngleDeg: StallAngle;
  crossAisleMode: CrossAisleMode;
  turnarounds: Ring[];
  cornerCuts: Ring[];
  metrics: Metrics;
  warnings: Warning[];
  /** 辞書式に比較するベクトル（DECISIONS Q6） */
  scoreVector: number[];
  /** 表示用の数値 */
  score: number;
  /** 手動編集を反映した案（layout/edits.ts の applyEdits） */
  edited?: boolean;
}
