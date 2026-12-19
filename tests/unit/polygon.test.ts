/**
 * geo/polygon.ts のテスト（clipper2 のラッパーと多角形のユーティリティ）。
 */

import { describe, expect, it } from 'vitest';
import {
  LocalFrame,
  areaM2,
  containsConvexRing,
  difference,
  dropFragments,
  edgeBearingsDeg,
  edgeLengths,
  interiorAnglesDeg,
  islandAreaM2,
  isConvexRing,
  isSimpleRing,
  offset,
  pointInPolygon,
  polygonArea,
  ringCentroid,
  signedArea,
  splitIslands,
  union,
} from '../../src/geo/polygon';
import type { PolygonM, Ring } from '../../src/domain/types';
import type { Vec2 } from '../../src/geo/vec';

/** 左下 (x, y)、幅 w、高さ h の長方形（反時計回り） */
function rect(x: number, y: number, w: number, h: number): Ring {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

function translate(ring: Ring, d: Vec2): Ring {
  return ring.map((v) => ({ x: v.x + d.x, y: v.y + d.y }));
}

/** 仕様 7.3 そのままの判定（4 頂点がすべて A の内側）。比較用 */
function fourVerticesInside(A: PolygonM, ring: Ring): boolean {
  return ring.every((v) => pointInPolygon(v, A));
}

describe('LocalFrame（m ⇔ mm 整数）', () => {
  it('外接矩形の左下を 1m 単位に切り捨てた点が原点になる', () => {
    const f = LocalFrame.fromRings([rect(-35_000.4, 120_000.7, 10, 10)]);
    expect(f.origin).toEqual({ x: -35_001, y: 120_000 });
  });

  it('平面直角座標の大きな値でも、往復の誤差は 0.5mm 以下', () => {
    const ring = rect(-35_000.1234, 120_000.5678, 30.0001, 50.0009);
    const f = LocalFrame.fromRings([ring]);
    const back = f.pathToRing(f.ringToPath(ring));
    for (const [i, v] of ring.entries()) {
      const b = back[i] as Vec2;
      expect(Math.abs(b.x - v.x)).toBeLessThanOrEqual(0.0005 + 1e-9);
      expect(Math.abs(b.y - v.y)).toBeLessThanOrEqual(0.0005 + 1e-9);
    }
  });

  it('同じ図形なら、どの位置にあっても演算の結果（面積）が同じ', () => {
    for (const o of [
      { x: 0, y: 0 },
      { x: -140_000, y: 290_000 },
    ]) {
      const site = translate(rect(0, 0, 30, 50), o);
      const bld = translate(rect(10, 20, 13, 18), o);
      const f = LocalFrame.fromRings([site]);
      const A = difference(f.ringsToPaths([site]), f.ringsToPaths([bld]));
      expect(areaM2(A)).toBeCloseTo(30 * 50 - 13 * 18, 6);
    }
  });
});

describe('clipper2 の演算', () => {
  const f = new LocalFrame({ x: 0, y: 0 });

  it('反時計回りの面積は正', () => {
    expect(areaM2(f.ringsToPaths([rect(0, 0, 30, 50)]))).toBeCloseTo(1500, 9);
    expect(signedArea(rect(0, 0, 30, 50))).toBeCloseTo(1500, 9);
  });

  // clipper2-js 1.2.4 の不具合で失敗する（offset は前の頂点の法線を更新しない、PolyTree は空になる）。
  // it.fails は「失敗すること」を確認する。ライブラリを差し替えたら it に戻す（docs/M1_report.md）。
  it.fails('内側へのオフセット（セットバック）', () => {
    expect(areaM2(offset(f.ringsToPaths([rect(0, 0, 30, 50)]), -2))).toBeCloseTo(26 * 46, 6);
  });

  // clipper2-js 1.2.4 の不具合で失敗する（offset は前の頂点の法線を更新しない、PolyTree は空になる）。
  // it.fails は「失敗すること」を確認する。ライブラリを差し替えたら it に戻す（docs/M1_report.md）。
  it.fails('外側へのオフセット（歩行帯）は角が直角のまま', () => {
    const out = offset(f.ringsToPaths([rect(0, 0, 13, 18)]), 1.5);
    expect(areaM2(out)).toBeCloseTo(16 * 21, 6);
    expect(out[0]?.length).toBe(4);
  });

  // clipper2-js 1.2.4 の不具合で失敗する（offset は前の頂点の法線を更新しない、PolyTree は空になる）。
  // it.fails は「失敗すること」を確認する。ライブラリを差し替えたら it に戻す（docs/M1_report.md）。
  it.fails('L 字の入隅（270°）でも、内側へのオフセットが正しい', () => {
    const L: Ring = [
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 40, y: 20 },
      { x: 20, y: 20 },
      { x: 20, y: 40 },
      { x: 0, y: 40 },
    ];
    // 幅 20 の腕 2 本。1m 内側にすると 38×18 + 18×20 = 684 + 360
    expect(areaM2(offset(f.ringsToPaths([L]), -1))).toBeCloseTo(38 * 18 + 18 * 20, 6);
  });

  it('和・差', () => {
    const a = f.ringsToPaths([rect(0, 0, 10, 10)]);
    const b = f.ringsToPaths([rect(5, 0, 10, 10)]);
    expect(areaM2(union(a, b))).toBeCloseTo(150, 9);
    expect(areaM2(difference(a, b))).toBeCloseTo(50, 9);
  });
});

