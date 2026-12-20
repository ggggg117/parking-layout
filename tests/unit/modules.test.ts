/**
 * 列モジュールの並べ方（layout/modules.ts）。動的計画法の結果を、すべての並べ方を数え上げた
 * 結果と比べる（設計書 §7「modules の DP（小さな例を全探索の結果と比較）」）。
 */

import { describe, expect, it } from 'vitest';
import { STANDARDS } from '../../src/config/standards';
import type { CrossAisleMode, PolygonM, Ring, StallAngle } from '../../src/domain/types';
import { EPS_M, rotate } from '../../src/geo/vec';
import {
  createStripContext,
  planStrips,
  type RowSpec,
  type StripContext,
  type StripPlanInput,
} from '../../src/layout/modules';
import { crossAisleSpec, mainAisleSpec, stallDims } from '../../src/layout/stallGeometry';

const rect = (x0: number, y0: number, x1: number, y1: number): Ring => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

interface Value {
  stalls: number;
  aisles: number;
  rows: number;
}

function better(p: Value, q: Value): boolean {
  if (p.stalls !== q.stalls) return p.stalls > q.stalls;
  if (p.aisles !== q.aisles) return p.aisles < q.aisles;
  return p.rows < q.rows;
}

type Token = 'A' | 'F' | 'P';

/** 並べ方（記号の列）を、modules.ts とは別に組み立てて台数を数える */
function evaluate(ctx: StripContext, seq: readonly Token[]): Value {
  const { y0, D, a } = ctx.input;
  const f = ctx.input.firstDir ?? 1;
  const aisles: Array<{ ya: number; dir: 1 | -1 }> = [];
  const rows: Array<{ ya: number; face: 'below' | 'above'; aisle: number }> = [];
  let y = y0;
  for (const t of seq) {
    if (t === 'A') {
      aisles.push({ ya: y, dir: (aisles.length % 2 === 0 ? f : -f) as 1 | -1 });
      y += a;
    } else {
      rows.push({
        ya: y,
        face: t === 'F' ? 'below' : 'above',
        aisle: t === 'F' ? aisles.length - 1 : aisles.length,
      });
      y += D;
    }
  }
  let stalls = 0;
  for (const r of rows) {
    const faced = aisles[r.aisle];
    if (!faced) throw new Error('row without aisle');
    const spec: RowSpec = { ya: r.ya, face: r.face, dir: faced.dir };
    // 2 本の車路の間の列なら、その組の横断車路を障害物にする
    const lower = r.face === 'below' ? r.aisle : r.aisle - 1;
    const lo = aisles[lower];
    const hi = aisles[lower + 1];
    const bands = lo && hi ? ctx.crossRings(lo.ya, hi.ya) : [];
    stalls += ctx.rowValue(spec, bands);
  }
  return { stalls, aisles: aisles.length, rows: rows.length };
}

function bruteForce(ctx: StripContext): Value {
  const { y0, yMax, D, a } = ctx.input;
  let best: Value = { stalls: 0, aisles: 0, rows: 0 };
  const seq: Token[] = [];
  const rec = (y: number, s: 'S' | Token): void => {
    if (s !== 'P') {
      const v = evaluate(ctx, seq);
      if (better(v, best)) best = v;
    }
    const fits = (h: number): boolean => y + h <= yMax + EPS_M;
    if (s !== 'A' && fits(a)) {
      seq.push('A');
      rec(y + a, 'A');
      seq.pop();
    }
    if (s === 'A' && fits(D)) {
      seq.push('F');
      rec(y + D, 'F');
      seq.pop();
    }
    if ((s === 'S' || s === 'F') && fits(D + a)) {
      seq.push('P');
      rec(y + D, 'P');
      seq.pop();
    }
  };
  rec(y0, 'S');
  return best;
}

