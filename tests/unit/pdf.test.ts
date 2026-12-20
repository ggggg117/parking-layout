/**
 * PDF の図面（src/export/pdf.ts・pdfSheet.ts・pdfDocument.ts）。M5 の完了基準「PDF の縮尺が正しい」を、
 * 描いた図形（紙の mm）の長さで確かめる。jsPDF で実際に作った PDF の紙の大きさ（A3 横）とフォントも確かめる。
 *
 * 書き出した PDF を見て確かめるときは、PDF_OUT にファイル名を渡す
 * （例：PDF_OUT=/tmp/sample.pdf npx vitest run tests/unit/pdf.test.ts）。
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { jsPDF } from 'jspdf';
import { describe, expect, it } from 'vitest';
import { STANDARDS } from '../../src/config/standards';
import type { LayoutResult } from '../../src/domain/types';
import { createEvalContext, evaluateCandidate } from '../../src/layout/evaluate';
import { drawingBounds, drawingData, type Bounds } from '../../src/export/drawingData';
import { drawSheet, wrapText, type Pen, type RGB, type SheetInput } from '../../src/export/pdf';
import { PDF_FONT_FILE, buildPdf } from '../../src/export/pdfDocument';
import {
  PDF_SCALES,
  drawingRect,
  fittingScales,
  formatDegMin,
  mmPerM,
  paperTransform,
  resolveScale,
  scaleBar,
  scaleFits,
  titleBlockRect,
  type PdfScale,
} from '../../src/export/pdfSheet';
import { planDescription, summaryRows } from '../../src/export/summary';
import type { Vec2 } from '../../src/geo/vec';
import { loadFixture } from './fixtureLoader';

const fx = loadFixture('rect_30x50_cvs_center');
const plan: LayoutResult = evaluateCandidate(createEvalContext(fx.input, STANDARDS), {
  axisDeg: 0,
  offsetM: 0,
  stallAngleDeg: 60,
  crossAisleMode: 'both',
}).result;
const data = drawingData(fx.input, plan);

function input(scale: PdfScale): SheetInput {
  return {
    data,
    scale,
    planLabel: `案 1（${planDescription(plan)}）`,
    createdAt: new Date(2026, 11, 20),
    crsLabel: 'JGD2011 平面直角座標系 IX系（EPSG:6677）',
    gammaDeg: -0.17,
    summary: summaryRows(plan, STANDARDS, true),
    warnings: plan.warnings,
  };
}

interface Call {
  op: 'polygon' | 'line' | 'rect' | 'circle' | 'text';
  stroke: { color: RGB; width: number };
  fill: RGB;
  pts: Vec2[];
  mode?: string;
  text?: string;
  size?: number;
  w?: number;
  h?: number;
}

/** 描いた図形を記録する Pen（文字の幅は 1 文字 = 文字の大きさ [mm] × 0.9 とみなす） */
function recorder(): { pen: Pen; calls: Call[] } {
  const calls: Call[] = [];
  let stroke = { color: [0, 0, 0] as RGB, width: 0 };
  let fill: RGB = [0, 0, 0];
  const ptToMm = 25.4 / 72;
  const pen: Pen = {
    setStroke: (color, width) => {
      stroke = { color, width };
    },
    setFill: (c) => {
      fill = c;
    },
    polygon: (pts, mode) => calls.push({ op: 'polygon', stroke, fill, pts: [...pts], mode }),
    line: (a, b) => calls.push({ op: 'line', stroke, fill, pts: [a, b] }),
    rect: (r, mode) =>
      calls.push({ op: 'rect', stroke, fill, pts: [{ x: r.x, y: r.y }], w: r.w, h: r.h, mode }),
    circle: (c) => calls.push({ op: 'circle', stroke, fill, pts: [c] }),
    text: (text, at, o) =>
      calls.push({ op: 'text', stroke, fill, pts: [at], text, size: o.sizePt }),
    textWidthMm: (text, size) => [...text].length * size * ptToMm * 0.9,
  };
  return { pen, calls };
}

const len = (a: Vec2, b: Vec2): number => Math.hypot(b.x - a.x, b.y - a.y);
const rectBounds = (w: number, h: number): Bounds => ({ minX: 0, minY: 0, maxX: w, maxY: h });

