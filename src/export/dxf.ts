/**
 * DXF の出力（仕様 9）。純粋関数。単位は m、座標は平面直角座標のまま（x ＝ 東、y ＝ 北）。
 *
 * レイヤーと色（AutoCAD の色番号）：SITE 7（白）、BUILDING 2（黄）、STALL 4（シアン）、STALL_ACC 5（青）、
 * STALL_KEI 3（緑。軽自動車の区画。DECISIONS M5-Q1-1）、AISLE 8（灰）、ARROW 3（緑）、DIM 1（赤）、TEXT 7（白）。
 * dxf-writer は寸法（DIMENSION）とコメントに対応しないので、寸法は線と文字で描き、
 * 系番号と軸の向きのコメント（999）は、書き出した文字列の先頭に足す（設計書 5.11、DECISIONS Q13）。
 * 形式は dxf-writer の AutoCAD 2007（AC1021）。文字コードは UTF-8。
 */

import Drawing from 'dxf-writer';
import { epsgOfZone, ZONE_ROMAN } from '../geo/projection';
import { add, scale, sub, type Vec2 } from '../geo/vec';
import type { Ring } from '../domain/types';
import type { DrawingData } from './drawingData';

export const DXF_LAYERS = {
  SITE: 7,
  BUILDING: 2,
  STALL: 4,
  STALL_ACC: 5,
  STALL_KEI: 3,
  AISLE: 8,
  ARROW: 3,
  DIM: 1,
  TEXT: 7,
} as const;

export type DxfLayer = keyof typeof DXF_LAYERS;

/** 文字・寸法の大きさ [m]（図面の表現。基準値ではない） */
export const DXF_STYLE = {
  /** 区画の番号の文字の高さ（設計書 5.11） */
  stallNumberHeightM: 0.5,
  /** 寸法の文字の高さ */
  dimTextHeightM: 0.6,
  /** 寸法線を敷地の辺から離す距離 */
  dimOffsetM: 2.0,
  /** 補助線を寸法線より先へ延ばす長さ */
  dimExtensionM: 0.4,
  /** 寸法線の端の斜線の長さ */
  dimTickM: 0.5,
  /** 出入口の開口の端の印の長さ（敷地の外へ） */
  entranceTickM: 1.0,
  /** 出入口の番号の文字の高さ */
  entranceTextHeightM: 0.8,
  /** 建物の入口の印：入口の点から外へ出す線の長さと、入口の点の円の半径 */
  buildingEntranceTickM: 1.5,
  buildingEntranceRadiusM: 0.3,
} as const;

/**
 * AutoCAD で開くための追加の表（VPORT・STYLE など）を入れる（dxf-writer の generateAutocadExtras。型定義にない）
 */
const DXF_AUTOCAD_EXTRAS = true;
function callAutocadExtras(dw: Drawing): void {
  const f: unknown = Reflect.get(dw, 'generateAutocadExtras');
  if (typeof f === 'function') Reflect.apply(f, dw, []);
}

const ENTRANCE_KIND_TEXT = { in: 'IN', out: 'OUT', both: 'IN/OUT' } as const;

export interface DxfMeta {
  /** 例：案 1・90°・軸 12.0° */
  planLabel: string;
  /** 作成日時（ISO 8601） */
  createdAt: string;
}

/** 文字の回転：読める向き（−90° より大きく 90° 以下）にした、辺 a → b の向き [deg] */
export function readableAngleDeg(a: Vec2, b: Vec2): number {
  let deg = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
  if (deg > 90 + 1e-9) deg -= 180;
  if (deg <= -90 + 1e-9) deg += 180;
  return deg;
}

/** 先頭に置くコメント（999）の行 */
export function dxfHeaderComments(d: Pick<DrawingData, 'zone'>, meta: DxfMeta): string[] {
  return [
    'parking-layout: 駐車場レイアウト自動設計（参考値。最終確認は設計者が行ってください）',
    `CRS: JGD2011 / Japan Plane Rectangular CS ${ZONE_ROMAN[d.zone]} (EPSG:${epsgOfZone(d.zone)})`,
    'Axes: x = East, y = North (survey X/Y are swapped). Units: m',
    '座標：x ＝ 東、y ＝ 北（測量の X/Y とは逆）。単位は m',
    `Plan: ${meta.planLabel}`,
    `Created: ${meta.createdAt}`,
  ];
}

const pts = (ring: Ring): Array<[number, number]> => ring.map((p) => [p.x, p.y]);

