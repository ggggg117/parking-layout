/**
 * DXF の読み込みの入口（設計書 M7 §3）。すべて React・Worker に依存しない純粋関数（§12）。
 *
 *   readDxf(bytes)：① 文字コード → ② グループコード → ③ 文書（単位に依存しない）
 *   buildDrawing(doc, m/単位)：④ 線にする → ⑤ つなぐ → ⑥ 確かめる（単位と縮尺を変えるたびに作り直す）
 */

import { IMPORT, type LengthUnit } from '../../config/import';
import { distance, type Vec2 } from '../../geo/vec';
import { assemble } from './assemble';
import { decodeDxf, type DxfEncoding, type EncodingReason } from './decode';
import { flattenDocument } from './flatten';
import { parseDxfTokens, type DxfDocument } from './parse';
import { tokenize } from './tokens';
import type { Bounds, DrawingShape, ImportIssue, PolylinePrim, TextPrim } from './types';
import { validateRings } from './validate';

export type { Bounds, DrawingShape, ImportIssue, PolylinePrim, TextPrim };
export type { DxfDocument };

/** $INSUNITS から読んだ単位 */
export type HeaderUnit =
  | { kind: 'unit'; unit: LengthUnit; code: number }
  /** mm・cm・m 以外（インチなど）。確かめてもらう */
  | { kind: 'other'; code: number }
  /** $INSUNITS がない、または 0（単位なし） */
  | { kind: 'none' };

export interface DxfFile {
  doc: DxfDocument;
  encoding: DxfEncoding;
  encodingReason: EncodingReason;
  headerUnit: HeaderUnit;
}

export type ReadError = 'binary' | 'empty' | 'not-dxf';

export type ReadResult =
  { ok: true; file: DxfFile } | { ok: false; error: ReadError; line?: number };

export function headerUnitOf(insunits: number | undefined): HeaderUnit {
  if (insunits === undefined || insunits === 0) return { kind: 'none' };
  const unit = IMPORT.insunits[insunits];
  return unit ? { kind: 'unit', unit, code: insunits } : { kind: 'other', code: insunits };
}

export function readDxf(bytes: Uint8Array): ReadResult {
  const d = decodeDxf(bytes);
  if (!d.ok) return { ok: false, error: d.error };
  const t = tokenize(d.text);
  if (!t.ok && t.tokens.length === 0) return { ok: false, error: 'not-dxf', line: t.line };
  const doc = parseDxfTokens(t.tokens);
  if (!doc.hasSections) return { ok: false, error: 'not-dxf', ...(t.ok ? {} : { line: t.line }) };
  return {
    ok: true,
    file: {
      doc,
      encoding: d.encoding,
      encodingReason: d.reason,
      headerUnit: headerUnitOf(doc.header.insunits),
    },
  };
}

export interface DrawingBuild {
  /** 図面の 1 単位の長さ [m]（単位 × 縮尺） */
  metersPerUnit: number;
  /** 取り込める閉じた図形 */
  shapes: DrawingShape[];
  /** プレビューに描くすべての線 */
  lines: PolylinePrim[];
  texts: TextPrim[];
  issues: ImportIssue[];
  /** 線と文字の範囲（なければ null） */
  bounds: Bounds | null;
  /** 使われているレイヤー（テーブルの順、テーブルにないものはその後に出てきた順） */
  layers: string[];
}

export function emptyBounds(): Bounds {
  return { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
}

export function extendBounds(b: Bounds, p: Vec2): void {
  if (p.x < b.minX) b.minX = p.x;
  if (p.y < b.minY) b.minY = p.y;
  if (p.x > b.maxX) b.maxX = p.x;
  if (p.y > b.maxY) b.maxY = p.y;
}

export function boundsOf(points: readonly Vec2[]): Bounds | null {
  const b = emptyBounds();
  for (const p of points) extendBounds(b, p);
  return Number.isFinite(b.minX) ? b : null;
}

export function boundsSize(b: Bounds): { w: number; h: number } {
  return { w: b.maxX - b.minX, h: b.maxY - b.minY };
}

export function boundsCenter(b: Bounds): Vec2 {
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
}

export function buildDrawing(doc: DxfDocument, metersPerUnit: number): DrawingBuild {
  const tol = IMPORT.joinTolM;
  const flat = flattenDocument(doc, metersPerUnit);
  const joined = assemble(flat.prims, tol);
  const checked = validateRings(joined.rings, tol);
  const issues = [...flat.issues, ...joined.issues, ...checked.issues];

  const b = emptyBounds();
  for (const p of flat.prims) for (const q of p.points) extendBounds(b, q);
  for (const t of flat.texts) extendBounds(b, t.at);

  const used: string[] = [];
  const seen = new Set<string>();
  const note = (l: string): void => {
    if (!seen.has(l)) {
      seen.add(l);
      used.push(l);
    }
  };
  for (const p of flat.prims) note(p.layer);
  for (const x of issues) note(x.layer);
  for (const t of flat.texts) note(t.layer);
  const tableOrder = [...doc.layers.values()].map((l) => l.name).filter((n) => seen.has(n));
  const tableSet = new Set(tableOrder);
  const layers = [...tableOrder, ...used.filter((n) => !tableSet.has(n))];

  return {
    metersPerUnit,
    shapes: checked.shapes,
    lines: flat.prims,
    texts: flat.texts,
    issues,
    bounds: Number.isFinite(b.minX) ? b : null,
    layers,
  };
}

/** 面積のいちばん大きい図形 */
export function largestShape(shapes: readonly DrawingShape[]): DrawingShape | null {
  let best: DrawingShape | null = null;
  for (const s of shapes) if (!best || s.areaM2 > best.areaM2) best = s;
  return best;
}

/** いちばん大きい閉じた図形の外接矩形の長い辺 [m]（閉じた図形がなければ線の全体の範囲） */
function largestExtentM(doc: DxfDocument, metersPerUnit: number): number | null {
  const flat = flattenDocument(doc, metersPerUnit);
  const joined = assemble(flat.prims, IMPORT.joinTolM);
  let best: number | null = null;
  for (const r of joined.rings) {
    const b = boundsOf(r.points);
    if (!b) continue;
    const { w, h } = boundsSize(b);
    const side = Math.max(w, h);
    if (best === null || side > best) best = side;
  }
  if (best !== null) return best;
  const all = boundsOf(flat.prims.flatMap((p) => p.points));
  if (!all) return null;
  const { w, h } = boundsSize(all);
  return Math.max(w, h);
}

/**
 * $INSUNITS がないときの単位の判断（§3.6）：いちばん大きい閉じた図形が「敷地らしい大きさ」
 * （IMPORT.siteSizeMinM〜siteSizeMaxM）になる単位を、IMPORT.unitTryOrder の順に探す。なければ null
 */
export function estimateUnit(doc: DxfDocument): LengthUnit | null {
  for (const u of IMPORT.unitTryOrder) {
    const side = largestExtentM(doc, IMPORT.metersPerUnit[u]);
    if (side !== null && side >= IMPORT.siteSizeMinM && side <= IMPORT.siteSizeMaxM) return u;
  }
  return null;
}

/** 図形の頂点の座標の中心の、原点からの距離 [m]（平面直角座標の図面かの判断に使う） */
export function offsetFromOrigin(build: DrawingBuild): number {
  const b = boundsOf(build.shapes.flatMap((s) => s.ring)) ?? build.bounds;
  return b ? distance(boundsCenter(b), { x: 0, y: 0 }) : 0;
}