function context(
  poly: PolygonM,
  angle: StallAngle,
  mode: CrossAisleMode,
  offset: number,
  entranceX: number | null,
  firstDir: 1 | -1 = 1,
): StripContext {
  const d = stallDims('standard', angle, STANDARDS);
  const ys = poly.outer.map((v) => v.y);
  const input: StripPlanInput = {
    polys: [poly],
    y0: Math.min(...ys) + offset,
    yMax: Math.max(...ys),
    D: d.D,
    a: mainAisleSpec(angle, STANDARDS).widthM,
    P: d.P,
    cot: d.cot,
    crossWidth: crossAisleSpec(angle, STANDARDS).widthM,
    crossMode: angle === 90 ? mode : 'both',
    entranceX,
    firstDir,
  };
  return createStripContext(input);
}

const U: PolygonM = {
  outer: [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 16 },
    { x: 30, y: 16 },
    { x: 30, y: 0 },
    { x: 40, y: 0 },
    { x: 40, y: 60 },
    { x: 0, y: 60 },
  ],
  holes: [],
};
const L_SHAPE: PolygonM = {
  outer: [
    { x: 0, y: 0 },
    { x: 45, y: 0 },
    { x: 45, y: 20 },
    { x: 20, y: 20 },
    { x: 20, y: 42 },
    { x: 0, y: 42 },
  ],
  holes: [],
};
const WITH_HOLE: PolygonM = {
  outer: rect(0, 0, 38, 44),
  holes: [[...rect(14, 18, 24, 28)].reverse()],
};
const TILTED: PolygonM = { outer: rect(0, 0, 36, 28).map((v) => rotate(v, 17)), holes: [] };
const TRAPEZOID: PolygonM = {
  outer: [
    { x: 0, y: 0 },
    { x: 50, y: 0 },
    { x: 38, y: 33 },
    { x: 6, y: 33 },
  ],
  holes: [],
};

const SHAPES: Array<[string, PolygonM]> = [
  ['長方形 30×50', { outer: rect(0, 0, 30, 50), holes: [] }],
  ['長方形 50×30', { outer: rect(0, 0, 50, 30), holes: [] }],
  ['U 字形', U],
  ['L 字形', L_SHAPE],
  ['穴あき', WITH_HOLE],
  ['傾いた長方形', TILTED],
  ['台形', TRAPEZOID],
];

describe('planStrips：動的計画法 ＝ 全探索', () => {
  for (const [name, poly] of SHAPES) {
    for (const angle of [90, 60, 45] as const) {
      const modes: CrossAisleMode[] = angle === 90 ? ['none', 'oneEnd', 'both'] : ['both'];
      for (const mode of modes) {
        it(`${name}・${angle}°・${mode}`, () => {
          for (const offset of [0, 1.3, 2.75]) {
            for (const [ex, f] of [
              [null, 1],
              [1000, 1],
              [null, -1],
            ] as const) {
              const ctx = context(poly, angle, mode, offset, ex, f);
              const plan = planStrips(ctx);
              const brute = bruteForce(ctx);
              expect({ stalls: plan.stalls, aisles: plan.aisles, rows: plan.rows }).toEqual(brute);
              // 動的計画法が返した帯の列を数え直しても同じ値になる
              const seq: Token[] = plan.strips.map((s) =>
                s.kind === 'aisle' ? 'A' : s.face === 'below' ? 'F' : 'P',
              );
              expect(evaluate(ctx, seq).stalls).toBe(plan.stalls);
            }
          }
        });
      }
    }
  }
});