describe('島への分割と破片の除去', () => {
  const f = new LocalFrame({ x: 0, y: 0 });

  // clipper2-js 1.2.4 の不具合で失敗する（offset は前の頂点の法線を更新しない、PolyTree は空になる）。
  // it.fails は「失敗すること」を確認する。ライブラリを差し替えたら it に戻す（docs/M1_report.md）。
  it.fails('離れた 2 つの長方形は 2 つの島になる', () => {
    const islands = splitIslands(f.ringsToPaths([rect(0, 0, 10, 10), rect(20, 0, 10, 10)]));
    expect(islands).toHaveLength(2);
    expect(islands.every((is) => is.holes.length === 0)).toBe(true);
  });

  // clipper2-js 1.2.4 の不具合で失敗する（offset は前の頂点の法線を更新しない、PolyTree は空になる）。
  // it.fails は「失敗すること」を確認する。ライブラリを差し替えたら it に戻す（docs/M1_report.md）。
  it.fails('穴のある多角形は、穴を 1 つ持つ 1 つの島になる', () => {
    const A = difference(
      f.ringsToPaths([rect(0, 0, 40, 40)]),
      f.ringsToPaths([rect(15, 15, 10, 10)]),
    );
    const islands = splitIslands(A);
    expect(islands).toHaveLength(1);
    expect(islands[0]?.holes).toHaveLength(1);
    expect(islandAreaM2(islands[0] as (typeof islands)[0])).toBeCloseTo(1600 - 100, 9);
    // 穴は時計回り、外周は反時計回り
    const poly = f.islandToPolygon(islands[0] as (typeof islands)[0]);
    expect(signedArea(poly.outer)).toBeGreaterThan(0);
    expect(signedArea(poly.holes[0] as Ring)).toBeLessThan(0);
    expect(polygonArea(poly)).toBeCloseTo(1500, 9);
  });

  // clipper2-js 1.2.4 の不具合で失敗する（offset は前の頂点の法線を更新しない、PolyTree は空になる）。
  // it.fails は「失敗すること」を確認する。ライブラリを差し替えたら it に戻す（docs/M1_report.md）。
  it.fails('穴の中にある島も取り出す', () => {
    const ring = difference(
      f.ringsToPaths([rect(0, 0, 40, 40)]),
      f.ringsToPaths([rect(5, 5, 30, 30)]),
    );
    const withInner = union(ring, f.ringsToPaths([rect(15, 15, 10, 10)]));
    expect(splitIslands(withInner)).toHaveLength(2);
  });

  // clipper2-js 1.2.4 の不具合で失敗する（offset は前の頂点の法線を更新しない、PolyTree は空になる）。
  // it.fails は「失敗すること」を確認する。ライブラリを差し替えたら it に戻す（docs/M1_report.md）。
  it.fails('1㎡ 未満の破片を捨てる', () => {
    const islands = splitIslands(f.ringsToPaths([rect(0, 0, 10, 10), rect(20, 0, 0.9, 1)]));
    expect(dropFragments(islands, 1)).toHaveLength(1);
  });
});

describe('辺の長さ・内角・方位角・重心', () => {
  const L: Ring = [
    { x: 0, y: 0 },
    { x: 40, y: 0 },
    { x: 40, y: 20 },
    { x: 20, y: 20 },
    { x: 20, y: 40 },
    { x: 0, y: 40 },
  ];

  it('辺 i は頂点 i → 頂点 i+1', () => {
    expect(edgeLengths(rect(0, 0, 30, 50))).toEqual([30, 50, 30, 50]);
  });

  it('内角（入隅は 270°）。頂点列の向きによらない', () => {
    const ccw = interiorAnglesDeg(L);
    expect(ccw.map((a) => Math.round(a))).toEqual([90, 90, 90, 270, 90, 90]);
    const cw = interiorAnglesDeg([...L].reverse());
    expect(cw.map((a) => Math.round(a))).toEqual([90, 90, 270, 90, 90, 90]);
    expect(ccw.reduce((s, a) => s + a, 0)).toBeCloseTo((6 - 2) * 180, 9);
  });

  it('方位角は北から時計回り', () => {
    expect(edgeBearingsDeg(rect(0, 0, 10, 10)).map((a) => Math.round(a))).toEqual([
      90, 0, 270, 180,
    ]);
  });

  it('重心', () => {
    const c = ringCentroid(rect(-35_000, 120_000, 30, 50));
    expect(c.x).toBeCloseTo(-34_985, 9);
    expect(c.y).toBeCloseTo(120_025, 9);
  });

  it('自己交差の判定', () => {
    expect(isSimpleRing(L)).toBe(true);
    const bowtie: Ring = [
      { x: 0, y: 0 },
      { x: 10, y: 10 },
      { x: 10, y: 0 },
      { x: 0, y: 10 },
    ];
    expect(isSimpleRing(bowtie)).toBe(false);
    expect(isConvexRing(rect(0, 0, 2.5, 5))).toBe(true);
    expect(isConvexRing(L)).toBe(false);
  });
});

