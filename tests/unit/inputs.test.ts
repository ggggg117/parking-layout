/**
 * 建物・出入口の幾何、敷地の頂点の変更に伴う付け替え、入力の確認のテスト。
 */

import { describe, expect, it } from 'vitest';
import { resolveStandards } from '../../src/config/standards';
import { createEmptyProject, createSite, type Project } from '../../src/domain/project';
import type { Building, Entrance, Ring } from '../../src/domain/types';
import {
  buildingEntrancePoint,
  buildingRing,
  createRectBuilding,
  defaultBuildingPlacement,
  reprojectBuilding,
  rotationFacing,
} from '../../src/domain/building';
import {
  clampEntranceT,
  entranceCornerDistances,
  entranceGeometry,
  placeOnRoadEdge,
  projectOnSegment,
  roadCornerVertices,
  snapToEdges,
  turnAngleDeg,
} from '../../src/domain/entrance';
import { edgeSources, remapSiteRefs, vertexCorrespondence } from '../../src/domain/siteEdit';
import { computeBuildable } from '../../src/layout/buildable';
import { checkInputs } from '../../src/layout/inputChecks';
import { signedArea } from '../../src/geo/polygon';
import { toPlane } from '../../src/geo/projection';
import { distance, type Vec2 } from '../../src/geo/vec';

const std = resolveStandards();

function rect(x: number, y: number, w: number, h: number): Ring {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

function bld(patch: Partial<Building> = {}): Building {
  return {
    ...createRectBuilding({
      center: { x: 0, y: 0 },
      widthM: 13,
      depthM: 18,
      rotationDeg: 0,
      walkwayM: { front: 1.5, back: 1.5, left: 1.5, right: 1.5 },
    }),
    ...patch,
  };
}

function ent(edgeIndex: number, t: number, patch: Partial<Entrance> = {}): Entrance {
  return { id: `e${edgeIndex}-${t}`, edgeIndex, t, widthM: 6, kind: 'both', ...patch };
}

function expectVec(a: Vec2 | undefined, b: Vec2, eps = 1e-9): void {
  expect(a).toBeDefined();
  expect(distance(a as Vec2, b)).toBeLessThan(eps);
}

describe('建物の幾何', () => {
  it('外形は反時計回りで、頂点 0 は背面の左端', () => {
    const r = buildingRing(bld());
    expect(signedArea(r)).toBeCloseTo(13 * 18, 9);
    expectVec(r[0], { x: -6.5, y: -9 });
    expectVec(r[2], { x: 6.5, y: 9 });
  });

  it('入口は既定で辺 2（+y）の中点。辺を替えると、その辺の上の点', () => {
    const b = bld({ center: { x: 10, y: 20 } });
    expectVec(buildingEntrancePoint(b), { x: 10, y: 29 });
    expectVec(buildingEntrancePoint({ ...b, entrance: { edgeIndex: 0, t: 0.5 } }), {
      x: 10,
      y: 11,
    });
    expectVec(buildingEntrancePoint({ ...b, entrance: { edgeIndex: 1, t: 0.5 } }), {
      x: 16.5,
      y: 20,
    });
    expectVec(buildingEntrancePoint({ ...b, entrance: { edgeIndex: 3, t: 0.5 } }), {
      x: 3.5,
      y: 20,
    });
    // t は辺の始点が 0：辺 2 は (6.5, 9) → (−6.5, 9)
    expectVec(buildingEntrancePoint({ ...b, entrance: { edgeIndex: 2, t: 0.25 } }), {
      x: 13.25,
      y: 29,
    });
  });

  it('90° 回転すると、正面は西（−x）を向く', () => {
    const b = bld({ rotationDeg: 90 });
    expectVec(buildingEntrancePoint(b), { x: -9, y: 0 }, 1e-9);
    expectVec(
      buildingEntrancePoint({ ...b, entrance: { edgeIndex: 1, t: 0.5 } }),
      { x: 0, y: 6.5 },
      1e-9,
    );
  });

  it('正面を指定の向きに向ける回転角', () => {
    expect(rotationFacing({ x: 0, y: 1 })).toBeCloseTo(0, 9);
    expect(rotationFacing({ x: -1, y: 0 })).toBeCloseTo(90, 9);
    expect(rotationFacing({ x: 0, y: -1 })).toBeCloseTo(180, 9);
    expect(rotationFacing({ x: 1, y: 0 })).toBeCloseTo(270, 9);
  });

  it('新しく置く建物は敷地の重心で、正面をいちばん長い道路の辺の外側に向ける', () => {
    const ring = rect(0, 0, 30, 50); // 辺 0 = 南（30m）、辺 1 = 東（50m）、辺 3 = 西（50m）
    const rot = (r: Ring, edges: number[]): number | null => {
      const f = defaultBuildingPlacement(r, edges).facing;
      return f ? rotationFacing(f) : null;
    };
    const none = defaultBuildingPlacement(ring, []);
    expectVec(none.center, { x: 15, y: 25 });
    expect(none.facing).toBeNull();
    // 南の辺だけ：正面は南（180°）
    expect(rot(ring, [0])).toBeCloseTo(180, 9);
    // 南と東：長い東の辺へ（正面が東 = 270°）
    expect(rot(ring, [0, 1])).toBeCloseTo(270, 9);
    // 北の辺：正面は北（0°）。存在しない辺は無視する
    expect(rot(ring, [2, 9])).toBeCloseTo(0, 9);
    // 斜めの辺：外向きの法線に向ける
    const tri: Ring = [
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 0, y: 40 },
    ];
    expect(rot(tri, [1])).toBeCloseTo(315, 9); // 正面が北東（外向きの法線 (1,1)/√2）
  });

  it('系を変えて戻すと、中心と回転角が元に戻る', () => {
    const c = toPlane([139.7671, 35.6812], 9);
    const b = bld({ center: c, rotationDeg: 33 });
    const there = reprojectBuilding(b, 9, 8);
    // 系が違えば座標と（子午線収差の分だけ）回転角が変わる
    expect(distance(there.center, c)).toBeGreaterThan(1000);
    expect(Math.abs(there.rotationDeg - 33)).toBeGreaterThan(0.1);
    const back = reprojectBuilding(there, 8, 9);
    expect(distance(back.center, c)).toBeLessThan(0.001);
    expect(back.rotationDeg).toBeCloseTo(33, 6);
    expect(back.shape).toEqual({ kind: 'rect', widthM: 13, depthM: 18 });
  });
});

