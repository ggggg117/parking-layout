/**
 * 配置可能領域（仕様 7.1）のテスト。M2 の完了条件。
 *
 *   A = offset(敷地, −setback) − offset(建物, +walkway) − 除外エリア
 *   面積 1㎡ 未満の破片は捨てる。複数の島に分かれた場合は島ごとに返す。
 */

import { describe, expect, it } from 'vitest';
import { resolveStandards } from '../../src/config/standards';
import { createRectBuilding } from '../../src/domain/building';
import { createSite } from '../../src/domain/project';
import type { Building, Exclusion, PerSide, PolygonM, Ring, Site } from '../../src/domain/types';
import { computeBuildable, outsideAreaM2, overlapAreaM2 } from '../../src/layout/buildable';
import { polygonArea, signedArea } from '../../src/geo/polygon';
import type { Vec2 } from '../../src/geo/vec';

const std = resolveStandards();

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

function site(outer: Ring, setbackM = 0): Site {
  return { ...createSite(outer, 9), setbackM };
}

function building(
  center: Vec2,
  widthM: number,
  depthM: number,
  rotationDeg = 0,
  walkway: number | PerSide<number> = 1.5,
): Building {
  const walkwayM =
    typeof walkway === 'number'
      ? { front: walkway, back: walkway, left: walkway, right: walkway }
      : walkway;
  return createRectBuilding({ center, widthM, depthM, rotationDeg, walkwayM });
}

function exclusion(id: string, polygon: Ring): Exclusion {
  return { id, polygon };
}

const total = (ps: readonly PolygonM[]): number => ps.reduce((s, p) => s + polygonArea(p), 0);

describe('セットバック', () => {
  it('セットバック 0 なら敷地全体（30m × 50m = 1,500㎡）', () => {
    const b = computeBuildable(
      { site: site(rect(0, 0, 30, 50)), building: null, exclusions: [] },
      std,
    );
    expect(b.islands).toHaveLength(1);
    expect(b.areaM2).toBeCloseTo(1500, 6);
    expect(total(b.islands)).toBeCloseTo(1500, 6);
  });

  it('セットバック 1m なら 28m × 48m', () => {
    const b = computeBuildable(
      { site: site(rect(0, 0, 30, 50), 1), building: null, exclusions: [] },
      std,
    );
    expect(b.areaM2).toBeCloseTo(28 * 48, 6);
    expect(total(b.inner)).toBeCloseTo(28 * 48, 6);
  });

  it('L 字の敷地：出隅も入隅も直角のまま内側にずらす', () => {
    const L: Ring = [
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 40, y: 20 },
      { x: 20, y: 20 },
      { x: 20, y: 40 },
      { x: 0, y: 40 },
    ];
    const b = computeBuildable({ site: site(L, 1), building: null, exclusions: [] }, std);
    expect(b.areaM2).toBeCloseTo(38 * 18 + 18 * 20, 6);
    expect(b.islands[0]?.outer).toHaveLength(6);
  });

  it('細長い敷地は、セットバックで領域がなくなる', () => {
    const b = computeBuildable(
      { site: site(rect(0, 0, 3, 50), 2), building: null, exclusions: [] },
      std,
    );
    expect(b.islands).toHaveLength(0);
    expect(b.areaM2).toBe(0);
  });

  it('平面直角座標の大きな値でも同じ結果になる', () => {
    const o = { x: -35_123.456, y: 120_987.654 };
    const b = computeBuildable(
      {
        site: site(translate(rect(0, 0, 30, 50), o), 1),
        building: building({ x: o.x + 15, y: o.y + 25 }, 13, 18),
        exclusions: [],
      },
      std,
    );
    expect(b.areaM2).toBeCloseTo(28 * 48 - 16 * 21, 3);
  });
});

