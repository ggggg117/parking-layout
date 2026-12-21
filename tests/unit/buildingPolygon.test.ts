/**
 * 多角形の建物（M7-1）：辺の面の分け方、歩行帯、入口、版 1 からの変換、凹の建物を避ける歩行経路、探索の軸。
 */

import { describe, expect, it } from 'vitest';
import { BUILDING_GEOMETRY } from '../../src/config/building';
import { resolveStandards } from '../../src/config/standards';
import { SEARCH } from '../../src/config/search';
import {
  buildingAreaM2,
  buildingEdgeSides,
  buildingEntranceNormal,
  buildingEntrancePoint,
  buildingFromV1,
  buildingRing,
  createPolygonBuilding,
  createRectBuilding,
  nearestOnBuildingOutline,
  rotationFacingEntrance,
  walkwayRing,
  type BuildingV1,
} from '../../src/domain/building';
import { createSite } from '../../src/domain/project';
import type { Building, BuildingSide, PerSide, Ring } from '../../src/domain/types';
import {
  isConvexRing,
  pointInRing,
  segmentCrossesConvexInterior,
  segmentCrossesRingInterior,
  signedArea,
} from '../../src/geo/polygon';
import { axisAngleDiffDeg, degToRad, distance, rotate, type Vec2 } from '../../src/geo/vec';
import { computeBuildable } from '../../src/layout/buildable';
import { createEvalContext } from '../../src/layout/evaluate';
import { axisCandidates } from '../../src/layout/search';
import { pathLength, walkPath } from '../../src/layout/walk';

const std = resolveStandards();
const v = (x: number, y: number): Vec2 => ({ x, y });

/** L 字（30 × 20 m から北東の 15 × 10 m を切り欠いたもの。面積 450㎡、周長 100 m） */
const L_OUTLINE: Ring = [v(-15, -10), v(15, -10), v(15, 0), v(0, 0), v(0, 10), v(-15, 10)];

function walk(w: number): PerSide<number> {
  return { front: w, back: w, left: w, right: w };
}

function lBuilding(patch: Partial<Building> = {}): Building {
  return {
    center: v(0, 0),
    rotationDeg: 0,
    shape: { kind: 'polygon', outline: L_OUTLINE.map((p) => ({ ...p })) },
    entrance: { edgeIndex: 0, t: 0.5 },
    walkwayM: walk(1),
    ...patch,
  };
}

function rectB(patch: Partial<Building> = {}): Building {
  return {
    ...createRectBuilding({
      center: v(0, 0),
      widthM: 13,
      depthM: 18,
      rotationDeg: 0,
      walkwayM: walk(1),
    }),
    ...patch,
  };
}

function expectVec(a: Vec2 | undefined, b: Vec2, eps = 1e-9): void {
  expect(a).toBeDefined();
  expect(distance(a as Vec2, b)).toBeLessThan(eps);
}

/** 2 つの輪郭が、頂点の集合として（始点・向きによらず）一致する */
function expectSameVertices(a: Ring, b: Ring, eps = 1e-9): void {
  expect(a).toHaveLength(b.length);
  for (const p of b) expect(a.some((q) => distance(p, q) < eps)).toBe(true);
}

