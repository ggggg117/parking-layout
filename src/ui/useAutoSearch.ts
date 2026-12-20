/**
 * 入力が変わるたびに探索し直す（仕様 8：デバウンス 300ms）。App で 1 回だけ使う。
 *
 * 探索は Worker のプール（compute/searchClient.ts）で行う。新しい入力が来たら、実行中の探索は中止する。
 * 再計算のボタン（runSearchNow）と中止のボタン（cancelSearch）からも呼べる。
 */

import { useEffect } from 'react';
import { UI } from '../config/ui';
import { connectBrowserWorker } from '../compute/browserWorker';
import { SearchClient, workerCount } from '../compute/searchClient';
import { SearchAborted } from '../layout/search';
import { useProjectStore } from '../store/projectStore';
import { useResultStore } from '../store/resultStore';
import { currentStandards, useBuildable, useStandards } from './derived';
import type { Buildable } from '../layout/buildable';

let client: SearchClient | null = null;

function getClient(): SearchClient {
  client ??= new SearchClient(
    workerCount(typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined),
    connectBrowserWorker,
  );
  return client;
}

let lastBuildable: Buildable | null = null;

/** いまの入力で探索する（入力が足りなければ案を消す） */
export function runSearchNow(): void {
  const st = useProjectStore.getState().project;
  const results = useResultStore.getState();
  const buildable = lastBuildable;
  if (!st.site || !buildable || buildable.islands.length === 0) {
    client?.cancel();
    results.clear();
    return;
  }
  if (st.settings.stallAngles.length === 0) {
    client?.cancel();
    results.clear();
    results.fail('探索する駐車角度を 1 つ以上選んでください。');
    return;
  }
  const c = getClient();
  const stallAngles = st.settings.stallAngles;
  results.start();
  c.run({
    input: {
      site: st.site,
      building: st.building,
      entrances: st.entrances,
      exclusions: st.exclusions,
      feeCharged: st.feeCharged,
    },
    std: currentStandards(),
    stallAngles,
    buildableAreaM2: buildable.areaM2,
    onProgress: (p) => useResultStore.getState().setProgress(p),
  }).then(
    (r) => useResultStore.getState().finish(r, stallAngles),
    (e: unknown) => {
      if (e instanceof SearchAborted) return;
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
  }, [std, buildable, site, building, entrances, exclusions, feeCharged, stallAngles]);

  useEffect(
    () => () => {
      client?.dispose();
      client = null;
    },
    [],
  );
}
