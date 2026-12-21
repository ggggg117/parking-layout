/**
 * 図面（DXF）の取り込みの途中の状態（設計書 M7 §4.3）。プロジェクトには「取り込む」（独自の座標の図面は
 * 位置合わせの「確定」）で初めて書き込む。Undo/Redo の対象外。
 */

import { create } from 'zustand';
import type { LengthUnit } from '../config/import';
import type { PlaneZone } from '../domain/types';
import type { Vec2 } from '../geo/vec';
import type { AlignTransform } from '../import/align';
import type { Assignment } from '../import/assign';
import type { ReadResult } from '../import/dxf';
import type { CoordMode } from '../import/placement';
import type { ImportPlan } from '../import/plan';
import type { Basemap } from './uiStore';

/** 単位をどう決めたか */
export type UnitSource = 'header' | 'estimated' | 'unknown' | 'user';

export interface ImportSession {
  fileName: string;
  sizeBytes: number;
  read: ReadResult;
  unit: LengthUnit;
  unitSource: UnitSource;
  /** 縮尺の分母（1/100 なら 100） */
  scaleDen: number;
  coordMode: CoordMode;
  /** 平面直角座標の図面の系 */
  zone: PlaneZone;
  swapXY: boolean;
  layerAssign: Record<string, Assignment>;
  shapeAssign: Record<string, Assignment>;
  selectedShapeId: string | null;
  /** プレビューで強調する、読み込めなかった要素の番号 */
  highlightIssue: number | null;
  /** 置き換えの確認を出している */
  confirming: boolean;
  /** 位置合わせの途中（独自の座標の図面。M7-3）。null ならダイアログ */
  align: AlignSession | null;
}

/** 2 点合わせで次に押す点（d = 図面の点、m = 地図の点） */
export type PickStep = 'idle' | 'd1' | 'm1' | 'd2' | 'm2';

export interface AlignSession {
  /** 位置合わせを始めたときの取り込みの計画。図形は系 plan.targetZone の座標（地図を動かしても変えない） */
  plan: ImportPlan;
  /** 取り込まないものも含めた図面の線（plan と同じ置き方。薄く出し、2 点合わせで頂点に吸い付ける） */
  context: Vec2[][];
  transform: AlignTransform;
  /** 2 点合わせの途中。点は、図面の点は位置合わせ前の座標、地図の点は系 plan.targetZone の座標 */
  pick: { step: PickStep; d1: Vec2 | null; m1: Vec2 | null; d2: Vec2 | null };
  /** 最後の 2 点合わせの、地図上の距離 ÷ 図面の距離 */
  ratio: number | null;
  /** 頂点の近くを押さなかったなど、2 点合わせの操作の知らせ */
  pickNote: string | null;
  /** 位置合わせの前の背景地図（終わったら戻す） */
  prevBasemap: Basemap;
}

export interface ImportState {
  session: ImportSession | null;
  open: (s: ImportSession) => void;
  close: () => void;
  update: (patch: Partial<ImportSession>) => void;
  setLayerAssign: (layer: string, a: Assignment) => void;
  setShapeAssign: (id: string, a: Assignment) => void;
  /** 位置合わせの状態を変える（位置合わせの途中でなければ何もしない） */
  updateAlign: (patch: Partial<AlignSession>) => void;
}

export const useImportStore = create<ImportState>()((set) => ({
  session: null,
  open: (session) => set({ session }),
  close: () => set({ session: null }),
  update: (patch) => set((st) => (st.session ? { session: { ...st.session, ...patch } } : {})),
  updateAlign: (patch) =>
    set((st) =>
      st.session?.align
        ? { session: { ...st.session, align: { ...st.session.align, ...patch } } }
        : {},
    ),
  setLayerAssign: (layer, a) =>
    set((st) =>
      st.session
        ? {
            session: {
              ...st.session,
              layerAssign: { ...st.session.layerAssign, [layer]: a },
              confirming: false,
            },
          }
        : {},
    ),
  setShapeAssign: (id, a) =>
    set((st) =>
      st.session
        ? {
            session: {
              ...st.session,
              shapeAssign: { ...st.session.shapeAssign, [id]: a },
              confirming: false,
            },
          }
        : {},
    ),
}));
