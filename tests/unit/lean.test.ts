/**
 * 角度付きの区画の向き（M4 の確認）：区画の傾きが、面している主車路の進行方向と合っていること。
 * あわせて、一方通行のループで横断車路の向きが主車路の流れとつながっていることを確かめる。
 * 横断車路の幅（一方通行は主車路と同じ幅）で、コンビニのわきの 5m に入るかを確かめる。
 * 最後に、一方通行の向きを網全体から決めた案（DECISIONS M4-Q1）でも、傾きが向きに合うことを確かめる。
 *
 * 判定の方法（実装とは別に、世界座標の形だけから求める）：
 *   - 面している主車路（stall.aisleId）の中心線の向き u と進行方向 direction から、
 *     進行方向の単位ベクトル v = u × direction を作る
 *   - 区画の 4 頂点のうち、中心線に近い 2 点を前辺、遠い 2 点を後辺とする
 *   - 「後辺の中点 − 前辺の中点」と v の内積（傾き）が、D·cotθ（列の端の張り出し）に等しい
 */

import { describe, expect, it } from 'vitest';
import { createRectBuilding } from '../../src/domain/building';
import { STANDARDS } from '../../src/config/standards';
import type { Aisle, CandidateParams, LayoutResult, Stall } from '../../src/domain/types';
import { add, dot, normalize, scale, sub, type Vec2 } from '../../src/geo/vec';
import { createEvalContext, evaluateCandidate } from '../../src/layout/evaluate';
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
    // 車いす使用者用区画は 90° の長方形（DECISIONS Q5）
    if (s.kind === 'accessible') continue;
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

describe('横断車路の幅（M3 の確認）：コンビニのわきの 5m', () => {
  // 30m × 50m の敷地の中央にコンビニ（18 × 13m、歩行帯 正面 2m・ほか 1m、正面を南へ）を置くと、
  // 建物＋歩行帯は x 5〜25、y 16.5〜32.5 で、わきの帯の幅は 5m
  const input: LayoutInput = {
    ...rect.input,
    building: createRectBuilding({
      center: { x: 1015, y: 2025 },
      widthM: 18,
      depthM: 13,
      rotationDeg: 180,
      walkwayM: { front: 2, back: 1, left: 1, right: 1 },
    }),
  };
  /** わきの帯（x 0〜5 と x 25〜30）の中で、建物＋歩行帯（y 16.5〜32.5）の横を通る横断車路 */
  const besideBuilding = (r: LayoutResult): Aisle[] =>
    r.aisles.filter((a) => {
      if (a.kind !== 'cross') return false;
      const xs = a.centerline.map((p) => p.x - 1000);
      const ys = a.centerline.map((p) => p.y - 2000);
      const inStrip = xs.every((x) => x <= 5 + 1e-6) || xs.every((x) => x >= 25 - 1e-6);
      return inStrip && Math.min(...ys) < 32.5 && Math.max(...ys) > 16.5;
    });

  it.each([
    [60, 4.5],
    [45, 3.5],
  ] as const)('%i°：一方通行の横断車路（%f m）が帯に入る', (angle, width) => {
    const { result } = placeCandidate(
      input,
      { axisDeg: 0, offsetM: 0, stallAngleDeg: angle, crossAisleMode: 'both' },
      STANDARDS,
    );
    const cs = besideBuilding(result);
    expect(cs.length).toBeGreaterThanOrEqual(2);
    for (const c of cs) {
      expect(c.widthM).toBe(width);
      expect(c.oneWay).toBe(true);
      // 横断車路の帯 [x − w/2, x + w/2] が、わきの帯 [0, 5] または [25, 30] に収まる
      const x = (c.centerline[0] as Vec2).x - 1000;
      const strip = x < 15 ? [0, 5] : [25, 30];
      expect(x - width / 2).toBeGreaterThanOrEqual((strip[0] as number) - 1e-6);
      expect(x + width / 2).toBeLessThanOrEqual((strip[1] as number) + 1e-6);
    }
  });

  it('90°：両面通行の横断車路（6m）は帯に入らない', () => {
    for (const crossAisleMode of ['oneEnd', 'both'] as const) {
      const { result } = placeCandidate(
        input,
        { axisDeg: 0, offsetM: 0, stallAngleDeg: 90, crossAisleMode },
        STANDARDS,
      );
      expect(besideBuilding(result)).toEqual([]);
    }
  });
});

/**
 * 建物のまわりを回るループ（rect_30x50_cvs_center・軸 0°）：建物の前と裏の全幅の主車路が逆向きで、
 * 東のわきの横断車路は下の主車路の流れを受けて上へ、西のわきの横断車路は下へ向かう。
 * 交互の向きでは、わきの帯の横断車路が段ごとに逆向きになり、真ん中の主車路の切れ端のところで流れが
 * 途切れる（入ってくる車路がない）
 */
function checkRing(result: LayoutResult): void {
  const width = (a: Aisle): number =>
    Math.abs((a.centerline[1] as Vec2).x - (a.centerline[0] as Vec2).x);
  const full = result.aisles
    .filter((a) => a.kind === 'main' && width(a) > 29)
    .sort((a, b) => (a.centerline[0] as Vec2).y - (b.centerline[0] as Vec2).y);
  expect(full).toHaveLength(2);
  const bottom = full[0]?.direction ?? 0;
  expect(full[1]?.direction).toBe(-bottom);
  const crosses = result.aisles.filter((a) => a.kind === 'cross');
  expect(crosses.length).toBeGreaterThanOrEqual(4);
  for (const c of crosses) {
    // 横断車路の中心線は下から上（direction 1 が上向き）
    expect((c.centerline[1] as Vec2).y).toBeGreaterThan((c.centerline[0] as Vec2).y);
    const east = (c.centerline[0] as Vec2).x > 1015;
    expect(c.direction).toBe(east ? bottom : -bottom);
  }
}

describe('網全体から決めた一方通行の向きでも、区画は面している主車路の進行方向へ傾く（DECISIONS M4-Q1）', () => {
  const fx = loadFixture('rect_30x50_cvs_center');
  const ctx = createEvalContext(fx.input, STANDARDS);

  it.each([[60], [45]] as const)('rect_30x50_cvs_center・軸 0°・%i°（完全評価の案）', (angle) => {
    for (const offsetM of [0, 1, 2.5]) {
      const ev = evaluateCandidate(ctx, {
        axisDeg: 0,
        offsetM,
        stallAngleDeg: angle,
        crossAisleMode: 'both',
      });
      expect(ev.excluded).toBeNull();
      checkLean(ev.result, angle);
      checkRing(ev.result);
    }
  });
});
