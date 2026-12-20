/**
 * 探索の結果（上位 3 案）と実行の状態。Undo/Redo の対象外。
 *
 * 入力が変わると stale（古い結果）になり、新しい探索が終わるまで前の案を薄く表示し続ける（仕様 8）。
 */

import { create } from 'zustand';
import type { LayoutResult, StallAngle } from '../domain/types';
import type { ExclusionCounts } from '../layout/exclusion';
import type { SearchProgress, SearchResult } from '../layout/search';

export type SearchStatus = 'idle' | 'running' | 'done' | 'cancelled' | 'error';

export interface SearchStats {
  fastCount: number;
  fullCount: number;
  excludedCount: number;
  /** 除外した候補の原因の内訳 */
  excludedBy: ExclusionCounts;
  /** 探索した駐車角度 */
  stallAngles: StallAngle[];
  /** ロックした区画の軸の角度と駐車角度に固定して探索した（DECISIONS Q2） */
  lockedAxis: boolean;
  prunedAngles: StallAngle[];
  elapsedMs: number;
}

export interface ResultState {
  status: SearchStatus;
  progress: SearchProgress | null;
  plans: LayoutResult[];
  selectedId: string | null;
  /** 表示中の案が、いまの入力より古い */
  stale: boolean;
  stats: SearchStats | null;
  error: string | null;
  /** 入力が変わった（前の案は残して薄く表示する） */
  markStale: () => void;
  start: () => void;
  setProgress: (p: SearchProgress) => void;
  finish: (r: SearchResult, stallAngles: readonly StallAngle[], lockedAxis?: boolean) => void;
  cancelled: () => void;
  fail: (message: string) => void;
  select: (id: string) => void;
  /** 案を消す（敷地がない、など） */
  clear: () => void;
}

export const useResultStore = create<ResultState>()((set) => ({
  status: 'idle',
  progress: null,
  plans: [],
  selectedId: null,
  stale: false,
  stats: null,
  error: null,
  markStale: () => set((s) => (s.plans.length > 0 && !s.stale ? { stale: true } : {})),
  start: () => set({ status: 'running', progress: null, error: null }),
  setProgress: (progress) => set({ progress }),
  finish: (r, stallAngles, lockedAxis = false) =>
    set((s) => ({
      status: 'done',
      progress: null,
      plans: r.plans,
      // 同じ案（同じ候補）が残っていれば選択を保つ。なければ 1 位
      selectedId: r.plans.some((p) => p.id === s.selectedId)
        ? s.selectedId
        : (r.plans[0]?.id ?? null),
      stale: false,
      stats: {
        fastCount: r.fastCount,
        fullCount: r.fullCount,
        excludedCount: r.excludedCount,
        excludedBy: r.excludedBy,
        stallAngles: [...stallAngles],
        lockedAxis,
        prunedAngles: r.prunedAngles,
        elapsedMs: r.elapsedMs,
      },
      error: null,
    })),
  cancelled: () => set({ status: 'cancelled', progress: null }),
  fail: (error) => set({ status: 'error', progress: null, error }),
  select: (selectedId) => set({ selectedId }),
  clear: () =>
    set({
      status: 'idle',
      progress: null,
      plans: [],
      selectedId: null,
      stale: false,
      stats: null,
      error: null,
    }),
}));

/** 選択中の案 */
export function selectedPlan(s: Pick<ResultState, 'plans' | 'selectedId'>): LayoutResult | null {
  return s.plans.find((p) => p.id === s.selectedId) ?? null;
}
