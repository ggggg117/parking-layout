/**
 * 辺の長さのラベルを、出入口の番号の印からずらす（src/ui/edgeLabelPlacement.ts）。
 */

import { describe, expect, it } from 'vitest';
import { UI } from '../../src/config/ui';
import type { Vec2 } from '../../src/geo/vec';
import {
  alongEdge,
  angleLabelBox,
  vertexLabelOutside,
  edgeLabelBox,
  edgeLabelOutside,
  edgeLabelPoint,
  metersPerPixel,
  outwardNormal,
} from '../../src/ui/edgeLabelPlacement';

const a = { x: 0, y: 0 };
const b = { x: 30, y: 0 };
const box = edgeLabelBox('30.00 m');
const out = outwardNormal(a, b, true); // 反時計回りの敷地の南の辺：外向きは −y

describe('edgeLabelPoint', () => {
  it('出入口がなければ辺の中点', () => {
    expect(edgeLabelPoint(a, b, [], box, out, 0.1)).toEqual({ x: 15, y: 0 });
  });

  it('外向きの法線：反時計回りの敷地の南の辺は −y', () => {
    expect(out.x).toBeCloseTo(0, 12);
    expect(out.y).toBeCloseTo(-1, 12);
    expect(alongEdge(a, b, { x: 12, y: 3 })).toBeCloseTo(12, 12);
  });

  it('辺の中央の出入口（幅 6m）：印とラベルが重ならない位置まで、辺に沿ってずらす（中点に近い側）', () => {
    const mPerPx = 0.1;
    const p = edgeLabelPoint(a, b, [[12, 18]], box, out, mPerPx);
    expect(p.y).toBe(0);
    const half = (box.widthPx / 2) * mPerPx;
    const reach = (UI.entranceMarkerRadiusPx + UI.labelGapPx) * mPerPx;
    // ラベルの範囲 [p.x − half, p.x + half] が、開口と印の範囲 [12, 18] ∪ [15 − reach, 15 + reach] にかからない
    const l = Math.min(12, 15 - reach);
    const r = Math.max(18, 15 + reach);
    expect(p.x + half <= l + 1e-9 || p.x - half >= r - 1e-9).toBe(true);
    expect(p.x - half).toBeGreaterThanOrEqual(-1e-9);
    expect(p.x + half).toBeLessThanOrEqual(30 + 1e-9);
    // 中点に近い候補を選ぶ（左右どちらも同じ距離なら最初の候補）
    expect(Math.abs(p.x - 15)).toBeCloseTo(Math.max(3, reach) + half, 9);
  });

  it('辺の上に収まらない（縮小して印が大きい）ときは、敷地の外側へずらす', () => {
    const mPerPx = 1; // ラベルの幅だけで 61m
    const p = edgeLabelPoint(a, b, [[12, 18]], box, out, mPerPx);
    expect(p.x).toBeCloseTo(15, 9);
    const reach = (UI.entranceMarkerRadiusPx + UI.labelGapPx) * mPerPx;
    expect(p.y).toBeCloseTo(-(reach + (box.heightPx / 2) * mPerPx), 9);
  });

  it('斜めの辺でも、辺の向きへのラベルの長さ（水平な長方形の射影）で判定する', () => {
    const c = { x: 0, y: 0 };
    const d = { x: 0, y: 40 }; // 南北の辺：辺の向きへの長さはラベルの高さ
    const p = edgeLabelPoint(c, d, [[17, 23]], box, outwardNormal(c, d, true), 0.1);
    const halfAlong = (box.heightPx / 2) * 0.1;
    const reach = (UI.entranceMarkerRadiusPx + UI.labelGapPx) * 0.1;
    expect(Math.abs(p.y - 20)).toBeCloseTo(Math.max(3, reach) + halfAlong, 9);
    expect(p.x).toBe(0);
  });
});

