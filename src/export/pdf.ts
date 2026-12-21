/**
 * PDF の図面（A3 横）を描く（仕様 9）。描く手段（Pen）を受け取る純粋な処理で、jsPDF には依存しない
 * （jsPDF への橋渡しは pdfDocument.ts。テストでは描いた図形を記録する Pen を使う）。
 *
 * 図枠・図面（敷地・建物・車路・区画・矢印・寸法・番号）・表題欄（案・作成日・縮尺・座標系・方位記号・
 * スケールバー・凡例・集計表・警告の一覧・注意書き）を描く。紙の座標は mm（pdfSheet.ts）。
 */

import type { Warning } from '../domain/types';
import { add, normalize, scale, sub, type Vec2 } from '../geo/vec';
import type { DrawingData } from './drawingData';
import { drawingBounds } from './drawingData';
import { DXF_STYLE, readableAngleDeg } from './dxf';
import {
  SHEET,
  formatDegMin,
  frameRect,
  mmPerM,
  paperTransform,
  scaleBar,
  titleBlockRect,
  type PdfScale,
  type Rect,
} from './pdfSheet';
import { SEVERITY_LABEL, type SummaryRow } from './summary';
import { formatLength } from '../ui/format';

export type RGB = readonly [number, number, number];
export type PaintMode = 'S' | 'F' | 'FD';

export interface TextOptions {
  sizePt: number;
  color?: RGB;
  align?: 'left' | 'center' | 'right';
  baseline?: 'top' | 'middle' | 'bottom' | 'alphabetic';
  /** 反時計回り [deg]（紙の上で見た向き） */
  angleDeg?: number;
}

/** 描く手段（座標は紙の mm、左上が原点で下向きが +y） */
export interface Pen {
  setStroke(color: RGB, widthMm: number, dashMm?: readonly number[]): void;
  setFill(color: RGB): void;
  polygon(points: readonly Vec2[], mode: PaintMode): void;
  line(a: Vec2, b: Vec2): void;
  rect(r: Rect, mode: PaintMode): void;
  circle(c: Vec2, r: number, mode: PaintMode): void;
  text(text: string, at: Vec2, o: TextOptions): void;
  /** 文字列の幅 [mm] */
  textWidthMm(text: string, sizePt: number): number;
}

export interface SheetInput {
  data: DrawingData;
  scale: PdfScale;
  /** 例：案 1（90°・軸 0.0°・横断車路 なし・開始位置 0.00 m） */
  planLabel: string;
  createdAt: Date;
  /** 例：JGD2011 平面直角座標系 IX系（EPSG:6677） */
  crsLabel: string;
  /** 子午線収差 [deg]（geo/projection.ts の meridianConvergenceDeg） */
  gammaDeg: number;
  summary: SummaryRow[];
  warnings: readonly Warning[];
}

export const PDF_TITLE = '駐車場レイアウト（参考図）';
export const PDF_DISCLAIMER = '本ツールの結果は参考値です。最終確認は設計者が行ってください。';

/** 色（印刷向け） */
export const PDF_COLORS = {
  black: [33, 37, 41],
  gray: [134, 142, 150],
  lightGray: [233, 236, 239],
  site: [33, 37, 41],
  building: [230, 119, 0],
  buildingFill: [255, 243, 191],
  exclusion: [134, 142, 150],
  exclusionFill: [241, 243, 245],
  aisleFill: [222, 226, 230],
  connectorFill: [229, 219, 255],
  turnaroundFill: [255, 232, 204],
  cornerCut: [224, 49, 49],
  stall: [11, 114, 133],
  kei: [92, 148, 13],
  keiFill: [235, 251, 238],
  accessible: [24, 100, 171],
  accessibleFill: [208, 235, 255],
  arrow: [43, 138, 62],
  dim: [201, 42, 42],
  entrance: [95, 61, 196],
  white: [255, 255, 255],
} as const satisfies Record<string, RGB>;

const PT_PER_MM = 72 / 25.4;