describe('建物と歩行帯', () => {
  it('中央の建物 13m × 18m と歩行帯 1.5m を除く（穴が 1 つの島）', () => {
    const b = computeBuildable(
      {
        site: site(rect(0, 0, 30, 50)),
        building: building({ x: 15, y: 25 }, 13, 18),
        exclusions: [],
      },
      std,
    );
    expect(b.islands).toHaveLength(1);
    expect(b.islands[0]?.holes).toHaveLength(1);
    expect(b.areaM2).toBeCloseTo(1500 - 16 * 21, 6);
    // 歩行帯の外形は角が直角のままの長方形
    expect(b.walkway).toHaveLength(4);
    expect(Math.abs(signedArea(b.walkway as Ring))).toBeCloseTo(16 * 21, 6);
    expect(Math.abs(signedArea(b.building as Ring))).toBeCloseTo(13 * 18, 9);
  });

  it('歩行帯は面ごとに取る（正面 2m、側面・背面 1m）', () => {
    // 正面 = +y（北）。外形は x: 15 ± (6.5 + 1)、y: 25 − 9 − 1 〜 25 + 9 + 2
    const b = computeBuildable(
      {
        site: site(rect(0, 0, 30, 50)),
        building: building({ x: 15, y: 25 }, 13, 18, 0, {
          front: 2,
          back: 1,
          left: 1,
          right: 1,
        }),
        exclusions: [],
      },
      std,
    );
    expect(b.areaM2).toBeCloseTo(1500 - 15 * 21, 6);
    const ys = (b.walkway as Ring).map((v) => v.y);
    expect(Math.max(...ys)).toBeCloseTo(36, 6);
    expect(Math.min(...ys)).toBeCloseTo(15, 6);
  });

  it('既定値の歩行帯（正面 2m、側面・背面 1m）', () => {
    const w = std.defaults.walkwayM;
    expect([w.front, w.back, w.left, w.right]).toEqual([2, 1, 1, 1]);
  });

  it('回転した建物（30°）でも、除く面積は (13+3) × (18+3)', () => {
    const b = computeBuildable(
      {
        site: site(rect(0, 0, 60, 60)),
        building: building({ x: 30, y: 30 }, 13, 18, 30),
        exclusions: [],
      },
      std,
    );
    // 回転した頂点は mm に丸めるので、誤差は最大で「周長 × 0.5mm」（74m × 0.0005 ≒ 0.04㎡）
    expect(Math.abs(b.areaM2 - (3600 - 16 * 21))).toBeLessThan(2 * (16 + 21) * 0.0005);
  });

  it('歩行帯 0 なら建物だけを除く', () => {
    const b = computeBuildable(
      {
        site: site(rect(0, 0, 30, 50)),
        building: building({ x: 15, y: 25 }, 13, 18, 0, 0),
        exclusions: [],
      },
      std,
    );
    expect(b.areaM2).toBeCloseTo(1500 - 13 * 18, 6);
  });

  it('敷地の幅いっぱいの建物は、領域を 2 つの島に分ける', () => {
    const b = computeBuildable(
      {
        site: site(rect(0, 0, 30, 50)),
        building: building({ x: 15, y: 25 }, 30, 10),
        exclusions: [],
      },
      std,
    );
    expect(b.islands).toHaveLength(2);
    // 上下それぞれ 30 × (20 − 1.5)
    expect(b.areaM2).toBeCloseTo(2 * 30 * 18.5, 6);
    for (const is of b.islands) expect(polygonArea(is)).toBeCloseTo(30 * 18.5, 6);
  });

  it('建物が敷地からはみ出していれば、はみ出した部分は数えない', () => {
    const b = computeBuildable(
      {
        site: site(rect(0, 0, 30, 50)),
        building: building({ x: 30, y: 25 }, 10, 10, 0, 0),
        exclusions: [],
      },
      std,
    );
    expect(b.areaM2).toBeCloseTo(1500 - 5 * 10, 6);
    expect(
      outsideAreaM2(
        [{ outer: b.building as Ring, holes: [] }],
        [{ outer: rect(0, 0, 30, 50), holes: [] }],
      ),
    ).toBeCloseTo(50, 6);
  });
});

describe('除外エリア', () => {
  it('中央の 10m × 10m の除外エリアは穴になる（obstacle の固定ケースの前提）', () => {
    const b = computeBuildable(
      {
        site: site(rect(0, 0, 40, 40)),
        building: null,
        exclusions: [exclusion('x1', rect(15, 15, 10, 10))],
      },
      std,
    );
    expect(b.islands).toHaveLength(1);
    expect(b.islands[0]?.holes).toHaveLength(1);
    expect(b.areaM2).toBeCloseTo(1600 - 100, 6);
    expect(overlapAreaM2(b.islands, [{ outer: rect(15, 15, 10, 10), holes: [] }])).toBeCloseTo(
      0,
      6,
    );
  });

  it('建物の歩行帯と重なる除外エリアは、重なりを二重に引かない', () => {
    const b = computeBuildable(
      {
        site: site(rect(0, 0, 40, 40)),
        building: building({ x: 20, y: 20 }, 10, 10, 0, 1),
        exclusions: [exclusion('x1', rect(20, 20, 10, 10))],
      },
      std,
    );
    // 歩行帯込みの建物 12×12（14〜26）と除外エリア（20〜30）の和
    const blocked = 12 * 12 + 10 * 10 - 6 * 6;
    expect(b.areaM2).toBeCloseTo(1600 - blocked, 6);
  });

  it('敷地の外にある除外エリアは影響しない', () => {
    const b = computeBuildable(
      {
        site: site(rect(0, 0, 30, 50)),
        building: null,
        exclusions: [exclusion('x1', rect(100, 100, 10, 10))],
      },
      std,
    );
    expect(b.areaM2).toBeCloseTo(1500, 6);
  });

  it('ロックした区画と削除した区画の跡も障害物として扱う', () => {
    const stall = rect(0, 0, 2.5, 5);
    const b = computeBuildable(
      {
        site: site(rect(0, 0, 30, 50)),
        building: null,
        exclusions: [],
        edits: {
          lockedStalls: [
            {
              id: 's1',
              kind: 'standard',
              polygon: stall,
              angleDeg: 90,
              aisleId: 'a1',
              rowId: 'r1',
              number: 1,
              locked: true,
            },
          ],
          lockBasis: null,
          deletedFootprints: [rect(10, 0, 2.5, 5)],
        },
      },
      std,
    );
    expect(b.areaM2).toBeCloseTo(1500 - 2 * 12.5, 6);
  });
});