describe('edgeLabelOutside（区画の番号を表示しているとき）', () => {
  it('辺の中点から外側へ、ラベルの半分の高さ＋すき間だけ離す（敷地の内側の区画に重ならない）', () => {
    const p = edgeLabelOutside(a, b, [], box, out, 0.1);
    expect(p.x).toBeCloseTo(15, 12);
    expect(p.y).toBeCloseTo(-((box.heightPx / 2 + UI.labelGapPx) * 0.1), 12);
    // ラベルの内側の端は辺より外
    expect(p.y + (box.heightPx / 2) * 0.1).toBeLessThan(0);
  });

  it('辺に出入口があれば、番号の印（半径）の分も離す', () => {
    const p = edgeLabelOutside(a, b, [[12, 18]], box, out, 0.1);
    const near = p.y + (box.heightPx / 2) * 0.1;
    expect(near).toBeCloseTo(-(UI.entranceMarkerRadiusPx + UI.labelGapPx) * 0.1, 12);
  });

  it('南北の辺：法線の向きへの長さはラベルの幅の半分', () => {
    const c = { x: 30, y: 0 };
    const d = { x: 30, y: 50 }; // 反時計回りの敷地の東の辺：外向きは +x
    const p = edgeLabelOutside(c, d, [], box, outwardNormal(c, d, true), 0.1);
    expect(p.y).toBeCloseTo(25, 12);
    expect(p.x - (box.widthPx / 2) * 0.1).toBeCloseTo(30 + UI.labelGapPx * 0.1, 12);
  });
});

describe('vertexLabelOutside（区画の番号を表示しているとき）', () => {
  // 反時計回りの 30m × 50m の長方形
  const r = [
    { x: 0, y: 0 },
    { x: 30, y: 0 },
    { x: 30, y: 50 },
    { x: 0, y: 50 },
  ];
  const abox = angleLabelBox('90.0°');
  it('凸の頂点（南東の隅）：外側の斜め（+x, −y）へ、ラベルが敷地にかからない距離だけ離す', () => {
    const p = vertexLabelOutside(r[0] as Vec2, r[1] as Vec2, r[2] as Vec2, true, abox, 0.1);
    expect(p.x).toBeGreaterThan(30);
    expect(p.y).toBeLessThan(0);
    expect(p.x - 30).toBeCloseTo(-p.y, 12);
    // 斜め 45° の向きへのラベルの半分の長さ＋すき間
    const half = ((abox.widthPx / 2 + abox.heightPx / 2) * Math.SQRT1_2 + UI.labelGapPx) * 0.1;
    expect(Math.hypot(p.x - 30, p.y)).toBeCloseTo(half, 9);
  });

  it('凹の頂点：2 辺の外向きの法線の和は、敷地の外（切り欠きの側）を向く', () => {
    // L 字形：(20, 20) が凹の頂点
    const l = [
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 40, y: 20 },
      { x: 20, y: 20 },
      { x: 20, y: 40 },
      { x: 0, y: 40 },
    ];
    const p = vertexLabelOutside(l[2] as Vec2, l[3] as Vec2, l[4] as Vec2, true, abox, 0.1);
    expect(p.x).toBeGreaterThan(20);
    expect(p.y).toBeGreaterThan(20);
  });

  it('縮尺が不正なら頂点のまま', () => {
    expect(vertexLabelOutside(r[0] as Vec2, r[1] as Vec2, r[2] as Vec2, true, abox, 0)).toEqual(
      r[1],
    );
  });
});

describe('metersPerPixel', () => {
  it('赤道・ズーム 0 で 40,075,016.686 / 512 m', () => {
    expect(metersPerPixel(0, 0)).toBeCloseTo(40075016.686 / 512, 6);
  });
  it('ズームが 1 上がると半分', () => {
    expect(metersPerPixel(35, 19)).toBeCloseTo(metersPerPixel(35, 18) / 2, 12);
  });
});