describe('辺の面（入口の辺を正面とする）', () => {
  it('長方形：入口が辺 e にあるとき、e が正面、e+1 が左、e+2 が背面、e+3 が右', () => {
    const at = (edgeIndex: number): BuildingSide[] =>
      buildingEdgeSides(rectB({ entrance: { edgeIndex, t: 0.5 } }));
    expect(at(2)).toEqual(['back', 'right', 'front', 'left']);
    expect(at(0)).toEqual(['front', 'left', 'back', 'right']);
    expect(at(1)).toEqual(['right', 'front', 'left', 'back']);
    expect(at(3)).toEqual(['left', 'back', 'right', 'front']);
  });

  it('L 字：南の辺が入口なら、北向きの 2 辺が背面、東向きの 2 辺が左、西向きが右', () => {
    // 南を向いて立つと、左手が東
    expect(buildingEdgeSides(lBuilding())).toEqual([
      'front',
      'left',
      'back',
      'left',
      'back',
      'right',
    ]);
    // 入口を内側の角の北向きの辺（辺 2）に移すと、北向きの 2 辺が正面
    expect(buildingEdgeSides(lBuilding({ entrance: { edgeIndex: 2, t: 0.5 } }))).toEqual([
      'back',
      'right',
      'front',
      'right',
      'front',
      'left',
    ]);
  });

  it('向きの差が 45° 以内は正面、135° 以上は背面（境目ちょうどは正面・背面に含める）', () => {
    // 五角形：底辺（南向き）が入口。斜めの辺の外向きは南から 45°・135° ずれる
    const outline: Ring = [v(-10, -5), v(10, -5), v(15, 0), v(0, 15), v(-15, 0)];
    const b: Building = {
      center: v(0, 0),
      rotationDeg: 0,
      shape: { kind: 'polygon', outline },
      entrance: { edgeIndex: 0, t: 0.5 },
      walkwayM: walk(1),
    };
    // 辺 1：(10,−5)→(15,0) の外向きは南東（45°）→ 正面。辺 2：(15,0)→(0,15) は北東（135°）→ 背面
    expect(BUILDING_GEOMETRY.frontMaxDeg).toBe(45);
    expect(BUILDING_GEOMETRY.backMinDeg).toBe(135);
    expect(buildingEdgeSides(b)).toEqual(['front', 'front', 'back', 'back', 'front']);
  });

  it('回転しても面は変わらない', () => {
    for (const rotationDeg of [0, 37, 90, 211]) {
      expect(buildingEdgeSides(lBuilding({ rotationDeg }))).toEqual(buildingEdgeSides(lBuilding()));
    }
  });
});

describe('入口', () => {
  it('入口の点は外形の辺の上（t は辺の始点が 0）。法線は外向き', () => {
    const b = lBuilding({ center: v(100, 200), entrance: { edgeIndex: 3, t: 0.25 } });
    // 辺 3：(0,0)→(0,10)
    expectVec(buildingEntrancePoint(b), v(100, 202.5));
    expectVec(buildingEntranceNormal(b), v(1, 0));
    const r = lBuilding({ rotationDeg: 90 });
    expectVec(buildingEntrancePoint(r), v(10, 0));
    expectVec(buildingEntranceNormal(r), v(1, 0));
  });

  it('地図上の点にいちばん近い外形の上の点を入口にする', () => {
    const b = lBuilding();
    expect(nearestOnBuildingOutline(b, v(5, 1))).toEqual({ edgeIndex: 2, t: 2 / 3 });
    const e = nearestOnBuildingOutline(b, v(-20, 5));
    expect(e.edgeIndex).toBe(5);
    expect(e.t).toBeCloseTo(0.25, 12);
  });

  it('入口の辺を道路の向きに向ける回転角', () => {
    const b = lBuilding({ entrance: { edgeIndex: 1, t: 0.5 } }); // 辺 1 は東向き
    const rot = rotationFacingEntrance(b, v(0, -1)); // 南へ向ける → −90°
    expect(rot).toBeCloseTo(270, 9);
    expectVec(buildingEntranceNormal({ ...b, rotationDeg: rot }), v(0, -1), 1e-9);
  });

  it('評価の「正面」は入口の点と入口の辺の外向き（Q13-7、DECISIONS M7-C）', () => {
    const b = lBuilding({ center: v(30, 30), entrance: { edgeIndex: 1, t: 0.5 } });
    const site = createSite([v(0, 0), v(80, 0), v(80, 80), v(0, 80)], 9);
    const ctx = createEvalContext(
      { site, building: b, entrances: [], exclusions: [], feeCharged: false },
      std,
    );
    expectVec(ctx.front?.point, buildingEntrancePoint(b));
    expectVec(ctx.front?.normal, v(1, 0));
    expectVec(ctx.walkTarget ?? undefined, buildingEntrancePoint(b));
  });
});

