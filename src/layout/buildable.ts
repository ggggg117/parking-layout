/**
 * 配置可能領域（仕様 7.1、設計書 §5.3）。純粋関数。
 *
 *   A = offset(敷地, −setback) − offset(建物, +walkway) − 除外エリア
 *
 * - 歩行帯は面ごとの幅（M2 の確認）。offset(建物, +walkway) は、各面をその幅だけ外へ出した長方形
 *   （角は直角）。面ごとの幅がすべて同じなら、角を直角にしたオフセットと一致する。
 * - 面積が minFragmentM2（1㎡）未満の破片は捨てる。
 * - A が複数の島に分かれた場合は島ごとに返す。出入口から到達できない島の除外は、
 *   コネクタを作ったあとの動線の検証（M4）で行う。
 * - ロックした区画と削除した区画の跡（M5 の手動編集）も、除外エリアと同じく障害物として扱う。
 * - F（コネクタが通れる空間）＝ 敷地 − (建物＋歩行帯 ∪ 障害物)。セットバックの帯も通れる。
 */

import type { Standards } from '../config/standards';
import type { ManualEdits } from '../domain/project';
import type { Building, Exclusion, PolygonM, Ring, Site } from '../domain/types';
import { buildingRing, hasNoWalkway, walkwayRing } from '../domain/building';
import {
  LocalFrame,
  areaM2,
  difference,
  dropFragments,
  intersect,
  islandAreaM2,
  offset,
  splitIslands,
  union,
  type IntIsland,
  type Paths64,
} from '../geo/polygon';

export interface BuildableInput {
  site: Site;
  building: Building | null;
  exclusions: readonly Exclusion[];
  edits?: ManualEdits;
}

export interface Buildable {
  /** 配置可能領域 A の島（面積の大きい順）。外周は反時計回り、穴は時計回り */
  islands: PolygonM[];
  /** A の面積 [m²]（捨てた破片を除く） */
  areaM2: number;
  /** 捨てた破片 */
  fragments: PolygonM[];
  fragmentsAreaM2: number;
  /** セットバックの内側 offset(敷地, −setback) */
  inner: PolygonM[];
  /** コネクタが通れる空間 F */
  free: PolygonM[];
  /** 建物の外形 */
  building: Ring | null;
  /** 建物＋歩行帯の外形（面ごとの歩行帯の幅で広げた長方形） */
  walkway: Ring | null;
}

function toPolygons(frame: LocalFrame, islands: IntIsland[]): PolygonM[] {
  return islands
    .map((is) => ({ is, a: islandAreaM2(is) }))
    .sort((p, q) => q.a - p.a)
    .map(({ is }) => frame.islandToPolygon(is));
}

export function computeBuildable(input: BuildableInput, std: Standards): Buildable {
  const { site, building, exclusions, edits } = input;
  const S = site.boundary;
  const frame = LocalFrame.fromRings([S.outer]);
  const sitePaths = frame.polygonToPaths(S);

  // セットバックの内側
  const innerPaths: Paths64 =
    site.setbackM > 0 ? offset(sitePaths, -site.setbackM) : union(sitePaths);

  // 建物＋歩行帯
  const bRing = building ? buildingRing(building) : null;
  let walkwayPaths: Paths64 = [];
  if (building && bRing) {
    const ring = hasNoWalkway(building) ? bRing : walkwayRing(building);
    walkwayPaths = union(frame.ringsToPaths([ring]));
  }

  // 障害物：除外エリア、ロックした区画、削除した区画の跡
  const obstacleRings: Ring[] = [
    ...exclusions.map((x) => x.polygon),
    ...(edits?.lockedStalls.map((s) => s.polygon) ?? []),
    ...(edits?.deletedFootprints ?? []),
  ].filter((r) => r.length >= 3);
  const obstacles: Paths64 =
    obstacleRings.length > 0 ? union(frame.ringsToPaths(obstacleRings)) : [];

  const blocked = union([...walkwayPaths, ...obstacles]);
  const A = blocked.length > 0 ? difference(innerPaths, blocked) : innerPaths;

  const all = splitIslands(A);
  const kept = dropFragments(all, std.buildable.minFragmentM2);
  const dropped = all.filter((is) => !kept.includes(is));

  const F = blocked.length > 0 ? difference(sitePaths, blocked) : union(sitePaths);

  const walkway = walkwayPaths[0] ? frame.pathToRing(walkwayPaths[0]) : null;

  return {
    islands: toPolygons(frame, kept),
    areaM2: kept.reduce((s, is) => s + islandAreaM2(is), 0),
    fragments: toPolygons(frame, dropped),
    fragmentsAreaM2: dropped.reduce((s, is) => s + islandAreaM2(is), 0),
    inner: toPolygons(frame, splitIslands(innerPaths)),
    free: toPolygons(frame, splitIslands(F)),
    building: bRing,
    walkway,
  };
}

/** 多角形どうしの重なりの面積 [m²]（テストと入力の確認に使う） */
export function overlapAreaM2(a: readonly PolygonM[], b: readonly PolygonM[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const frame = LocalFrame.fromRings([...a.map((p) => p.outer), ...b.map((p) => p.outer)]);
  const pa = union(frame.polygonsToPaths(a));
  const pb = union(frame.polygonsToPaths(b));
  return areaM2(intersect(pa, pb));
}

/** a のうち b の外にはみ出している部分の面積 [m²] */
export function outsideAreaM2(a: readonly PolygonM[], b: readonly PolygonM[]): number {
  if (a.length === 0) return 0;
  const frame = LocalFrame.fromRings([...a.map((p) => p.outer), ...b.map((p) => p.outer)]);
  const pa = union(frame.polygonsToPaths(a));
  if (b.length === 0) return areaM2(pa);
  return areaM2(difference(pa, union(frame.polygonsToPaths(b))));
}
