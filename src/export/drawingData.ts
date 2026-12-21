/**
 * 図面に描くもの（DXF と PDF で共通）。純粋関数。座標は平面直角座標（m、x ＝ 東、y ＝ 北）のまま。
 *
 * 案は手動編集を反映したもの（ui/effectivePlans.ts の applyEdits の結果）を渡す。
 */

import { entranceGeometry } from '../domain/entrance';
import type {
  Aisle,
  Building,
  Entrance,
  Exclusion,
  LayoutResult,
  PlaneZone,
  Ring,
  Site,
  StallKind,
} from '../domain/types';
import { aisleArrows } from '../layout/drawing';
import { aisleRects } from '../layout/metrics';
import { ringCentroid, signedArea } from '../geo/polygon';
import { distance, normalize, sub, type Vec2 } from '../geo/vec';
import { buildingEntranceNormal, buildingEntrancePoint, buildingRing } from '../domain/building';

export interface DrawingStall {
  ring: Ring;
  kind: StallKind;
  number: number;
  center: Vec2;
}

export interface DrawingEdge {
  a: Vec2;
  b: Vec2;
  lengthM: number;
  /** 敷地の外向きの単位法線 */
  outward: Vec2;
}

export interface DrawingEntrance {
  /** 画面と同じ番号（1 から） */
  number: number;
  start: Vec2;
  end: Vec2;
  kind: Entrance['kind'];
}

export interface DrawingData {
  zone: PlaneZone;
  site: Ring;
  edges: DrawingEdge[];
  building: Ring | null;
  /** 建物の入口の点と、入口の辺の外向きの法線（印を描く） */
  buildingEntrance: { point: Vec2; normal: Vec2 } | null;
  exclusions: Ring[];
  entrances: DrawingEntrance[];
  stalls: DrawingStall[];
  aisles: Array<{ ring: Ring; kind: Aisle['kind'] }>;
  arrows: Ring[];
  turnarounds: Ring[];
  cornerCuts: Ring[];
}

export interface DrawingInput {
  site: Site;
  building: Building | null;
  entrances: readonly Entrance[];
  exclusions: readonly Exclusion[];
}

/** 外接矩形（m） */
export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function drawingData(input: DrawingInput, plan: LayoutResult): DrawingData {
  const ring = input.site.boundary.outer;
  const ccw = signedArea(ring) > 0;
  const edges: DrawingEdge[] = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i] as Vec2;
    const b = ring[(i + 1) % ring.length] as Vec2;
    const len = distance(a, b);
    if (!(len > 0)) continue;
    const d = normalize(sub(b, a));
    edges.push({ a, b, lengthM: len, outward: ccw ? { x: d.y, y: -d.x } : { x: -d.y, y: d.x } });
  }
  const allAisles = [...plan.aisles, ...plan.connectors];
  return {
    zone: input.site.epsgZone,
    site: ring,
    edges,
    building: input.building ? buildingRing(input.building) : null,
    buildingEntrance: input.building
      ? {
          point: buildingEntrancePoint(input.building),
          normal: buildingEntranceNormal(input.building),
        }
      : null,
    exclusions: input.exclusions.map((e) => e.polygon),
    entrances: input.entrances.flatMap((e, i) => {
      const g = entranceGeometry(ring, e);
      return g ? [{ number: i + 1, start: g.start, end: g.end, kind: e.kind }] : [];
    }),
    stalls: plan.stalls.map((s) => ({
      ring: s.polygon,
      kind: s.kind,
      number: s.number,
      center: ringCentroid(s.polygon),
    })),
    aisles: allAisles.flatMap((a) => aisleRects(a).map((r) => ({ ring: r, kind: a.kind }))),
    arrows: allAisles.flatMap((a) => aisleArrows(a)),
    turnarounds: plan.turnarounds,
    cornerCuts: plan.cornerCuts,
  };
}

/** 敷地の外接矩形（図面の範囲。区画・車路は敷地の内側にある） */
export function drawingBounds(d: Pick<DrawingData, 'site'>): Bounds {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const p of d.site) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { minX, minY, maxX, maxY };
}
