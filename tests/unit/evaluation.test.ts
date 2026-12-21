/**
 * 評価と探索の部品の単体テスト：車いす使用者用区画の必要数（accessible.ts）、比較と多様性
 * （scoring.ts）、歩行距離と横断（walk.ts）、探索の候補（search.ts）。
 */

import { describe, expect, it } from 'vitest';
import { createRectBuilding } from '../../src/domain/building';
import {
  ACCESSIBLE_RULE_AT_LEAST_ONE,
  ACCESSIBLE_RULE_BARRIER_FREE_2024,
  resolveStandards,
} from '../../src/config/standards';
import { createSite } from '../../src/domain/project';
import type { Ring } from '../../src/domain/types';
import { axisAngleDiffDeg, type Vec2 } from '../../src/geo/vec';
import { requiredAccessible } from '../../src/layout/accessible';
import {
  coefficientOfVariation,
  compareScore,
  scoreVector,
  selectDiverse,
} from '../../src/layout/scoring';
import { axisCandidates, crossModesFor, offsetCandidates } from '../../src/layout/search';
import { countCrossings, pathLength, walkPath } from '../../src/layout/walk';

const std = resolveStandards();
const v = (x: number, y: number): Vec2 => ({ x, y });

describe('requiredAccessible（DECISIONS Q12）', () => {
  it.each([
    [0, 0],
    [1, 1],
    [50, 1],
    [51, 2],
    [100, 2],
    [150, 3],
    [200, 4],
    [201, 5],
    [300, 5],
    [301, 6],
  ])('バリアフリー法の基準（2024）：%i 台 → %i 台', (total, need) => {
    expect(requiredAccessible(total, ACCESSIBLE_RULE_BARRIER_FREE_2024)).toBe(need);
  });

  it('1 台以上のルール：0 台なら 0、それ以外は 1', () => {
    expect(requiredAccessible(0, ACCESSIBLE_RULE_AT_LEAST_ONE)).toBe(0);
    expect(requiredAccessible(10, ACCESSIBLE_RULE_AT_LEAST_ONE)).toBe(1);
    expect(requiredAccessible(500, ACCESSIBLE_RULE_AT_LEAST_ONE)).toBe(1);
  });
});

describe('scoring', () => {
  it('辞書式：台数 → 行き止まりの少なさ → 加重和の小ささ', () => {
    const a = scoreVector(50, 0, 1.2);
    const b = scoreVector(49, 0, 0.1);
    const c = scoreVector(50, 2, 0.1);
    const d = scoreVector(50, 0, 1.1);
    expect(compareScore(a, b)).toBeLessThan(0);
    expect(compareScore(a, c)).toBeLessThan(0);
    expect(compareScore(d, a)).toBeLessThan(0);
    expect(compareScore(a, scoreVector(50, 0, 1.2 + 1e-12))).toBe(0);
  });

  it('軸の角度が互いに 10° 以上違う案を上から選ぶ（0° と 175° は 5° 違い）', () => {
    const sorted = [0, 5, 175, 12, 90, 95, 100].map((axisDeg) => ({ axisDeg }));
    const out = selectDiverse(sorted, 3, 10);
    expect(out.map((x) => x.axisDeg)).toEqual([0, 12, 90]);
    expect(selectDiverse([{ axisDeg: 3 }, { axisDeg: 7 }], 3, 10)).toHaveLength(1);
  });

  it('列ごとの台数の変動係数', () => {
    expect(coefficientOfVariation([10])).toBe(0);
    expect(coefficientOfVariation([10, 10, 10])).toBe(0);
    expect(coefficientOfVariation([5, 15])).toBeCloseTo(0.5, 12);
  });
});

describe('walk', () => {
  const building: Ring = [v(10, 10), v(20, 10), v(20, 20), v(10, 20)];

  it('建物にさえぎられなければ直線、さえぎられれば建物の角を回る', () => {
    expect(walkPath(v(0, 0), v(10, 15), building)).toEqual([v(0, 0), v(10, 15)]);
    // 西側から東側の辺の中点へ：北西の角と北東の角（または南の 2 つの角）を回る
    const path = walkPath(v(5, 15), v(20, 15), building);
    expect(path.length).toBe(4);
    expect(pathLength(path)).toBeCloseTo(Math.hypot(5, 5) + 10 + 5, 9);
  });

  it('車路の帯を横切る数（縁に触れるだけは数えない）', () => {
    const band: Ring = [v(0, 4), v(30, 4), v(30, 10), v(0, 10)];
    expect(countCrossings([v(5, 0), v(5, 15)], [band])).toBe(1);
    expect(countCrossings([v(5, 0), v(5, 4)], [band])).toBe(0);
    expect(countCrossings([v(5, 0), v(25, 2)], [band])).toBe(0);
  });
});

describe('search の候補', () => {
  it('軸の角度：敷地の辺に平行な角度を必ず含み、5° 刻みの角度のうち辺の角度に近いものは除く', () => {
    // 台形：底辺 0°、右の斜辺 ≈ 63.43°、上辺 0°、左の辺 90°
    const ring: Ring = [v(0, 0), v(40, 0), v(30, 20), v(0, 20)];
    const site = createSite(ring, 9);
    const axes = axisCandidates(site, null);
    const slant = (Math.atan2(20, -10) * 180) / Math.PI - 0; // 116.57°（辺の向き）→ 軸は 116.57°
    expect(axes.some((a) => axisAngleDiffDeg(a, slant) < 1e-9)).toBe(true);
    expect(axes).toContain(0);
    expect(axes).toContain(90);
    for (const a of axes) expect(a).toBeGreaterThanOrEqual(0);
    for (const a of axes) expect(a).toBeLessThan(180);
    // 重複なし（0.5° 以内に 2 つの候補がない）
    const sorted = [...axes].sort((p, q) => p - q);
    for (let i = 1; i < sorted.length; i++) {
      expect(axisAngleDiffDeg(sorted[i] as number, sorted[i - 1] as number)).toBeGreaterThan(0.5);
    }
    // 5° 刻みの 36 本 ＋ 斜辺（115° と 120° はどちらも 0.5° より離れているので残る）
    expect(axes).toHaveLength(37);
  });

  it('建物の辺に平行な角度も含む', () => {
    const ring: Ring = [v(0, 0), v(40, 0), v(40, 40), v(0, 40)];
    const site = createSite(ring, 9);
    const building = createRectBuilding({
      center: v(20, 20),
      widthM: 10,
      depthM: 8,
      rotationDeg: 33,
      walkwayM: { front: 2, back: 0, left: 0, right: 0 },
    });
    const axes = axisCandidates(site, building);
    const hasNear = (d: number): boolean => axes.some((a) => axisAngleDiffDeg(a, d) < 1e-6);
    expect(hasNear(33) || hasNear(123)).toBe(true);
    expect(hasNear(33) && hasNear(123)).toBe(true);
  });

  it('開始位置：0 からダブルのモジュールの幅（90° なら 16 m）未満まで 0.5 m 刻み', () => {
    const offs = offsetCandidates(90, std, 0.5);
    expect(offs[0]).toBe(0);
    expect(offs.at(-1)).toBe(15.5);
    expect(offs).toHaveLength(32);
  });

  it('横断車路のパターン：90° は 3 通り、角度付きは両端だけ（ループにする）', () => {
    expect(crossModesFor(90)).toEqual(['none', 'oneEnd', 'both']);
    expect(crossModesFor(60)).toEqual(['both']);
    expect(crossModesFor(45)).toEqual(['both']);
  });
});
