/**
 * 探索の実行（compute/searchClient.ts）の単体テスト。Worker の代わりに、同じスレッドで評価する
 * 偽物（非同期で少し待ってから返す）を使う。
 */

import { describe, expect, it } from 'vitest';
import { resolveStandards } from '../../src/config/standards';
import { createSite } from '../../src/domain/project';
import type { CandidateParams, StallAngle } from '../../src/domain/types';
import { SCORING } from '../../src/config/scoring';
import { SearchClient, workerCount, type WorkerHandle } from '../../src/compute/searchClient';
import { createEvalContext, type EvalContext } from '../../src/layout/evaluate';
import {
  evaluateBoundBatch,
  evaluateFastBatch,
  evaluateFullBatch,
} from '../../src/layout/localEvaluator';
import type { LayoutInput } from '../../src/layout/pipeline';
import { SearchAborted, runSearch } from '../../src/layout/search';
import { localEvaluator } from '../../src/layout/localEvaluator';

const std = resolveStandards();

/** 20m × 25m の長方形、南の辺に出入口 */
function smallInput(): LayoutInput {
  const site = {
    ...createSite(
      [
        { x: 0, y: 0 },
        { x: 20, y: 0 },
        { x: 20, y: 25 },
        { x: 0, y: 25 },
      ],
      9,
    ),
    roadEdges: [0],
  };
  return {
    site,
    building: null,
    entrances: [{ id: 'e1', edgeIndex: 0, t: 0.5, widthM: 6, kind: 'both' }],
    exclusions: [],
    feeCharged: false,
  };
}

interface FakeLog {
  created: number;
  terminated: number;
  calls: number;
}

function fakeConnect(log: FakeLog, delayMs = 0): () => WorkerHandle {
  return () => {
    log.created++;
    let job: { id: number; ctx: EvalContext } | null = null;
    let dead = false;
    const wait = (): Promise<void> => new Promise((r) => setTimeout(r, delayMs));
    const ctxFor = (id: number): EvalContext => {
      if (!job || job.id !== id) throw new Error('not initialized');
      return job.ctx;
    };
    const call = async <T>(f: () => T): Promise<T> => {
      log.calls++;
      await wait();
      // 終了させた Worker は返事をしない
      if (dead) return new Promise<T>(() => undefined);
      return f();
    };
    return {
      init: (id, input, s, w) =>
        call(() => {
          job = { id, ctx: createEvalContext(input, s, w) };
        }),
      fast: (id, b: CandidateParams[]) => call(() => evaluateFastBatch(ctxFor(id), b)),
      bound: (id, b: CandidateParams[]) => call(() => evaluateBoundBatch(ctxFor(id), b)),
      full: (id, b: CandidateParams[]) => call(() => evaluateFullBatch(ctxFor(id), b)),
      terminate: () => {
        dead = true;
        log.terminated++;
      },
    };
  };
}

const angles: StallAngle[] = [90];

describe('SearchClient', () => {
  it('Worker の数：論理コア数 − 1（1 以上 8 以下）', () => {
    expect(workerCount(8)).toBe(7);
    expect(workerCount(4)).toBe(3);
    expect(workerCount(1)).toBe(1);
    expect(workerCount(undefined)).toBe(1);
    expect(workerCount(64)).toBe(8);
  });

  it('Worker のプールで探索した結果は、同じスレッドで探索した結果と同じ', async () => {
    const input = smallInput();
    const log: FakeLog = { created: 0, terminated: 0, calls: 0 };
    const client = new SearchClient(3, fakeConnect(log));
    const progress: number[] = [];
    const res = await client.run({
      input,
      std,
      weights: SCORING,
      stallAngles: angles,
      buildableAreaM2: 500,
      onProgress: (p) => progress.push(p.fraction),
    });
    const { evaluator } = localEvaluator(input, std);
    const ref = await runSearch(input.site, input.building, std, evaluator, {
      stallAngles: angles,
      concurrency: 1,
      buildableAreaM2: 500,
    });
    expect(res.plans.map((p) => [p.id, p.metrics.total])).toEqual(
      ref.plans.map((p) => [p.id, p.metrics.total]),
    );
    expect(res.plans.length).toBeGreaterThan(0);
    expect(log.created).toBe(3);
    expect(progress.length).toBeGreaterThan(0);
    // 続けて探索しても Worker は作り直さない
    await client.run({ input, std, weights: SCORING, stallAngles: angles, buildableAreaM2: 500 });
    expect(log.created).toBe(3);
    expect(log.terminated).toBe(0);
    client.dispose();
    expect(log.terminated).toBe(3);
  });

  it('中止すると SearchAborted で終わり、評価の途中の Worker は終了させて次の探索で作り直す', async () => {
    const input = smallInput();
    const log: FakeLog = { created: 0, terminated: 0, calls: 0 };
    const client = new SearchClient(2, fakeConnect(log, 5));
    const first = client.run({
      input,
      std,
      weights: SCORING,
      stallAngles: angles,
      buildableAreaM2: 500,
    });
    // init が終わって評価が始まるまで待つ
    await new Promise((r) => setTimeout(r, 30));
    client.cancel();
    await expect(first).rejects.toBeInstanceOf(SearchAborted);
    expect(log.terminated).toBeGreaterThan(0);
    expect(client.liveWorkers).toBe(2 - log.terminated);

    const second = await client.run({
      input,
      std,
      weights: SCORING,
      stallAngles: angles,
      buildableAreaM2: 500,
    });
    expect(second.plans.length).toBeGreaterThan(0);
    expect(log.created).toBe(2 + log.terminated);
    client.dispose();
  });

  it('新しい探索を始めると、前の探索は中止される', async () => {
    const input = smallInput();
    const log: FakeLog = { created: 0, terminated: 0, calls: 0 };
    const client = new SearchClient(2, fakeConnect(log, 2));
    const first = client.run({
      input,
      std,
      weights: SCORING,
      stallAngles: angles,
      buildableAreaM2: 500,
    });
    await new Promise((r) => setTimeout(r, 10));
    const second = client.run({
      input,
      std,
      weights: SCORING,
      stallAngles: angles,
      buildableAreaM2: 500,
    });
    await expect(first).rejects.toBeInstanceOf(SearchAborted);
    const res = await second;
    expect(res.plans.length).toBeGreaterThan(0);
    client.dispose();
  });
});
