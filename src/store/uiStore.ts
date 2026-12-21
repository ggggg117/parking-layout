/**
 * 画面の状態（Undo/Redo の対象外）。
 */

import { create } from 'zustand';
import type { LngLat, ZoneDetection } from '../geo/projection';

export type Basemap = 'std' | 'photo';
export type DrawMode = 'idle' | 'drawing' | 'editing';
/** 何を描いているか（drawMode が 'drawing' のとき） */
export type DrawTarget = 'site' | 'exclusion';
/** 地図のクリックで置くもの。'align' は図面の位置合わせ（M7-3。地図のほかの操作を止める） */
export type Placing = 'none' | 'entrance' | 'align';
/** 地図で選択しているもの（建物：回転のハンドルを出す。区画：手動編集） */
export type MapSelection = { kind: 'building' } | { kind: 'stalls'; ids: string[] } | null;

export interface UiState {
  basemap: Basemap;
  /**
   * 標準地図の最適化ベクトルタイルを読めなかった（このあとは、どのズームでも画像のタイルにする。
   * 開き直すまで戻さない。DECISIONS V-4）
   */
  vectorBasemapFailed: boolean;
  drawMode: DrawMode;
  drawTarget: DrawTarget;
  placing: Placing;
  /** 配置可能領域を地図に表示する */
  showBuildable: boolean;
  /** 選んだ案の配置（区画・車路）を地図に表示する */
  showLayout: boolean;
  /** 選択中の除外エリア */
  selectedExclusionId: string | null;
  /** 地図で選択しているもの */
  selection: MapSelection;
  /** 作図中の頂点（経緯度）。カーソルに追従する最後の頂点を含む */
  draft: LngLat[];
  /** 系番号の自動判定の状態 */
  zoneDetection: { status: 'idle' | 'running' | 'done'; result: ZoneDetection | null };
  /** 一時的なお知らせ（自己交差するので動かせなかった、など） */
  notice: string | null;
  /** 地図の中心（数値で作図するときの開始点の既定値） */
  mapCenter: LngLat;
  /** 区画をタップするたびに選択に足す／外す（スマートフォンでの複数選択） */
  multiSelect: boolean;
  /** 地図を敷地へ寄せる要求（プロジェクトを開いたとき。増えるたびに寄せる） */
  fitSeq: number;
  /** パネルで建物の入口の辺・位置を選んでいる（地図に建物の辺の番号を出し、入口の辺を強調する） */
  entranceEdgeFocus: boolean;
  setBasemap: (b: Basemap) => void;
  setVectorBasemapFailed: (v: boolean) => void;
  setDrawMode: (m: DrawMode) => void;
  setDrawTarget: (t: DrawTarget) => void;
  setPlacing: (p: Placing) => void;
  setShowBuildable: (v: boolean) => void;
  setShowLayout: (v: boolean) => void;
  setSelectedExclusionId: (id: string | null) => void;
  setSelection: (s: MapSelection) => void;
  setDraft: (d: LngLat[]) => void;
  setZoneDetection: (z: UiState['zoneDetection']) => void;
  setNotice: (msg: string | null) => void;
  setMapCenter: (c: LngLat) => void;
  setMultiSelect: (v: boolean) => void;
  requestFit: () => void;
  setEntranceEdgeFocus: (v: boolean) => void;
}

export const useUiStore = create<UiState>()((set) => ({
  basemap: 'std',
  vectorBasemapFailed: false,
  drawMode: 'idle',
  drawTarget: 'site',
  placing: 'none',
  showBuildable: true,
  showLayout: true,
  selectedExclusionId: null,
  selection: null,
  draft: [],
  zoneDetection: { status: 'idle', result: null },
  notice: null,
  mapCenter: [139.7671, 35.6812],
  multiSelect: false,
  fitSeq: 0,
  entranceEdgeFocus: false,
  setBasemap: (basemap) => set({ basemap }),
  setVectorBasemapFailed: (vectorBasemapFailed) => set({ vectorBasemapFailed }),
  setDrawMode: (drawMode) => set({ drawMode }),
  setDrawTarget: (drawTarget) => set({ drawTarget }),
  setPlacing: (placing) => set({ placing }),
  setShowBuildable: (showBuildable) => set({ showBuildable }),
  setShowLayout: (showLayout) => set({ showLayout }),
  setSelectedExclusionId: (selectedExclusionId) => set({ selectedExclusionId }),
  setSelection: (selection) => set({ selection }),
  setDraft: (draft) => set({ draft }),
  setZoneDetection: (zoneDetection) => set({ zoneDetection }),
  setNotice: (notice) => set({ notice }),
  setMapCenter: (mapCenter) => set({ mapCenter }),
  setMultiSelect: (multiSelect) => set({ multiSelect }),
  requestFit: () => set((s) => ({ fitSeq: s.fitSeq + 1 })),
  setEntranceEdgeFocus: (entranceEdgeFocus) => set({ entranceEdgeFocus }),
}));
