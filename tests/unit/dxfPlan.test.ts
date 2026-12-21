/**
 * 取り込みの計画（設計書 M7 §6）：割り当ての初期値、取り込めない理由、置き方（平面直角座標・独自の座標・
 * X・Y の入れ替え）、置き換えるもの。置いたあとも辺の長さと面積は元の図面と 1mm 以内で一致すること（§7.2）。
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { IMPORT } from '../../src/config/import';
import { createEmptyProject, createSite, type Project } from '../../src/domain/project';
import { edgeLengths, ringCentroid, signedArea } from '../../src/geo/polygon';
import { toPlane, type LngLat } from '../../src/geo/projection';
import { defaultLayerAssignment, importBlockers, type Assignment } from '../../src/import/assign';
import { buildDrawing, readDxf, type DrawingBuild } from '../../src/import/dxf';
import { guessCoordMode, swapHint } from '../../src/import/placement';
import { planImport, type PlanInput } from '../../src/import/plan';
import type { Ring } from '../../src/domain/types';

const DIR = new URL('../fixtures/dxf/', import.meta.url).pathname;
const TOKYO: LngLat = [139.7671, 35.6812];

function loadBuild(name: string, metersPerUnit: number): DrawingBuild {
  const r = readDxf(new Uint8Array(readFileSync(`${DIR}${name}`)));
  if (!r.ok) throw new Error(r.error);
  return buildDrawing(r.file.doc, metersPerUnit);
}

function input(build: DrawingBuild, patch: Partial<PlanInput> = {}): PlanInput {
  const layerAssign: Record<string, Assignment> = {};
  for (const l of build.layers) layerAssign[l] = defaultLayerAssignment(l);
  return {
    build,
    layerAssign,
    shapeAssign: {},
    coordMode: 'local',
    zone: 9,
    swapXY: false,
    project: createEmptyProject(),
    mapCenter: TOKYO,
    ...patch,
  };
}

/** 辺の長さの列が、回転を除いて tol 以内で一致するか */
function sameEdges(a: Ring, b: Ring, tol = 0.001): boolean {
  const ea = edgeLengths(a);
  const eb = edgeLengths(b);
  if (ea.length !== eb.length) return false;
  for (let s = 0; s < ea.length; s++)
    if (eb.every((l, i) => Math.abs((ea[(s + i) % ea.length] ?? NaN) - l) <= tol)) return true;
  return false;
}

describe('割り当ての初期値（レイヤーの名前から）', () => {
  it('敷地・建物・除外エリア・使わない', () => {
    expect(defaultLayerAssignment('0-1 敷地境界')).toBe('site');
    expect(defaultLayerAssignment('SITE')).toBe('site');
    expect(defaultLayerAssignment('boundary')).toBe('site');
    expect(defaultLayerAssignment('0-2 建物')).toBe('building');
    expect(defaultLayerAssignment('A-BLDG')).toBe('building');
    expect(defaultLayerAssignment('1-0 植栽')).toBe('exclusion');
    expect(defaultLayerAssignment('キュービクル')).toBe('exclusion');
    expect(defaultLayerAssignment('敷地内植栽')).toBe('exclusion');
    expect(defaultLayerAssignment('0-0 文字')).toBe('unused');
    expect(defaultLayerAssignment('SITE', true)).toBe('unused');
  });
});

describe('取り込めない理由', () => {
  const s = { site: [], building: [], exclusion: [] };
  const one = [{ id: 'a', layer: 'L', ring: [], areaM2: 1, sources: [] }];
  const two = [...one, { ...one[0], id: 'b' }] as typeof one;
  it('なにも割り当てていない・敷地 2 つ・建物 2 つ・敷地がない', () => {
    expect(importBlockers(s, true)).toEqual(['nothing']);
    expect(importBlockers({ ...s, site: two }, false)).toEqual(['multi-site']);
    expect(importBlockers({ ...s, site: one, building: two }, false)).toEqual(['multi-building']);
    expect(importBlockers({ ...s, building: one }, false)).toEqual(['no-site']);
    expect(importBlockers({ ...s, building: one }, true)).toEqual([]);
  });
});

