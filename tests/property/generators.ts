/**
 * プロパティベーステストの生成器（敷地・建物・除外エリア）。buildable と packer のテストで共有する。
 */

import * as fc from 'fast-check';
import type { Building, Exclusion, Ring } from '../../src/domain/types';
import { isSimpleRing, signedArea } from '../../src/geo/polygon';
import type { Vec2 } from '../../src/geo/vec';

/** 点群の凸包（Andrew の方法、反時計回り） */
export function convexHull(points: Vec2[]): Ring {
  const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const cross = (o: Vec2, a: Vec2, b: Vec2): number =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Vec2[] = [];
  for (const q of p) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2] as Vec2, lower[lower.length - 1] as Vec2, q) <= 0
    )
      lower.pop();
    lower.push(q);
  }
  const upper: Vec2[] = [];
  for (const q of [...p].reverse()) {
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2] as Vec2, upper[upper.length - 1] as Vec2, q) <= 0
    )
      upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

const coord = fc.integer({ min: 0, max: 800 }).map((v) => v / 10);
const point = fc.record({ x: coord, y: coord });

/** 凸多角形の敷地（面積 300㎡ 以上） */
export const convexSite = fc
  .array(point, { minLength: 4, maxLength: 12 })
  .map(convexHull)
  .filter((r) => r.length >= 3 && signedArea(r) > 300 && isSimpleRing(r));

/** 星形の凹多角形の敷地（中心から見た角度の順に頂点を並べる） */
export const starSite = fc
  .array(
    fc.record({
      a: fc.integer({ min: 0, max: 3599 }),
      r: fc.integer({ min: 150, max: 400 }),
    }),
    { minLength: 5, maxLength: 12 },
  )
  .map((vs) => {
    const uniq = [...new Map(vs.map((v) => [v.a, v])).values()].sort((p, q) => p.a - q.a);
    return uniq.map(({ a, r }) => ({
      x: 40 + (r / 10) * Math.cos((a / 10) * (Math.PI / 180)),
      y: 40 + (r / 10) * Math.sin((a / 10) * (Math.PI / 180)),
    }));
  })
  .filter((r) => r.length >= 3 && signedArea(r) > 300 && isSimpleRing(r));

export const siteRing = fc.oneof(convexSite, starSite);

export const buildingArb: fc.Arbitrary<Building | null> = fc.option(
  fc.record({
    center: fc
      .record({ x: fc.integer({ min: 100, max: 700 }), y: fc.integer({ min: 100, max: 700 }) })
      .map((c) => ({ x: c.x / 10, y: c.y / 10 })),
    widthM: fc.integer({ min: 50, max: 250 }).map((v) => v / 10),
    depthM: fc.integer({ min: 50, max: 250 }).map((v) => v / 10),
    rotationDeg: fc.integer({ min: 0, max: 359 }),
    entranceSide: fc.constantFrom(
      'front' as const,
      'back' as const,
      'left' as const,
      'right' as const,
    ),
    walkwayM: fc.record({
      front: fc.integer({ min: 0, max: 30 }).map((v) => v / 10),
      back: fc.integer({ min: 0, max: 30 }).map((v) => v / 10),
      left: fc.integer({ min: 0, max: 30 }).map((v) => v / 10),
      right: fc.integer({ min: 0, max: 30 }).map((v) => v / 10),
    }),
  }),
  { nil: null },
);

export const exclusionsArb: fc.Arbitrary<Exclusion[]> = fc.array(
  fc
    .record({
      x: fc.integer({ min: 0, max: 700 }),
      y: fc.integer({ min: 0, max: 700 }),
      w: fc.integer({ min: 10, max: 200 }),
      h: fc.integer({ min: 10, max: 200 }),
    })
    .map(({ x, y, w, h }) => ({
      id: `x-${x}-${y}`,
      polygon: [
        { x: x / 10, y: y / 10 },
        { x: (x + w) / 10, y: y / 10 },
        { x: (x + w) / 10, y: (y + h) / 10 },
        { x: x / 10, y: (y + h) / 10 },
      ],
    })),
  { maxLength: 3 },
);

export const setbackArb = fc.integer({ min: 0, max: 30 }).map((v) => v / 10);
