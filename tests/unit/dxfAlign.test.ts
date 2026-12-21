/**
 * 独自の座標の図面の位置合わせ（M7-3）：移動・回転・2 点合わせ・頂点への吸着・系の置き直し。
 * 位置合わせのあとも、辺の長さと面積は元の図面と 1mm 以内で一致すること（設計書 M7 §7.2）。
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { createEmptyProject } from '../../src/domain/project';
import type { Ring } from '../../src/domain/types';
import { edgeLengths, perimeter, signedArea } from '../../src/geo/polygon';
import { toLngLat, toPlane, type LngLat } from '../../src/geo/projection';
import { distance, type Vec2 } from '../../src/geo/vec';
import {
  alignCenter,
  alignPoint,
  alignRing,
  handlePosition,
  handleRadius,
  identityAlign,
  moveAlign,
  nearestPoint,
  normalizeDeg180,
  pinPoint,
  rezoneAlign,
  rotationTowards,
  scaleMismatch,
  twoPointAlign,
  withRotation,
} from '../../src/import/align';
import { defaultLayerAssignment, type Assignment } from '../../src/import/assign';
import { boundsCenter, boundsOf, buildDrawing, readDxf } from '../../src/import/dxf';
import { planImport } from '../../src/import/plan';

const DIR = new URL('../fixtures/dxf/', import.meta.url).pathname;
const TOKYO: LngLat = [139.7671, 35.6812];

const near = (a: Vec2, b: Vec2, tol = 1e-9): boolean => distance(a, b) <= tol;

/** 辺の長さの列が、回転を除いて tol 以内で一致するか */
function sameEdges(a: Ring, b: Ring, tol = 0.001): boolean {
  const ea = edgeLengths(a);
  const eb = edgeLengths(b);
  if (ea.length !== eb.length) return false;
  for (let s = 0; s < ea.length; s++)
    if (eb.every((l, i) => Math.abs((ea[(s + i) % ea.length] ?? NaN) - l) <= tol)) return true;
  return false;
}

const L_SHAPE: Ring = [
  { x: 0, y: 0 },
  { x: 20, y: 0 },
  { x: 20, y: 25 },
  { x: 10, y: 25 },
  { x: 10, y: 10 },
  { x: 0, y: 10 },
];

describe('移動と回転', () => {
  const a0 = identityAlign({ x: 10, y: 12.5 });

  it('回転角 0・移動 0 なら動かない', () => {
    for (const p of L_SHAPE) expect(near(alignPoint(p, a0), p)).toBe(true);
  });

  it('回転角を変えても図形の中心は動かず、辺の長さ・面積・向きは変わらない', () => {
    const a = withRotation(moveAlign(a0, { x: 3, y: -4 }), 37.5);
    expect(near(alignCenter(a), { x: 13, y: 8.5 })).toBe(true);
    const r = alignRing(L_SHAPE, a);
    expect(sameEdges(r, L_SHAPE, 1e-9)).toBe(true);
    expect(signedArea(r)).toBeCloseTo(signedArea(L_SHAPE), 9);
    expect(signedArea(r)).toBeGreaterThan(0);
  });

  it('回転角は (−180, 180] にそろえる', () => {
    expect(normalizeDeg180(190)).toBe(-170);
    expect(normalizeDeg180(-180)).toBe(180);
    expect(normalizeDeg180(540)).toBe(180);
    expect(normalizeDeg180(-30)).toBe(-30);
  });

  it('pinPoint：指定した点が指定した場所に来る（回転角はそのまま）', () => {
    const a = pinPoint(withRotation(a0, 90), { x: 20, y: 0 }, { x: 100, y: 200 });
    expect(a.rotationDeg).toBe(90);
    expect(near(alignPoint({ x: 20, y: 0 }, a), { x: 100, y: 200 }, 1e-9)).toBe(true);
  });

  it('回転のハンドル：回転角 0 で中心の北。ハンドルを動かした向きの回転角になる', () => {
    const r = handleRadius(L_SHAPE, a0.pivot);
    expect(r).toBeGreaterThan(Math.max(...L_SHAPE.map((p) => distance(p, a0.pivot))));
    expect(near(handlePosition(a0, r), { x: 10, y: 12.5 + r })).toBe(true);
    // 西に回す = 反時計回りに 90°
    expect(rotationTowards(a0, { x: 0, y: 12.5 })).toBeCloseTo(90, 9);
    expect(rotationTowards(a0, { x: 20, y: 12.5 })).toBeCloseTo(-90, 9);
    const a = withRotation(a0, 30);
    expect(rotationTowards(a, handlePosition(a, r))).toBeCloseTo(30, 9);
  });
});

