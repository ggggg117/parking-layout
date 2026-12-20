/**
 * 1 つの候補の配置から集計までをまとめる（M3）。純粋関数。
 *
 *   配置可能領域の島ごとに packIsland → 区画に通し番号 → 集計 → 警告
 *
 * コネクタ、動線の検証、車いす使用者用区画、評価は M4 で加える。
 */

import type { Standards } from '../config/standards';
import type { ManualEdits } from '../domain/project';
import type {
  Aisle,
  Building,
  CandidateParams,
  Entrance,
  Exclusion,
  LayoutResult,
  Site,
  Stall,
} from '../domain/types';
import { entranceGeometry } from '../domain/entrance';
import { LocalFrame } from '../geo/polygon';
import type { Vec2 } from '../geo/vec';
import { computeBuildable, type Buildable } from './buildable';
import { computeMetrics, layoutWarnings } from './metrics';
import { effectiveCrossMode, packIsland } from './packer';

export interface LayoutInput {
  site: Site;
  building: Building | null;
  entrances: readonly Entrance[];
  exclusions: readonly Exclusion[];
  feeCharged: boolean;
  edits?: ManualEdits;
}

/** 候補の id（表示の切り替えと比較に使う） */
export function candidateId(p: CandidateParams): string {
  return `${p.axisDeg.toFixed(1)}-${p.offsetM.toFixed(2)}-${p.stallAngleDeg}-${effectiveCrossMode(p)}`;
}

/** 回転の中心：敷地の外接矩形の左下を 1m 単位に切り捨てた点（LocalFrame の原点と同じ） */
export function layoutPivot(site: Site): Vec2 {
  return LocalFrame.fromRings([site.boundary.outer]).origin;
}

export interface CandidateLayout {
  result: LayoutResult;
  /** 最後の確認で除いた区画の数（テスト用。通常は 0） */
  rejected: number;
}

/**
 * 1 つの候補で配置し、集計する。buildable を渡せば計算し直さない。
 */
export function placeCandidate(
  input: LayoutInput,
  params: CandidateParams,
  std: Standards,
  buildable: Buildable = computeBuildable(input, std),
  firstDir: 1 | -1 = 1,
): CandidateLayout {
  const { site } = input;
  const ring = site.boundary.outer;
  const entrancePoints = input.entrances
    .map((e) => entranceGeometry(ring, e)?.center)
    .filter((p): p is Vec2 => p !== undefined);
  const opts = { pivot: layoutPivot(site), entrancePoints, firstDir };

  const stalls: Stall[] = [];
  const aisles: Aisle[] = [];
  let rejected = 0;
  buildable.islands.forEach((island, i) => {
    const r = packIsland(island, `i${i}`, params, std, opts);
    rejected += r.rejected;
    for (const s of r.stalls) {
      const n = stalls.length + 1;
      stalls.push({
        id: `s${n}`,
        kind: s.kind,
        polygon: s.polygon,
        angleDeg: s.angleDeg,
        aisleId: s.aisleKey,
        rowId: s.rowKey,
        number: n,
        locked: false,
      });
    }
    for (const a of r.aisles) {
      aisles.push({
        id: a.key,
        kind: a.kind,
        centerline: a.centerline,
        widthM: a.widthM,
        oneWay: a.oneWay,
        ...(a.direction !== undefined ? { direction: a.direction } : {}),
      });
    }
  });

  const connectors: Aisle[] = [];
  const metrics = computeMetrics({
    site,
    building: input.building,
    stalls,
    aisles,
    connectors,
  });
  const warnings = layoutWarnings(metrics, aisles, input.feeCharged, std);

  return {
    rejected,
    result: {
      id: candidateId(params),
      stalls,
      aisles,
      connectors,
      axisDeg: params.axisDeg,
      offsetM: params.offsetM,
      stallAngleDeg: params.stallAngleDeg,
      crossAisleMode: effectiveCrossMode(params),
      turnarounds: [],
      cornerCuts: [],
      metrics,
      warnings,
      // 評価（M4）までは総台数だけ
      scoreVector: [metrics.total],
      score: metrics.total,
    },
  };
}