describe('出入口の幾何', () => {
  const ring = rect(0, 0, 30, 50);

  it('辺への射影', () => {
    const r = projectOnSegment({ x: 10, y: -3 }, { x: 0, y: 0 }, { x: 30, y: 0 });
    expect(r.t).toBeCloseTo(1 / 3, 12);
    expect(r.distanceM).toBeCloseTo(3, 12);
  });

  it('道路の辺だけに吸着する', () => {
    // 点は辺 3（左）に近いが、道路は辺 0（下）だけ
    const s = snapToEdges(ring, [0], { x: 1, y: 20 });
    expect(s?.edgeIndex).toBe(0);
    expect(s?.t).toBeCloseTo(1 / 30, 12);
    expect(snapToEdges(ring, [], { x: 1, y: 20 })).toBeNull();
    expect(snapToEdges(ring, [0, 3], { x: 1, y: 20 })?.edgeIndex).toBe(3);
  });

  it('開口が辺からはみ出さないように中心を収める', () => {
    expect(clampEntranceT(30, 6, 0)).toBeCloseTo(3 / 30, 12);
    expect(clampEntranceT(30, 6, 1)).toBeCloseTo(27 / 30, 12);
    expect(clampEntranceT(30, 6, 0.5)).toBe(0.5);
    expect(clampEntranceT(4, 6, 0.2)).toBe(0.5);
  });

  it('開口の両端と、角までの距離', () => {
    const g = entranceGeometry(ring, ent(0, 0.5));
    expect(g?.widthM).toBe(6);
    expectVec(g?.start, { x: 12, y: 0 });
    expectVec(g?.end, { x: 18, y: 0 });
    expect(g?.distToStartCornerM).toBeCloseTo(12, 12);
    expect(g?.distToEndCornerM).toBeCloseTo(12, 12);
    expect(g?.narrowed).toBe(false);
  });

  it('辺が出入口より短ければ、辺の長さまで狭める', () => {
    const g = entranceGeometry(rect(0, 0, 4, 50), ent(0, 0.3));
    expect(g?.widthM).toBe(4);
    expect(g?.narrowed).toBe(true);
    expect(g?.t).toBe(0.5);
  });

  it('存在しない辺なら null', () => {
    expect(entranceGeometry(ring, ent(7, 0.5))).toBeNull();
  });

  it('角：道路の辺どうしが接する頂点と、「交差点」の印の頂点', () => {
    expect([...roadCornerVertices(ring, [0], [], 1)]).toEqual([]);
    expect([...roadCornerVertices(ring, [0, 1], [], 1)]).toEqual([1]);
    expect([...roadCornerVertices(ring, [3, 0, 1], [], 1)].sort()).toEqual([0, 1]);
    expect([...roadCornerVertices(ring, [0], [1], 1)]).toEqual([1]);
    // 存在しない頂点の印は無視する
    expect([...roadCornerVertices(ring, [], [9], 1)]).toEqual([]);
  });

  it('一直線の道路の辺に足した頂点は角としない', () => {
    // 南の辺の中点（15, 0）に頂点を足した 5 角形。辺 0・1 が南の辺の前半・後半
    const five: Ring = [
      { x: 0, y: 0 },
      { x: 15, y: 0 },
      { x: 30, y: 0 },
      { x: 30, y: 50 },
      { x: 0, y: 50 },
    ];
    expect(turnAngleDeg(five, 1)).toBeCloseTo(0, 9);
    expect(turnAngleDeg(five, 2)).toBeCloseTo(90, 9);
    expect([...roadCornerVertices(five, [0, 1], [], 1)]).toEqual([]);
    expect([...roadCornerVertices(five, [0, 1, 2], [], 1)]).toEqual([2]);
  });

  it('角までの長さは道路に沿って測り、道路の辺が途切れたらその向きには角がない', () => {
    const five: Ring = [
      { x: 0, y: 0 },
      { x: 15, y: 0 },
      { x: 30, y: 0 },
      { x: 30, y: 50 },
      { x: 0, y: 50 },
    ];
    // 南の辺（辺 0・1）と東の辺（辺 2）が道路。角は頂点 2（南東）
    const roads = [0, 1, 2];
    const corners = roadCornerVertices(five, roads, [], 1);
    // 辺 0 の中心 10m（開口 7〜13m）：南東の角まで 2 + 15 = 17m。西へは道路が途切れる
    const d = entranceCornerDistances(five, roads, corners, ent(0, 10 / 15));
    expect(d?.end?.vertex).toBe(2);
    expect(d?.end?.distanceM).toBeCloseTo(17, 9);
    expect(d?.start).toBeNull();
    // 西の頂点 0 に「交差点」の印を付けると、始点側にも角がある（開口の端から 7m）
    const c2 = roadCornerVertices(five, roads, [0], 1);
    expect(entranceCornerDistances(five, roads, c2, ent(0, 10 / 15))?.start).toEqual({
      vertex: 0,
      distanceM: expect.closeTo(7, 9) as unknown as number,
    });
  });

  it('地図のクリックで置く位置：いちばん近い道路の辺に吸着し、開口を辺に収める', () => {
    expect(placeOnRoadEdge(ring, [], { x: 15, y: -1 }, 6)).toBeNull();
    const mid = placeOnRoadEdge(ring, [0], { x: 15, y: -1 }, 6);
    expect(mid?.edgeIndex).toBe(0);
    expect(mid?.t).toBeCloseTo(0.5, 12);
    // 角の外側をクリックしても、開口は辺の内側（中心は始点から 3m）
    const corner = placeOnRoadEdge(ring, [0], { x: -5, y: -5 }, 6);
    expect(corner?.t).toBeCloseTo(3 / 30, 12);
    // 道路の辺が 2 つなら近い方
    expect(placeOnRoadEdge(ring, [0, 2], { x: 10, y: 45 }, 6)?.edgeIndex).toBe(2);
  });
});