describe('区画が配置可能領域に収まるかの厳密な判定（承認済みの変更 C1）', () => {
  const stall = rect(10, 10, 2.5, 5);

  it('内側にある区画は収まる', () => {
    const A: PolygonM = { outer: rect(0, 0, 30, 50), holes: [] };
    expect(containsConvexRing(A, stall)).toBe(true);
  });

  it('境界にぴったり接する区画は収まる', () => {
    const A: PolygonM = { outer: rect(0, 0, 30, 50), holes: [] };
    expect(containsConvexRing(A, rect(0, 0, 2.5, 5))).toBe(true);
  });

  it('頂点が 0.5mm はみ出すのは許容し、2mm はみ出すのは許容しない', () => {
    const A: PolygonM = { outer: rect(0, 0, 30, 50), holes: [] };
    expect(containsConvexRing(A, rect(-0.0005, 10, 2.5, 5))).toBe(true);
    expect(containsConvexRing(A, rect(-0.002, 10, 2.5, 5))).toBe(false);
  });

  it('区画の中に柱のような小さな穴がある：4 頂点判定は見落とすが、厳密な判定は検出する', () => {
    const A: PolygonM = { outer: rect(0, 0, 30, 50), holes: [rect(11, 12, 0.3, 0.3).reverse()] };
    expect(fourVerticesInside(A, stall)).toBe(true); // 仕様の判定では「収まる」になってしまう
    expect(containsConvexRing(A, stall)).toBe(false);
  });

  it('凹形状の切れ込みが区画に入り込む：4 頂点判定は見落とすが、厳密な判定は検出する', () => {
    // 上辺から細い切れ込み（幅 0.4m、深さ 45m）が区画の中央に入り込む
    const A: PolygonM = {
      outer: [
        { x: 0, y: 0 },
        { x: 30, y: 0 },
        { x: 30, y: 50 },
        { x: 11.45, y: 50 },
        { x: 11.45, y: 5 },
        { x: 11.05, y: 5 },
        { x: 11.05, y: 50 },
        { x: 0, y: 50 },
      ],
      holes: [],
    };
    expect(fourVerticesInside(A, stall)).toBe(true);
    expect(containsConvexRing(A, stall)).toBe(false);
  });

  it('穴の角にまたがる区画は収まらない', () => {
    const A: PolygonM = { outer: rect(0, 0, 30, 50), holes: [rect(11, 12, 10, 10).reverse()] };
    expect(containsConvexRing(A, stall)).toBe(false);
  });

  it('穴の中にすっぽり入る区画は収まらない', () => {
    const A: PolygonM = { outer: rect(0, 0, 30, 50), holes: [rect(5, 5, 10, 10).reverse()] };
    expect(containsConvexRing(A, rect(7, 7, 2.5, 5))).toBe(false);
  });

  it('A の外にある区画は収まらない', () => {
    const A: PolygonM = { outer: rect(0, 0, 30, 50), holes: [] };
    expect(containsConvexRing(A, rect(40, 10, 2.5, 5))).toBe(false);
  });

  it('平行四辺形（角度付きの区画）でも判定できる', () => {
    const A: PolygonM = { outer: rect(0, 0, 30, 50), holes: [] };
    const para: Ring = [
      { x: 10, y: 10 },
      { x: 12.887, y: 10 },
      { x: 16.109, y: 15.58 },
      { x: 13.222, y: 15.58 },
    ];
    expect(containsConvexRing(A, para)).toBe(true);
    // 右端から角が約 11cm はみ出す。はみ出した部分の面積は約 0.01㎡ と小さいので、
    // 面積で判定すると見落とす（polygon.ts の注意書き）
    const outside = translate(para, { x: 14, y: 0 });
    expect(containsConvexRing(A, outside)).toBe(false);
  });

  it('凸でない多角形はエラーにする', () => {
    const A: PolygonM = { outer: rect(0, 0, 30, 50), holes: [] };
    const L: Ring = [
      { x: 1, y: 1 },
      { x: 3, y: 1 },
      { x: 3, y: 2 },
      { x: 2, y: 2 },
      { x: 2, y: 3 },
      { x: 1, y: 3 },
    ];
    expect(() => containsConvexRing(A, L)).toThrow();
  });
});
