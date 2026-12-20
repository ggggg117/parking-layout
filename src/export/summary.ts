/**
 * 案の集計表の行（画面の「4. 集計」と PDF の集計表で共通）。純粋関数。
 */

import type { Standards } from '../config/standards';
import type { CrossAisleMode, LayoutResult, Warning } from '../domain/types';
import { mainAisleSpec, stallDims } from '../layout/stallGeometry';
import { formatArea, formatLength } from '../ui/format';

export const SEVERITY_LABEL: Record<Warning['severity'], string> = {
  info: '情報',
  warn: '注意',
  error: 'エラー',
};

export const CROSS_LABEL: Record<CrossAisleMode, string> = {
  none: 'なし',
  oneEnd: '片側の端',
  both: '両端',
};

const pct = new Intl.NumberFormat('ja-JP', { style: 'percent', maximumFractionDigits: 1 });
const int = new Intl.NumberFormat('ja-JP');
const deg1 = new Intl.NumberFormat('ja-JP', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export type SummaryKey =
  | 'total'
  | 'breakdown'
  | 'siteArea'
  | 'buildingArea'
  | 'parkingArea'
  | 'm2PerStall'
  | 'coverage'
  | 'aisles'
  | 'stallDims'
  | 'deadEnds'
  | 'walk';

export interface SummaryRow {
  key: SummaryKey;
  label: string;
  value: string;
}

/** 集計表の行。total の値は台数の数字だけ（単位「台」は表示する側で付ける） */
export function summaryRows(
  plan: LayoutResult,
  std: Standards,
  hasBuilding: boolean,
): SummaryRow[] {
  const m = plan.metrics;
  const dims = stallDims('standard', plan.stallAngleDeg, std);
  const aisle = mainAisleSpec(plan.stallAngleDeg, std);
  const mains = plan.aisles.filter((a) => a.kind === 'main').length;
  const crosses = plan.aisles.filter((a) => a.kind === 'cross').length;
  return [
    { key: 'total', label: '総台数', value: int.format(m.total) },
    {
      key: 'breakdown',
      label: '内訳',
      value: `標準 ${m.standard}・軽 ${m.kei}・車いす使用者用 ${m.accessible}`,
    },
    { key: 'siteArea', label: '敷地の面積', value: formatArea(m.siteAreaM2) },
    { key: 'buildingArea', label: '建物の面積', value: formatArea(m.buildingAreaM2) },
    { key: 'parkingArea', label: '駐車場の面積（区画＋車路）', value: formatArea(m.parkingAreaM2) },
    {
      key: 'm2PerStall',
      label: '1 台あたりの面積',
      value: m.total > 0 ? formatArea(m.m2PerStall) : '—',
    },
    {
      key: 'coverage',
      label: '駐車場の占有率（駐車場 ÷ 敷地）',
      value: pct.format(m.coverageRatio),
    },
    {
      key: 'aisles',
      label: '車路',
      value:
        `主車路 ${mains} 本（幅 ${formatLength(aisle.widthM)}・` +
        `${aisle.oneWay ? '一方通行' : '両面通行'}）・横断車路 ${crosses} 本・` +
        `出入口からの通路 ${plan.connectors.length} 本`,
    },
    {
      key: 'stallDims',
      label: '区画の寸法',
      value:
        `奥行き ${formatLength(dims.D)}・ピッチ ${formatLength(dims.P)}` +
        (plan.stallAngleDeg !== 90 ? `・列の端の張り出し ${formatLength(dims.shear)}` : ''),
    },
    {
      key: 'deadEnds',
      label: '行き止まり',
      value:
        `${m.deadEndCount} か所` +
        (plan.turnarounds.length > 0 ? `（転回スペース ${plan.turnarounds.length} か所）` : ''),
    },
    {
      key: 'walk',
      label: '建物の入口までの歩行距離（最大）',
      value: hasBuilding && m.total > 0 ? formatLength(m.maxWalkToEntranceM) : '—',
    },
  ];
}

/** 案の説明（例：90°・軸 12.0°・横断車路 片側の端・開始位置 0.50 m） */
export function planDescription(plan: LayoutResult): string {
  return (
    `${plan.stallAngleDeg}°・軸 ${deg1.format(plan.axisDeg)}°・` +
    `横断車路 ${CROSS_LABEL[plan.crossAisleMode]}・開始位置 ${formatLength(plan.offsetM)}`
  );
}
