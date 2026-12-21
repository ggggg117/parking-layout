/**
 * 同じスレッドで候補を評価する Evaluator（テスト・ベンチマーク・Worker の中身）。
 */

import type { Standards } from '../config/standards';
import type { CandidateParams } from '../domain/types';
import {
  boundCount,
  createEvalContext,
  evaluateCandidate,
  fastCount,
  type EvalContext,
} from './evaluate';
import type { LayoutInput } from './pipeline';
import type { Evaluator, FullEval } from './search';

export function evaluateFastBatch(ctx: EvalContext, batch: readonly CandidateParams[]): number[] {
  return batch.map((p) => fastCount(ctx, p));
}

/** 完全評価の台数の上限（探索の枝刈り。DECISIONS M5-Q2-2） */
export function evaluateBoundBatch(ctx: EvalContext, batch: readonly CandidateParams[]): number[] {
  return batch.map((p) => boundCount(ctx, p));
}

export function evaluateFullBatch(ctx: EvalContext, batch: readonly CandidateParams[]): FullEval[] {
  return batch.map((p) => {
    const ev = evaluateCandidate(ctx, p);
    return { result: ev.result, excluded: ev.excluded, cause: ev.cause };
  });
}

export function localEvaluator(
  input: LayoutInput,
  std: Standards,
): {
  ctx: EvalContext;
  evaluator: Evaluator;
} {
  const ctx = createEvalContext(input, std);
  return {
    ctx,
    evaluator: {
      fast: (b) => Promise.resolve(evaluateFastBatch(ctx, b)),
      bound: (b) => Promise.resolve(evaluateBoundBatch(ctx, b)),
      full: (b) => Promise.resolve(evaluateFullBatch(ctx, b)),
    },
  };
}