describe('建物＋歩行帯', () => {
  it('長方形は、辺ごとの幅だけ外へ出した長方形（M2 から同じ）', () => {
    const b = rectB({
      center: v(10, 20),
      walkwayM: { front: 2, back: 1, left: 0.5, right: 1.5 },
    });
    // 入口は辺 2（+y）：正面 +y、左 −x、右 +x、背面 −y
    expectSameVertices(walkwayRing(b), [
      v(10 - 6.5 - 0.5, 20 - 9 - 1),
      v(10 + 6.5 + 1.5, 20 - 9 - 1),
      v(10 + 6.5 + 1.5, 20 + 9 + 2),
      v(10 - 6.5 - 0.5, 20 + 9 + 2),
    ]);
  });

  it('L 字の幅 1m：面積は 450 + 周長 100 × 1 + 1² ×（凸の角 5 − 凹の角 1）= 554㎡', () => {
    const w = walkwayRing(lBuilding());
    expect(signedArea(w)).toBeGreaterThan(0);
    expect(Math.abs(signedArea(w) - 554)).toBeLessThan(0.1);
    // 凹の角の外側の頂点 (1, 1)
    expect(w.some((p) => distance(p, v(1, 1)) < 1e-3)).toBe(true);
  });

  it('L 字の正面だけ 3m：南の帯が 2m 太くなり、角の四角形も伸びる（554 + 30 × 2 + 2 × 2 = 618㎡）', () => {
    const w = walkwayRing(lBuilding({ walkwayM: { front: 3, back: 1, left: 1, right: 1 } }));
    expect(Math.abs(signedArea(w) - 618)).toBeLessThan(0.1);
    expect(w.some((p) => distance(p, v(16, -13)) < 1e-3)).toBe(true);
    expect(w.some((p) => distance(p, v(-16, -13)) < 1e-3)).toBe(true);
  });

  it('長方形を多角形として持っても、建物＋歩行帯は同じ', () => {
    const r = rectB({
      center: v(1234.5, -678.9),
      rotationDeg: 33,
      walkwayM: { front: 2, back: 1, left: 0.5, right: 1.5 },
      entrance: { edgeIndex: 1, t: 0.3 },
    });
    const p: Building = {
      ...r,
      shape: { kind: 'polygon', outline: [v(-6.5, -9), v(6.5, -9), v(6.5, 9), v(-6.5, 9)] },
    };
    expect(buildingAreaM2(p)).toBeCloseTo(buildingAreaM2(r), 9);
    // 多角形は clipper（mm の整数）で作るので、頂点は 1mm 以内で一致する
    expectSameVertices(walkwayRing(p), walkwayRing(r), 1e-3);
  });

  it('鋭い角は面取りする（角からの距離が幅の walkwayMiterLimit 倍まで）', () => {
    // 先端の角が約 11° の細い三角形
    const outline: Ring = [v(-2, -10), v(2, -10), v(0, 10)];
    const b: Building = {
      center: v(0, 0),
      rotationDeg: 0,
      shape: { kind: 'polygon', outline },
      entrance: { edgeIndex: 0, t: 0.5 },
      walkwayM: walk(1),
    };
    const w = walkwayRing(b);
    const tip = v(0, 10);
    // 先端より先（北）にある頂点は、先端から幅の walkwayMiterLimit 倍以内
    const beyond = w.filter((p) => p.y > tip.y + 1e-9);
    expect(beyond.length).toBeGreaterThan(0);
    const far = Math.max(...beyond.map((p) => distance(p, tip)));
    expect(far).toBeLessThanOrEqual(BUILDING_GEOMETRY.walkwayMiterLimit * 1 + 1e-3);
    // 延ばして交わらせると、先端から 1 / sin(角の半分) ≒ 10m 先になる
    expect(1 / Math.sin(Math.atan2(2, 20))).toBeGreaterThan(10);
  });

  it('建物に囲まれた空き地（コの字の内側が閉じた形）は、建物＋歩行帯に含める', () => {
    // ロの字に近い形：外 20 × 20、内側の空き地 10 × 10 を、幅 1m の切れ目でつなぐ
    const outline: Ring = [
      v(-10, -10),
      v(10, -10),
      v(10, 10),
      v(0.5, 10),
      v(0.5, 5),
      v(5, 5),
      v(5, -5),
      v(-5, -5),
      v(-5, 5),
      v(-0.5, 5),
      v(-0.5, 10),
      v(-10, 10),
    ];
    const b: Building = {
      center: v(0, 0),
      rotationDeg: 0,
      shape: { kind: 'polygon', outline },
      entrance: { edgeIndex: 0, t: 0.5 },
      walkwayM: walk(1),
    };
    const w = walkwayRing(b);
    expect(pointInRing(v(0, 0), w)).toBe(true);
    expect(Math.abs(signedArea(w) - 22 * 22)).toBeLessThan(0.1);
  });

  it('配置可能領域は、L 字＋歩行帯の分だけ減る（角の切り欠きの中は残る）', () => {
    const site = createSite([v(-40, -40), v(40, -40), v(40, 40), v(-40, 40)], 9);
    const r = computeBuildable({ site, building: lBuilding(), exclusions: [] }, std);
    expect(Math.abs(r.areaM2 - (6400 - 554))).toBeLessThan(0.1);
    expect(r.building).not.toBeNull();
    expect(Math.abs(signedArea(r.building as Ring) - 450)).toBeLessThan(1e-6);
  });
});

