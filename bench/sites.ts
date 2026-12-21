/**
 * ベンチマークの敷地（仕様 10.3：1,000㎡ と 5,000㎡）。
 * 座標は平面直角座標系の m（原点から離れた位置に置く）。
 */

import { createRectBuilding } from '../src/domain/building';
import { createSite } from '../src/domain/project';
import type { Building, Ring, Vec2 } from '../src/domain/types';
import type { LayoutInput } from '../src/layout/pipeline';

const O: Vec2 = { x: -12_345.6, y: 34_567.8 };

function ring(pts: Array<[number, number]>): Ring {
  return pts.map(([x, y]) => ({ x: O.x + x, y: O.y + y }));
}

function building(cx: number, cy: number, w: number, d: number, rot: number): Building {
  return createRectBuilding({
    center: { x: O.x + cx, y: O.y + cy },
    widthM: w,
    depthM: d,
    rotationDeg: rot,
    walkwayM: { front: 2, back: 1, left: 1, right: 1 },
  });
}

/** L 字の建物（ローカル座標の外形）。入口は南の辺（辺 0）の中点 */
function lBuilding(cx: number, cy: number, outline: Array<[number, number]>): Building {
  return {
    center: { x: O.x + cx, y: O.y + cy },
    rotationDeg: 0,
    shape: { kind: 'polygon', outline: outline.map(([x, y]) => ({ x, y })) },
    entrance: { edgeIndex: 0, t: 0.5 },
    walkwayM: { front: 2, back: 1, left: 1, right: 1 },
  };
}

function input(outer: Array<[number, number]>, b: Building | null, entranceT: number): LayoutInput {
  return {
    site: { ...createSite(ring(outer), 9), roadEdges: [0] },
    building: b,
    entrances: [{ id: 'e1', edgeIndex: 0, t: entranceT, widthM: 6, kind: 'both' }],
    exclusions: [],
    feeCharged: false,
  };
}

export interface BenchSite {
  name: string;
  areaM2: number;
  /** 仕様 10.3 の上限 [ms] */
  limitMs: number;
  input: LayoutInput;
}

export const BENCH_SITES: BenchSite[] = [
  {
    name: '1,000㎡ 長方形 25×40（建物なし）',
    areaM2: 1000,
    limitMs: 3000,
    input: input(
      [
        [0, 0],
        [25, 0],
        [25, 40],
        [0, 40],
      ],
      null,
      0.5,
    ),
  },
  {
    name: '1,000㎡ 長方形 25×40＋コンビニ（奥）',
    areaM2: 1000,
    limitMs: 3000,
    input: input(
      [
        [0, 0],
        [25, 0],
        [25, 40],
        [0, 40],
      ],
      building(12.5, 32.5, 18, 13, 180),
      0.5,
    ),
  },
  {
    name: '5,000㎡ 長方形 50×100＋ドラッグストア（奥）',
    areaM2: 5000,
    limitMs: 10000,
    input: input(
      [
        [0, 0],
        [50, 0],
        [50, 100],
        [0, 100],
      ],
      building(25, 83, 40, 30, 180),
      0.5,
    ),
  },
  {
    // M7-1：多角形の建物（40 × 30m から北東の 15 × 12m を切り欠いた L 字）
    name: '5,000㎡ 長方形 50×100＋L 字の建物（奥）',
    areaM2: 5000,
    limitMs: 10000,
    input: input(
      [
        [0, 0],
        [50, 0],
        [50, 100],
        [0, 100],
      ],
      lBuilding(25, 80, [
        [-20, -15],
        [20, -15],
        [20, 3],
        [5, 3],
        [5, 15],
        [-20, 15],
      ]),
      0.5,
    ),
  },
  {
    name: '5,000㎡ L 字形（建物なし）',
    areaM2: 5000,
    limitMs: 10000,
    input: input(
      [
        [0, 0],
        [100, 0],
        [100, 30],
        [50, 30],
        [50, 70],
        [0, 70],
      ],
      null,
      0.3,
    ),
  },
];
