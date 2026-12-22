/**
 * jsPDF で PDF の図面を作る（pdf.ts の Pen を jsPDF につなぐ）。
 *
 * 日本語フォント（Noto Sans JP のサブセット、SIL OFL 1.1。public/fonts）は、PDF を出力するときに
 * 読み込む（設計書 §8 R8）。jsPDF も出力するときに読み込む（画面の最初の読み込みを軽くするため）。
 */

import type { jsPDF } from 'jspdf';
import type { Vec2 } from '../geo/vec';
import { drawSheet, type PaintMode, type Pen, type RGB, type SheetInput } from './pdf';
import { PDF_FONT_FILE } from './pdfFontFile';
import { PAPER } from './pdfSheet';

export { PDF_FONT_FILE };
export const PDF_FONT_NAME = 'NotoSansJP';

/** ArrayBuffer → base64（jsPDF の addFileToVFS に渡す形） */
export function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(s);
}

/** jsPDF を Pen として使う */
export function jsPdfPen(doc: jsPDF): Pen {
  const style = (mode: PaintMode): string => mode;
  return {
    setStroke(color: RGB, widthMm: number, dashMm: readonly number[] = []) {
      doc.setDrawColor(color[0], color[1], color[2]);
      doc.setLineWidth(widthMm);
      doc.setLineDashPattern([...dashMm], 0);
    },
    setFill(color: RGB) {
      doc.setFillColor(color[0], color[1], color[2]);
    },
    polygon(points: readonly Vec2[], mode: PaintMode) {
      const first = points[0];
      if (!first || points.length < 2) return;
      const deltas: Array<[number, number]> = [];
      for (let i = 1; i < points.length; i++) {
        const p = points[i] as Vec2;
        const q = points[i - 1] as Vec2;
        deltas.push([p.x - q.x, p.y - q.y]);
      }
      doc.lines(deltas, first.x, first.y, [1, 1], style(mode), true);
    },
    line(a: Vec2, b: Vec2) {
      doc.line(a.x, a.y, b.x, b.y);
    },
    rect(r, mode) {
      doc.rect(r.x, r.y, r.w, r.h, style(mode));
    },
    circle(c: Vec2, r: number, mode: PaintMode) {
      doc.circle(c.x, c.y, r, style(mode));
    },
    text(text, at, o) {
      doc.setFontSize(o.sizePt);
      const c = o.color ?? [0, 0, 0];
      doc.setTextColor(c[0], c[1], c[2]);
      doc.text(text, at.x, at.y, {
        ...(o.align ? { align: o.align } : {}),
        ...(o.baseline ? { baseline: o.baseline } : {}),
        ...(o.angleDeg ? { angle: o.angleDeg } : {}),
      });
    },
    textWidthMm(text: string, sizePt: number) {
      doc.setFontSize(sizePt);
      return doc.getTextWidth(text);
    },
  };
}

/** jsPDF のコンストラクタ（テストでは Node で読み込んだものを渡す） */
export type JsPdfCtor = new (options: {
  orientation: 'landscape';
  unit: 'mm';
  format: [number, number];
  compress: boolean;
}) => jsPDF;

/** PDF の図面を作る（フォントは base64） */
export function buildPdf(Ctor: JsPdfCtor, fontBase64: string, input: SheetInput): jsPDF {
  const doc = new Ctor({
    orientation: 'landscape',
    unit: 'mm',
    format: [PAPER.widthMm, PAPER.heightMm],
    compress: true,
  });
  doc.addFileToVFS(PDF_FONT_FILE, fontBase64);
  doc.addFont(PDF_FONT_FILE, PDF_FONT_NAME, 'normal');
  doc.setFont(PDF_FONT_NAME, 'normal');
  doc.setProperties({ title: 'parking-layout', creator: 'parking-layout' });
  drawSheet(jsPdfPen(doc), input);
  return doc;
}

let fontCache: Promise<string> | null = null;

/** 画面から PDF を作る（jsPDF とフォントをここで読み込む。fontUrl は src/platform/pdfFont） */
export async function createPdfBlob(input: SheetInput, fontUrl: string): Promise<Blob> {
  fontCache ??= fetch(fontUrl).then(async (r) => {
    if (!r.ok) throw new Error(`フォントを読み込めませんでした（${r.status}）`);
    return arrayBufferToBase64(await r.arrayBuffer());
  });
  let font: string;
  try {
    font = await fontCache;
  } catch (e) {
    fontCache = null;
    throw e;
  }
  const { jsPDF: Ctor } = await import('jspdf');
  return buildPdf(Ctor, font, input).output('blob');
}
