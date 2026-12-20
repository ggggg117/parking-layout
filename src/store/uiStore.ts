/**
 * 画面の状態（Undo/Redo の対象外）。
 */

import { create } from 'zustand';
import type { LngLat, ZoneDetection } from '../geo/projection';

export type Basemap = 'std' | 'photo';
export type DrawMode = 'idle' | 'drawing' | 'editing';

export interface UiState {
  basemap: Basemap;
  drawMode: DrawMode;
  /** 作図中の頂点（経緯度）。カーソルに追従する最後の頂点を含む */
  draft: LngLat[];
  /** 系番号の自動判定の状態 */
  zoneDetection: { status: 'idle' | 'running' | 'done'; result: ZoneDetection | null };
  /** 一時的なお知らせ（自己交差するので動かせなかった、など） */
  notice: string | null;
  /** 地図の中心（数値で作図するときの開始点の既定値） */
  mapCenter: LngLat;
  setBasemap: (b: Basemap) => void;
  setDrawMode: (m: DrawMode) => void;
  setDraft: (d: LngLat[]) => void;
  setZoneDetection: (z: UiState['zoneDetection']) => void;
  setNotice: (msg: string | null) => void;
  setMapCenter: (c: LngLat) => void;
}

export const useUiStore = create<UiState>()((set) => ({
  basemap: 'std',
  drawMode: 'idle',
  draft: [],
  zoneDetection: { status: 'idle', result: null },
  notice: null,
  mapCenter: [139.7671, 35.6812],
  setBasemap: (basemap) => set({ basemap }),
  setDrawMode: (drawMode) => set({ drawMode }),
  setDraft: (draft) => set({ draft }),
  setZoneDetection: (zoneDetection) => set({ zoneDetection }),
  setNotice: (notice) => set({ notice }),
  setMapCenter: (mapCenter) => set({ mapCenter }),
}));
