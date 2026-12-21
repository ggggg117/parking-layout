/**
 * DXF の読み込みの型（設計書 M7 §3）。座標はことわりがなければ、図面の座標に単位の長さを掛けた m。
 */

import type { Ring } from '../../domain/types';
import type { Vec2 } from '../../geo/vec';

/** 元の要素（読み込めなかった要素の一覧と、図形ごとの割り当てに使う） */
export interface SourceRef {
  /** 要素の種類（LINE・LWPOLYLINE など） */
  type: string;
  /** 元のファイルの行番号（要素の始まりの「0」の行。1 から数える） */
  line: number;
  /** ブロックの中の要素なら、入れた INSERT の行番号（外側から順に） */
  insertLines: number[];
  /** ファイルの中で一意のキー（INSERT の行番号と配列の位置、要素の行番号をつないだもの） */
  key: string;
}

/** 線（LINE・ARC は閉じない。CIRCLE・閉じた LWPOLYLINE は閉じる） */
export interface PolylinePrim {
  layer: string;
  points: Vec2[];
  closed: boolean;
  source: SourceRef;
}

/** 文字（プレビューに薄く出すだけ） */
export interface TextPrim {
  layer: string;
  text: string;
  at: Vec2;
  /** 文字の高さ [m] */
  heightM: number;
  /** 東から反時計回り [deg] */
  rotationDeg: number;
}

export type IssueReason =
  | 'unsupported'
  | 'extrusion'
  | 'polyline3d'
  | 'paper-space'
  | 'block-missing'
  | 'block-cycle'
  | 'block-depth'
  | 'xref'
  | 'bad-value'
  | 'too-many'
  | 'open'
  | 'branch'
  | 'overlap'
  | 'self-intersect'
  | 'zero-area';

/** 読み込めなかった要素（線の連なりの不具合では、連なりに含まれる要素をまとめて 1 件） */
export interface ImportIssue {
  reason: IssueReason;
  layer: string;
  sources: SourceRef[];
  /** プレビューで強調する線 */
  paths: Vec2[][];
  /** プレビューで印を付ける点（分岐の点・閉じていない端など） */
  marks: Vec2[];
  /** 閉じていない連なりの、端と端の隙間 [m] */
  gapM?: number;
}

/** 取り込める閉じた図形 */
export interface DrawingShape {
  /** 図形ごとの割り当てのキー（元の要素のキーのうち最小のもの） */
  id: string;
  layer: string;
  /** 反時計回り、穴なし、自己交差なし */
  ring: Ring;
  areaM2: number;
  sources: SourceRef[];
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
