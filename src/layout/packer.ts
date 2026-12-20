/**
 * 1 つの候補（axisDeg, offsetM, 駐車角度, 横断車路のモード）での配置（仕様 7.3、設計書 §5.6）。
 * 純粋関数。React や Worker に依存しない。
 *
 *   1. 島を −axisDeg 回転し、主車路が x の向きにそろった「列の座標系」で処理する。
 *   2. 列モジュールの並べ方を動的計画法で決める（modules.ts）。
 *   3. 列の帯の中に、区画を P 間隔で並べる（自由な区間の中央にそろえる）。
 *      最後に、区画が島の内側にあること（厳密な判定 C1、許容誤差 1mm）と、
 *      横断車路に重ならないこと（浮動小数点の誤差だけを許す）を確かめる。
 *   4. 主車路の帯が島に入る区間を、車路の中心線として残す。横断車路も同様。
 *   5. 元の角度に戻す。
 */

import type { Standards } from '../config/standards';
import type { CandidateParams, CrossAisleMode, PolygonM, Ring, StallAngle } from '../domain/types';
import { containsConvexRing, convexRingsOverlap } from '../geo/polygon';
import { EPS_GEOM_M, EPS_M, add, rotate, sub, type Vec2 } from '../geo/vec';
import { placeInInterval, type Interval } from './intervals';
import {
  createStripContext,
  planStrips,
  type AisleStrip,
  type RowStrip,
  type StripPlan,
} from './modules';
import { crossAisleWidth, mainAisleSpec, stallDims, stallPolygon } from './stallGeometry';

export interface PackOptions {
  /** 回転の中心（大きな座標のまま回すと桁落ちするので、敷地の近くの点を使う） */
  pivot: Vec2;
  /** 出入口の開口の中点（片側の端の横断車路を置く側を決める） */
  entrancePoints: readonly Vec2[];
}

export interface PackedStall {
  polygon: Ring;
  angleDeg: StallAngle;
  /** 島の中での列のキー */
  rowKey: string;
  /** 面している主車路のキー */
  aisleKey: string;
}

export interface PackedAisle {
  key: string;
  kind: 'main' | 'cross';
  centerline: Vec2[];
  widthM: number;
  oneWay: boolean;
  direction?: 1 | -1;
}

export interface IslandLayout {
  stalls: PackedStall[];
  aisles: PackedAisle[];
  plan: StripPlan;
  /** 最後の確認（C1・横断車路との重なり）で除いた区画の数。通常は 0 */
  rejected: number;
}

/** 角度付きの案は横断車路を両端に置いてループにする（DECISIONS Q1） */
export function effectiveCrossMode(params: CandidateParams): CrossAisleMode {
  return params.stallAngleDeg === 90 ? params.crossAisleMode : 'both';
}

