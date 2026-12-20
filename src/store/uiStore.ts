/**
 * 画面の状態（Undo/Redo の対象外）。
 */

import { create } from 'zustand';
import type { CandidateParams } from '../domain/types';
import type { LngLat, ZoneDetection } from '../geo/projection';

export type Basemap = 'std' | 'photo';
export type DrawMode = 'idle' | 'drawing' | 'editing';
/** 何を描いているか（drawMode が 'drawing' のとき） */
export type DrawTarget = 'site' | 'exclusion';
/** 地図のクリックで置くもの */
export type Placing = 'none' | 'entrance';

/** 1 つの候補の配置（M3）の既定値。M4 では探索した上位 3 案から選ぶ */
export const DEFAULT_CANDIDATE: CandidateParams = {
  axisDeg: 0,
  offsetM: 0,
  stallAngleDeg: 90,
  crossAisleMode: 'oneEnd',
};

export interface UiState {
  basemap: Basemap;
  drawMode: DrawMode;
  drawTarget: DrawTarget;
  placing: Placing;
  /** 配置可能領域を地図に表示する */
  showBuildable: boolean;
  /** 1 つの候補の配置（M3）：軸の角度・開始位置・駐車角度・横断車路のモード */
  candidate: CandidateParams;
  /** 配置（区画・車路）を地図に表示する */
  showLayout: boolean;
  /** 選択中の除外エリア */
  selectedExclusionId: string | null;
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
  setDrawTarget: (t: DrawTarget) => void;
  setPlacing: (p: Placing) => void;
  setShowBuildable: (v: boolean) => void;
  setCandidate: (patch: Partial<CandidateParams>) => void;
  setShowLayout: (v: boolean) => void;
  setSelectedExclusionId: (id: string | null) => void;
  setDraft: (d: LngLat[]) => void;
  setZoneDetection: (z: UiState['zoneDetection']) => void;
  setNotice: (msg: string | null) => void;
  setMapCenter: (c: LngLat) => void;
}

export const useUiStore = create<UiState>()((set) => ({
  basemap: 'std',
  drawMode: 'idle',
  drawTarget: 'site',
  placing: 'none',
  showBuildable: true,
  candidate: DEFAULT_CANDIDATE,
  showLayout: true,
  selectedExclusionId: null,
  draft: [],
  zoneDetection: { status: 'idle', result: null },
  notice: null,
  mapCenter: [139.7671, 35.6812],
  setBasemap: (basemap) => set({ basemap }),
  setDrawMode: (drawMode) => set({ drawMode }),
  setDrawTarget: (drawTarget) => set({ drawTarget }),
  setPlacing: (placing) => set({ placing }),
  setShowBuildable: (showBuildable) => set({ showBuildable }),
  setCandidate: (patch) => set((s) => ({ candidate: { ...s.candidate, ...patch } })),
  setShowLayout: (showLayout) => set({ showLayout }),
  setSelectedExclusionId: (selectedExclusionId) => set({ selectedExclusionId }),
  setDraft: (draft) => set({ draft }),
  setZoneDetection: (zoneDetection) => set({ zoneDetection }),
  setNotice: (notice) => set({ notice }),
  setMapCenter: (mapCenter) => set({ mapCenter }),
}));
