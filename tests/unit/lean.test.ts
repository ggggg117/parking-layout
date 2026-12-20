/**
 * 角度付きの区画の向き（M4 の確認）：区画の傾きが、面している主車路の進行方向と合っていること。
 * あわせて、一方通行のループで横断車路の向きが主車路の流れとつながっていることを確かめる。
 *
 * 判定の方法（実装とは別に、世界座標の形だけから求める）：
 *   - 面している主車路（stall.aisleId）の中心線の向き u と進行方向 direction から、
 *     進行方向の単位ベクトル v = u × direction を作る
 *   - 区画の 4 頂点のうち、中心線に近い 2 点を前辺、遠い 2 点を後辺とする
 *   - 「後辺の中点 − 前辺の中点」と v の内積（傾き）が、D·cotθ（列の端の張り出し）に等しい
 */

import { describe, expect, it } from 'vitest';
import { STANDARDS } from '../../src/config/standards';
import type { Aisle, CandidateParams, LayoutResult, Stall } from '../../src/domain/types';
import { add, dot, normalize, scale, sub, type Vec2 } from '../../src/geo/vec';
import { placeCandidate, type LayoutInput } from '../../src/layout/pipeline';
import { stallDims } from '../../src/layout/stallGeometry';
import { loadFixture } from './fixtureLoader';

/** 区画の傾き（後辺の中点 − 前辺の中点 を進行方向に射影した長さ）と、前辺から後辺への距離 */
export function stallLean(stall: Stall, aisle: Aisle): { lean: number; depth: number } {
  const a = aisle.centerline[0] as Vec2;
  const b = aisle.centerline[aisle.centerline.length - 1] as Vec2;
  const u = normalize(sub(b, a));
  const n = { x: -u.y, y: u.x };
  const dist = (p: Vec2): number => Math.abs(dot(sub(p, a), n));
  const sorted = [...stall.polygon].sort((p, q) => dist(p) - dist(q));
  const mid = (p: Vec2, q: Vec2): Vec2 => scale(add(p, q), 0.5);
  const front = mid(sorted[0] as Vec2, sorted[1] as Vec2);
  const back = mid(sorted[2] as Vec2, sorted[3] as Vec2);
  const v = scale(u, aisle.direction ?? 1);
  return { lean: dot(sub(back, front), v), depth: dist(back) - dist(front) };
}

function checkLean(result: LayoutResult, angle: 60 | 45): void {
  const d = stallDims('standard', angle, STANDARDS);
  const aisles = new Map(result.aisles.map((x) => [x.id, x]));
  expect(result.stalls.length).toBeGreaterThan(0);
  for (const s of result.stalls) {
    const aisle = aisles.get(s.aisleId);
    expect(aisle?.kind).toBe('main');
    if (!aisle) continue;
    expect(aisle.oneWay).toBe(true);
    expect(aisle.direction === 1 || aisle.direction === -1).toBe(true);
    const { lean, depth } = stallLean(s, aisle);
    // 進行方向へ D·cotθ だけ傾き、奥行きは D
    expect(lean).toBeCloseTo(d.shear, 6);
    expect(depth).toBeCloseTo(d.D, 6);
  }
}

/** 横断車路の向き：下の主車路の下流側の端なら上へ（+1）、上流側の端なら下へ（−1） */
function checkLoop(result: LayoutResult): void {
  const mains = result.aisles.filter((x) => x.kind === 'main');
  const crosses = result.aisles.filter((x) => x.kind === 'cross');
  expect(crosses.length).toBeGreaterThan(0);
  for (const c of crosses) {
    expect(c.oneWay).toBe(true);
    const bottom = c.centerline[0] as Vec2;
    const top = c.centerline[1] as Vec2;
    // 下端・上端が中心線の上に乗る主車路
    const on = (m: Aisle, p: Vec2): boolean => {
      const a = m.centerline[0] as Vec2;
      const b = m.centerline[1] as Vec2;
      const u = normalize(sub(b, a));
      const t = dot(sub(p, a), u);
      const off = Math.abs(dot(sub(p, a), { x: -u.y, y: u.x }));
      return off < 1e-6 && t > -1e-6 && t < dot(sub(b, a), u) + 1e-6;
    };
    const lower = mains.find((m) => on(m, bottom));
    const upper = mains.find((m) => on(m, top));
    expect(lower).toBeDefined();
    expect(upper).toBeDefined();
    if (!lower || !upper) continue;
    // 上と下の車路は逆向き
    expect(lower.direction).toBe(-(upper.direction ?? 0));
    const a = lower.centerline[0] as Vec2;
    const b = lower.centerline[1] as Vec2;
    const v = scale(normalize(sub(b, a)), lower.direction ?? 1);
    const mid = scale(add(a, b), 0.5);
    const downstream = dot(sub(bottom, mid), v) > 0;
    expect(c.direction).toBe(downstream ? 1 : -1);
  }
}

const rect = loadFixture('rect_30x50');
const cvs = loadFixture('rect_40x60_cvs');

const CASES: Array<[string, LayoutInput, number]> = [
  ['rect_30x50', rect.input, 0],
  ['rect_30x50', rect.input, 90],
  ['rect_30x50', rect.input, 27],
  ['rect_30x50', rect.input, 151.5],
  ['rect_40x60_cvs', cvs.input, 0],
  ['rect_40x60_cvs', cvs.input, 90],
  ['rect_40x60_cvs', cvs.input, 63],
];

describe('角度付きの区画は、面している主車路の進行方向へ傾く', () => {
  for (const [name, input, axis] of CASES) {
    for (const angle of [60, 45] as const) {
      it(`${name}・軸 ${axis}°・${angle}°`, () => {
        const params: CandidateParams = {
          axisDeg: axis,
          offsetM: 0.7,
          stallAngleDeg: angle,
          crossAisleMode: 'both',
        };
        const { result } = placeCandidate(input, params, STANDARDS);
        checkLean(result, angle);
        checkLoop(result);
      });
    }
  }

  it('向きを反転（firstDir = −1）しても、傾きは進行方向に合う', () => {
    for (const angle of [60, 45] as const) {
      const params: CandidateParams = {
        axisDeg: 0,
        offsetM: 0,
        stallAngleDeg: angle,
        crossAisleMode: 'both',
      };
      const plus = placeCandidate(rect.input, params, STANDARDS).result;
      const minus = placeCandidate(rect.input, params, STANDARDS, undefined, -1).result;
      checkLean(minus, angle);
      checkLoop(minus);
      // 同じ車路の向きが逆になっている
      const dirOf = (r: LayoutResult): Array<number | undefined> =>
        r.aisles.filter((x) => x.kind === 'main').map((x) => x.direction);
      expect(dirOf(minus)).toEqual(dirOf(plus).map((d) => (d === undefined ? d : -d)));
    }
  });

  it('90° の区画は傾かない（主車路は両面通行）', () => {
    const params: CandidateParams = {
      axisDeg: 0,
      offsetM: 0,
      stallAngleDeg: 90,
      crossAisleMode: 'both',
    };
    const { result } = placeCandidate(rect.input, params, STANDARDS);
    const aisles = new Map(result.aisles.map((x) => [x.id, x]));
    for (const s of result.stalls) {
      const aisle = aisles.get(s.aisleId);
      expect(aisle?.oneWay).toBe(false);
      if (aisle) expect(Math.abs(stallLean(s, aisle).lean)).toBeLessThan(1e-9);
    }
    for (const c of result.aisles.filter((x) => x.kind === 'cross')) {
      expect(c.oneWay).toBe(false);
      expect(c.widthM).toBe(6);
    }
  });
});
