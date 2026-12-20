/**
 * 手動編集を反映した案（地図・案のカード・集計・出力で使う）。計算は layout/edits.ts の applyEdits。
 *
 * 探索の結果（resultStore）は手動編集の前のまま持ち、表示するときに手動編集を重ねる。
 * 手動編集は Undo/Redo の対象（projectStore）、探索の結果は対象外のため。
 */

import { useMemo } from 'react';
import type { Standards } from '../config/standards';
import type { ManualEdits } from '../domain/project';
import type { Building, LayoutResult, Site } from '../domain/types';
import { applyEdits } from '../layout/edits';
import { useProjectStore } from '../store/projectStore';
import { useResultStore } from '../store/resultStore';
import { currentStandards, useStandards } from './derived';

type Deps = [
  readonly LayoutResult[],
  ManualEdits,
  Site | null,
  Building | null,
  boolean,
  Standards,
];

/** 直前の入力と結果（地図とパネルの両方で使うので、同じ入力なら計算し直さない） */
let last: { deps: Deps; result: LayoutResult[] } | null = null;

function effectiveFor(deps: Deps): LayoutResult[] {
  if (last && last.deps.every((d, i) => d === deps[i])) return last.result;
  const [plans, edits, site, building, feeCharged, std] = deps;
  const result = site
    ? plans.map((p) => applyEdits(p, edits, { site, building, feeCharged, std }))
    : [...plans];
  last = { deps, result };
  return result;
}

/** 手動編集を反映した上位 3 案（探索の結果の順） */
export function useEffectivePlans(): LayoutResult[] {
  const std = useStandards();
  const plans = useResultStore((s) => s.plans);
  const edits = useProjectStore((s) => s.project.edits);
  const site = useProjectStore((s) => s.project.site);
  const building = useProjectStore((s) => s.project.building);
  const feeCharged = useProjectStore((s) => s.project.feeCharged);
  return useMemo(
    () => effectiveFor([plans, edits, site, building, feeCharged, std]),
    [plans, edits, site, building, feeCharged, std],
  );
}

/** 手動編集を反映した、選択中の案 */
export function useEffectivePlan(): LayoutResult | null {
  const plans = useEffectivePlans();
  const selectedId = useResultStore((s) => s.selectedId);
  return plans.find((p) => p.id === selectedId) ?? null;
}

/** 手動編集を反映した、選択中の案（イベントの処理など、React の外から使う） */
export function currentEffectivePlan(): LayoutResult | null {
  const { plans, selectedId } = useResultStore.getState();
  const p = useProjectStore.getState().project;
  const all = effectiveFor([plans, p.edits, p.site, p.building, p.feeCharged, currentStandards()]);
  return all.find((x) => x.id === selectedId) ?? null;
}
