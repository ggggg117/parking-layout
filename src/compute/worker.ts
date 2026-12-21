/**
 * 探索の Worker（Comlink で公開）。候補の評価だけを行い、探索の手順は searchClient 側の runSearch が持つ。
 *
 * init で入力ごとの前計算（配置可能領域・コネクタの領域）を作り、fast / full で候補をまとめて評価する。
 * 呼び出しには探索の番号（jobId）を付け、古い探索の呼び出しが新しい入力で評価されないようにする。
 */

import * as Comlink from 'comlink';
import type { ScoringWeights } from '../config/scoring';
import type { Standards } from '../config/standards';
import type { CandidateParams } from '../domain/types';
import { createEvalContext, type EvalContext } from '../layout/evaluate';
import { evaluateBoundBatch, evaluateFastBatch, evaluateFullBatch } from '../layout/localEvaluator';
import type { LayoutInput } from '../layout/pipeline';
import type { FullEval } from '../layout/search';

let job: { id: number; ctx: EvalContext } | null = null;

function contextFor(id: number): EvalContext {
  if (!job || job.id !== id) throw new Error(`探索 ${id} の準備ができていません`);
  return job.ctx;
}

const api = {
  /** 起動の確認（Worker のスクリプトを読み込めて、呼び出しに答えられること） */
  ping(): boolean {
    return true;
  },
  init(id: number, input: LayoutInput, std: Standards, weights: ScoringWeights): void {
    job = { id, ctx: createEvalContext(input, std, weights) };
  },
  fast(id: number, batch: CandidateParams[]): number[] {
    return evaluateFastBatch(contextFor(id), batch);
  },
  bound(id: number, batch: CandidateParams[]): number[] {
    return evaluateBoundBatch(contextFor(id), batch);
  },
  full(id: number, batch: CandidateParams[]): FullEval[] {
    return evaluateFullBatch(contextFor(id), batch);
  },
};

export type SearchWorkerApi = typeof api;

Comlink.expose(api);
