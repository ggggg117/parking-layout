/**
 * 入力が変わるたびに探索し直す（仕様 8：デバウンス 300ms）。App で 1 回だけ使う。
 *
 * 探索は Worker のプール（compute/searchClient.ts）で行う。新しい入力が来たら、実行中の探索は中止する。
 * 再計算のボタン（runSearchNow）と中止のボタン（cancelSearch）からも呼べる。
 */

import { useEffect } from 'react';
import { LOCKED_SEARCH, SEARCH } from '../config/search';
import { UI } from '../config/ui';
import { connectBrowserWorker } from '../compute/browserWorker';
import { SearchClient, WorkerFailure, workerCount } from '../compute/searchClient';
import { SearchAborted } from '../layout/search';
import { useProjectStore } from '../store/projectStore';
import { useResultStore } from '../store/resultStore';
import { currentStandards, useBuildable, useStandards } from './derived';
import { computeBuildable, type Buildable } from '../layout/buildable';
import { hasEdits } from '../domain/project';
import { checkForUpdateNow } from './useUpdateCheck';

let client: SearchClient | null = null;

function getClient(): SearchClient {
  client ??= new SearchClient(
    workerCount(typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined),
    connectBrowserWorker,
  );
  return client;
}

let lastBuildable: Buildable | null = null;

/**
 * いまの入力で探索する（入力が足りなければ案を消す）。
 * 手動編集があれば、ロックした区画と削除の跡を障害物として除いた領域で探す。ロックした区画があれば、
 * 軸の角度と駐車角度をロックした区画に固定する（DECISIONS Q2）
 */
export function runSearchNow(): void {
  const st = useProjectStore.getState().project;
  const results = useResultStore.getState();
  const buildable = lastBuildable;
  if (!st.site || !buildable || buildable.islands.length === 0) {
    client?.cancel();
    results.clear();
    return;
  }
  const lock = st.edits.lockedStalls.length > 0 ? st.edits.lockBasis : null;
  if (!lock && st.settings.stallAngles.length === 0) {
    client?.cancel();
    results.clear();
    results.fail('探索する駐車角度を 1 つ以上選んでください。');
    return;
  }
  const c = getClient();
  const stallAngles = lock ? [lock.stallAngleDeg] : st.settings.stallAngles;
  const std = currentStandards();
  const input = {
    site: st.site,
    building: st.building,
    entrances: st.entrances,
    exclusions: st.exclusions,
    feeCharged: st.feeCharged,
    ...(hasEdits(st.edits) ? { edits: st.edits } : {}),
  };
  const areaM2 = input.edits ? computeBuildable(input, std).areaM2 : buildable.areaM2;
  results.start();
  c.run({
    input,
    std,
    weights: st.settings.scoring,
    stallAngles,
    buildableAreaM2: areaM2,
    ...(lock ? { params: { ...SEARCH, ...LOCKED_SEARCH }, fixedAxisDeg: lock.axisDeg } : {}),
    onProgress: (p) => useResultStore.getState().setProgress(p),
  }).then(
    (r) => useResultStore.getState().finish(r, stallAngles, lock !== null),
    (e: unknown) => {
      if (e instanceof SearchAborted) return;
      if (e instanceof WorkerFailure) {
        // Worker は終了させてあり、次の探索で作り直す（DECISIONS S-1）
        useResultStore.getState().fail(`${e.message}。「再計算」で、もう一度試せます。`);
        // 古い版のまま開いていて、公開し直しで Worker のファイルが消えた場合は、新しい版を知らせる（U-1）
        void checkForUpdateNow();
        return;
      }
      useResultStore.getState().fail(e instanceof Error ? e.message : String(e));
    },
  );
}

/** 実行中の探索を中止する（前の案は残す） */
export function cancelSearch(): void {
  if (useResultStore.getState().status !== 'running') return;
  client?.cancel();
  useResultStore.getState().cancelled();
}

export function useAutoSearch(): void {
  const std = useStandards();
  const buildable = useBuildable();
  const site = useProjectStore((s) => s.project.site);
  const building = useProjectStore((s) => s.project.building);
  const entrances = useProjectStore((s) => s.project.entrances);
  const exclusions = useProjectStore((s) => s.project.exclusions);
  const feeCharged = useProjectStore((s) => s.project.feeCharged);
  const stallAngles = useProjectStore((s) => s.project.settings.stallAngles);
  const scoring = useProjectStore((s) => s.project.settings.scoring);

  useEffect(() => {
    lastBuildable = buildable;
    if (!site || !buildable) {
      client?.cancel();
      useResultStore.getState().clear();
      return;
    }
    useResultStore.getState().markStale();
    const t = setTimeout(runSearchNow, UI.searchDebounceMs);
    return () => clearTimeout(t);
  }, [std, buildable, site, building, entrances, exclusions, feeCharged, stallAngles, scoring]);

  useEffect(
    () => () => {
      client?.dispose();
      client = null;
    },
    [],
  );
}