describe('頂点の変更に伴う、道路の辺・出入口・交差点の印の付け替え', () => {
  const ring = rect(0, 0, 30, 50);

  it('頂点を動かしただけなら、辺の番号は変わらない', () => {
    const moved = ring.map((v, i) => (i === 2 ? { x: 35, y: 55 } : v));
    expect(edgeSources(ring, moved)).toEqual([[0], [1], [2], [3]]);
  });

  it('辺 0 の途中に頂点を追加すると、辺 0 は 2 本に分かれる', () => {
    const inserted: Ring = [ring[0] as Vec2, { x: 15, y: 0 }, ...ring.slice(1)];
    expect(vertexCorrespondence(ring, inserted)).toEqual([0, -1, 1, 2, 3]);
    expect(edgeSources(ring, inserted)).toEqual([[0], [0], [1], [2], [3]]);
    const r = remapSiteRefs(ring, inserted, [0, 2], [ent(0, 0.25), ent(0, 0.75), ent(2, 0.5)]);
    expect(r.roadEdges).toEqual([0, 1, 3]);
    expect(r.entrances.map((e) => [e.edgeIndex, e.t])).toEqual([
      [0, 0.5],
      [1, 0.5],
      [3, 0.5],
    ]);
    expect(r.removed).toHaveLength(0);
  });

  it('最後の辺（頂点 3 → 0）の途中に頂点を追加する（末尾に追加される）', () => {
    const inserted: Ring = [...ring, { x: 0, y: 25 }];
    expect(edgeSources(ring, inserted)).toEqual([[0], [1], [2], [3], [3]]);
    const r = remapSiteRefs(ring, inserted, [3], [ent(3, 0.2)]);
    expect(r.roadEdges).toEqual([3, 4]);
    // 辺 3 の t=0.2 は (0, 40)。新しい辺 3 は (0,50)→(0,25) なので t=0.4
    expect(r.entrances[0]?.edgeIndex).toBe(3);
    expect(r.entrances[0]?.t).toBeCloseTo(0.4, 12);
  });

  it('頂点を削除すると、隣り合う 2 辺が 1 辺になる', () => {
    const five: Ring = [ring[0] as Vec2, { x: 15, y: 0 }, ...ring.slice(1)];
    const r = remapSiteRefs(five, ring, [1], [ent(1, 0.5)]);
    // 辺 0 と辺 1 が統合されて辺 0 になる
    expect(r.roadEdges).toEqual([0]);
    expect(r.entrances[0]?.edgeIndex).toBe(0);
    expect(r.entrances[0]?.t).toBeCloseTo(0.75, 12);
  });

  it('頂点 0 を削除する', () => {
    const five: Ring = [{ x: 15, y: -1 }, ...ring];
    const r = remapSiteRefs(five, ring, [4, 0], [ent(0, 0.5)]);
    expect(edgeSources(five, ring)).toEqual([[1], [2], [3], [4, 0]]);
    expect(r.roadEdges).toEqual([3]);
    expect(r.entrances[0]?.edgeIndex).toBe(3);
  });

  it('「交差点」の印は頂点について動く。追加した頂点には付かず、削除した頂点の印は消える', () => {
    const inserted: Ring = [ring[0] as Vec2, { x: 15, y: 0 }, ...ring.slice(1)];
    // 頂点 1・2 に印 → 追加後は頂点 2・3
    expect(remapSiteRefs(ring, inserted, [], [], [1, 2]).intersectionVertices).toEqual([2, 3]);
    // 頂点を動かしただけなら変わらない
    const moved = ring.map((v, i) => (i === 2 ? { x: 35, y: 55 } : v));
    expect(remapSiteRefs(ring, moved, [], [], [0, 2]).intersectionVertices).toEqual([0, 2]);
    // 印の付いた頂点 1（追加した頂点）を削除すると、その印は消え、後ろの番号が詰まる
    expect(remapSiteRefs(inserted, ring, [], [], [1, 3]).intersectionVertices).toEqual([2]);
    // 描き直しでは消える
    expect(
      remapSiteRefs(ring, rect(100, 100, 5, 5).concat([{ x: 1, y: 1 }]), [], [], [1]),
    ).toMatchObject({ intersectionVertices: [] });
  });

  it('頂点を動かしても、出入口は地上の位置を保つ（辺の上に射影し直す）', () => {
    // 辺 0 を 30m → 40m に伸ばす（頂点 1 を右へ）
    const longer = ring.map((v, i) => (i === 1 ? { x: 40, y: 0 } : v));
    const r = remapSiteRefs(ring, longer, [0], [ent(0, 0.5)]);
    expect(r.entrances[0]?.t).toBeCloseTo(15 / 40, 12);
  });

  it('対応が取れない変化（描き直し）では、すべて消す', () => {
    const redrawn = rect(100, 100, 10, 10).concat([
      { x: 105, y: 115 },
      { x: 102, y: 112 },
    ]);
    const r = remapSiteRefs(ring, redrawn, [0], [ent(0, 0.5)]);
    expect(r.roadEdges).toEqual([]);
    expect(r.entrances).toEqual([]);
    expect(r.removed).toHaveLength(1);
  });
});