describe('破片の除去と島の分割', () => {
  it('1㎡ 未満の破片を捨てる', () => {
    // 除外エリアで、敷地の右上に 0.9m × 1m の破片を残す
    const b = computeBuildable(
      {
        site: site(rect(0, 0, 30, 50)),
        building: null,
        exclusions: [exclusion('x1', rect(0, 0, 29.1, 50)), exclusion('x2', rect(29, 0, 2, 49))],
      },
      std,
    );
    expect(b.islands).toHaveLength(0);
    expect(b.fragments).toHaveLength(1);
    expect(b.fragmentsAreaM2).toBeCloseTo(0.9, 6);
  });

  it('1㎡ ちょうどの部分は残す', () => {
    const b = computeBuildable(
      {
        site: site(rect(0, 0, 30, 50)),
        building: null,
        exclusions: [exclusion('x1', rect(0, 0, 29, 50)), exclusion('x2', rect(29, 0, 2, 49))],
      },
      std,
    );
    expect(b.islands).toHaveLength(1);
    expect(b.areaM2).toBeCloseTo(1, 6);
  });

  it('破片の下限は設定で変えられる', () => {
    const big = resolveStandards({ buildable: { minFragmentM2: 50 } });
    const b = computeBuildable(
      {
        site: site(rect(0, 0, 30, 50)),
        building: building({ x: 15, y: 45 }, 30, 4, 0, 0),
        exclusions: [],
      },
      big,
    );
    // 上の 30 × 3 = 90㎡ は残り、建物の上の帯はない。下は 30 × 43
    expect(b.islands).toHaveLength(2);
    const small = resolveStandards({ buildable: { minFragmentM2: 100 } });
    const c = computeBuildable(
      {
        site: site(rect(0, 0, 30, 50)),
        building: building({ x: 15, y: 45 }, 30, 4, 0, 0),
        exclusions: [],
      },
      small,
    );
    expect(c.islands).toHaveLength(1);
    expect(c.fragmentsAreaM2).toBeCloseTo(90, 6);
  });

  it('島は面積の大きい順。外周は反時計回り、穴は時計回り', () => {
    const b = computeBuildable(
      {
        site: site(rect(0, 0, 30, 50)),
        building: building({ x: 15, y: 35 }, 30, 4, 0, 0),
        exclusions: [exclusion('x1', rect(10, 10, 5, 5))],
      },
      std,
    );
    expect(b.islands).toHaveLength(2);
    const [a0, a1] = b.islands.map((p) => polygonArea(p));
    expect(a0).toBeGreaterThan(a1 as number);
    for (const is of b.islands) {
      expect(signedArea(is.outer)).toBeGreaterThan(0);
      for (const h of is.holes) expect(signedArea(h)).toBeLessThan(0);
    }
  });
});

describe('コネクタが通れる空間 F', () => {
  it('セットバックの帯は通れる（F は敷地 − 建物・歩行帯 − 除外エリア）', () => {
    const b = computeBuildable(
      {
        site: site(rect(0, 0, 30, 50), 2),
        building: building({ x: 15, y: 25 }, 13, 18),
        exclusions: [exclusion('x1', rect(0, 0, 5, 5))],
      },
      std,
    );
    expect(total(b.free)).toBeCloseTo(1500 - 16 * 21 - 25, 6);
    expect(b.areaM2).toBeLessThan(total(b.free));
  });
});

describe('敷地に穴がある場合', () => {
  it('セットバックは穴の周りにも取る', () => {
    const s: Site = {
      ...createSite(rect(0, 0, 40, 40), 9),
      boundary: { outer: rect(0, 0, 40, 40), holes: [[...rect(15, 15, 10, 10)].reverse()] },
      setbackM: 1,
    };
    const b = computeBuildable({ site: s, building: null, exclusions: [] }, std);
    expect(b.areaM2).toBeCloseTo(38 * 38 - 12 * 12, 6);
  });
});
