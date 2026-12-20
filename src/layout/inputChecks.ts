/**
 * 入力（敷地・建物・出入口・除外エリア）の確認と警告（純粋関数）。
 * 配置の計算（M3 以降）の前に、画面の警告パネルに出す。
 */

import type { Standards } from '../config/standards';
import type { Project } from '../domain/project';
import type { Warning } from '../domain/types';
import { entranceCornerDistances, entranceGeometry, roadCornerVertices } from '../domain/entrance';
import type { Buildable } from './buildable';
import { outsideAreaM2 } from './buildable';

/** はみ出しとみなす面積の下限 [m²]（丸めの誤差を無視する） */
const OUTSIDE_TOL_M2 = 0.01;

function fmt(m: number): string {
  return m.toFixed(2);
}

export function checkInputs(
  project: Project,
  std: Standards,
  buildable: Buildable | null,
): Warning[] {
  const site = project.site;
  if (!site) return [];
  const out: Warning[] = [];
  const ring = site.boundary.outer;

  if (site.roadEdges.length === 0) {
    out.push({
      code: 'NO_ROAD_EDGE',
      severity: 'info',
      message: '道路に接する辺が指定されていません。辺の表の「道路」に印を付けてください。',
    });
  } else if (project.entrances.length === 0) {
    out.push({
      code: 'NO_ENTRANCE',
      severity: 'info',
      message: '出入口がありません。道路に接する辺に出入口を置いてください。',
    });
  } else {
    const canEnter = project.entrances.some((e) => e.kind !== 'out');
    const canExit = project.entrances.some((e) => e.kind !== 'in');
    if (!canEnter || !canExit) {
      out.push({
        code: 'ENTRANCE_DIRECTION_MISSING',
        severity: 'warn',
        message: canEnter
          ? '出口として使える出入口がありません（すべて「入口のみ」）。配置の計算では、すべての出入口を入口と出口の両方に使えるものとみなしています。'
          : '入口として使える出入口がありません（すべて「出口のみ」）。配置の計算では、すべての出入口を入口と出口の両方に使えるものとみなしています。',
      });
    }
  }

  const corners = roadCornerVertices(
    ring,
    site.roadEdges,
    site.intersectionVertices,
    std.roadCornerMinTurnDeg,
  );
  project.entrances.forEach((e, i) => {
    const g = entranceGeometry(ring, e);
    if (!g) return;
    const label = `出入口 ${i + 1}`;
    if (g.narrowed) {
      out.push({
        code: 'ENTRANCE_NARROWED',
        severity: 'warn',
        message: `${label}：辺 ${e.edgeIndex + 1} の長さ（${fmt(g.edgeLengthM)} m）が出入口の幅（${fmt(e.widthM)} m）より短いため、辺の長さまで狭めています。`,
        targetIds: [e.id],
      });
    }
    // 角（交差点の側端・道路のまがりかど）まで、道路に沿って測る
    const cd = entranceCornerDistances(ring, site.roadEdges, corners, e);
    const near = [cd?.start, cd?.end]
      .filter((c): c is NonNullable<typeof c> => !!c)
      .sort((a, b) => a.distanceM - b.distanceM)[0];
    if (near && near.distanceM < std.entranceMinDistFromCornerM) {
      out.push({
        code: 'ENTRANCE_NEAR_CORNER',
        severity: 'warn',
        message: `${label}：開口の端から交差点・道路の曲がり角（頂点 ${near.vertex + 1}）まで、道路に沿って ${fmt(near.distanceM)} m です（${fmt(std.entranceMinDistFromCornerM)} m 未満）。`,
        targetIds: [e.id],
      });
    }
  });

  if (project.building && buildable?.building) {
    const outside = outsideAreaM2([{ outer: buildable.building, holes: [] }], [site.boundary]);
    if (outside > OUTSIDE_TOL_M2) {
      out.push({
        code: 'BUILDING_OUTSIDE_SITE',
        severity: 'warn',
        message: `建物が敷地からはみ出しています（${fmt(outside)} ㎡）。`,
      });
    }
  }

  if (buildable) {
    if (buildable.islands.length === 0) {
      out.push({
        code: 'BUILDABLE_EMPTY',
        severity: 'error',
        message:
          '区画を置ける場所（配置可能領域）がありません。セットバック・建物・除外エリアを見直してください。',
      });
    }
    if (buildable.fragments.length > 0) {
      out.push({
        code: 'FRAGMENTS_DROPPED',
        severity: 'info',
        message: `配置可能領域のうち、${fmt(std.buildable.minFragmentM2)} ㎡ 未満の小さな部分 ${buildable.fragments.length} か所（計 ${fmt(buildable.fragmentsAreaM2)} ㎡）を除きました。`,
      });
    }
  }
  return out;
}
