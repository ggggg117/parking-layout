/**
 * 細片の主車路（DECISIONS M4-Q1-5・M5-Q1-2）：成立の判定から外した細片は、車路・矢印として出力しない。
 *
 * 固定ケース rect_30x50_cvs_center（中央にコンビニ）の 60°・軸 0°・横断車路 両端の案では、
 * 建物の左右の帯（幅 5m）の中ほどで、主車路が横断車路（幅 4.5m）に交わって 0.5m だけ建物側へ
 * 突き出る。この細片が西向きの車路・矢印として描かれ、東側の帯（北向きの流れ）では逆向きの矢印が
 * 歩行帯に向いていた。
 */

import { describe, expect, it } from 'vitest';
import { STANDARDS } from '../../src/config/standards';
import { walkwayRing, createRectBuilding } from '../../src/domain/building';
import { createSite } from '../../src/domain/project';
import type { Building, Ring } from '../../src/domain/types';
import { drawingData } from '../../src/export/drawingData';
import { buildDxf } from '../../src/export/dxf';
import { EPS_M, distance, type Vec2 } from '../../src/geo/vec';
import { junctionSpan } from '../../src/layout/circulation';
import { createEvalContext, evaluateCandidate } from '../../src/layout/evaluate';
import { buildGraph, type NetAisle } from '../../src/layout/graph';
import { loadFixture } from './fixtureLoader';

const v = (x: number, y: number): Vec2 => ({ x, y });

describe('中央にコンビニ・60°（rect_30x50_cvs_center）', () => {
  const fx = loadFixture('rect_30x50_cvs_center');
  const ev = evaluateCandidate(createEvalContext(fx.input, STANDARDS), {
    axisDeg: 0,
    offsetM: 0,
    stallAngleDeg: 60,
    crossAisleMode: 'both',
  });
  const plan = ev.result;
  const o = fx.input.site.boundary.outer[0] as Vec2;
  const rel = (p: Vec2): Vec2 => ({ x: p.x - o.x, y: p.y - o.y });
  const building = fx.input.building;
  if (!building) throw new Error('building');
  const walkway = walkwayRing(building).map(rel);
  const wx0 = Math.min(...walkway.map((p) => p.x));
  const wx1 = Math.max(...walkway.map((p) => p.x));
  const wy0 = Math.min(...walkway.map((p) => p.y));
  const wy1 = Math.max(...walkway.map((p) => p.y));

  it('案は成り立つ（18 台）', () => {
    expect(ev.excluded).toBeNull();
    expect(plan.metrics.total).toBe(18);
  });

  it('建物の左右の帯に、主車路（細片）を出力しない', () => {
    const sideMains = plan.aisles.filter((a) => {
      if (a.kind !== 'main') return false;
      const ys = a.centerline.map((p) => rel(p).y);
      return ys.every((y) => y > wy0 && y < wy1);
    });
    expect(sideMains).toEqual([]);
    // 主車路は、建物の南と北の 2 本だけ
    expect(plan.aisles.filter((a) => a.kind === 'main')).toHaveLength(2);
  });

  it('左右の帯の矢印は帯に沿った向き（西の帯は南向き、東の帯は北向き。ループの向き）', () => {
    const data = drawingData(fx.input, plan);
    const dir = (r: Ring): { c: Vec2; u: Vec2 } => {
      const [tip, b1, b2] = r.map(rel) as [Vec2, Vec2, Vec2];
      const back = { x: (b1.x + b2.x) / 2, y: (b1.y + b2.y) / 2 };
      const len = distance(tip, back);
      return {
        c: { x: (tip.x + back.x) / 2, y: (tip.y + back.y) / 2 },
        u: { x: (tip.x - back.x) / len, y: (tip.y - back.y) / len },
      };
    };
    const arrows = data.arrows.map(dir);
    const west = arrows.filter((a) => a.c.x < wx0 && a.c.y > wy0 && a.c.y < wy1);
    const east = arrows.filter((a) => a.c.x > wx1 && a.c.y > wy0 && a.c.y < wy1);
    expect(west.length).toBeGreaterThan(0);
    expect(east.length).toBeGreaterThan(0);
    // 南の主車路は東向き（入口から入る）なので、東の帯は北向き、西の帯は南向き
    for (const a of west) expect(a.u.y).toBeLessThan(-0.99);
    for (const a of east) expect(a.u.y).toBeGreaterThan(0.99);
    // 東西を向いた矢印は、建物の南と北の主車路にだけある
    for (const a of arrows.filter((x) => Math.abs(x.u.x) > 0.5)) {
      expect(a.c.y < wy0 || a.c.y > wy1).toBe(true);
    }
  });

  it('DXF の ARROW・AISLE にも細片は出ない', () => {
    const data = drawingData(fx.input, plan);
    const dxf = buildDxf(data, { planLabel: 'test', createdAt: '2026-12-20T00:00:00Z' });
    const lines = dxf.split(/\r?\n/).map((l) => l.trim());
    // 図形のレイヤー（コード 8）を数える（AISLE・ARROW のレイヤーには LWPOLYLINE だけを置く）
    const count = (layer: string): number =>
      lines.filter((l, i) => l === layer && lines[i - 1] === '8').length;
    // 車路の長方形：主車路 2・横断車路 4・コネクタ 2 区間・転回スペースと隅切り
    expect(count('AISLE')).toBe(
      data.aisles.length + data.turnarounds.length + data.cornerCuts.length,
    );
    expect(data.aisles.filter((a) => a.kind === 'main')).toHaveLength(2);
    expect(count('ARROW')).toBe(data.arrows.length);
  });

  it('駐車場の面積（区画＋車路）にも細片を含めない（2 本 × 0.5m × 4.5m ＝ 4.5㎡ 減る）', () => {
    expect(plan.metrics.parkingAreaM2).toBeCloseTo(836.21, 2);
  });
});

