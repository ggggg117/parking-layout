/**
 * 集計（Metrics）と、集計から出す警告。純粋関数。
 *
 * 定義（設計書 Q13、types.ts の Metrics）：
 *   parkingAreaM2 = 区画 ∪ 車路（主車路・横断車路・コネクタ）の面積
 *   m2PerStall    = parkingAreaM2 ÷ 総台数（台数が 0 なら 0）
 *   coverageRatio = parkingAreaM2 ÷ 敷地面積（駐車場の占有率。建蔽率ではない）
 * 行き止まりの数と、建物の入口までの最大の歩行距離は、動線の検証（M4）で計算する。M3 では 0。
 */

import type { Standards } from '../config/standards';
import type { Aisle, Building, Metrics, Ring, Site, Stall, Warning } from '../domain/types';
import { buildingAreaM2 } from '../domain/building';
import { LocalFrame, areaM2, polygonArea, union } from '../geo/polygon';
import { EPS_M, distance, normalize, sub, type Vec2 } from '../geo/vec';

/** 車路の中心線（折れ線）の各区間を、幅 widthM の長方形にする（反時計回り） */
export function aisleRects(aisle: Pick<Aisle, 'centerline' | 'widthM'>): Ring[] {
  const out: Ring[] = [];
  const h = aisle.widthM / 2;
  for (let i = 0; i + 1 < aisle.centerline.length; i++) {
    const a = aisle.centerline[i] as Vec2;
    const b = aisle.centerline[i + 1] as Vec2;
    if (distance(a, b) < EPS_M) continue;
    const u = normalize(sub(b, a));
    const n = { x: -u.y * h, y: u.x * h };
    out.push([
      { x: a.x - n.x, y: a.y - n.y },
      { x: b.x - n.x, y: b.y - n.y },
      { x: b.x + n.x, y: b.y + n.y },
      { x: a.x + n.x, y: a.y + n.y },
    ]);
  }
  return out;
}

export interface MetricsInput {
  site: Site;
  building: Building | null;
  stalls: readonly Stall[];
  aisles: readonly Aisle[];
  connectors: readonly Aisle[];
}

export function computeMetrics(input: MetricsInput): Metrics {
  const { site, building, stalls, aisles, connectors } = input;
  const siteAreaM2 = polygonArea(site.boundary);
  const rings: Ring[] = [
    ...stalls.map((s) => s.polygon),
    ...[...aisles, ...connectors].flatMap(aisleRects),
  ];
  let parkingAreaM2 = 0;
  if (rings.length > 0) {
    const frame = LocalFrame.fromRings([site.boundary.outer]);
    parkingAreaM2 = areaM2(union(frame.ringsToPaths(rings)));
  }
  const total = stalls.length;
  const count = (k: Stall['kind']): number => stalls.filter((s) => s.kind === k).length;
  return {
    total,
    standard: count('standard'),
    kei: count('kei'),
    accessible: count('accessible'),
    siteAreaM2,
    buildingAreaM2: building ? buildingAreaM2(building) : 0,
    parkingAreaM2,
    m2PerStall: total > 0 ? parkingAreaM2 / total : 0,
    coverageRatio: siteAreaM2 > 0 ? parkingAreaM2 / siteAreaM2 : 0,
    deadEndCount: 0,
    maxWalkToEntranceM: 0,
  };
}

const fmt = (x: number, digits = 1): string =>
  x.toLocaleString('ja-JP', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/**
 * 集計と車路から出す警告。
 *   - 車路の幅が駐車場法施行令の最小値を下回る（AISLE_BELOW_LEGAL_MIN）
 *   - 区画＋車路が 500㎡ 以上：技術基準がかかる（PARKING_ACT_TECH_STANDARD）。
 *     さらに有料なら届出が要る（PARKING_ACT_NOTIFICATION）（DECISIONS Q9）
 */
export function layoutWarnings(
  metrics: Metrics,
  aisles: readonly Aisle[],
  feeCharged: boolean,
  std: Standards,
): Warning[] {
  const out: Warning[] = [];
  const narrow = aisles.filter(
    (a) => a.widthM < (a.oneWay ? std.legalMinAisle.oneWay : std.legalMinAisle.twoWay) - 1e-9,
  );
  if (narrow.length > 0) {
    const a = narrow[0] as Aisle;
    const min = a.oneWay ? std.legalMinAisle.oneWay : std.legalMinAisle.twoWay;
    out.push({
      code: 'AISLE_BELOW_LEGAL_MIN',
      severity: 'warn',
      message: `車路の幅 ${fmt(a.widthM, 2)} m が、駐車場法施行令の最小値（${a.oneWay ? '一方通行' : '両面通行'} ${fmt(min, 1)} m）を下回っています（${narrow.length} 本）。`,
      targetIds: narrow.map((x) => x.id),
    });
  }
  const threshold = std.parkingAct.thresholdM2;
  if (metrics.parkingAreaM2 >= threshold) {
    out.push({
      code: 'PARKING_ACT_TECH_STANDARD',
      severity: 'info',
      message: `区画＋車路の面積が ${fmt(metrics.parkingAreaM2)} ㎡ で ${fmt(threshold, 0)} ㎡ 以上のため、駐車場法の技術的基準がかかる可能性があります（都市計画区域内の場合。参考）。`,
    });
    if (feeCharged) {
      out.push({
        code: 'PARKING_ACT_NOTIFICATION',
        severity: 'warn',
        message: `有料で、区画＋車路の面積が ${fmt(threshold, 0)} ㎡ 以上のため、駐車場法の届出が必要になる可能性があります（都市計画区域内の場合。参考）。`,
      });
    }
  }
  return out;
}