describe('置き方', () => {
  it('平面直角座標：そのままの座標に置く（系 9）。辺の長さ・面積・頂点の位置は変わらない', () => {
    const build = loadBuild('plane_m.dxf', 1);
    expect(guessCoordMode(build.shapes)).toBe('plane');
    const plan = planImport(input(build, { coordMode: 'plane', zone: 9 }));
    expect(plan.blockers).toEqual([]);
    expect(plan.targetZone).toBe(9);
    expect(plan.zoneSource).toBe('manual');
    const src = build.shapes.find((x) => x.layer === 'SITE')?.ring ?? [];
    const placed = plan.placed.site ?? [];
    expect(sameEdges(placed, src)).toBe(true);
    expect(signedArea(placed)).toBeCloseTo(signedArea(src), 9);
    expect(ringCentroid(placed).x).toBeCloseTo(ringCentroid(src).x, 9);
    expect(plan.placed.building).not.toBeNull();
    expect(plan.placed.exclusions.length).toBe(1);
    // 地図の中心（東京駅）の近くなので、入れ替えは示さない
    expect(plan.swapHint).toBeNull();
  });

  it('X・Y を入れ替えると x と y が入れ替わり、長さと面積は同じ（向きは反時計回り）', () => {
    const build = loadBuild('plane_m.dxf', 1);
    const plan = planImport(input(build, { coordMode: 'plane', swapXY: true }));
    const src = build.shapes.find((x) => x.layer === 'SITE')?.ring ?? [];
    const placed = plan.placed.site ?? [];
    expect(sameEdges(placed, [...src].reverse())).toBe(true);
    expect(signedArea(placed)).toBeCloseTo(signedArea(src), 9);
    expect(ringCentroid(placed).x).toBeCloseTo(ringCentroid(src).y, 6);
    // 入れ替えると東京駅から遠くなるので、元に戻すように示す
    expect(plan.swapHint).toBe('closer-to-reference');
  });

  it('X・Y の入れ替えを示す：東西の範囲を超えるとき、基準に近くなるとき', () => {
    expect(swapHint({ x: -300_000, y: 10_000 }, { x: 10_000, y: -300_000 }, null)).toBe(
      'out-of-zone',
    );
    expect(
      swapHint({ x: -35_000, y: -6_000 }, { x: -6_000, y: -35_000 }, { x: -6_100, y: -35_200 }),
    ).toBe('closer-to-reference');
    expect(
      swapHint({ x: -6_000, y: -35_000 }, { x: -35_000, y: -6_000 }, { x: -6_100, y: -35_200 }),
    ).toBeNull();
  });

  it('独自の座標：敷地がなければ地図の中心に、図形の中心を合わせて置く（系は地図の中心から）', () => {
    const build = loadBuild('local_mm.dxf', IMPORT.metersPerUnit.mm);
    expect(guessCoordMode(build.shapes)).toBe('local');
    const plan = planImport(input(build));
    expect(plan.targetZone).toBe(9);
    expect(plan.zoneSource).toBe('provisional');
    expect(plan.detectZone).toBe(true);
    const all = [plan.placed.site, plan.placed.building, ...plan.placed.exclusions].filter(
      (r): r is Ring => r !== null,
    );
    const xs = all.flat().map((p) => p.x);
    const ys = all.flat().map((p) => p.y);
    const c = toPlane(TOKYO, 9);
    expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(c.x, 6);
    expect((Math.min(...ys) + Math.max(...ys)) / 2).toBeCloseTo(c.y, 6);
    // 寸法は元の図面と同じ（60m × 45m の 5 角形、L 字形の建物）
    const site = build.shapes.find((x) => x.layer === 'SITE')?.ring ?? [];
    expect(sameEdges(plan.placed.site ?? [], site)).toBe(true);
    expect(signedArea(plan.placed.site ?? [])).toBeCloseTo(2587.5, 5);
    expect(signedArea(plan.placed.building ?? [])).toBeCloseTo(380, 5);
  });

  it('独自の座標で、敷地があれば敷地の重心に置き、建物だけなら敷地は置き換えない', () => {
    const build = loadBuild('local_mm.dxf', IMPORT.metersPerUnit.mm);
    const project: Project = createEmptyProject();
    const c = toPlane(TOKYO, 9);
    project.site = createSite(
      [
        { x: c.x, y: c.y },
        { x: c.x + 80, y: c.y },
        { x: c.x + 80, y: c.y + 60 },
        { x: c.x, y: c.y + 60 },
      ],
      9,
    );
    project.zoneSource = 'api';
    const layerAssign: Record<string, Assignment> = {
      SITE: 'unused',
      BLDG: 'building',
      EXCL: 'unused',
    };
    const plan = planImport(input(build, { project, layerAssign }));
    expect(plan.blockers).toEqual([]);
    expect(plan.placed.site).toBeNull();
    expect(plan.replaces).toEqual({ site: false, building: false, exclusions: 0 });
    const b = plan.placed.building ?? [];
    const xs = b.map((p) => p.x);
    const ys = b.map((p) => p.y);
    expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(c.x + 40, 6);
    expect((Math.min(...ys) + Math.max(...ys)) / 2).toBeCloseTo(c.y + 30, 6);
    expect(plan.detectZone).toBe(false);
  });

  it('平面直角座標で建物だけを取り込むとき、図面の系と敷地の系が違えば敷地の系に変換する', () => {
    const build = loadBuild('plane_m.dxf', 1);
    const project: Project = createEmptyProject();
    const ring = build.shapes.find((x) => x.layer === 'SITE')?.ring ?? [];
    project.site = createSite(ring, 9);
    const layerAssign: Record<string, Assignment> = { SITE: 'unused', BLDG: 'building' };
    const same = planImport(input(build, { coordMode: 'plane', zone: 9, project, layerAssign }));
    expect(same.targetZone).toBe(9);
    const src = build.shapes.find((x) => x.layer === 'BLDG')?.ring ?? [];
    expect(same.placed.building?.[0]?.x).toBeCloseTo(src[0]?.x ?? NaN, 9);
    // 系 8 の図面として読むと、敷地の系 9 に変換する（形はほぼ同じ）
    const other = planImport(input(build, { coordMode: 'plane', zone: 8, project, layerAssign }));
    expect(other.targetZone).toBe(9);
    const placed = other.placed.building ?? [];
    expect(Math.abs(signedArea(placed) - signedArea(src)) / signedArea(src)).toBeLessThan(1e-3);
    expect(Math.abs((placed[0]?.x ?? 0) - (src[0]?.x ?? 0))).toBeGreaterThan(1000);
  });

  it('置き換えるもの：割り当てた種類だけ', () => {
    const build = loadBuild('plane_m.dxf', 1);
    const project: Project = createEmptyProject();
    project.site = createSite(build.shapes[0]?.ring ?? [], 9);
    project.exclusions = [
      { id: 'x1', polygon: build.shapes[2]?.ring ?? [] },
      { id: 'x2', polygon: build.shapes[2]?.ring ?? [] },
    ];
    const plan = planImport(input(build, { coordMode: 'plane', project }));
    expect(plan.replaces).toEqual({ site: true, building: false, exclusions: 2 });
  });
});
