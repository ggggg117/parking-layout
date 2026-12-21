/**
 * 取り込みの計画：割り当て・置き方・置き換えるもの・取り込めない理由をまとめる（設計書 M7 §6）。純粋関数。
 * 画面（ダイアログの確認の表示）と、「取り込む」の処理の両方で使う。
 */

import type { Project } from '../domain/project';
import type { PlaneZone, Ring, Site } from '../domain/types';
import { ringCentroid } from '../geo/polygon';
import {
  nearestZoneByOrigin,
  reprojectRing,
  toLngLat,
  toPlane,
  type LngLat,
} from '../geo/projection';
import type { Vec2 } from '../geo/vec';
import {
  groupShapes,
  importBlockers,
  type AssignedShapes,
  type Assignment,
  type ImportBlocker,
} from './assign';
import type { DrawingBuild } from './dxf';
import {
  localOffset,
  placePoint,
  placeRing,
  shapesCenter,
  swapHint,
  type CoordMode,
  type Placement,
  type SwapHint,
} from './placement';

export interface PlanInput {
  build: DrawingBuild;
  layerAssign: Readonly<Record<string, Assignment>>;
  shapeAssign: Readonly<Record<string, Assignment>>;
  coordMode: CoordMode;
  /** 平面直角座標の図面の系 */
  zone: PlaneZone;
  swapXY: boolean;
  project: Pick<Project, 'site' | 'zoneSource' | 'building' | 'exclusions'>;
  /** 地図の中心（敷地がないときの基準） */
  mapCenter: LngLat;
}

export interface ImportPlan {
  groups: AssignedShapes;
  blockers: ImportBlocker[];
  /** X・Y を入れ替えたほうがよさそうな理由（平面直角座標の図面だけ） */
  swapHint: SwapHint | null;
  placement: Placement;
  /** 取り込んだ後の系 */
  targetZone: PlaneZone;
  /** 敷地を取り込むときの系の決め方 */
  zoneSource: Project['zoneSource'];
  /** 系番号を国土地理院の逆ジオコーダで判定し直す（独自の座標で、敷地がまだないとき） */
  detectZone: boolean;
  /** 置いた図形（targetZone の平面直角座標、反時計回り） */
  placed: { site: Ring | null; building: Ring | null; exclusions: Ring[] };
  /** 置き換える今の入力 */
  replaces: { site: boolean; building: boolean; exclusions: number };
}

/** 系 from の点を系 to の座標にする */
function reprojectPoint(p: Vec2, from: PlaneZone, to: PlaneZone): Vec2 {
  return from === to ? p : toPlane(toLngLat(p, from), to);
}

function siteCentroid(site: Site): Vec2 {
  return ringCentroid(site.boundary.outer);
}

export function planImport(input: PlanInput): ImportPlan {
  const { build, project } = input;
  const groups = groupShapes(build.shapes, input.layerAssign, input.shapeAssign);
  const site = project.site;
  const blockers = importBlockers(groups, site !== null);
  const assigned = [...groups.site, ...groups.building, ...groups.exclusion];
  const importsSite = groups.site.length > 0;

  let placement: Placement;
  let targetZone: PlaneZone;
  let zoneSource: Project['zoneSource'];
  let detect = false;
  let hint: SwapHint | null = null;
  /** 置いた図形を targetZone の座標にする */
  let toTarget: (r: Ring) => Ring = (r) => r;

  if (input.coordMode === 'plane') {
    placement = { mode: 'plane', swapXY: input.swapXY, offset: { x: 0, y: 0 } };
    zoneSource = 'manual';
    if (importsSite || !site) targetZone = input.zone;
    else {
      targetZone = site.epsgZone;
      const from = input.zone;
      if (from !== targetZone) toTarget = (r) => reprojectRing(r, from, targetZone);
    }
    const center = shapesCenter(assigned.length > 0 ? assigned : build.shapes);
    if (center) {
      const reference = site
        ? reprojectPoint(siteCentroid(site), site.epsgZone, input.zone)
        : toPlane(input.mapCenter, input.zone);
      hint = swapHint(
        placePoint(center, placement),
        placePoint(center, { ...placement, swapXY: !input.swapXY }),
        reference,
      );
    }
  } else {
    let anchor: Vec2;
    if (site) {
      targetZone = site.epsgZone;
      anchor = siteCentroid(site);
      zoneSource = project.zoneSource;
    } else {
      targetZone = nearestZoneByOrigin(input.mapCenter[0], input.mapCenter[1]);
      anchor = toPlane(input.mapCenter, targetZone);
      zoneSource = 'provisional';
      detect = importsSite;
    }
    placement = { mode: 'local', swapXY: false, offset: localOffset(assigned, anchor) };
  }

  const place = (r: Ring): Ring => toTarget(placeRing(r, placement));
  const first = <T>(xs: readonly T[]): T | null => xs[0] ?? null;
  const siteShape = first(groups.site);
  const buildingShape = first(groups.building);
  return {
    groups,
    blockers,
    swapHint: hint,
    placement,
    targetZone,
    zoneSource,
    detectZone: detect,
    placed: {
      site: siteShape ? place(siteShape.ring) : null,
      building: buildingShape ? place(buildingShape.ring) : null,
      exclusions: groups.exclusion.map((s) => place(s.ring)),
    },
    replaces: {
      site: importsSite && site !== null,
      building: groups.building.length > 0 && project.building !== null,
      exclusions: groups.exclusion.length > 0 ? project.exclusions.length : 0,
    },
  };
}
