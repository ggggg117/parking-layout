/**
 * 敷地の計測（siteMetrics）と、ストアでの敷地の編集のテスト。
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { createRectBuilding } from '../../src/domain/building';
import { cleanRing, ringFromLegs, siteMetrics } from '../../src/geo/siteMetrics';
import { signedArea } from '../../src/geo/polygon';
import { distance, type Vec2 } from '../../src/geo/vec';
import { useProjectStore } from '../../src/store/projectStore';
import { createEmptyProject } from '../../src/domain/project';
import type { Building, Entrance, Ring } from '../../src/domain/types';

const ORIGIN: Vec2 = { x: -12_000, y: -35_000 }; // IX 系の東京付近

function rect(w: number, h: number, o: Vec2 = ORIGIN): Ring {
  return [
    { x: o.x, y: o.y },
    { x: o.x + w, y: o.y },
    { x: o.x + w, y: o.y + h },
    { x: o.x, y: o.y + h },
  ];
}

describe('siteMetrics', () => {
  it('閉じた長方形：辺の長さ・方位角・内角・面積・周長', () => {
    const m = siteMetrics(rect(30, 50));
    expect(m.edges.map((e) => e.lengthM)).toEqual([30, 50, 30, 50]);
    expect(m.edges.map((e) => Math.round(e.bearingDeg))).toEqual([90, 0, 270, 180]);
    expect(m.interiorAnglesDeg.map((a) => Math.round(a))).toEqual([90, 90, 90, 90]);
    expect(m.areaM2).toBeCloseTo(1500, 6);
    expect(m.perimeterM).toBeCloseTo(160, 9);
    expect(m.isSimple).toBe(true);
  });

  it('作図中（開いた折れ線）は最後の辺を含めない', () => {
    const m = siteMetrics(rect(30, 50), false);
    expect(m.edges).toHaveLength(3);
    expect(m.perimeterM).toBeCloseTo(110, 9);
  });

  it('頂点が 2 つ以下なら面積は 0', () => {
    const m = siteMetrics(rect(30, 50).slice(0, 2), false);
    expect(m.areaM2).toBe(0);
    expect(m.edges).toHaveLength(1);
  });

  it('重複頂点と閉じ頂点を取り除く', () => {
    const r = rect(10, 10);
    const dirty: Ring = [
      r[0] as Vec2,
      r[0] as Vec2,
      r[1] as Vec2,
      r[2] as Vec2,
      r[3] as Vec2,
      r[0] as Vec2,
    ];
    expect(cleanRing(dirty)).toHaveLength(4);
  });
});

describe('数値での作図（長さ・方位角の列）', () => {
  it('30m 東 → 50m 北 → 30m 西 で、自動で閉じた 30 × 50 の長方形になる', () => {
    const ring = ringFromLegs(ORIGIN, [
      { lengthM: 30, bearingDeg: 90 },
      { lengthM: 50, bearingDeg: 0 },
      { lengthM: 30, bearingDeg: 270 },
    ]);
    expect(ring).toHaveLength(4);
    expect(signedArea(ring)).toBeCloseTo(1500, 6);
    expect(distance(ring[3] as Vec2, { x: ORIGIN.x, y: ORIGIN.y + 50 })).toBeLessThan(1e-9);
  });

  it('最後の頂点が最初の頂点に戻る場合は、閉じ頂点を重ねない', () => {
    const ring = ringFromLegs(ORIGIN, [
      { lengthM: 10, bearingDeg: 90 },
      { lengthM: 10, bearingDeg: 0 },
      { lengthM: 10, bearingDeg: 270 },
      { lengthM: 10, bearingDeg: 180 },
    ]);
    expect(ring).toHaveLength(4);
  });
});

describe('ストアでの敷地の編集', () => {
  beforeEach(() => {
    useProjectStore.setState({ project: createEmptyProject() });
  });

  const st = () => useProjectStore.getState();
  const outer = () => st().project.site?.boundary.outer ?? [];

  it('時計回りで渡しても、反時計回りで保存する', () => {
    st().setSiteOuter([...rect(30, 50)].reverse(), 9, 'provisional');
    expect(signedArea(outer())).toBeGreaterThan(0);
    expect(st().project.site?.epsgZone).toBe(9);
  });

  it('辺の長さを変えると、終点の頂点が辺の向きに沿って動く', () => {
    st().setSiteOuter(rect(30, 50), 9, 'api');
    expect(st().setEdgeLength(0, 40)).toBe(true);
    const m = siteMetrics(outer());
    expect(m.edges[0]?.lengthM).toBeCloseTo(40, 9);
    expect(m.areaM2).toBeCloseTo(((40 + 30) / 2) * 50, 6); // 台形になる
  });

  it('辺が交差する位置には頂点を動かせない', () => {
    st().setSiteOuter(rect(30, 50), 9, 'api');
    const before = outer();
    expect(st().moveVertex(1, { x: ORIGIN.x - 10, y: ORIGIN.y + 25 })).toBe(false);
    expect(outer()).toEqual(before);
  });

  it('系番号を変えると座標を変換し直し、戻すと 1mm 以内で元に戻る', () => {
    st().setSiteOuter(rect(30, 50), 9, 'provisional');
    const before = outer();
    st().setZone(8, 'manual');
    expect(st().project.site?.epsgZone).toBe(8);
    expect(st().project.zoneSource).toBe('manual');
    expect(distance(outer()[0] as Vec2, before[0] as Vec2)).toBeGreaterThan(1000);
    st().setZone(9, 'manual');
    outer().forEach((v, i) => expect(distance(v, before[i] as Vec2)).toBeLessThanOrEqual(0.001));
  });

  it('頂点の追加と削除', () => {
    st().setSiteOuter(rect(30, 50), 9, 'api');
    st().insertVertexOnEdge(0);
    expect(outer()).toHaveLength(5);
    expect(outer()[1]).toEqual({ x: ORIGIN.x + 15, y: ORIGIN.y });
    expect(st().deleteVertex(1).ok).toBe(true);
    expect(outer()).toHaveLength(4);
    st().deleteVertex(0);
    expect(st().deleteVertex(0).ok).toBe(false); // 3 頂点未満にはしない
    expect(outer()).toHaveLength(3);
  });

  it('頂点を追加すると、道路に接する辺の index をずらす', () => {
    st().setSiteOuter(rect(30, 50), 9, 'api');
    useProjectStore.setState((s) => {
      if (s.project.site) s.project.site.roadEdges = [0, 2];
    });
    st().insertVertexOnEdge(1);
    expect(st().project.site?.roadEdges).toEqual([0, 3]);
    st().insertVertexOnEdge(0);
    expect(st().project.site?.roadEdges).toEqual([0, 1, 4]);
  });

  it('敷地を消すと、出入口・建物・除外エリアも消える', () => {
    st().setSiteOuter(rect(30, 50), 9, 'api');
    st().setBuilding(building());
    st().addExclusion({ id: 'x1', polygon: rect(5, 5) });
    st().setRoadEdge(0, true);
    st().addEntrance(entrance('e1', 0, 0.5));
    st().clearSite();
    expect(st().project.site).toBeNull();
    expect(st().project.zoneSource).toBe('provisional');
    expect(st().project.entrances).toEqual([]);
    expect(st().project.building).toBeNull();
    expect(st().project.exclusions).toEqual([]);
  });

  it('描き直すと道路の辺と出入口は消え、建物と除外エリアは残る', () => {
    st().setSiteOuter(rect(30, 50), 9, 'api');
    st().setRoadEdge(0, true);
    st().addEntrance(entrance('e1', 0, 0.5));
    st().setBuilding(building());
    st().setSiteOuter(rect(40, 60), 9, 'provisional');
    expect(st().project.site?.roadEdges).toEqual([]);
    expect(st().project.entrances).toEqual([]);
    expect(st().project.building).not.toBeNull();
  });

  it('道路の辺の印を外すと、その辺の出入口も消える', () => {
    st().setSiteOuter(rect(30, 50), 9, 'api');
    st().setRoadEdge(0, true);
    st().setRoadEdge(2, true);
    st().addEntrance(entrance('e1', 0, 0.5));
    st().addEntrance(entrance('e2', 2, 0.5));
    expect(st().project.site?.roadEdges).toEqual([0, 2]);
    expect(st().setRoadEdge(0, false)).toBe(1);
    expect(st().project.site?.roadEdges).toEqual([2]);
    expect(st().project.entrances.map((e) => e.id)).toEqual(['e2']);
  });

  it('地図上の編集（頂点の追加）で、出入口は同じ位置のまま新しい辺に付け替わる', () => {
    st().setSiteOuter(rect(30, 50), 9, 'api');
    st().setRoadEdge(0, true);
    st().addEntrance(entrance('e1', 0, 0.75));
    const o = outer();
    const inserted = [o[0] as Vec2, { x: ORIGIN.x + 15, y: ORIGIN.y }, ...o.slice(1)];
    const r = st().editSiteOuter(inserted);
    expect(r).toEqual({ ok: true, removedEntrances: 0 });
    expect(st().project.site?.roadEdges).toEqual([0, 1]);
    expect(st().project.entrances[0]?.edgeIndex).toBe(1);
    expect(st().project.entrances[0]?.t).toBeCloseTo(0.5, 9);
  });

  it('頂点を削除すると、道路の辺が 1 本にまとまる', () => {
    st().setSiteOuter(rect(30, 50), 9, 'api');
    st().insertVertexOnEdge(0);
    st().setRoadEdge(1, true);
    expect(st().deleteVertex(1)).toEqual({ ok: true, removedEntrances: 0 });
    expect(st().project.site?.roadEdges).toEqual([0]);
  });

  it('系番号を変えると、建物と除外エリアも変換し直す', () => {
    st().setSiteOuter(rect(30, 50), 9, 'api');
    st().setBuilding(building());
    st().addExclusion({ id: 'x1', polygon: rect(5, 5) });
    const b0 = st().project.building as Building;
    const x0 = st().project.exclusions[0]?.polygon as Ring;
    st().setZone(8, 'manual');
    expect(distance(st().project.building?.center as Vec2, b0.center)).toBeGreaterThan(1000);
    st().setZone(9, 'manual');
    const b1 = st().project.building as Building;
    expect(distance(b1.center, b0.center)).toBeLessThan(0.001);
    expect(b1.rotationDeg).toBeCloseTo(b0.rotationDeg, 6);
    st().project.exclusions[0]?.polygon.forEach((v, i) =>
      expect(distance(v, x0[i] as Vec2)).toBeLessThan(0.001),
    );
  });

  it('建物の変更と、セットバック・有料の設定', () => {
    st().setSiteOuter(rect(30, 50), 9, 'api');
    st().setBuilding(building());
    st().updateBuilding({ shape: { kind: 'rect', widthM: 20, depthM: 18 }, rotationDeg: 45 });
    expect(st().project.building?.shape).toEqual({ kind: 'rect', widthM: 20, depthM: 18 });
    expect(st().project.building?.rotationDeg).toBe(45);
    st().updateBuilding({ entrance: { edgeIndex: 1, t: 0.25 } });
    expect(st().project.building?.entrance).toEqual({ edgeIndex: 1, t: 0.25 });
    st().setSetback(1.5);
    expect(st().project.site?.setbackM).toBe(1.5);
    st().setSetback(-1);
    expect(st().project.site?.setbackM).toBe(1.5);
    st().setFeeCharged(true);
    expect(st().project.feeCharged).toBe(true);
  });

  it('「交差点」の印：付け外し、頂点の追加で番号がずれ、描き直すと消える', () => {
    st().setSiteOuter(rect(30, 50), 9, 'api');
    st().setIntersectionVertex(2, true);
    st().setIntersectionVertex(1, true);
    st().setIntersectionVertex(9, true); // 存在しない頂点は無視
    expect(st().project.site?.intersectionVertices).toEqual([1, 2]);
    st().setIntersectionVertex(1, false);
    expect(st().project.site?.intersectionVertices).toEqual([2]);
    st().insertVertexOnEdge(0); // 頂点 1 の位置に追加 → 頂点 2 は 3 に
    expect(st().project.site?.intersectionVertices).toEqual([3]);
    st().setSiteOuter(rect(20, 20), 9, 'api');
    expect(st().project.site?.intersectionVertices).toEqual([]);
  });

  it('除外エリアは自己交差する形を受け付けない', () => {
    st().setSiteOuter(rect(30, 50), 9, 'api');
    st().addExclusion({ id: 'x1', polygon: rect(5, 5) });
    const bow: Ring = [
      { x: 0, y: 0 },
      { x: 5, y: 5 },
      { x: 5, y: 0 },
      { x: 0, y: 5 },
    ];
    expect(st().updateExclusion('x1', bow)).toBe(false);
    expect(st().updateExclusion('x1', rect(6, 6))).toBe(true);
    st().removeExclusion('x1');
    expect(st().project.exclusions).toEqual([]);
  });
});

function building(): Building {
  return createRectBuilding({
    center: { x: ORIGIN.x + 15, y: ORIGIN.y + 25 },
    widthM: 13,
    depthM: 18,
    rotationDeg: 0,
    walkwayM: { front: 1.5, back: 1.5, left: 1.5, right: 1.5 },
  });
}

function entrance(id: string, edgeIndex: number, t: number): Entrance {
  return { id, edgeIndex, t, widthM: 6, kind: 'both' };
}