describe('PDF の縮尺と割り付け', () => {
  it('1 m は 1000 ÷ 縮尺の分母 [mm]（1/200 → 5 mm、1/300 → 3.33 mm、1/500 → 2 mm）', () => {
    expect(mmPerM(200)).toBeCloseTo(5, 12);
    expect(mmPerM(300)).toBeCloseTo(10 / 3, 12);
    expect(mmPerM(500)).toBeCloseTo(2, 12);
  });

  for (const s of PDF_SCALES) {
    it(`1/${s}：敷地の辺（30 m・50 m）を紙の上で 30・50 × 1000/${s} mm に描き、北を上にする`, () => {
      const { pen, calls } = recorder();
      drawSheet(pen, input(s));
      // 敷地の境界：線の太さ 0.5 mm の多角形
      const site = calls.find((c) => c.op === 'polygon' && c.stroke.width === 0.5);
      if (!site) throw new Error('site polygon not drawn');
      const edges = site.pts.map((p, i) => len(p, site.pts[(i + 1) % site.pts.length] as Vec2));
      const k = 1000 / s;
      expect(edges.map((e) => Math.round((e / k) * 1000) / 1000).sort()).toEqual([30, 30, 50, 50]);
      // 北が上：敷地の頂点の y（平面）が大きいほど、紙の y は小さい
      const T = paperTransform(drawingBounds(data), s);
      const [p0, p3] = [data.site[0], data.site[3]] as [Vec2, Vec2]; // 南西・北西
      expect(T(p3).y).toBeLessThan(T(p0).y);
      expect(T(p0).y - T(p3).y).toBeCloseTo(50 * k, 9);
      // 図面は図面の枠の中
      const r = drawingRect();
      for (const p of site.pts) {
        expect(p.x).toBeGreaterThanOrEqual(r.x - 1e-9);
        expect(p.x).toBeLessThanOrEqual(r.x + r.w + 1e-9);
        expect(p.y).toBeGreaterThanOrEqual(r.y - 1e-9);
        expect(p.y).toBeLessThanOrEqual(r.y + r.h + 1e-9);
      }
    });

    it(`1/${s}：スケールバーの全長は（長さ [m] × 1000/${s}）mm で、表題欄に収まる`, () => {
      const { pen, calls } = recorder();
      drawSheet(pen, input(s));
      const bar = scaleBar(s);
      const tb = titleBlockRect();
      // スケールバーの区切り（高さ 1.6 mm の長方形）
      const barSegs = calls.filter((c) => c.op === 'rect' && c.h === 1.6);
      expect(barSegs).toHaveLength(4);
      const total = barSegs.reduce((n, c) => n + (c.w ?? 0), 0);
      expect(total).toBeCloseTo(bar.totalM * (1000 / s), 9);
      expect(bar.lengthMm).toBeCloseTo(bar.totalM * (1000 / s), 9);
      const x0 = Math.min(...barSegs.map((c) => c.pts[0]?.x ?? 0));
      expect(x0 + total).toBeLessThanOrEqual(tb.x + tb.w);
      // 目盛りの数値
      const texts = calls.filter((c) => c.op === 'text').map((c) => c.text);
      expect(texts).toContain(`${bar.totalM} m`);
      expect(texts).toContain(`縮尺：1/${s}（A3 横）`);
    });
  }

  it('区画の番号・寸法・出入口・方位・集計・警告・注意書きを描く', () => {
    const { pen, calls } = recorder();
    drawSheet(pen, input(200));
    const texts = calls.filter((c) => c.op === 'text').map((c) => c.text ?? '');
    for (const st of plan.stalls) expect(texts).toContain(String(st.number));
    expect(texts.filter((t) => t === '30.00 m')).toHaveLength(2);
    expect(texts.filter((t) => t === '50.00 m')).toHaveLength(2);
    expect(texts).toContain('出入口 1');
    expect(texts).toContain('N');
    expect(texts).toContain('座標北から西へ 0°10′');
    expect(texts).toContain('作成日：2026年12月20日');
    expect(texts.some((t) => t.startsWith('総台数'))).toBe(true);
    expect(texts).toContain(`${plan.metrics.total} 台`);
    expect(texts).toContain(`警告（${plan.warnings.length} 件）`);
    expect(texts.join('')).toContain('本ツールの結果は参考値です。');
  });

  it('収まる縮尺：枠（幅 266 mm・高さ 253 mm）に入るもの', () => {
    const r = drawingRect();
    expect(r.w).toBeCloseTo(266, 9);
    expect(r.h).toBeCloseTo(253, 9);
    expect(fittingScales(rectBounds(30, 50))).toEqual([200, 300, 500]);
    expect(fittingScales(rectBounds(50, 100))).toEqual([500]);
    expect(fittingScales(rectBounds(150, 100))).toEqual([]);
    // 境界：1/200 で高さ 253 mm ちょうど（50.6 m）は収まり、それを超えると収まらない
    expect(scaleFits(rectBounds(10, 50.6), 200)).toBe(true);
    expect(scaleFits(rectBounds(10, 50.61), 200)).toBe(false);
  });

  it('選んだ縮尺が収まらなければ、収まる縮尺のうち最も大きく描けるもの。どれも収まらなければ null', () => {
    expect(resolveScale(200, rectBounds(30, 50))).toBe(200);
    expect(resolveScale(200, rectBounds(60, 60))).toBe(300);
    expect(resolveScale(300, rectBounds(50, 100))).toBe(500);
    expect(resolveScale(500, rectBounds(150, 150))).toBeNull();
  });

  it('角度の表記（度と分）と、日本語の折り返し', () => {
    expect(formatDegMin(-0.17)).toBe('0°10′');
    expect(formatDegMin(1.999)).toBe('2°00′');
    const { pen } = recorder();
    const lines = wrapText(pen, 'あいうえおかきくけこさしすせそ', 10, 10);
    expect(lines.join('')).toBe('あいうえおかきくけこさしすせそ');
    for (const l of lines) expect(pen.textWidthMm(l, 10)).toBeLessThanOrEqual(10);
  });
});

describe('jsPDF で作った PDF', () => {
  it('A3 横（420 × 297 mm）で、日本語フォントを埋め込む', () => {
    const font = readFileSync(new URL(`../../public/fonts/${PDF_FONT_FILE}`, import.meta.url));
    const doc = buildPdf(jsPDF, font.toString('base64'), input(200));
    const bytes = Buffer.from(doc.output('arraybuffer'));
    if (process.env.PDF_OUT) writeFileSync(process.env.PDF_OUT, bytes);
    const text = bytes.toString('latin1');
    expect(text.startsWith('%PDF-')).toBe(true);
    // 1 mm = 72/25.4 pt：420 mm = 1190.55 pt、297 mm = 841.89 pt
    const box = /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(text);
    expect(Number(box?.[1])).toBeCloseTo((420 * 72) / 25.4, 6);
    expect(Number(box?.[2])).toBeCloseTo((297 * 72) / 25.4, 6);
    expect(text).toContain('/BaseFont /NotoSansJP');
    expect(doc.getNumberOfPages()).toBe(1);
  });
});
