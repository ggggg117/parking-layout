/**
 * 配置可能領域（仕様 7.1）のプロパティベーステスト（fast-check）。
 * ランダムな凸多角形と星形の凹多角形の敷地に、建物と除外エリアを置いて、次が常に成り立つことを確かめる。
 *   1. A は敷地の内側にある
 *   2. A は建物＋歩行帯、除外エリアと重ならない
 *   3. A のどの点も、敷地の境界からセットバック以上離れている
 *   4. 残した島はどれも 1㎡ 以上
 *   5. 面積の関係：A ＋ 捨てた破片 ≦ セットバックの内側 ≦ 敷地
 * あわせて、頂点を追加・削除したときに出入口の地上の位置が保たれることを確かめる。
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { resolveStandards } from '../../src/config/standards';
import { createSite } from '../../src/domain/project';
import type { Building, Entrance, Exclusion, PolygonM, Ring } from '../../src/domain/types';
import { buildingRing } from '../../src/domain/building';
import { entranceGeometry } from '../../src/domain/entrance';
import { remapSiteRefs } from '../../src/domain/siteEdit';
import { computeBuildable, outsideAreaM2, overlapAreaM2 } from '../../src/layout/buildable';
import { ensureCCW, isSimpleRing, perimeter, polygonArea, signedArea } from '../../src/geo/polygon';
import { projectOnSegment } from '../../src/domain/entrance';
import { distance, type Vec2 } from '../../src/geo/vec';

const std = resolveStandards();

/** 点群の凸包（Andrew の方法、反時計回り） */
function convexHull(points: Vec2[]): Ring {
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
const convexSite = fc
  .array(point, { minLength: 4, maxLength: 12 })
  .map(convexHull)
  .filter((r) => r.length >= 3 && signedArea(r) > 300 && isSimpleRing(r));

/** 星形の凹多角形の敷地（中心から見た角度の順に頂点を並べる） */
const starSite = fc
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

const siteRing = fc.oneof(convexSite, starSite);

const buildingArb: fc.Arbitrary<Building | null> = fc.option(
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

const exclusionsArb: fc.Arbitrary<Exclusion[]> = fc.array(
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

const setbackArb = fc.integer({ min: 0, max: 30 }).map((v) => v / 10);

/** 点から多角形の境界までの距離 */
function distToBoundary(p: Vec2, poly: PolygonM): number {
  let d = Number.POSITIVE_INFINITY;
  for (const r of [poly.outer, ...poly.holes]) {
    for (let i = 0; i < r.length; i++) {
      const a = r[i] as Vec2;
      const b = r[(i + 1) % r.length] as Vec2;
      d = Math.min(d, projectOnSegment(p, a, b).distanceM);
    }
  }
  return d;
}

describe('配置可能領域の性質', () => {
  it('どんな敷地・建物・除外エリアでも 1〜5 が成り立つ', () => {
    fc.assert(
      fc.property(
        siteRing,
        setbackArb,
        buildingArb,
        exclusionsArb,
        (outer, setbackM, building, exclusions) => {
          const site = { ...createSite(ensureCCW(outer), 9), setbackM };
          const b = computeBuildable({ site, building, exclusions }, std);
          const S: PolygonM = site.boundary;
          // mm に丸めるため、面積の許容誤差は「周長 × 1mm」程度
          const tol =
            (perimeter(S.outer) +
              (building ? 2 * (building.widthM + building.depthM) + 20 : 0) +
              exclusions.length * 80) *
            1e-3;

          // 1. 敷地の内側
          expect(outsideAreaM2(b.islands, [S])).toBeLessThan(tol);
          // 2. 建物＋歩行帯、除外エリアと重ならない
          if (building) {
            expect(b.walkway).not.toBeNull();
            expect(
              overlapAreaM2(b.islands, [{ outer: b.walkway as Ring, holes: [] }]),
            ).toBeLessThan(tol);
            expect(
              overlapAreaM2(b.islands, [{ outer: buildingRing(building), holes: [] }]),
            ).toBeLessThan(tol);
          }
          for (const x of exclusions) {
            expect(overlapAreaM2(b.islands, [{ outer: x.polygon, holes: [] }])).toBeLessThan(tol);
          }
          // 3. 境界からセットバック以上離れている（丸めの分 2mm まで許す）
          for (const is of b.islands) {
            for (const v of [...is.outer, ...is.holes.flat()]) {
              expect(distToBoundary(v, S)).toBeGreaterThan(setbackM - 0.002);
            }
          }
          // 4. 島はどれも下限以上
          for (const is of b.islands)
            expect(polygonArea(is)).toBeGreaterThanOrEqual(std.buildable.minFragmentM2 - 1e-6);
          // 5. 面積の関係
          const innerArea = b.inner.reduce((s, p) => s + polygonArea(p), 0);
          expect(b.areaM2 + b.fragmentsAreaM2).toBeLessThanOrEqual(innerArea + tol);
          expect(innerArea).toBeLessThanOrEqual(polygonArea(S) + tol);
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe('頂点の追加・削除と出入口', () => {
  it('頂点を追加しても削除しても、出入口の地上の位置は変わらない', () => {
    fc.assert(
      fc.property(
        convexSite,
        fc.nat(),
        fc.integer({ min: 1, max: 99 }),
        fc.integer({ min: 1, max: 99 }),
        (ring, edgeSeed, splitPct, tPct) => {
          const n = ring.length;
          const edge = edgeSeed % n;
          const a = ring[edge] as Vec2;
          const bb = ring[(edge + 1) % n] as Vec2;
          const s = splitPct / 100;
          const mid = { x: a.x + (bb.x - a.x) * s, y: a.y + (bb.y - a.y) * s };
          const inserted: Ring = [...ring.slice(0, edge + 1), mid, ...ring.slice(edge + 1)];
          const e: Entrance = { id: 'e', edgeIndex: edge, t: tPct / 100, widthM: 0, kind: 'both' };
          const before = entranceGeometry(ring, e)?.center as Vec2;
          // 追加
          const r1 = remapSiteRefs(ring, inserted, [edge], [e]);
          expect(r1.removed).toHaveLength(0);
          const e1 = r1.entrances[0] as Entrance;
          expect(r1.roadEdges).toContain(e1.edgeIndex);
          expect(distance(entranceGeometry(inserted, e1)?.center as Vec2, before)).toBeLessThan(
            1e-6,
          );
          // 追加した頂点を削除して元に戻す
          const r2 = remapSiteRefs(inserted, ring, r1.roadEdges, r1.entrances);
          const e2 = r2.entrances[0] as Entrance;
          expect(e2.edgeIndex).toBe(edge);
          expect(distance(entranceGeometry(ring, e2)?.center as Vec2, before)).toBeLessThan(1e-6);
          expect(r2.roadEdges).toEqual([edge]);
        },
      ),
      { numRuns: 300 },
    );
  });
});
