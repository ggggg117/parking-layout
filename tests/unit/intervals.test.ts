/**
 * 帯の自由な区間（layout/intervals.ts）。
 */

import { describe, expect, it } from 'vitest';
import type { PolygonM, Ring } from '../../src/domain/types';
import {
  OBSTACLE_PAD_M,
  countInIntervals,
  freeIntervals,
  intersectIntervals,
  mergeIntervals,
  placeInInterval,
  subtractIntervals,
  type Interval,
} from '../../src/layout/intervals';

const rect = (x0: number, y0: number, x1: number, y1: number): Ring => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
const poly = (outer: Ring, holes: Ring[] = []): PolygonM => ({ outer, holes });

function expectIntervals(got: Interval[], want: Array<[number, number]>): void {
  expect(got.length).toBe(want.length);
  got.forEach((iv, i) => {
    const w = want[i] as [number, number];
    expect(iv[0]).toBeCloseTo(w[0], 6);
    expect(iv[1]).toBeCloseTo(w[1], 6);
  });
}

const flat = (ya: number, yb: number) => ({ ya, yb, slope: 0, yFront: ya });

describe('区間の演算', () => {
  it('和・共通部分・差', () => {
    expectIntervals(
      mergeIntervals([
        [5, 7],
        [0, 2],
        [1, 3],
      ]),
      [
        [0, 3],
        [5, 7],
      ],
    );
    expectIntervals(
      intersectIntervals(
        [
          [0, 10],
          [20, 30],
        ],
        [[5, 25]],
      ),
      [
        [5, 10],
        [20, 25],
      ],
    );
    expectIntervals(
      subtractIntervals(
        [[0, 30]],
        [
          [0, 6],
          [24, 30],
        ],
      ),
      [[6, 24]],
    );
    expectIntervals(
      subtractIntervals(
        [[0, 10]],
        [
          [3, 4],
          [3.5, 6],
        ],
      ),
      [
        [0, 3],
        [6, 10],
      ],
    );
  });

  it('区画を中央にそろえて置く（余りは両端に均等）', () => {
    const xs = placeInInterval([6, 30], 2.5);
    expect(xs.length).toBe(9);
    expect(xs[0]).toBeCloseTo(6.75, 9);
    expect(xs[8]).toBeCloseTo(26.75, 9);
    // ちょうど割り切れる長さは、1mm の許容誤差で切り捨てない
    expect(countInIntervals([[0, 10 - 0.0005]], 2.5)).toBe(4);
    expect(countInIntervals([[0, 10 - 0.002]], 2.5)).toBe(3);
  });
});

describe('freeIntervals', () => {
  const R = poly(rect(0, 0, 30, 50));

  it('長方形の中の帯は全幅', () => {
    expectIntervals(freeIntervals([R], flat(0, 5)), [[0, 30]]);
    expectIntervals(freeIntervals([R], flat(45, 50)), [[0, 30]]);
  });

  it('領域からはみ出す帯は空', () => {
    expect(freeIntervals([R], flat(48, 53))).toEqual([]);
    expect(freeIntervals([R], flat(-1, 4))).toEqual([]);
  });

  it('許容誤差：帯が 1mm 未満はみ出すだけなら全幅とみなす', () => {
    expectIntervals(freeIntervals([R], flat(45.0005, 50.0005)), [[0, 30]]);
  });

  it('U 字形：帯がくぼみにかかると両腕の区間に分かれる', () => {
    // 40 × 60 から x 10〜30、y 0〜16 を除いた形
    const U = poly([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 16 },
      { x: 30, y: 16 },
      { x: 30, y: 0 },
      { x: 40, y: 0 },
      { x: 40, y: 60 },
      { x: 0, y: 60 },
    ]);
    expectIntervals(freeIntervals([U], flat(0, 5)), [
      [0, 10],
      [30, 40],
    ]);
    expectIntervals(freeIntervals([U], flat(11, 16)), [
      [0, 10],
      [30, 40],
    ]);
    expectIntervals(freeIntervals([U], flat(13, 18)), [
      [0, 10],
      [30, 40],
    ]);
    expectIntervals(freeIntervals([U], flat(16, 21)), [[0, 40]]);
  });

  it('穴（除外エリア）で区間が分かれる。帯にかからない穴は影響しない', () => {
    const H = poly(rect(0, 0, 30, 50), [[...rect(10, 20, 20, 30)].reverse()]);
    expectIntervals(freeIntervals([H], flat(18, 23)), [
      [0, 10],
      [20, 30],
    ]);
    expectIntervals(freeIntervals([H], flat(30, 35)), [[0, 30]]);
  });

  it("せん断した帯：平行四辺形が収まる x' の範囲（60° の例）", () => {
    const cot = 1 / Math.sqrt(3);
    const D = 5.580127;
    // 下の車路を向く列：前辺 y = 0、奥へ +x にずれる。x' = x − cot·y
    const got = freeIntervals([R], { ya: 0, yb: D, slope: cot, yFront: 0 });
    // 左端は前辺で 0、右端は後辺が 30 に当たる 30 − D·cotθ = 26.778
    expectIntervals(got, [[0, 30 - D * cot]]);
    // 上の車路を向く列（前辺が上）で、奥へ −x にずれる場合
    const got2 = freeIntervals([R], { ya: 10, yb: 10 + D, slope: cot, yFront: 10 + D });
    expectIntervals(got2, [[D * cot, 30]]);
  });

  it('障害物（横断車路の帯）を除く（両側に 0.5mm 広げて取り除く）', () => {
    expect(OBSTACLE_PAD_M).toBeCloseTo(0.0005, 12);
    const band = rect(0, 5, 6, 27);
    expectIntervals(freeIntervals([R], flat(11, 16), [band]), [[6 + OBSTACLE_PAD_M, 30]]);
    // 帯の端に接するだけなら除かない
    expectIntervals(freeIntervals([R], flat(0, 5), [band]), [[0, 30]]);
    // せん断した列では、障害物の x' の範囲も傾く
    const cot = 1 / Math.sqrt(3);
    const got = freeIntervals([R], { ya: 11, yb: 16, slope: cot, yFront: 11 }, [
      rect(24, 5, 30, 27),
    ]);
    // 障害物の左辺 x = 24 は、x' = 24 − cot·(y − 11) で y = 16 のとき最小 24 − 5·cot
    expectIntervals(got, [[0, 24 - 5 * cot - OBSTACLE_PAD_M]]);
  });
});
