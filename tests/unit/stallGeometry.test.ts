/**
 * 区画の幾何（仕様 §6）。90°・60°・45° の値を手計算（設計書 §5.4 の表）と比べる。
 */

import { describe, expect, it } from 'vitest';
import { STANDARDS, resolveStandards } from '../../src/config/standards';
import type { StallAngle } from '../../src/domain/types';
import { containsConvexRing, polygonArea, signedArea } from '../../src/geo/polygon';
import { EPS_M, rotate } from '../../src/geo/vec';
import {
  crossAisleSpec,
  mainAisleSpec,
  minAreaPerStall,
  stallDims,
  stallPolygon,
} from '../../src/layout/stallGeometry';

// 手計算（W = 2.5、L = 5.0）。sin60 = 0.866025、cos60 = 0.5、sin45 = cos45 = 0.707107
//   90°: D = 5.0                       P = 2.5           L·cosθ = 0      D·cotθ = 0
//   60°: D = 5·0.866025 + 2.5·0.5 = 5.580127   P = 2.5/0.866025 = 2.886751
//        L·cosθ = 2.5                  D·cotθ = 5.580127·0.577350 = 3.221688
//   45°: D = (5 + 2.5)·0.707107 = 5.303301     P = 2.5/0.707107 = 3.535534
//        L·cosθ = 3.535534             D·cotθ = 5.303301
// ダブル（区画列＋車路＋区画列）の幅：90° 5+6+5 = 16.0、60° 2·5.580127+4.5 = 15.660254、
//   45° 2·5.303301+3.5 = 14.106602
const TABLE: Array<{
  angle: StallAngle;
  D: number;
  P: number;
  triangle: number;
  shear: number;
  aisle: number;
  oneWay: boolean;
  double: number;
  minArea: number;
}> = [
  {
    angle: 90,
    D: 5.0,
    P: 2.5,
    triangle: 0,
    shear: 0,
    aisle: 6.0,
    oneWay: false,
    double: 16.0,
    minArea: 20.0,
  },
  {
    angle: 60,
    D: 5.580127,
    P: 2.886751,
    triangle: 2.5,
    shear: 3.221688,
    aisle: 4.5,
    oneWay: true,
    double: 15.660254,
    // 2.886751 × (5.580127 + 2.25) = 22.603
    minArea: 22.603,
  },
  {
    angle: 45,
    D: 5.303301,
    P: 3.535534,
    triangle: 3.535534,
    shear: 5.303301,
    aisle: 3.5,
    oneWay: true,
    double: 14.106602,
    // 3.535534 × (5.303301 + 1.75) = 24.937
    minArea: 24.937,
  },
];

describe('stallDims（仕様 §6）', () => {
  for (const t of TABLE) {
    it(`${t.angle}°：D・P・L·cosθ・D·cotθ が手計算と一致する`, () => {
      const d = stallDims('standard', t.angle, STANDARDS);
      expect(d.W).toBe(2.5);
      expect(d.L).toBe(5.0);
      expect(d.D).toBeCloseTo(t.D, 5);
      expect(d.P).toBeCloseTo(t.P, 5);
      expect(d.triangleLossSpec).toBeCloseTo(t.triangle, 5);
      expect(d.shear).toBeCloseTo(t.shear, 5);
    });

    it(`${t.angle}°：主車路の幅とダブルの幅、1 台あたりの理論最小面積`, () => {
      const d = stallDims('standard', t.angle, STANDARDS);
      const a = mainAisleSpec(t.angle, STANDARDS);
      expect(a.widthM).toBe(t.aisle);
      expect(a.oneWay).toBe(t.oneWay);
      expect(2 * d.D + a.widthM).toBeCloseTo(t.double, 5);
      expect(minAreaPerStall(t.angle, STANDARDS)).toBeCloseTo(t.minArea, 2);
    });
  }

  it('90° の横ずれは厳密に 0（cos の誤差を持ち込まない）', () => {
    const d = stallDims('standard', 90, STANDARDS);
    expect(d.cot).toBe(0);
    expect(d.shear).toBe(0);
    expect(d.triangleLossSpec).toBe(0);
  });

  it('区画の寸法は STANDARDS から取る（値を変えると追従する）', () => {
    const std = resolveStandards({ stall: { standard: { w: 2.6, l: 5.2 } } });
    const d = stallDims('standard', 90, std);
    expect(d.P).toBeCloseTo(2.6, 9);
    expect(d.D).toBeCloseTo(5.2, 9);
    expect(stallDims('kei', 90, STANDARDS).P).toBeCloseTo(2.0, 9);
  });

  it('横断車路：90° は両面通行 6.0m、角度付きは一方通行で主車路と同じ幅（M4 の確認）', () => {
    expect(crossAisleSpec(90, STANDARDS)).toEqual({ widthM: 6.0, oneWay: false });
    expect(crossAisleSpec(60, STANDARDS)).toEqual({ widthM: 4.5, oneWay: true });
    expect(crossAisleSpec(45, STANDARDS)).toEqual({ widthM: 3.5, oneWay: true });
    for (const a of [90, 60, 45] as const) {
      expect(crossAisleSpec(a, STANDARDS).widthM).toBe(mainAisleSpec(a, STANDARDS).widthM);
    }
    const std = resolveStandards({ aisleWidth: { 60: { oneWay: 4.0 } } });
    expect(crossAisleSpec(60, std).widthM).toBe(4.0);
  });
});

describe('stallPolygon（DECISIONS Q4：前辺の幅 P・奥行き D の平行四辺形）', () => {
  for (const angle of [90, 60, 45] as const) {
    it(`${angle}°：面積が P·D、反時計回り、後辺が D·cotθ ずれる`, () => {
      const d = stallDims('standard', angle, STANDARDS);
      const ring = stallPolygon(10, 0, d.D, d.cot, d.P);
      expect(signedArea(ring)).toBeGreaterThan(0);
      expect(polygonArea({ outer: ring, holes: [] })).toBeCloseTo(d.P * d.D, 6);
      const back = ring.filter((v) => Math.abs(v.y - d.D) < EPS_M).map((v) => v.x);
      expect(Math.min(...back)).toBeCloseTo(10 + d.shear, 6);
    });

    it(`${angle}°：W × L の車体の長方形をちょうど含む`, () => {
      const d = stallDims('standard', angle, STANDARDS);
      const ring = stallPolygon(0, 0, d.D, d.cot, d.P);
      // 車体の長方形：区画の傾いた辺に沿って長さ L、幅 W。前辺の左端から入れる
      const rad = (angle * Math.PI) / 180;
      const axis = { x: Math.cos(rad), y: Math.sin(rad) };
      const across = rotate(axis, -90);
      // 車体の右下の角が前辺の右端に来るように、左の辺に沿って W·cotθ だけ奥から入れる
      // （このとき車体の左奥の角は区画の左奥の頂点にちょうど一致する：W·cotθ + L = D / sinθ）
      const o = { x: 0, y: 0 };
      const startOffset = d.W * d.cot;
      const base = { x: o.x + startOffset * axis.x, y: o.y + startOffset * axis.y };
      const car = [
        base,
        { x: base.x + across.x * d.W, y: base.y + across.y * d.W },
        {
          x: base.x + across.x * d.W + axis.x * d.L,
          y: base.y + across.y * d.W + axis.y * d.L,
        },
        { x: base.x + axis.x * d.L, y: base.y + axis.y * d.L },
      ];
      expect(containsConvexRing({ outer: ring, holes: [] }, car, 1e-6)).toBe(true);
    });
  }
});