describe('入力の確認（警告）', () => {
  function project(patch: Partial<Project>): Project {
    return { ...createEmptyProject(), site: createSite(rect(0, 0, 30, 50), 9), ...patch };
  }
  const codes = (p: Project): string[] => {
    const b = p.site
      ? computeBuildable({ site: p.site, building: p.building, exclusions: p.exclusions }, std)
      : null;
    return checkInputs(p, std, b).map((w) => w.code);
  };

  it('道路の辺がない', () => {
    expect(codes(project({}))).toContain('NO_ROAD_EDGE');
  });

  it('道路の辺はあるが出入口がない', () => {
    const p = project({});
    p.site = { ...(p.site as NonNullable<Project['site']>), roadEdges: [0] };
    expect(codes(p)).toContain('NO_ENTRANCE');
  });

  // 30m × 50m の長方形。辺 0 = 南、1 = 東、2 = 北、3 = 西。頂点 0 = 南西、1 = 南東
  it('道路の辺が隣地との境界で終わる頂点は、角としない（警告しない）', () => {
    const p = project({});
    p.site = { ...(p.site as NonNullable<Project['site']>), roadEdges: [0] };
    p.entrances = [ent(0, 3 / 30)]; // 開口が南西の頂点に接する
    expect(codes(p)).not.toContain('ENTRANCE_NEAR_CORNER');
  });

  it('角地の角（道路の辺どうしが接する頂点）から 5m 未満を警告する（開口の端から測る）', () => {
    const p = project({});
    // 南と西が道路 → 頂点 0（南西）が角。頂点 1（南東）は隣地との境界
    p.site = { ...(p.site as NonNullable<Project['site']>), roadEdges: [0, 3] };
    // 中心 7.9m、幅 6m → 端は 4.9m
    p.entrances = [ent(0, 7.9 / 30)];
    expect(codes(p)).toContain('ENTRANCE_NEAR_CORNER');
    // 中心 8.1m → 端は 5.1m
    p.entrances = [ent(0, 8.1 / 30)];
    expect(codes(p)).not.toContain('ENTRANCE_NEAR_CORNER');
    // 終点側（南東）は角ではない：中心 27m → 角まで 0m でも警告しない
    p.entrances = [ent(0, 27 / 30)];
    expect(codes(p)).not.toContain('ENTRANCE_NEAR_CORNER');
  });

  it('手動の「交差点」の印を付けた頂点も角とする', () => {
    const p = project({});
    const site = p.site as NonNullable<Project['site']>;
    p.site = { ...site, roadEdges: [0], intersectionVertices: [1] };
    // 終点側（南東、頂点 1）：中心 22.1m → 端は 25.1m、角まで 4.9m
    p.entrances = [ent(0, 22.1 / 30)];
    expect(codes(p)).toContain('ENTRANCE_NEAR_CORNER');
    // 始点側（南西、頂点 0）は印がないので警告しない
    p.entrances = [ent(0, 3 / 30)];
    expect(codes(p)).not.toContain('ENTRANCE_NEAR_CORNER');
  });

  it('角からの距離の基準は設定で変えられる', () => {
    const p = project({});
    p.site = { ...(p.site as NonNullable<Project['site']>), roadEdges: [0, 3] };
    p.entrances = [ent(0, 7.9 / 30)];
    const b = computeBuildable({ site: p.site, building: null, exclusions: [] }, std);
    const loose = resolveStandards({ entranceMinDistFromCornerM: 4 });
    expect(checkInputs(p, loose, b).map((w) => w.code)).not.toContain('ENTRANCE_NEAR_CORNER');
  });

  it('辺より広い出入口は狭めて警告する', () => {
    const p = project({});
    p.site = { ...createSite(rect(0, 0, 4, 50), 9), roadEdges: [0] };
    p.entrances = [ent(0, 0.5)];
    expect(codes(p)).toContain('ENTRANCE_NARROWED');
  });

  it('建物が敷地からはみ出している', () => {
    expect(codes(project({ building: bld({ center: { x: 15, y: 25 } }) }))).not.toContain(
      'BUILDING_OUTSIDE_SITE',
    );
    expect(codes(project({ building: bld({ center: { x: 28, y: 25 } }) }))).toContain(
      'BUILDING_OUTSIDE_SITE',
    );
  });

  it('配置可能領域がない', () => {
    const p = project({});
    p.site = { ...(p.site as NonNullable<Project['site']>), setbackM: 20 };
    expect(codes(p)).toContain('BUILDABLE_EMPTY');
  });

  it('敷地がなければ何も出さない', () => {
    expect(checkInputs(createEmptyProject(), std, null)).toEqual([]);
  });
});
