/**
 * PDF の図面（A3 横）の割り付けと縮尺。純粋関数（仕様 9、設計書 5.11）。
 *
 * 紙の座標は mm、左上が原点で、下向きが +y（jsPDF と同じ）。図面は北を上にして（x ＝ 東、y ＝ 北）、
 * 図面の枠の中央に置く。紙の上の長さ [mm] ＝ 実際の長さ [m] × 1000 ÷ 縮尺の分母。
 * 図面が枠に収まらない縮尺は選べない（DECISIONS Q13-3、警告 PDF_SCALE_NOT_FIT）。
 */

import type { Vec2 } from '../geo/vec';
import type { Bounds } from './drawingData';

export type PdfScale = 200 | 300 | 500;
export const PDF_SCALES: readonly PdfScale[] = [200, 300, 500];

/** A3 横 [mm] */
export const PAPER = { widthMm: 420, heightMm: 297 } as const;

/** 割り付け [mm]（図面の表現。基準値ではない） */
export const SHEET = {
  /** 紙の端から図枠まで */
  marginMm: 10,
  /** 右の表題欄（案・縮尺・方位・凡例・集計・警告）の幅 */
  titleBlockWidthMm: 110,
  /** 図面の枠の内側の余白（寸法線と寸法の数値を描く分） */
  drawingPadMm: 12,
  /** 寸法線を敷地の辺から離す距離 */
  dimOffsetMm: 5,
  /** 補助線を寸法線より先へ延ばす長さ */
  dimExtensionMm: 1.5,
  /** 寸法線の端の斜線の長さ */
  dimTickMm: 1.6,
} as const;

/** 浮動小数の比較の許容誤差 [mm] */
const EPS_MM = 1e-6;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 1 m が紙の上で何 mm か */
export function mmPerM(scale: PdfScale): number {
  return 1000 / scale;
}

/** 図枠（紙の端から marginMm 内側） */
export function frameRect(): Rect {
  const m = SHEET.marginMm;
  return { x: m, y: m, w: PAPER.widthMm - 2 * m, h: PAPER.heightMm - 2 * m };
}

/** 右の表題欄 */
export function titleBlockRect(): Rect {
  const f = frameRect();
  return { x: f.x + f.w - SHEET.titleBlockWidthMm, y: f.y, w: SHEET.titleBlockWidthMm, h: f.h };
}

/** 図面を描く枠（図枠の左側から、寸法の余白を除いたもの） */
export function drawingRect(): Rect {
  const f = frameRect();
  const p = SHEET.drawingPadMm;
  return { x: f.x + p, y: f.y + p, w: f.w - SHEET.titleBlockWidthMm - 2 * p, h: f.h - 2 * p };
}

/** その縮尺で、図面（敷地の外接矩形）が枠に収まるか */
export function scaleFits(b: Bounds, scale: PdfScale): boolean {
  const k = mmPerM(scale);
  const r = drawingRect();
  return (b.maxX - b.minX) * k <= r.w + EPS_MM && (b.maxY - b.minY) * k <= r.h + EPS_MM;
}

/** 収まる縮尺（大きく描ける順） */
export function fittingScales(b: Bounds): PdfScale[] {
  return PDF_SCALES.filter((s) => scaleFits(b, s));
}

/**
 * 出力に使う縮尺：選んだ縮尺が収まればそれ、収まらなければ収まる縮尺のうち最も大きく描けるもの。
 * どれも収まらなければ null
 */
export function resolveScale(preferred: PdfScale, b: Bounds): PdfScale | null {
  if (scaleFits(b, preferred)) return preferred;
  return fittingScales(b)[0] ?? null;
}

/** 平面直角座標 [m] → 紙の座標 [mm]（図面を枠の中央に、北を上に置く） */
export function paperTransform(b: Bounds, scale: PdfScale): (p: Vec2) => Vec2 {
  const k = mmPerM(scale);
  const r = drawingRect();
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const mx = (b.minX + b.maxX) / 2;
  const my = (b.minY + b.maxY) / 2;
  return (p) => ({ x: cx + (p.x - mx) * k, y: cy - (p.y - my) * k });
}

/** スケールバー：全体の長さ [m] と目盛り [m]、紙の上の長さ [mm] */
export interface ScaleBar {
  totalM: number;
  ticksM: number[];
  lengthMm: number;
}

/** 表題欄に入る長さ（maxMm 以下）で、切りのよい長さのスケールバー（4 等分） */
export function scaleBar(scale: PdfScale, maxMm = 85): ScaleBar {
  const k = mmPerM(scale);
  const nice = [5, 10, 20, 40, 50, 100];
  let totalM = nice[0] as number;
  for (const n of nice) if (n * k <= maxMm + EPS_MM) totalM = n;
  const step = totalM / 4;
  return {
    totalM,
    ticksM: [0, step, 2 * step, 3 * step, totalM],
    lengthMm: totalM * k,
  };
}

/** 角度 [deg] を「0°12′」の形に（絶対値） */
export function formatDegMin(deg: number): string {
  const a = Math.abs(deg);
  let d = Math.floor(a);
  let m = Math.round((a - d) * 60);
  if (m === 60) {
    d += 1;
    m = 0;
  }
  return `${d}°${String(m).padStart(2, '0')}′`;
}