describe('planStrips：帯の並び', () => {
  it('30×50（車路が x の向き）・90°・横断車路なし：R A R R A R R A R の 72 台', () => {
    const ctx = context({ outer: rect(0, 0, 30, 50), holes: [] }, 90, 'none', 0, null);
    const plan = planStrips(ctx);
    const word = plan.strips.map((s) => (s.kind === 'aisle' ? 'A' : 'R')).join('');
    expect(word).toBe('RARRARRAR');
    expect(plan.stalls).toBe(72);
    // 帯は隙間なく積まれ、y = 48 で終わる（余り 2m）
    const last = plan.strips[plan.strips.length - 1];
    expect(last?.yb).toBeCloseTo(48, 9);
  });

  it('角度付きは主車路の向きが交互、区画は進行方向へ傾く', () => {
    const ctx = context({ outer: rect(0, 0, 30, 50), holes: [] }, 60, 'both', 0, null);
    const plan = planStrips(ctx);
    const dirs = plan.strips.flatMap((s) => (s.kind === 'aisle' ? [s.dir] : []));
    expect(dirs).toEqual([1, -1, 1]);
    const cot = 1 / Math.sqrt(3);
    for (const s of plan.strips) {
      if (s.kind !== 'row') continue;
      const dir = dirs[s.aisleIndex] as number;
      // 奥へ進むと進行方向へずれる：下の車路を向く列は奥が +y なので slope = dir·cot
      const want = s.face === 'below' ? dir * cot : -dir * cot;
      expect(s.slope).toBeCloseTo(want, 9);
    }
  });

  it('firstDir = −1 なら向きが逆から始まり、傾きも逆になる', () => {
    const ctx = context({ outer: rect(0, 0, 30, 50), holes: [] }, 60, 'both', 0, null, -1);
    const plan = planStrips(ctx);
    const dirs = plan.strips.flatMap((s) => (s.kind === 'aisle' ? [s.dir] : []));
    expect(dirs).toEqual([-1, 1, -1]);
    const cot = 1 / Math.sqrt(3);
    for (const s of plan.strips) {
      if (s.kind !== 'row') continue;
      const dir = dirs[s.aisleIndex] as number;
      expect(s.slope).toBeCloseTo(s.face === 'below' ? dir * cot : -dir * cot, 9);
    }
  });

  it('開始位置より上に入らない島は空', () => {
    const ctx = context({ outer: rect(0, 0, 30, 4), holes: [] }, 90, 'none', 0, null);
    expect(planStrips(ctx).strips).toEqual([]);
  });
});

describe('横断車路の帯（crossBands）', () => {
  it('片側の端は出入口に近い方。出入口がなければ始端', () => {
    const poly = { outer: rect(0, 0, 30, 50), holes: [] };
    const start = context(poly, 90, 'oneEnd', 0, null).crossBands(5, 21);
    expect(start.length).toBe(1);
    expect(start[0]?.side).toBe('start');
    expect(start[0]?.ring[0]?.x).toBeCloseTo(0, 9);
    const end = context(poly, 90, 'oneEnd', 0, 29).crossBands(5, 21);
    expect(end[0]?.ring[0]?.x).toBeCloseTo(24, 9);
    expect(end[0]?.side).toBe('end');
    // 帯は下の車路の下端から上の車路の上端まで
    expect(end[0]?.ring[0]?.y).toBeCloseTo(5, 9);
    expect(end[0]?.ring[2]?.y).toBeCloseTo(27, 9);
  });

  it('両端：間隔が横断車路の幅以上なら 2 本、足りなければ始端だけ', () => {
    const wide = context({ outer: rect(0, 0, 30, 50), holes: [] }, 90, 'both', 0, null);
    expect(wide.crossBands(5, 21).length).toBe(2);
    const narrow = context({ outer: rect(0, 0, 17, 50), holes: [] }, 90, 'both', 0, null);
    expect(narrow.crossBands(5, 21).length).toBe(1);
  });

  it('U 字形：車路の区間の組ごとに置く（両腕それぞれ）', () => {
    const ctx = context(U, 90, 'oneEnd', 0, null);
    // 下の車路 y 5〜11 は両腕に分かれ、上の車路 y 16〜22 は全幅
    const bands = ctx.crossBands(5, 16);
    expect(bands.length).toBe(2);
    const xs = bands.map((b) => b.ring[0]?.x ?? Number.NaN).sort((p, q) => p - q);
    expect(xs[0]).toBeCloseTo(0, 9);
    expect(xs[1]).toBeCloseTo(30, 9);
  });

  it('横断車路なし（none）は空', () => {
    const ctx = context({ outer: rect(0, 0, 30, 50), holes: [] }, 90, 'none', 0, null);
    expect(ctx.crossBands(5, 21)).toEqual([]);
  });
});
