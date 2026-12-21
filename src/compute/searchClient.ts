/**
 * 探索の実行（ブラウザ側）：Worker のプールに候補の評価を配り、runSearch（layout/search.ts）で
 * 上位 3 案を求める。途中経過を返し、中止できる（仕様 7.4）。
 *
 * - Worker の数：navigator.hardwareConcurrency − 1（1 以上、SEARCH.maxWorkers 以下）
 * - 中止：AbortSignal で runSearch を止め、評価の途中の Worker は終了させる（次の探索で作り直す）。
 *   新しい探索を始めると、前の探索は中止する。
 * - Worker の失敗（DECISIONS S-1）：作った Worker が WORKER.startTimeoutMs 以内に ping に答えないとき、
 *   呼び出しが WORKER.callTimeoutMs 以内に返らないとき、Worker がエラーを知らせたとき（WorkerHandle が
 *   WorkerFailure で reject する）は、探索を WorkerFailure で終え、すべての Worker を終了させる
 *   （次の探索で作り直す）。「計算中」のまま止まらないようにするため
 *
 * Worker の作り方は connect で差し替えられる（テストでは同じスレッドの偽物を使う）。
 */

import { SEARCH, WORKER, type SearchParams, type WorkerParams } from '../config/search';
import type { ScoringWeights } from '../config/scoring';
import type { Standards } from '../config/standards';
import type { CandidateParams, StallAngle } from '../domain/types';
import type { LayoutInput } from '../layout/pipeline';
import {
  SearchAborted,
  runSearch,
  type Evaluator,
  type FullEval,
  type SearchProgress,
  type SearchResult,
} from '../layout/search';

/**
 * 探索の Worker が使えないこと（読み込めない・エラーを知らせた・決めた時間内に答えない）。
 * message は画面にそのまま出す
 */
export class WorkerFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkerFailure';
  }
}

/**
 * Worker 1 つ分の窓口。Worker がエラーを知らせたら、返事を待っている呼び出しは WorkerFailure で reject する
 */
export interface WorkerHandle {
  /** 起動の確認 */
  ping(): Promise<unknown>;
  init(id: number, input: LayoutInput, std: Standards, weights: ScoringWeights): Promise<void>;
  fast(id: number, batch: CandidateParams[]): Promise<number[]>;
  /** 完全評価の台数の上限（探索の枝刈り。DECISIONS M5-Q2-2） */
  bound(id: number, batch: CandidateParams[]): Promise<number[]>;
  full(id: number, batch: CandidateParams[]): Promise<FullEval[]>;
  terminate(): void;
}

export interface SearchJob {
  input: LayoutInput;
  std: Standards;
  /** 評価の重み（設定画面で変えられる。DECISIONS P7） */
  weights: ScoringWeights;
  stallAngles: readonly StallAngle[];
  buildableAreaM2: number;
  /** 探索の計算上のパラメータ（ロックした区画があるときは、多様性の条件を外す） */
  params?: SearchParams;
  /** 軸の角度をこの値に固定する（ロックした区画があるとき。DECISIONS Q2） */
  fixedAxisDeg?: number;
  onProgress?: (p: SearchProgress) => void;
}

interface Slot {
  handle: WorkerHandle;
  busy: boolean;
  /** 起動の確認（ping）。startTimeoutMs を過ぎたら WorkerFailure で reject する */
  ready: Promise<void>;
}