describe('版 1 の建物からの変換（形を変えない）', () => {
  /** 版 1 の建物＋歩行帯（正面はローカル +y、右は +x） */
  function v1Walkway(b: BuildingV1): Ring {
    const hw = b.widthM / 2;
    const hd = b.depthM / 2;
    const w = b.walkwayM;
    return [
      v(-hw - w.left, -hd - w.back),
      v(hw + w.right, -hd - w.back),
      v(hw + w.right, hd + w.front),
      v(-hw - w.left, hd + w.front),
    ].map((p) => {
      const q = rotate(p, b.rotationDeg);
      return v(b.center.x + q.x, b.center.y + q.y);
    });
  }
  /** 版 1 の入口：入口の面の中点 */
  function v1Entrance(b: BuildingV1): Vec2 {
    const local: Record<BuildingSide, Vec2> = {
      front: v(0, b.depthM / 2),
      back: v(0, -b.depthM / 2),
      right: v(b.widthM / 2, 0),
      left: v(-b.widthM / 2, 0),
    };
    const q = rotate(local[b.entranceSide], b.rotationDeg);
    return v(b.center.x + q.x, b.center.y + q.y);
  }

  for (const entranceSide of ['front', 'back', 'left', 'right'] as const) {
    it(`入口の面が ${entranceSide}：外形・建物＋歩行帯・入口が同じ`, () => {
      const old: BuildingV1 = {
        center: v(-12345.6, 34567.8),
        widthM: 18,
        depthM: 13,
        rotationDeg: 33.3,
        entranceSide,
        walkwayM: { front: 2, back: 1, left: 0.5, right: 1.5 },
      };
      const b = buildingFromV1(old);
      expect(b.shape).toEqual({ kind: 'rect', widthM: 18, depthM: 13 });
      expect(b.rotationDeg).toBe(33.3);
      expectSameVertices(walkwayRing(b), v1Walkway(old), 1e-6);
      expectVec(buildingEntrancePoint(b), v1Entrance(old), 1e-6);
    });
  }
});

describe('建物の内部を通るか（凹の多角形）', () => {
  const ring = L_OUTLINE;

  it('L 字は凸ではない。凸の多角形では、凸のときの判定と同じ', () => {
    expect(isConvexRing(ring)).toBe(false);
    const sq: Ring = [v(0, 0), v(10, 0), v(10, 10), v(0, 10)];
    const segs: Array<[Vec2, Vec2]> = [
      [v(-5, 5), v(15, 5)],
      [v(0, -5), v(0, 15)],
      [v(-5, -5), v(0, 0)],
      [v(-5, 0), v(5, 10)],
      [v(0, 0), v(10, 10)],
    ];
    for (const [p, q] of segs) {
      expect(segmentCrossesRingInterior(p, q, sq, 1e-6)).toBe(
        segmentCrossesConvexInterior(p, q, sq, 1e-6),
      );
    }
  });

  it('切り欠きの中・辺の上・頂点に触れるだけは通らない。内側の角をまたぐと通る', () => {
    const tol = 1e-6;
    expect(segmentCrossesRingInterior(v(1, 1), v(14, 9), ring, tol)).toBe(false); // 切り欠きの中
    expect(segmentCrossesRingInterior(v(0, 0), v(15, 0), ring, tol)).toBe(false); // 辺の上
    expect(segmentCrossesRingInterior(v(0, 10), v(0, 0), ring, tol)).toBe(false); // 辺の上
    expect(segmentCrossesRingInterior(v(15, 0), v(0, 10), ring, tol)).toBe(false); // 切り欠きを斜めに
    expect(segmentCrossesRingInterior(v(-20, 0), v(-15, 10), ring, tol)).toBe(false); // 頂点に触れる
    expect(segmentCrossesRingInterior(v(5, 5), v(-5, -5), ring, tol)).toBe(true); // 内側の角をまたぐ
    expect(segmentCrossesRingInterior(v(15, 0), v(-15, 10), ring, tol)).toBe(true); // 凸の頂点どうし
    expect(segmentCrossesRingInterior(v(-20, 5), v(20, 5), ring, tol)).toBe(true);
    // 線分が建物の中だけにある
    expect(segmentCrossesRingInterior(v(-10, -5), v(-5, 5), ring, tol)).toBe(true);
  });
});

