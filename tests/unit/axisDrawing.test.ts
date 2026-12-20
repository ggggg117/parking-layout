/**
 * 軸の角度の補助（layout/axis.ts）と、一方通行の矢印（layout/drawing.ts）。
 */

import { describe, expect, it } from 'vitest';
import type { Ring } from '../../src/domain/types';
import { signedArea } from '../../src/geo/polygon';
import { edgeAxisDeg, longestEdgeAxisDeg, normalizeAxisDeg } from '../../src/layout/axis';
import { ARROW_STYLE, aisleArrows } from '../../src/layout/drawing';

const RECT: Ring = [
  { x: 0, y: 0 },
  { x: 30, y: 0 },
  { x: 30, y: 50 },
  { x: 0, y: 50 },
];

describe('軸の角度', () => {
  it('0 以上 180 未満にそろえる', () => {
    expect(normalizeAxisDeg(270)).toBeCloseTo(90, 9);
    expect(normalizeAxisDeg(-10)).toBeCloseTo(170, 9);
    expect(normalizeAxisDeg(180)).toBe(0);
    expect(normalizeAxisDeg(179.9999999999)).toBe(0);
    expect(normalizeAxisDeg(45.5)).toBeCloseTo(45.5, 9);
  });

  it('辺に平行な軸（向きが逆の辺は同じ軸）', () => {
    expect(edgeAxisDeg(RECT, 0)).toBeCloseTo(0, 9);
    expect(edgeAxisDeg(RECT, 1)).toBeCloseTo(90, 9);
    expect(edgeAxisDeg(RECT, 2)).toBeCloseTo(0, 9);
    expect(
      edgeAxisDeg(
        [
          { x: 0, y: 0 },
          { x: 10, y: 10 },
          { x: 0, y: 10 },
        ],
        0,
      ),
    ).toBeCloseTo(45, 9);
  });

  it('いちばん長い辺、指定した辺の中でいちばん長い辺', () => {
    expect(longestEdgeAxisDeg(RECT)).toBeCloseTo(90, 9);
    expect(longestEdgeAxisDeg(RECT, [0])).toBeCloseTo(0, 9);
    expect(longestEdgeAxisDeg(RECT, [])).toBeNull();
  });
});

describe('一方通行の矢印', () => {
  const aisle = {
    centerline: [
      { x: 0, y: 0 },
      { x: 30, y: 0 },
    ],
    oneWay: true,
    direction: 1 as const,
  };

  it('両面通行の車路には描かない', () => {
    expect(aisleArrows({ ...aisle, oneWay: false })).toEqual([]);
  });

  it('間隔ごとに三角形を置き、先端が進行方向を向く', () => {
    const arrows = aisleArrows(aisle);
    expect(arrows.length).toBe(Math.floor(30 / ARROW_STYLE.spacingM));
    for (const a of arrows) {
      expect(signedArea(a)).toBeGreaterThan(0);
      const tip = a[0];
      const backX = ((a[1]?.x ?? 0) + (a[2]?.x ?? 0)) / 2;
      expect((tip?.x ?? 0) - backX).toBeCloseTo(ARROW_STYLE.lengthM, 9);
    }
    const reversed = aisleArrows({ ...aisle, direction: -1 });
    const tip = reversed[0]?.[0];
    const backX = ((reversed[0]?.[1]?.x ?? 0) + (reversed[0]?.[2]?.x ?? 0)) / 2;
    expect((tip?.x ?? 0) - backX).toBeCloseTo(-ARROW_STYLE.lengthM, 9);
  });
});