describe('細片の条件に当たる主車路のほかの形', () => {
  it('斜めの軸の 90° の案：敷地の隅の、区画の面していない行き止まりの短い主車路は出力しない', () => {
    // rect_30x50・軸 45°・横断車路 片側・開始位置 4m：隅の主車路 i0-a0-0（長さ約 8m）は区画が面さない
    const fx = loadFixture('rect_30x50');
    const ev = evaluateCandidate(createEvalContext(fx.input, STANDARDS), {
      axisDeg: 45,
      offsetM: 4,
      stallAngleDeg: 90,
      crossAisleMode: 'oneEnd',
    });
    expect(ev.excluded).toBeNull();
    expect(ev.result.metrics.total).toBe(28);
    expect(ev.result.aisles.map((a) => a.id)).not.toContain('i0-a0-0');
    // 出力する主車路には、どれも区画が面している
    const faced = new Set(ev.result.stalls.map((s) => s.aisleId));
    for (const a of ev.result.aisles.filter((x) => x.kind === 'main')) {
      expect(faced.has(a.id)).toBe(true);
    }
  });

  it('区画が面している主車路は、細片の条件に当たっても出力に残す（プロパティテストの反例）', () => {
    // 切れ端だけの主車路に区画が 1 台だけ面する案（車いす使用者用区画が足りず除外される案）
    const outer = [
      v(55, 40),
      v(54.99997715369932, 40.02617992548848),
      v(72.59980138964397, 40.11379523613629),
      v(45.47918437384865, 59.23482619098422),
      v(28.773883137710257, 29.457974568698198),
    ];
    const building: Building = createRectBuilding({
      center: v(21.8, 37.8),
      widthM: 5,
      depthM: 23.1,
      rotationDeg: 254,
      walkwayM: { front: 2.7, back: 0, left: 2.8, right: 0 },
    });
    const edge = 624097383 % outer.length;
    const site = { ...createSite(outer, 9), setbackM: 0, roadEdges: [edge] };
    const input = {
      site,
      building,
      entrances: [{ id: 'e1', edgeIndex: edge, t: 0.26, widthM: 6, kind: 'both' as const }],
      exclusions: [],
      feeCharged: false,
    };
    const r = evaluateCandidate(createEvalContext(input, STANDARDS), {
      axisDeg: 156.6,
      offsetM: 0,
      stallAngleDeg: 90,
      crossAisleMode: 'none',
    }).result;
    expect(r.stalls).toHaveLength(1);
    const ids = new Set(r.aisles.map((a) => a.id));
    for (const s of r.stalls) expect(ids.has(s.aisleId)).toBe(true);
  });
});

describe('junctionSpan', () => {
  const aisle = (
    id: string,
    pts: Vec2[],
    kind: NetAisle['kind'] = 'main',
    widthM = 4.5,
  ): NetAisle => ({ id, kind, pts, widthM, oneWay: false });

  it('横断車路 1 本とだけ交わる細片：範囲は 1 点（出力しない）', () => {
    const g = buildGraph(
      [aisle('m', [v(0, 0), v(5, 0)]), aisle('c', [v(2.25, -10), v(2.25, 10)], 'cross')],
      [],
    );
    const j = junctionSpan(g, 'm');
    expect(j).not.toBeNull();
    const [lo, hi] = j?.span ?? [0, 0];
    expect(lo).toBeCloseTo(2.25, 9);
    expect(hi - lo).toBeLessThanOrEqual(EPS_M);
  });

  it('2 本の横断車路をつなぐ短い主車路：交わる点のあいだと、両端の横断車路の幅の半分', () => {
    const g = buildGraph(
      [
        aisle('m', [v(0, 0), v(12, 0)]),
        aisle('c1', [v(2.25, -10), v(2.25, 10)], 'cross', 4.5),
        aisle('c2', [v(8, -10), v(8, 10)], 'cross', 6),
      ],
      [],
    );
    const j = junctionSpan(g, 'm');
    expect(j?.span[0]).toBeCloseTo(2.25, 9);
    expect(j?.span[1]).toBeCloseTo(8, 9);
    expect(j?.halfWidth[0]).toBeCloseTo(2.25, 9);
    expect(j?.halfWidth[1]).toBeCloseTo(3, 9);
  });

  it('出入口のノードも交わる点に数える（交わる車路の幅はないので 0）', () => {
    const g = buildGraph(
      [aisle('m', [v(0, 0), v(9, 0)]), aisle('c', [v(2.25, -10), v(2.25, 10)], 'cross')],
      [{ p: v(9, 0), entry: true, exit: true }],
    );
    const j = junctionSpan(g, 'm');
    expect(j?.span[0]).toBeCloseTo(2.25, 9);
    expect(j?.span[1]).toBeCloseTo(9, 9);
    expect(j?.halfWidth[1]).toBe(0);
  });

  it('どの車路とも交わらない：null', () => {
    const g = buildGraph([aisle('m', [v(0, 0), v(9, 0)])], []);
    expect(junctionSpan(g, 'm')).toBeNull();
  });
});
