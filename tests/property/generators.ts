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

const centerArb = fc
  .record({ x: fc.integer({ min: 100, max: 700 }), y: fc.integer({ min: 100, max: 700 }) })
  .map((c) => ({ x: c.x / 10, y: c.y / 10 }));

const walkwayArb = fc.record({
  front: fc.integer({ min: 0, max: 30 }).map((v) => v / 10),
  back: fc.integer({ min: 0, max: 30 }).map((v) => v / 10),
  left: fc.integer({ min: 0, max: 30 }).map((v) => v / 10),
  right: fc.integer({ min: 0, max: 30 }).map((v) => v / 10),
});

/** 入口：辺の番号は外形の辺の数で割った余りにする */
const entranceArb = fc.record({
  edge: fc.integer({ min: 0, max: 99 }),
  t: fc.integer({ min: 0, max: 100 }).map((v) => v / 100),
});

const rectBuildingArb: fc.Arbitrary<Building> = fc
  .record({
    center: centerArb,
    widthM: fc.integer({ min: 50, max: 250 }).map((v) => v / 10),
    depthM: fc.integer({ min: 50, max: 250 }).map((v) => v / 10),
    rotationDeg: fc.integer({ min: 0, max: 359 }),
    entrance: entranceArb,
    walkwayM: walkwayArb,
  })
  .map(({ center, widthM, depthM, rotationDeg, entrance, walkwayM }) => ({
    center,
    rotationDeg,
    shape: { kind: 'rect' as const, widthM, depthM },
    entrance: { edgeIndex: entrance.edge % 4, t: entrance.t },
    walkwayM,
  }));

/** 多角形の建物（ローカル座標の外形・反時計回り） */
function polygonBuilding(
  outline: Ring,
  center: Vec2,
  rotationDeg: number,
  entrance: { edge: number; t: number },
  walkwayM: Building['walkwayM'],
): Building {
  return {
    center,
    rotationDeg,
    shape: { kind: 'polygon', outline },
    entrance: { edgeIndex: entrance.edge % outline.length, t: entrance.t },
    walkwayM,
  };
}

/** L 字の建物：w × d の長方形から、角の nw × nd を切り欠いたもの */
export const lShapeBuildingArb: fc.Arbitrary<Building> = fc
  .record({
    center: centerArb,
    w: fc.integer({ min: 80, max: 250 }),
    d: fc.integer({ min: 80, max: 250 }),
    nw: fc.integer({ min: 20, max: 70 }),
    nd: fc.integer({ min: 20, max: 70 }),
    rotationDeg: fc.integer({ min: 0, max: 359 }),
    entrance: entranceArb,
    walkwayM: walkwayArb,
  })
  .map(({ center, w, d, nw, nd, rotationDeg, entrance, walkwayM }) => {
    const hw = w / 20;
    const hd = d / 20;
    const cx = hw - nw / 10;
    const cy = hd - nd / 10;
    const outline: Ring = [
      { x: -hw, y: -hd },
      { x: hw, y: -hd },
      { x: hw, y: cy },
      { x: cx, y: cy },
      { x: cx, y: hd },
      { x: -hw, y: hd },
    ];
    return polygonBuilding(outline, center, rotationDeg, entrance, walkwayM);
  });

/** 星形の建物（中心から見た角度の順に頂点を並べた凹多角形。鋭い角を含む） */
export const starBuildingArb: fc.Arbitrary<Building> = fc
  .record({
    center: centerArb,
    vs: fc.array(
      fc.record({
        a: fc.integer({ min: 0, max: 359 }),
        r: fc.integer({ min: 30, max: 120 }),
      }),
      { minLength: 5, maxLength: 10 },
    ),
    rotationDeg: fc.integer({ min: 0, max: 359 }),
    entrance: entranceArb,
    walkwayM: walkwayArb,
  })
  .map(({ center, vs, rotationDeg, entrance, walkwayM }) => {
    const uniq = [...new Map(vs.map((v) => [v.a, v])).values()].sort((p, q) => p.a - q.a);
    const outline: Ring = uniq.map(({ a, r }) => ({
      x: (r / 10) * Math.cos(a * (Math.PI / 180)),
      y: (r / 10) * Math.sin(a * (Math.PI / 180)),
    }));
    return { outline, center, rotationDeg, entrance, walkwayM };
  })
  .filter(({ outline }) => outline.length >= 3 && signedArea(outline) > 10 && isSimpleRing(outline))
  .map(({ outline, center, rotationDeg, entrance, walkwayM }) =>
    polygonBuilding(outline, center, rotationDeg, entrance, walkwayM),
  );

/** 建物：なし・長方形・L 字・星形 */
export const buildingArb: fc.Arbitrary<Building | null> = fc.option(
  fc.oneof(
    { arbitrary: rectBuildingArb, weight: 2 },
    { arbitrary: lShapeBuildingArb, weight: 1 },
    { arbitrary: starBuildingArb, weight: 1 },
  ),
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