describe('2 点合わせ', () => {
  const a0 = identityAlign({ x: 10, y: 12.5 });

  it('図面の点 1 が地図の点 1 に重なり、点 1 → 点 2 の向きがそろう（縮尺は変えない）', () => {
    const d1 = { x: 0, y: 0 };
    const d2 = { x: 20, y: 0 };
    const m1 = { x: -500, y: 300 };
    // 地図上では北東へ 20.08m（0.4% 長い）
    const m2 = { x: -500 + 20.08 * Math.SQRT1_2, y: 300 + 20.08 * Math.SQRT1_2 };
    const res = twoPointAlign(a0, d1, d2, m1, m2);
    if (!res) throw new Error('null');
    expect(res.transform.rotationDeg).toBeCloseTo(45, 9);
    expect(near(alignPoint(d1, res.transform), m1, 1e-9)).toBe(true);
    const p2 = alignPoint(d2, res.transform);
    // 図面の長さのまま、m1 → m2 の向きに 20m
    expect(distance(p2, m1)).toBeCloseTo(20, 9);
    expect(distance(p2, m2)).toBeCloseTo(0.08, 9);
    expect(res.ratio).toBeCloseTo(1.004, 9);
    expect(scaleMismatch(res.ratio)).toBe(false);
    expect(sameEdges(alignRing(L_SHAPE, res.transform), L_SHAPE, 1e-9)).toBe(true);
  });

  it('距離が 1% を超えて違えば、単位か縮尺の違いを知らせる', () => {
    expect(scaleMismatch(1.0101)).toBe(true);
    expect(scaleMismatch(0.9899)).toBe(true);
    expect(scaleMismatch(1.0099)).toBe(false);
    // mm の図面を m と取り違えたような 1000 倍の違い
    const res = twoPointAlign(
      a0,
      { x: 0, y: 0 },
      { x: 0.02, y: 0 },
      { x: 0, y: 0 },
      { x: 20, y: 0 },
    );
    expect(res && scaleMismatch(res.ratio)).toBe(true);
  });

  it('2 点が近すぎて向きが決まらなければ null', () => {
    const p = { x: 1, y: 1 };
    expect(twoPointAlign(a0, p, p, { x: 0, y: 0 }, { x: 5, y: 0 })).toBeNull();
    expect(twoPointAlign(a0, p, { x: 9, y: 1 }, { x: 3, y: 3 }, { x: 3, y: 3 })).toBeNull();
  });

  it('どんな 2 点でも：d1 は m1 に重なり、形は変わらない（プロパティ）', () => {
    const pt = fc.record({
      x: fc.double({ min: -1000, max: 1000, noNaN: true }),
      y: fc.double({ min: -1000, max: 1000, noNaN: true }),
    });
    fc.assert(
      fc.property(
        pt,
        pt,
        pt,
        pt,
        fc.double({ min: -180, max: 180, noNaN: true }),
        (d1, d2, m1, m2, deg) => {
          const res = twoPointAlign(withRotation(a0, deg), d1, d2, m1, m2);
          if (!res) return distance(d1, d2) < 1e-3 || distance(m1, m2) < 1e-3;
          const r = alignRing(L_SHAPE, res.transform);
          return (
            near(alignPoint(d1, res.transform), m1, 1e-6) &&
            sameEdges(r, L_SHAPE, 1e-6) &&
            Math.abs(signedArea(r) - signedArea(L_SHAPE)) < 1e-6
          );
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe('頂点への吸着', () => {
  it('いちばん近い頂点を返す。遠すぎれば null', () => {
    const r = nearestPoint(L_SHAPE, { x: 19.2, y: 24.1 }, 2);
    expect(r?.index).toBe(2);
    expect(r?.point).toEqual({ x: 20, y: 25 });
    expect(nearestPoint(L_SHAPE, { x: 15, y: 18 }, 2)).toBeNull();
  });
});

describe('系の置き直し（確定するとき、図形の場所の系に換える）', () => {
  it('同じ場所・同じ向きに置き、辺の長さと面積は図面のまま', () => {
    // 系 9 の座標で、系 8（新潟など）の近くに置いた図形を、系 8 の座標に置き直す
    const where = toPlane([138.9, 37.9], 9);
    const a = pinPoint(
      withRotation(identityAlign({ x: 10, y: 12.5 }), 20),
      { x: 10, y: 12.5 },
      where,
    );
    const b = rezoneAlign(a, 9, 8);
    const r9 = alignRing(L_SHAPE, a);
    const r8 = alignRing(L_SHAPE, b);
    // 座標が大きい（原点から数十 km）ので、浮動小数点の丸めの分だけ許す
    expect(sameEdges(r8, L_SHAPE, 1e-6)).toBe(true);
    expect(signedArea(r8)).toBeCloseTo(signedArea(L_SHAPE), 5);
    // 中心の経緯度は同じ
    const c9 = toLngLat(alignCenter(a), 9);
    const c8 = toLngLat(alignCenter(b), 8);
    expect(c8[0]).toBeCloseTo(c9[0], 9);
    expect(c8[1]).toBeCloseTo(c9[1], 9);
    // 頂点の位置（経緯度で比べる）は、系の違いによる縮み（0.1% 程度）の分しか違わない
    r9.forEach((p, i) => {
      const q = r8[i];
      if (!q) throw new Error('vertex');
      const back = toPlane(toLngLat(p, 9), 8);
      expect(distance(back, q)).toBeLessThan(0.05);
    });
    // 同じ系なら変えない
    expect(rezoneAlign(a, 9, 9)).toBe(a);
  });
});

describe('図面から取り込んだ図形の位置合わせ（寸法の一致）', () => {
  it('local_mm.dxf：移動・回転・2 点合わせのあとも、辺の長さは 1mm 以内、面積は周長 × 1mm 以内', () => {
    const r = readDxf(new Uint8Array(readFileSync(`${DIR}local_mm.dxf`)));
    if (!r.ok) throw new Error(r.error);
    const build = buildDrawing(r.file.doc, 0.001);
    const layerAssign: Record<string, Assignment> = {};
    for (const l of build.layers) layerAssign[l] = defaultLayerAssignment(l);
    layerAssign['EXCL'] = 'exclusion';
    const plan = planImport({
      build,
      layerAssign,
      shapeAssign: {},
      coordMode: 'local',
      zone: 9,
      swapXY: false,
      project: createEmptyProject(),
      mapCenter: TOKYO,
    });
    const site = plan.placed.site;
    const bldg = plan.placed.building;
    if (!site || !bldg) throw new Error('shapes');
    const all = [site, bldg, ...plan.placed.exclusions];
    const b = boundsOf(all.flat());
    if (!b) throw new Error('bounds');
    let a = identityAlign(boundsCenter(b));
    a = withRotation(moveAlign(a, { x: 12.3, y: -45.6 }), -123.4);
    const d1 = site[0];
    const d2 = site[2];
    if (!d1 || !d2) throw new Error('vertex');
    const res = twoPointAlign(a, d1, d2, { x: -100, y: 50 }, { x: -60, y: 80 });
    if (!res) throw new Error('two-point');
    const originals = [
      build.shapes.find((s) => s.layer === 'SITE'),
      build.shapes.find((s) => s.layer === 'BLDG'),
    ];
    [site, bldg].forEach((ring, i) => {
      const orig = originals[i];
      if (!orig) throw new Error('orig');
      const moved = alignRing(ring, res.transform);
      expect(sameEdges(moved, orig.ring)).toBe(true);
      expect(Math.abs(signedArea(moved) - orig.areaM2)).toBeLessThanOrEqual(
        perimeter(orig.ring) * 0.001,
      );
    });
  });
});
