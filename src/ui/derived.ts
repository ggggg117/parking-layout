/**
 * ストアから計算する値（React のフック）。計算そのものは純粋関数（layout/ 以下）に任せる。
 */

import { useMemo } from 'react';
import { resolveStandards, type DeepPartial, type Standards } from '../config/standards';
import type { ManualEdits } from '../domain/project';
import type { Building, Exclusion, Site, Warning } from '../domain/types';
import { computeBuildable, type Buildable } from '../layout/buildable';
import { checkInputs } from '../layout/inputChecks';
import { useProjectStore } from '../store/projectStore';

let lastStandards: { overrides: DeepPartial<Standards>; result: Standards } | null = null;

/** 既定値に設定の差分を重ねた基準値（設定が同じなら同じオブジェクトを返す） */
function standardsFor(overrides: DeepPartial<Standards>): Standards {
  if (lastStandards?.overrides !== overrides) {
    lastStandards = { overrides, result: resolveStandards(overrides) };
  }
  return lastStandards.result;
}

/** いまの基準値（イベントの処理など、React の外から使う） */
export function currentStandards(): Standards {
  return standardsFor(useProjectStore.getState().project.settings.standards);
}

/** 既定値に設定の差分を重ねた基準値 */
export function useStandards(): Standards {
  const overrides = useProjectStore((s) => s.project.settings.standards);
  return useMemo(() => standardsFor(overrides), [overrides]);
}

type BuildableDeps = [Site, Building | null, readonly Exclusion[], ManualEdits, Standards];

/**
 * 直前の入力と結果。地図とパネルの両方で使うので、同じ入力なら計算し直さない
 * （immer で変わっていない部分は同じオブジェクトのまま）。
 */
let lastBuildable: { deps: BuildableDeps; result: Buildable } | null = null;

function buildableFor(deps: BuildableDeps): Buildable {
  if (lastBuildable && lastBuildable.deps.every((d, i) => d === deps[i])) {
    return lastBuildable.result;
  }
  const [site, building, exclusions, edits, std] = deps;
  const result = computeBuildable({ site, building, exclusions, edits }, std);
  lastBuildable = { deps, result };
  return result;
}

/** 配置可能領域（仕様 7.1）。敷地がなければ null */
export function useBuildable(): Buildable | null {
  const std = useStandards();
  const site = useProjectStore((s) => s.project.site);
  const building = useProjectStore((s) => s.project.building);
  const exclusions = useProjectStore((s) => s.project.exclusions);
  const edits = useProjectStore((s) => s.project.edits);
  return useMemo(
    () => (site ? buildableFor([site, building, exclusions, edits, std]) : null),
    [site, building, exclusions, edits, std],
  );
}

/** 入力の確認の警告 */
export function useInputWarnings(buildable: Buildable | null): Warning[] {
  const std = useStandards();
  const project = useProjectStore((s) => s.project);
  return useMemo(() => checkInputs(project, std, buildable), [project, std, buildable]);
}