export function packIsland(
  island: PolygonM,
  islandKey: string,
  params: CandidateParams,
  std: Standards,
  opts: PackOptions,
): IslandLayout {
  const { pivot } = opts;
  const toLocal = (p: Vec2): Vec2 => rotate(sub(p, pivot), -params.axisDeg);
  const toWorld = (p: Vec2): Vec2 => add(rotate(p, params.axisDeg), pivot);
  const R: PolygonM = {
    outer: island.outer.map(toLocal),
    holes: island.holes.map((h) => h.map(toLocal)),
  };

  let yMin = Number.POSITIVE_INFINITY;
  let yMax = Number.NEGATIVE_INFINITY;
  for (const v of R.outer) {
    if (v.y < yMin) yMin = v.y;
    if (v.y > yMax) yMax = v.y;
  }

  const angle = params.stallAngleDeg;
  const dims = stallDims('standard', angle, std);
  const aisle = mainAisleSpec(angle, std);
  const w = crossAisleWidth(std);
  const entranceX =
    opts.entrancePoints.length > 0
      ? opts.entrancePoints.reduce((s, p) => s + toLocal(p).x, 0) / opts.entrancePoints.length
      : null;

  const ctx = createStripContext({
    polys: [R],
    y0: yMin + params.offsetM,
    yMax,
    D: dims.D,
    a: aisle.widthM,
    P: dims.P,
    cot: dims.cot,
    crossWidth: w,
    crossMode: effectiveCrossMode(params),
    entranceX,
  });
  const plan = planStrips(ctx);

  const aisleStrips = plan.strips.filter((s): s is AisleStrip => s.kind === 'aisle');
  const rowStrips = plan.strips.filter((s): s is RowStrip => s.kind === 'row');
  const aisles: PackedAisle[] = [];

  // 主車路：帯が島に入る区間ごとに 1 本
  const aisleKey = (index: number, j: number): string => `${islandKey}-a${index}-${j}`;
  for (const s of aisleStrips) {
    const ym = (s.ya + s.yb) / 2;
    ctx.aisleFree(s.ya).forEach(([l, r], j) => {
      aisles.push({
        key: aisleKey(s.index, j),
        kind: 'main',
        centerline: [toWorld({ x: l, y: ym }), toWorld({ x: r, y: ym })],
        widthM: aisle.widthM,
        oneWay: aisle.oneWay,
        ...(aisle.oneWay ? { direction: s.dir } : {}),
      });
    });
  }

  // 横断車路：隣り合う主車路の組ごと
  const bandsBetween = new Map<number, Ring[]>();
  for (let i = 0; i + 1 < aisleStrips.length; i++) {
    const lo = aisleStrips[i] as AisleStrip;
    const hi = aisleStrips[i + 1] as AisleStrip;
    const bands = ctx.crossBands(lo.ya, hi.ya);
    bandsBetween.set(lo.index, bands);
    bands.forEach((b, j) => {
      const [p0, p1, , p3] = b as [Vec2, Vec2, Vec2, Vec2];
      const cx = (p0.x + p1.x) / 2;
      aisles.push({
        key: `${islandKey}-c${lo.index}-${j}`,
        kind: 'cross',
        centerline: [toWorld({ x: cx, y: p0.y }), toWorld({ x: cx, y: p3.y })],
        widthM: w,
        oneWay: false,
      });
    });
  }

  // 区画
  const stalls: PackedStall[] = [];
  let rejected = 0;
  for (const row of rowStrips) {
    const faced = aisleStrips[row.aisleIndex];
    if (!faced) continue;
    // 2 本の主車路の間の列なら、その組の横断車路を避ける
    const lowerIndex = row.face === 'below' ? row.aisleIndex : row.aisleIndex - 1;
    const between =
      (row.face === 'below' && row.aisleIndex + 1 < aisleStrips.length) ||
      (row.face === 'above' && row.aisleIndex > 0);
    const obstacles = between ? (bandsBetween.get(lowerIndex) ?? []) : [];
    const spec = { ya: row.ya, face: row.face, dir: faced.dir };
    const segs = ctx.aisleFree(faced.ya);
    const yBack = row.face === 'below' ? row.yb : row.ya;
    for (const iv of ctx.rowFree(spec, obstacles)) {
      for (const x0 of placeInInterval(iv, dims.P)) {
        const local = stallPolygon(x0, row.yFront, yBack, row.slope, dims.P);
        const ok =
          containsConvexRing(R, local, EPS_M) &&
          obstacles.every((b) => !convexRingsOverlap(local, b, EPS_GEOM_M));
        if (!ok) {
          rejected++;
          continue;
        }
        const j = segs.findIndex(
          (sg: Interval) => sg[0] <= x0 + EPS_M && x0 + dims.P <= sg[1] + EPS_M,
        );
        stalls.push({
          polygon: local.map(toWorld),
          angleDeg: angle,
          rowKey: `${islandKey}-r${row.index}`,
          aisleKey: aisleKey(faced.index, Math.max(0, j)),
        });
      }
    }
  }

  return { stalls, aisles, plan, rejected };
}