/** p が ms 以内に決まらなければ、fail() で reject する */
function withTimeout<T>(p: Promise<T>, ms: number, fail: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(fail()), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

const seconds = (ms: number): string => String(Math.round(ms / 1000));

/** 使う Worker の数 */
export function workerCount(hardwareConcurrency: number | undefined): number {
  const hc = hardwareConcurrency && hardwareConcurrency > 0 ? hardwareConcurrency : 2;
  return Math.max(1, Math.min(SEARCH.maxWorkers, hc - 1));
}

export class SearchClient {
  private slots: Slot[] = [];
  private jobId = 0;
  private abort: AbortController | null = null;
  private waiters: Array<(s: Slot) => void> = [];

  constructor(
    private readonly size: number,
    private readonly connect: () => WorkerHandle,
    private readonly timeouts: WorkerParams = WORKER,
  ) {}

  /** 探索を実行する。中止されたら SearchAborted で reject する */
  async run(job: SearchJob): Promise<SearchResult> {
    this.cancel();
    const id = ++this.jobId;
    const ac = new AbortController();
    this.abort = ac;
    const { signal } = ac;
    while (this.slots.length < this.size) this.slots.push(this.newSlot());

    const aborted = new Promise<never>((_, reject) => {
      if (signal.aborted) reject(new SearchAborted());
      signal.addEventListener('abort', () => reject(new SearchAborted()), { once: true });
    });
    // 中止したときに、評価の途中の呼び出しを待たずに抜ける
    const guard = <T>(p: Promise<T>): Promise<T> => Promise.race([p, aborted]);
    aborted.catch(() => undefined);

    const withSlot = async <T>(fn: (h: WorkerHandle) => Promise<T>): Promise<T> => {
      const slot = await guard(this.acquire());
      try {
        return await guard(this.timed(fn(slot.handle)));
      } finally {
        this.release(slot);
      }
    };
    const ev: Evaluator = {
      fast: (b) => withSlot((h) => h.fast(id, b)),
      bound: (b) => withSlot((h) => h.bound(id, b)),
      full: (b) => withSlot((h) => h.full(id, b)),
    };
    try {
      const slots = [...this.slots];
      await guard(Promise.all(slots.map((s) => s.ready)));
      await guard(
        Promise.all(
          slots.map((s) => this.timed(s.handle.init(id, job.input, job.std, job.weights))),
        ),
      );
      return await runSearch(job.input.site, job.input.building, job.std, ev, {
        stallAngles: job.stallAngles,
        concurrency: this.slots.length,
        signal,
        buildableAreaM2: job.buildableAreaM2,
        ...(job.params ? { params: job.params } : {}),
        ...(job.fixedAxisDeg !== undefined ? { fixedAxisDeg: job.fixedAxisDeg } : {}),
        ...(job.onProgress ? { onProgress: job.onProgress } : {}),
      });
    } catch (e) {
      // Worker が使えなくなったら、すべて終了させて次の探索で作り直す（この探索が最新のときだけ）
      if (e instanceof WorkerFailure && this.abort === ac) this.dispose();
      throw e;
    } finally {
      if (this.abort === ac) this.abort = null;
    }
  }

  /** 実行中の探索を中止する。評価の途中の Worker は終了させる */
  cancel(): void {
    if (!this.abort) return;
    this.abort.abort();
    this.abort = null;
    this.slots = this.slots.filter((s) => {
      if (s.busy) s.handle.terminate();
      return !s.busy;
    });
    this.waiters = [];
  }

  /** すべての Worker を終了させる */
  dispose(): void {
    this.cancel();
    for (const s of this.slots) s.handle.terminate();
    this.slots = [];
  }

  /** 生きている Worker の数（テスト用） */
  get liveWorkers(): number {
    return this.slots.length;
  }

  private newSlot(): Slot {
    const handle = this.connect();
    const ms = this.timeouts.startTimeoutMs;
    const ready = withTimeout(
      handle.ping(),
      ms,
      () => new WorkerFailure(`探索の計算（Worker）が ${seconds(ms)} 秒たっても起動しませんでした`),
    ).then(() => undefined);
    ready.catch(() => undefined); // 探索で待つときに扱う
    return { handle, busy: false, ready };
  }

  /** Worker の呼び出しに時間の上限を付ける */
  private timed<T>(p: Promise<T>): Promise<T> {
    const ms = this.timeouts.callTimeoutMs;
    return withTimeout(
      p,
      ms,
      () => new WorkerFailure(`探索の計算（Worker）が ${seconds(ms)} 秒以上応答しません`),
    );
  }

  private acquire(): Promise<Slot> {
    const free = this.slots.find((s) => !s.busy);
    if (free) {
      free.busy = true;
      return Promise.resolve(free);
    }
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  private release(slot: Slot): void {
    if (!this.slots.includes(slot)) return; // 中止で外した Worker
    const next = this.waiters.shift();
    if (next) next(slot);
    else slot.busy = false;
  }
}
