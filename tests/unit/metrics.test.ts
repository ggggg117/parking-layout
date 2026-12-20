/**
 * 集計（layout/metrics.ts）と、集計から出す警告。
 */

import { describe, expect, it } from 'vitest';
import { STANDARDS, resolveStandards } from '../../src/config/standards';
import { createSite } from '../../src/domain/project';
import type { CandidateParams } from '../../src/domain/types';
import { polygonArea, signedArea } from '../../src/geo/polygon';
import { aisleRects } from '../../src/layout/metrics';
import { placeCandidate } from '../../src/layout/pipeline';
import { loadFixture } from './fixtureLoader';

const P90 = (axisDeg: number, mode: CandidateParams['crossAisleMode']): CandidateParams => ({
  axisDeg,
  offsetM: 0,
  stallAngleDeg: 90,
  crossAisleMode: mode,
});

describe('aisleRects', () => {
  it('中心線の各区間を幅 w の長方形（反時計回り）にする', () => {
    const rs = aisleRects({
      centerline: [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 8 },
      ],
      widthM: 6,
    });
    expect(rs.length).toBe(2);
    for (const r of rs) expect(signedArea(r)).toBeGreaterThan(0);
    expect(polygonArea({ outer: rs[0] ?? [], holes: [] })).toBeCloseTo(60, 9);
    expect(polygonArea({ outer: rs[1] ?? [], holes: [] })).toBeCloseTo(48, 9);
  });
});

describe('computeMetrics', () => {
  const fx = loadFixture('rect_30x50');

  it('rect_30x50・軸 0°・横断車路なし：72 台、駐車場 1,440㎡、1 台あたり 20.0㎡、占有率 0.96', () => {
    const m = placeCandidate(fx.input, P90(0, 'none'), STANDARDS).result.metrics;
    expect(m.total).toBe(72);
    expect(m.standard).toBe(72);
    expect(m.kei).toBe(0);
    expect(m.accessible).toBe(0);
    expect(m.siteAreaM2).toBeCloseTo(1500, 6);
    expect(m.buildingAreaM2).toBe(0);
    // 区画 72 × 12.5 = 900、主車路 3 × 30 × 6 = 540
    expect(m.parkingAreaM2).toBeCloseTo(1440, 2);
    expect(m.m2PerStall).toBeCloseTo(20, 3);
    expect(m.coverageRatio).toBeCloseTo(0.96, 4);
    // 動線の検証は M4
    expect(m.deadEndCount).toBe(0);
    expect(m.maxWalkToEntranceM).toBe(0);
  });

  it('片側の端の横断車路は、主車路と重なる部分を二重に数えない', () => {
    const m = placeCandidate(fx.input, P90(0, 'oneEnd'), STANDARDS).result.metrics;
    // 区画 60 × 12.5 = 750、主車路 540、横断車路のうち列の部分 6 × (10 + 10) = 120
    expect(m.parkingAreaM2).toBeCloseTo(1410, 2);
    expect(m.m2PerStall).toBeCloseTo(23.5, 3);
  });

  it('建物の面積（rect_40x60_cvs：18 × 13 = 234㎡）', () => {
    const cvs = loadFixture('rect_40x60_cvs');
    const m = placeCandidate(cvs.input, P90(0, 'none'), STANDARDS).result.metrics;
    expect(m.buildingAreaM2).toBeCloseTo(234, 9);
  });

  it('区画が 1 台もなければ、1 台あたりの面積は 0', () => {
    const tiny = {
      ...fx.input,
      site: {
        ...createSite(
          fx.input.site.boundary.outer.map((v) => ({ x: v.x / 10, y: v.y / 10 })),
          9,
        ),
      },
    };
    const m = placeCandidate(tiny, P90(0, 'none'), STANDARDS).result.metrics;
    expect(m.total).toBe(0);
    expect(m.m2PerStall).toBe(0);
    expect(m.parkingAreaM2).toBe(0);
  });
});

describe('集計から出す警告', () => {
  const fx = loadFixture('rect_30x50');

  it('区画＋車路が 500㎡ 以上なら技術的基準の警告。有料なら届出の警告も', () => {
    const free = placeCandidate(fx.input, P90(0, 'none'), STANDARDS).result.warnings;
    expect(free.map((w) => w.code)).toEqual(['PARKING_ACT_TECH_STANDARD']);
    const paid = placeCandidate({ ...fx.input, feeCharged: true }, P90(0, 'none'), STANDARDS).result
      .warnings;
    expect(paid.map((w) => w.code)).toEqual([
      'PARKING_ACT_TECH_STANDARD',
      'PARKING_ACT_NOTIFICATION',
    ]);
  });

  it('500㎡ 未満なら駐車場法の警告を出さない（しきい値は STANDARDS から取る）', () => {
    const std = resolveStandards({ parkingAct: { thresholdM2: 1500 } });
    const w = placeCandidate({ ...fx.input, feeCharged: true }, P90(0, 'none'), std).result
      .warnings;
    expect(w).toEqual([]);
  });

  it('車路の幅を法定の最小値より狭くすると警告する', () => {
    const std = resolveStandards({ aisleWidth: { 90: { twoWay: 5.0 } } });
    const w = placeCandidate(fx.input, P90(0, 'none'), std).result.warnings;
    const narrow = w.find((x) => x.code === 'AISLE_BELOW_LEGAL_MIN');
    expect(narrow?.message).toContain('両面通行 5.5 m');
    expect(narrow?.targetIds?.length).toBeGreaterThan(0);
  });
});