describe('凹の建物を避ける歩行経路', () => {
  it('切り欠きの中から南の入口へは、東の凸の角を回る（凹の角は経由しない）', () => {
    const b = buildingRing(lBuilding());
    const target = v(0, -10);
    const path = walkPath(v(7.5, 5), target, b);
    expectVec(path[0], v(7.5, 5));
    expectVec(path.at(-1), target);
    expect(path.some((p) => distance(p, v(0, 0)) < 1e-9)).toBe(false);
    const expected = Math.hypot(7.5, 5) + 10 + 15;
    expect(pathLength(path)).toBeCloseTo(expected, 9);
    for (let i = 0; i + 1 < path.length; i++) {
      expect(segmentCrossesRingInterior(path[i] as Vec2, path[i + 1] as Vec2, b, 1e-6)).toBe(false);
    }
  });

  it('見通せるときは直線', () => {
    const b = buildingRing(lBuilding());
    expect(walkPath(v(20, -20), v(0, -10), b)).toHaveLength(2);
  });

  it('長方形（凸）では M4 と同じ：建物の頂点を回る', () => {
    const b = buildingRing(rectB()); // x ±6.5、y ±9
    const path = walkPath(v(0, -20), v(0, 9), b);
    expect(path).toHaveLength(4);
    const expected = Math.hypot(6.5, 11) + 18 + 6.5;
    expect(pathLength(path)).toBeCloseTo(expected, 9);
  });
});

describe('探索の軸の候補', () => {
  const site = createSite([v(0, 0), v(100, 0), v(100, 100), v(0, 100)], 9);
  const has = (axes: number[], d: number): boolean =>
    axes.some((a) => axisAngleDiffDeg(a, d) < 1e-6);

  it('多角形の建物は、長い辺の向きを候補に加える', () => {
    const axes = axisCandidates(site, lBuilding({ center: v(50, 50), rotationDeg: 33 }));
    expect(has(axes, 33)).toBe(true);
    expect(has(axes, 123)).toBe(true);
  });

  it('短い辺（buildingAxisMinEdgeM 未満）の向きは加えない。加える数には上限がある', () => {
    // 正 12 角形（1 辺 約 2.6m）と、半径を大きくしたもの（1 辺 約 7.8m）
    const poly = (r: number): Building => {
      const outline: Ring = Array.from({ length: 12 }, (_, i) =>
        v(r * Math.cos(degToRad(7 + 30 * i)), r * Math.sin(degToRad(7 + 30 * i))),
      );
      return {
        center: v(50, 50),
        rotationDeg: 0,
        shape: { kind: 'polygon', outline },
        entrance: { edgeIndex: 0, t: 0.5 },
        walkwayM: walk(1),
      };
    };
    const base = axisCandidates(site, null);
    expect(axisCandidates(site, poly(5))).toEqual(base);
    const many = axisCandidates(site, poly(15));
    expect(many.length - base.length).toBe(SEARCH.buildingAxisMaxCount);
  });

  it('多角形の建物を外形から作る：中心は重心、入口はいちばん長い辺の中点', () => {
    const world = L_OUTLINE.map((p) => v(p.x + 100, p.y + 200));
    const b = createPolygonBuilding([...world].reverse(), walk(1));
    expect(signedArea(buildingRing(b))).toBeCloseTo(450, 9);
    expect(b.rotationDeg).toBe(0);
    // いちばん長い辺は南の辺（30m）
    const e = buildingEntrancePoint(b);
    expectVec(e, v(100, 190), 1e-9);
    expectSameVertices(buildingRing(b), world, 1e-9);
  });
});