const date = (d: Date): string => `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;

/** 幅 widthMm に収まるように、1 文字ずつ折り返す（日本語は空白で区切れないため） */
export function wrapText(pen: Pen, text: string, widthMm: number, sizePt: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const ch of text) {
    if (cur !== '' && pen.textWidthMm(cur + ch, sizePt) > widthMm) {
      out.push(cur);
      cur = ch === ' ' ? '' : ch;
    } else {
      cur += ch;
    }
  }
  if (cur !== '') out.push(cur);
  return out;
}

/** 中心 at に、向き angleDeg の文字列を置く（jsPDF は回転した文字の中央揃えに対応しないため、始点を求める） */
function centeredText(
  pen: Pen,
  text: string,
  at: Vec2,
  sizePt: number,
  angleDeg: number,
  color: RGB,
): void {
  const w = pen.textWidthMm(text, sizePt);
  const r = (angleDeg * Math.PI) / 180;
  const u = { x: Math.cos(r), y: -Math.sin(r) };
  pen.text(text, sub(at, scale(u, w / 2)), {
    sizePt,
    color,
    angleDeg,
    baseline: 'middle',
  });
}

/** 図面の本体（図面の枠の中） */
export function drawPlan(pen: Pen, input: SheetInput): void {
  const { data } = input;
  const T = paperTransform(drawingBounds(data), input.scale);
  const ring = (r: readonly Vec2[]): Vec2[] => r.map(T);
  const k = mmPerM(input.scale);
  const C = PDF_COLORS;

  // 車路（主車路・横断車路は灰、出入口からの通路は紫）、転回スペース、隅切り
  pen.setFill(C.aisleFill);
  for (const a of data.aisles) if (a.kind !== 'connector') pen.polygon(ring(a.ring), 'F');
  pen.setFill(C.connectorFill);
  for (const a of data.aisles) if (a.kind === 'connector') pen.polygon(ring(a.ring), 'F');
  pen.setFill(C.turnaroundFill);
  for (const r of data.turnarounds) pen.polygon(ring(r), 'F');
  pen.setStroke(C.cornerCut, 0.15);
  for (const r of data.cornerCuts) pen.polygon(ring(r), 'S');

  // 除外エリア・建物
  pen.setStroke(C.exclusion, 0.2, [1.2, 0.8]);
  pen.setFill(C.exclusionFill);
  for (const r of data.exclusions) pen.polygon(ring(r), 'FD');
  if (data.building) {
    pen.setStroke(C.building, 0.35);
    pen.setFill(C.buildingFill);
    pen.polygon(ring(data.building), 'FD');
  }
  if (data.buildingEntrance) {
    // 建物の入口：入口の点の丸と、外へ出す短い線（DXF と同じ長さ）
    const { point, normal } = data.buildingEntrance;
    pen.setStroke(C.building, 0.35);
    pen.line(T(point), T(add(point, scale(normal, DXF_STYLE.buildingEntranceTickM))));
    pen.setFill(C.building);
    pen.circle(T(point), Math.max(0.6, DXF_STYLE.buildingEntranceRadiusM * k), 'F');
  }

  // 区画
  for (const s of data.stalls) {
    if (s.kind === 'standard') {
      pen.setStroke(C.stall, 0.18);
      pen.polygon(ring(s.ring), 'S');
    } else {
      pen.setStroke(s.kind === 'kei' ? C.kei : C.accessible, 0.22);
      pen.setFill(s.kind === 'kei' ? C.keiFill : C.accessibleFill);
      pen.polygon(ring(s.ring), 'FD');
    }
  }

  // 一方通行の矢印
  pen.setFill(C.arrow);
  for (const r of data.arrows) pen.polygon(ring(r), 'F');

  // 敷地の境界
  pen.setStroke(C.site, 0.5);
  pen.polygon(ring(data.site), 'S');

  // 出入口（開口を太線で）と番号（敷地の内側）
  pen.setStroke(C.entrance, 0.9);
  for (const e of data.entrances) pen.line(T(e.start), T(e.end));
  for (const e of data.entrances) {
    const a = T(e.start);
    const b = T(e.end);
    const mid = scale(add(a, b), 0.5);
    const n = normalize({ x: -(b.y - a.y), y: b.x - a.x });
    // 敷地の内側へ（紙の座標で、敷地の重心の側）
    const inward = sideToward(n, mid, T(centroidOf(data.site)));
    centeredText(
      pen,
      `出入口 ${e.number}`,
      add(mid, scale(inward, 3)),
      6,
      readableAngleDeg(e.start, e.end),
      C.entrance,
    );
  }

  // 寸法（敷地の辺の長さ）
  pen.setStroke(C.dim, 0.13);
  for (const e of data.edges) {
    const a = T(e.a);
    const b = T(e.b);
    const n = { x: e.outward.x, y: -e.outward.y }; // 紙の座標では y が逆
    const a1 = add(a, scale(n, SHEET.dimOffsetMm));
    const b1 = add(b, scale(n, SHEET.dimOffsetMm));
    const ext = SHEET.dimOffsetMm + SHEET.dimExtensionMm;
    pen.line(a, add(a, scale(n, ext)));
    pen.line(b, add(b, scale(n, ext)));
    pen.line(a1, b1);
    const u = normalize(sub(b1, a1));
    const t = scale(normalize(add(u, n)), SHEET.dimTickMm / 2);
    for (const p of [a1, b1]) pen.line(sub(p, t), add(p, t));
    centeredText(
      pen,
      formatLength(e.lengthM),
      add(scale(add(a1, b1), 0.5), scale(n, 2)),
      6.5,
      readableAngleDeg(e.a, e.b),
      C.dim,
    );
  }

  // 区画の番号（区画の重心。文字の高さは区画の幅に合わせる）
  const numPt = Math.min(7, Math.max(3, (0.5 * k * PT_PER_MM) / 1.1));
  for (const s of data.stalls) {
    pen.text(String(s.number), T(s.center), {
      sizePt: numPt,
      color: C.black,
      align: 'center',
      baseline: 'middle',
    });
  }
}

function centroidOf(r: readonly Vec2[]): Vec2 {
  let x = 0;
  let y = 0;
  for (const p of r) {
    x += p.x;
    y += p.y;
  }
  return { x: x / Math.max(1, r.length), y: y / Math.max(1, r.length) };
}

/** 単位ベクトル n とその逆のうち、from から to の側を向くほう */
function sideToward(n: Vec2, from: Vec2, to: Vec2): Vec2 {
  const d = sub(to, from);
  return d.x * n.x + d.y * n.y >= 0 ? n : scale(n, -1);
}

/** 方位記号：真北を向いた矢印（座標北から γ だけ回す） */
function drawNorthArrow(pen: Pen, c: Vec2, r: number, gammaDeg: number): void {
  const g = (gammaDeg * Math.PI) / 180;
  const d = { x: Math.sin(g), y: -Math.cos(g) }; // 紙の上で真北の向き
  const side = { x: -d.y, y: d.x };
  pen.setStroke(PDF_COLORS.black, 0.2);
  pen.circle(c, r, 'S');
  const tip = add(c, scale(d, r * 0.85));
  const tail = sub(c, scale(d, r * 0.85));
  pen.setFill(PDF_COLORS.black);
  pen.polygon([tip, add(tail, scale(side, r * 0.3)), c], 'F');
  pen.polygon([tip, c, sub(tail, scale(side, r * 0.3))], 'S');
  pen.text('N', add(c, scale(d, r + 2.2)), {
    sizePt: 8,
    color: PDF_COLORS.black,
    align: 'center',
    baseline: 'middle',
  });
}

/** 表題欄 */
export function drawTitleBlock(pen: Pen, input: SheetInput): void {
  const tb = titleBlockRect();
  const C = PDF_COLORS;
  const x0 = tb.x + 3;
  const w = tb.w - 6;
  let y = tb.y + 4;
  const textLine = (s: string, sizePt: number, color: RGB = C.black): void => {
    for (const l of wrapText(pen, s, w, sizePt)) {
      pen.text(l, { x: x0, y }, { sizePt, color, baseline: 'top' });
      y += (sizePt / PT_PER_MM) * 1.35;
    }
  };
  const divider = (): void => {
    y += 1.2;
    pen.setStroke(C.gray, 0.15);
    pen.line({ x: tb.x, y }, { x: tb.x + tb.w, y });
    y += 2;
  };

  textLine(PDF_TITLE, 13);
  y += 1;
  textLine(input.planLabel, 7.5);
  textLine(`作成日：${date(input.createdAt)}`, 7.5);
  textLine(`縮尺：1/${input.scale}（A3 横）`, 7.5);
  textLine(`座標系：${input.crsLabel}`, 7.5);
  divider();

  // 方位記号とスケールバー
  const r = 7;
  drawNorthArrow(pen, { x: x0 + r + 1, y: y + r + 3 }, r, input.gammaDeg);
  const gx = x0 + 2 * r + 6;
  const dir = input.gammaDeg >= 0 ? '東' : '西';
  pen.text('真北', { x: gx, y: y + 2 }, { sizePt: 7.5, color: C.black, baseline: 'top' });
  pen.text(
    `座標北から${dir}へ ${formatDegMin(input.gammaDeg)}`,
    { x: gx, y: y + 6 },
    {
      sizePt: 6.5,
      color: C.black,
      baseline: 'top',
    },
  );
  const bar = scaleBar(input.scale, w - (gx - x0) - 4);
  const k = mmPerM(input.scale);
  const by = y + 13.5;
  pen.setStroke(C.black, 0.15);
  for (let i = 0; i + 1 < bar.ticksM.length; i++) {
    const t0 = bar.ticksM[i] as number;
    const t1 = bar.ticksM[i + 1] as number;
    pen.setFill(i % 2 === 0 ? C.black : C.white);
    pen.rect({ x: gx + t0 * k, y: by, w: (t1 - t0) * k, h: 1.6 }, 'FD');
  }
  for (const t of [0, bar.totalM / 2, bar.totalM]) {
    pen.text(
      `${t}${t === bar.totalM ? ' m' : ''}`,
      { x: gx + t * k, y: by + 2.4 },
      {
        sizePt: 6,
        color: C.black,
        align: 'center',
        baseline: 'top',
      },
    );
  }
  y += 2 * r + 7;
  divider();

  // 凡例
  const legend: Array<[string, () => void]> = [
    ['標準の区画', () => (pen.setStroke(C.stall, 0.2), pen.setFill(C.white))],
    ['軽自動車の区画', () => (pen.setStroke(C.kei, 0.22), pen.setFill(C.keiFill))],
    [
      '車いす使用者用区画',
      () => (pen.setStroke(C.accessible, 0.22), pen.setFill(C.accessibleFill)),
    ],
    ['車路', () => (pen.setStroke(C.aisleFill, 0.1), pen.setFill(C.aisleFill))],
    ['出入口からの通路', () => (pen.setStroke(C.connectorFill, 0.1), pen.setFill(C.connectorFill))],
    ['転回スペース', () => (pen.setStroke(C.turnaroundFill, 0.1), pen.setFill(C.turnaroundFill))],
    ['建物', () => (pen.setStroke(C.building, 0.35), pen.setFill(C.buildingFill))],
    ['除外エリア', () => (pen.setStroke(C.exclusion, 0.2), pen.setFill(C.exclusionFill))],
  ];
  const colW = w / 2;
  legend.forEach(([label, style], i) => {
    const lx = x0 + (i % 2) * colW;
    const ly = y + Math.floor(i / 2) * 4.6;
    style();
    pen.rect({ x: lx, y: ly, w: 6, h: 3.2 }, 'FD');
    pen.text(
      label,
      { x: lx + 7.5, y: ly + 1.6 },
      { sizePt: 6.5, color: C.black, baseline: 'middle' },
    );
  });
  const rows = Math.ceil(legend.length / 2);
  // 線の凡例：敷地の境界・出入口・一方通行の向き・寸法
  const ly = y + rows * 4.6;
  const lines: Array<[string, RGB, number]> = [
    ['敷地の境界', C.site, 0.5],
    ['出入口', C.entrance, 0.9],
  ];
  lines.forEach(([label, color, lw], i) => {
    const lx = x0 + i * colW;
    pen.setStroke(color, lw);
    pen.line({ x: lx, y: ly + 1.6 }, { x: lx + 6, y: ly + 1.6 });
    pen.text(
      label,
      { x: lx + 7.5, y: ly + 1.6 },
      { sizePt: 6.5, color: C.black, baseline: 'middle' },
    );
  });
  const ay = ly + 4.6;
  pen.setFill(C.arrow);
  pen.polygon(
    [
      { x: x0 + 6, y: ay + 1.6 },
      { x: x0 + 1, y: ay },
      { x: x0 + 1, y: ay + 3.2 },
    ],
    'F',
  );
  pen.text(
    '一方通行の向き',
    { x: x0 + 7.5, y: ay + 1.6 },
    { sizePt: 6.5, color: C.black, baseline: 'middle' },
  );
  pen.setStroke(C.dim, 0.13);
  pen.line({ x: x0 + colW, y: ay + 1.6 }, { x: x0 + colW + 6, y: ay + 1.6 });
  pen.text(
    '寸法（m）',
    { x: x0 + colW + 7.5, y: ay + 1.6 },
    {
      sizePt: 6.5,
      color: C.black,
      baseline: 'middle',
    },
  );
  y = ay + 4.6;
  divider();

  // 集計表
  const labelW = 40;
  const valueW = w - labelW - 1;
  for (const row of input.summary) {
    const value = row.key === 'total' ? `${row.value} 台` : row.value;
    const vl = wrapText(pen, value, valueW, 6.8);
    const ll = wrapText(pen, row.label, labelW, 6.5);
    const n = Math.max(vl.length, ll.length);
    ll.forEach((l, i) =>
      pen.text(l, { x: x0, y: y + i * 2.9 }, { sizePt: 6.5, color: C.gray, baseline: 'top' }),
    );
    vl.forEach((l, i) =>
      pen.text(
        l,
        { x: x0 + labelW + 1, y: y + i * 2.9 },
        {
          sizePt: row.key === 'total' ? 8 : 6.8,
          color: C.black,
          baseline: 'top',
        },
      ),
    );
    y += n * 2.9 + 0.9;
  }
  divider();

  // 警告の一覧（入りきらない分は件数だけ）。下には注意書きを置く
  const bottom = tb.y + tb.h - 12;
  pen.text(
    `警告（${input.warnings.length} 件）`,
    { x: x0, y },
    {
      sizePt: 7.5,
      color: C.black,
      baseline: 'top',
    },
  );
  y += 4;
  const lh = 2.7;
  let shown = 0;
  for (const wn of input.warnings) {
    const ls = wrapText(pen, `［${SEVERITY_LABEL[wn.severity]}］${wn.message}`, w, 6);
    if (y + ls.length * lh > bottom - lh) break;
    for (const l of ls) {
      pen.text(l, { x: x0, y }, { sizePt: 6, color: C.black, baseline: 'top' });
      y += lh;
    }
    y += 0.6;
    shown++;
  }
  if (shown < input.warnings.length) {
    pen.text(
      `ほか ${input.warnings.length - shown} 件（画面の「4. 集計」を参照）`,
      { x: x0, y },
      {
        sizePt: 6,
        color: C.gray,
        baseline: 'top',
      },
    );
  }
  if (input.warnings.length === 0) {
    pen.text('なし', { x: x0, y }, { sizePt: 6, color: C.gray, baseline: 'top' });
  }

  // 注意書き
  y = bottom + 2;
  pen.setStroke(C.gray, 0.15);
  pen.line({ x: tb.x, y: bottom }, { x: tb.x + tb.w, y: bottom });
  for (const l of wrapText(pen, PDF_DISCLAIMER, w, 7)) {
    pen.text(l, { x: x0, y }, { sizePt: 7, color: C.black, baseline: 'top' });
    y += 3.3;
  }
}

/** 図枠と、図面・表題欄を描く */
export function drawSheet(pen: Pen, input: SheetInput): void {
  const f = frameRect();
  const tb = titleBlockRect();
  drawPlan(pen, input);
  pen.setStroke(PDF_COLORS.black, 0.5);
  pen.rect(f, 'S');
  pen.setStroke(PDF_COLORS.black, 0.3);
  pen.line({ x: tb.x, y: tb.y }, { x: tb.x, y: tb.y + tb.h });
  drawTitleBlock(pen, input);
}
