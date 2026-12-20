/**
 * 図面に描く補助の図形（一方通行の矢印など）。純粋関数。地図の表示と DXF の出力（M5）で使う。
 */

import type { Aisle, Ring } from '../domain/types';
import { distance, type Vec2 } from '../geo/vec';

/** 矢印の寸法（表示用。基準値ではない） */
export const ARROW_STYLE = {
  /** 矢印の間隔 [m] */
  spacingM: 12,
  /** 矢印の長さ [m] */
  lengthM: 2.4,
  /** 矢印の幅 [m] */
  widthM: 1.6,
} as const;

/**
 * 一方通行の車路の中心線に沿って、進行方向を向いた三角形の矢印を並べる（反時計回り）。
 * 両面通行の車路は空。
 */
export function aisleArrows(aisle: Pick<Aisle, 'centerline' | 'oneWay' | 'direction'>): Ring[] {
  if (!aisle.oneWay) return [];
  const sign = aisle.direction === -1 ? -1 : 1;
  const out: Ring[] = [];
  const { spacingM, lengthM, widthM } = ARROW_STYLE;
  for (let i = 0; i + 1 < aisle.centerline.length; i++) {
    const a = aisle.centerline[i] as Vec2;
    const b = aisle.centerline[i + 1] as Vec2;
    const len = distance(a, b);
    if (len < lengthM) continue;
    const ux = ((b.x - a.x) / len) * sign;
    const uy = ((b.y - a.y) / len) * sign;
    const count = Math.max(1, Math.floor(len / spacingM));
    for (let k = 0; k < count; k++) {
      const s = ((k + 0.5) * len) / count;
      const c = { x: a.x + ((b.x - a.x) / len) * s, y: a.y + ((b.y - a.y) / len) * s };
      const tip = { x: c.x + (ux * lengthM) / 2, y: c.y + (uy * lengthM) / 2 };
      const back = { x: c.x - (ux * lengthM) / 2, y: c.y - (uy * lengthM) / 2 };
      const hx = (-uy * widthM) / 2;
      const hy = (ux * widthM) / 2;
      out.push([tip, { x: back.x + hx, y: back.y + hy }, { x: back.x - hx, y: back.y - hy }]);
    }
  }
  return out;
}
