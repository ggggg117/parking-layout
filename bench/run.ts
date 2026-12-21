/**
 * 性能のベンチマーク（仕様 10.3：1,000㎡ で上位 3 案まで 3 秒以内、5,000㎡ で 10 秒以内）。
 *
 *   npm run bench
 *   BENCH_KEI_RATIO=0.2 npm run bench   # 軽自動車の区画の上限の割合を変えて測る
 *
 * 1 スレッドの時間と、worker_threads で並列にした時間（ブラウザと同じ hardwareConcurrency − 1 個）を出す。
 * Node 22 の型の除去で src の TypeScript をそのまま動かす（bench/register.mjs で拡張子を補う）。
 */

import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { SEARCH } from '../src/config/search';
import { resolveStandards } from '../src/config/standards';
import type { CandidateParams } from '../src/domain/types';
import { localEvaluator } from '../src/layout/localEvaluator';
import type { LayoutInput } from '../src/layout/pipeline';
import { runSearch, type Evaluator, type FullEval } from '../src/layout/search';
import { BENCH_SITES } from './sites';

const ANGLES = [90, 60, 45] as const;
/** 軽自動車の区画の上限の割合（既定は 0：置かない） */
const KEI_RATIO = Number(process.env['BENCH_KEI_RATIO'] ?? '0');
const STD = resolveStandards({ keiRatioDefault: KEI_RATIO });

class Pool {
  private readonly workers: Worker[];
  private readonly idle: Worker[];
  private readonly waiting: Array<(w: Worker) => void> = [];
  private seq = 0;
  private readonly pending = new Map<number, (v: unknown) => void>();

  constructor(n: number, input: LayoutInput) {
    this.workers = Array.from(
      { length: n },
      () =>
        new Worker(new URL('./worker.ts', import.meta.url), {
          workerData: { input, keiRatio: KEI_RATIO },
        }),
    );
    for (const w of this.workers) {
      w.on('message', (m: { id: number; result: unknown }) => {
        this.pending.get(m.id)?.(m.result);
        this.pending.delete(m.id);
        this.release(w);
      });
    }
    this.idle = [...this.workers];
  }

  private release(w: Worker): void {
    const next = this.waiting.shift();
    if (next) next(w);
    else this.idle.push(w);
  }

  private acquire(): Promise<Worker> {
    const w = this.idle.shift();
    if (w) return Promise.resolve(w);
    return new Promise((res) => this.waiting.push(res));
  }

  async call<T>(kind: 'fast' | 'bound' | 'full', batch: CandidateParams[]): Promise<T> {
    const w = await this.acquire();
    const id = this.seq++;
    return new Promise<T>((res) => {
      this.pending.set(id, (v) => res(v as T));
      w.postMessage({ id, kind, batch });
    });
  }

  evaluator(): Evaluator {
    return {
      fast: (b) => this.call<number[]>('fast', b),
      bound: (b) => this.call<number[]>('bound', b),
      full: (b) => this.call<FullEval[]>('full', b),
    };
  }

  async close(): Promise<void> {
    await Promise.all(this.workers.map((w) => w.terminate()));
  }
}

function fmtMs(ms: number): string {
  return `${(ms / 1000).toFixed(2)} 秒`;
}

async function main(): Promise<void> {
  const nWorkers = Math.max(1, Math.min(availableParallelism() - 1, SEARCH.maxWorkers));
  console.log(
    `CPU：${availableParallelism()} 論理コア、Worker ${nWorkers} 個、軽自動車の上限 ${KEI_RATIO * 100}%`,
  );
  let failed = false;
  for (const site of BENCH_SITES) {
    const { ctx, evaluator } = localEvaluator(site.input, STD);
    const t0 = performance.now();
    const single = await runSearch(site.input.site, site.input.building, STD, evaluator, {
      stallAngles: ANGLES,
      concurrency: 1,
      buildableAreaM2: ctx.buildable.areaM2,
    });
    const tSingle = performance.now() - t0;

    const pool = new Pool(nWorkers, site.input);
    // Worker の起動と準備（モジュールの読み込み）は計らない
    await pool.call('fast', []);
    const t1 = performance.now();
    const par = await runSearch(site.input.site, site.input.building, STD, pool.evaluator(), {
      stallAngles: ANGLES,
      concurrency: nWorkers,
      buildableAreaM2: ctx.buildable.areaM2,
    });
    const tPar = performance.now() - t1;
    await pool.close();

    const ok = tPar <= site.limitMs;
    if (!ok) failed = true;
    const top = par.plans.map(
      (p) =>
        `${p.metrics.total}台${p.metrics.kei > 0 ? `（軽 ${p.metrics.kei}）` : ''}(${p.axisDeg.toFixed(0)}°/${p.stallAngleDeg}°)`,
    );
    console.log(
      `${ok ? 'OK ' : 'NG '} ${site.name}：並列 ${fmtMs(tPar)}（上限 ${fmtMs(site.limitMs)}）、1 スレッド ${fmtMs(tSingle)}、` +
        `配置直後の台数 ${par.fastCount} 件・完全評価 ${par.fullCount} 件、上位 3 案 ${top.join('・')}` +
        (single.plans[0]?.metrics.total === par.plans[0]?.metrics.total
          ? ''
          : '（1 スレッドと 1 位が違う）'),
    );
  }
  if (failed) process.exitCode = 1;
}

await main();
