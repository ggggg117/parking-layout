/**
 * 図面（DXF）の取り込みの途中の状態（設計書 M7 §4.3）。プロジェクトには「取り込む」で初めて書き込む。
 * Undo/Redo の対象外。
 */

import { create } from 'zustand';
import type { LengthUnit } from '../config/import';
import type { PlaneZone } from '../domain/types';
import type { Assignment } from '../import/assign';
import type { ReadResult } from '../import/dxf';
import type { CoordMode } from '../import/placement';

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
}

export interface ImportState {
  session: ImportSession | null;
  open: (s: ImportSession) => void;
  close: () => void;
  update: (patch: Partial<ImportSession>) => void;
  setLayerAssign: (layer: string, a: Assignment) => void;
  setShapeAssign: (id: string, a: Assignment) => void;
}

export const useImportStore = create<ImportState>()((set) => ({
  session: null,
  open: (session) => set({ session }),
  close: () => set({ session: null }),
  update: (patch) => set((st) => (st.session ? { session: { ...st.session, ...patch } } : {})),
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
