/**
 * ベンチマーク用の worker_threads（ブラウザの src/compute/worker.ts と同じ処理）。
 */

import { parentPort, workerData } from 'node:worker_threads';
import { resolveStandards } from '../src/config/standards';
import type { CandidateParams } from '../src/domain/types';
import { createEvalContext } from '../src/layout/evaluate';
import {
  evaluateBoundBatch,
  evaluateFastBatch,
  evaluateFullBatch,
} from '../src/layout/localEvaluator';
import type { LayoutInput } from '../src/layout/pipeline';

interface Req {
  id: number;
  kind: 'fast' | 'bound' | 'full';
  batch: CandidateParams[];
}

const data = workerData as { input: LayoutInput; keiRatio: number };
const ctx = createEvalContext(data.input, resolveStandards({ keiRatioDefault: data.keiRatio }));

parentPort?.on('message', (req: Req) => {
  const result =
    req.kind === 'fast'
      ? evaluateFastBatch(ctx, req.batch)
      : req.kind === 'bound'
        ? evaluateBoundBatch(ctx, req.batch)
        : evaluateFullBatch(ctx, req.batch);
  parentPort?.postMessage({ id: req.id, result });
});