export function buildDxf(d: DrawingData, meta: DxfMeta): string {
  const dw = new Drawing();
  dw.setUnits('Meters');
  for (const [name, color] of Object.entries(DXF_LAYERS)) dw.addLayer(name, color, 'CONTINUOUS');
  const on = (layer: DxfLayer): Drawing => dw.setActiveLayer(layer);
  const poly = (ring: Ring): void => {
    if (ring.length >= 2) dw.drawPolyline(pts(ring), true);
  };
  const line = (a: Vec2, b: Vec2): void => {
    dw.drawLine(a.x, a.y, b.x, b.y);
  };

  // 敷地・除外エリア・出入口の開口の印
  on('SITE');
  poly(d.site);
  for (const r of d.exclusions) poly(r);
  const edgeOf = (p: Vec2): Vec2 | null => {
    for (const e of d.edges) {
      const ab = sub(e.b, e.a);
      const t = ((p.x - e.a.x) * ab.x + (p.y - e.a.y) * ab.y) / (ab.x * ab.x + ab.y * ab.y);
      const q = add(e.a, scale(ab, t));
      if (t >= -1e-6 && t <= 1 + 1e-6 && Math.hypot(p.x - q.x, p.y - q.y) < 1e-3) return e.outward;
    }
    return null;
  };
  for (const en of d.entrances) {
    const n = edgeOf(en.start) ?? edgeOf(en.end);
    if (!n) continue;
    for (const p of [en.start, en.end]) line(p, add(p, scale(n, DXF_STYLE.entranceTickM)));
  }

  // 建物
  if (d.building) {
    on('BUILDING');
    poly(d.building);
  }
  if (d.buildingEntrance) {
    const { point, normal } = d.buildingEntrance;
    on('BUILDING');
    line(point, add(point, scale(normal, DXF_STYLE.buildingEntranceTickM)));
    dw.drawCircle(point.x, point.y, DXF_STYLE.buildingEntranceRadiusM);
  }

  // 車路（主車路・横断車路・出入口からの通路）、転回スペース、隅切り
  on('AISLE');
  for (const a of d.aisles) poly(a.ring);
  for (const r of d.turnarounds) poly(r);
  for (const r of d.cornerCuts) poly(r);

  // 一方通行の矢印
  on('ARROW');
  for (const r of d.arrows) poly(r);

  // 区画
  on('STALL');
  for (const s of d.stalls) if (s.kind === 'standard') poly(s.ring);
  on('STALL_ACC');
  for (const s of d.stalls) if (s.kind === 'accessible') poly(s.ring);
  on('STALL_KEI');
  for (const s of d.stalls) if (s.kind === 'kei') poly(s.ring);

  // 寸法（敷地の辺の長さ）：補助線・寸法線・端の斜線・数値
  on('DIM');
  const st = DXF_STYLE;
  for (const e of d.edges) {
    const off = scale(e.outward, st.dimOffsetM);
    const ext = scale(e.outward, st.dimOffsetM + st.dimExtensionM);
    const a1 = add(e.a, off);
    const b1 = add(e.b, off);
    line(e.a, add(e.a, ext));
    line(e.b, add(e.b, ext));
    line(a1, b1);
    const u = scale(sub(e.b, e.a), 1 / e.lengthM);
    const tick = scale(
      { x: u.x + e.outward.x, y: u.y + e.outward.y },
      (st.dimTickM / 2) * Math.SQRT1_2,
    );
    for (const p of [a1, b1]) line(sub(p, tick), add(p, tick));
    const mid = add(scale(add(a1, b1), 0.5), scale(e.outward, st.dimTextHeightM * 0.9));
    dw.drawText(
      mid.x,
      mid.y,
      st.dimTextHeightM,
      readableAngleDeg(e.a, e.b),
      e.lengthM.toFixed(2),
      'center',
      'middle',
    );
  }

  // 文字：区画の番号、出入口の番号
  on('TEXT');
  for (const s of d.stalls) {
    dw.drawText(
      s.center.x,
      s.center.y,
      st.stallNumberHeightM,
      0,
      String(s.number),
      'center',
      'middle',
    );
  }
  for (const en of d.entrances) {
    // 敷地の内側（出入口からの通路の上）に置く。外側は辺の寸法の文字と重なるため
    const n = edgeOf(en.start) ?? edgeOf(en.end) ?? { x: 0, y: 0 };
    const mid = add(scale(add(en.start, en.end), 0.5), scale(n, -st.entranceTextHeightM));
    dw.drawText(
      mid.x,
      mid.y,
      st.entranceTextHeightM,
      readableAngleDeg(en.start, en.end),
      `E${en.number} ${ENTRANCE_KIND_TEXT[en.kind]}`,
      'center',
      'middle',
    );
  }

  if (DXF_AUTOCAD_EXTRAS) callAutocadExtras(dw);
  const body = dw.toDxfString();
  const head = dxfHeaderComments(d, meta)
    .map((c) => `999\n${c.replace(/[\r\n]+/g, ' ')}\n`)
    .join('');
  return head + body;
}
