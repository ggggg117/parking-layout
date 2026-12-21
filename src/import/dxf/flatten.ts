/**
 * ④ 要素を線と文字にする（設計書 M7 §3.2・§3.3）。ブロックを分解し、押し出し方向を直し、円弧を折れ線にする。
 *
 * 座標の変換は 2 次元のアフィン変換で表す（押し出し方向は (0,0,1) と (0,0,−1) だけを読むので、
 * どの要素も xy 平面の上にある）。単位の長さも最初の変換に含め、結果は m で返す。
 *
 *   - LINE：両端は WCS（押し出し方向は使わない）
 *   - ARC・CIRCLE・LWPOLYLINE・POLYLINE・INSERT・TEXT：座標は OCS。押し出し方向が (0,0,−1) なら x を反転
 *   - MTEXT：置く点は WCS
 *   - ブロックの中のレイヤー 0 の要素は、INSERT のレイヤーに属する
 */

import { IMPORT } from '../../config/import';
import type { Vec2 } from '../../geo/vec';
import { decodeDxfString } from './decode';
import { codeNumber, codeValue, nameKey, type DxfDocument, type RawEntity } from './parse';
import type { ImportIssue, IssueReason, PolylinePrim, SourceRef, TextPrim } from './types';

/** (x, y) → (a x + c y + e, b x + d y + f) */
export interface Affine {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export const IDENTITY: Affine = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

export function applyAffine(m: Affine, x: number, y: number): Vec2 {
  return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
}

/** n の後に m を当てる変換 */
export function composeAffine(m: Affine, n: Affine): Affine {
  return {
    a: m.a * n.a + m.c * n.b,
    b: m.b * n.a + m.d * n.b,
    c: m.a * n.c + m.c * n.d,
    d: m.b * n.c + m.d * n.d,
    e: m.a * n.e + m.c * n.f + m.e,
    f: m.b * n.e + m.d * n.f + m.f,
  };
}

export function scaleAffine(sx: number, sy: number = sx): Affine {
  return { a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 };
}

export function translateAffine(x: number, y: number): Affine {
  return { a: 1, b: 0, c: 0, d: 1, e: x, f: y };
}

export function rotateAffine(deg: number): Affine {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return { a: c, b: s, c: -s, d: c, e: 0, f: 0 };
}

/** 変換の線形の部分で、長さがいちばん大きく変わる倍率 */
export function maxStretch(m: Affine): number {
  const s = m.a * m.a + m.b * m.b + m.c * m.c + m.d * m.d;
  const det = m.a * m.d - m.b * m.c;
  const disc = Math.max(0, s * s - 4 * det * det);
  return Math.sqrt((s + Math.sqrt(disc)) / 2);
}

/**
 * 半径 r [m]・中心角 sweep [rad] の円弧を、弦の高さが IMPORT.arcChordHeightM 以下になるように分ける数（§3.3）
 */
export function arcSegments(radiusM: number, sweepRad: number): number {
  const sweep = Math.abs(sweepRad);
  if (!(radiusM > 0) || !(sweep > 0)) return 1;
  const h = IMPORT.arcChordHeightM;
  const step = h >= radiusM ? Math.PI / 2 : 2 * Math.acos(1 - h / radiusM);
  const n = Math.ceil(sweep / step - 1e-9);
  return Math.min(IMPORT.arcMaxSegments, Math.max(1, n));
}

/** 押し出し方向の向きの許容誤差（単位ベクトルの x・y 成分） */
const EXTRUSION_TOL = 1e-6;

/** 押し出し方向から OCS → WCS の変換。(0,0,1) ならそのまま、(0,0,−1) なら x の反転、ほかは null */
export function ocsAffine(codes: RawEntity['codes']): Affine | null {
  const nx = codeNumber(codes, 210, 0);
  const ny = codeNumber(codes, 220, 0);
  const nz = codeNumber(codes, 230, 1);
  const len = Math.hypot(nx, ny, nz);
  if (!(len > 0)) return null;
  if (Math.abs(nx / len) > EXTRUSION_TOL || Math.abs(ny / len) > EXTRUSION_TOL) return null;
  return nz > 0 ? IDENTITY : scaleAffine(-1, 1);
}

export interface FlattenResult {
  prims: PolylinePrim[];
  texts: TextPrim[];
  issues: ImportIssue[];
}

/** 読まずに飛ばす要素（文字は別に読む。ATTDEF・VIEWPORT は図形ではない） */
const SILENT = new Set(['ATTDEF', 'ATTRIB', 'VIEWPORT', 'SEQEND', 'VERTEX', 'ENDBLK']);
/** 形として読む要素（LINE・TEXT・MTEXT は別に読む） */
const GEOMETRY = new Set(['ARC', 'CIRCLE', 'LWPOLYLINE', 'POLYLINE', 'INSERT']);

interface Ctx {
  doc: DxfDocument;
  out: FlattenResult;
  count: number;
  stopped: boolean;
}

interface Frame {
  /** ブロックの座標 → m の WCS */
  m: Affine;
  /** INSERT のレイヤー（最も外の要素なら null） */
  parentLayer: string | null;
  /** 分解中のブロックの名前（大文字） */
  stack: string[];
  /** 入れた INSERT の行番号 */
  insertLines: number[];
  /** キーの前の部分 */
  keyPrefix: string;
}

/** 要素のレイヤー（テーブルの名前の書き方にそろえる。大文字と小文字は区別しない） */
function layerOf(doc: DxfDocument, e: RawEntity, f: Frame): string {
  const raw = decodeDxfString(codeValue(e.codes, 8) ?? '0');
  const name = raw === '' ? '0' : raw;
  if (f.parentLayer !== null && name === '0') return f.parentLayer;
  return doc.layers.get(nameKey(name))?.name ?? name;
}

function sourceOf(e: RawEntity, f: Frame): SourceRef {
  return {
    type: e.type,
    line: e.line,
    insertLines: f.insertLines,
    key: `${f.keyPrefix}${e.line}`,
  };
}

function issue(
  ctx: Ctx,
  reason: IssueReason,
  layer: string,
  sources: SourceRef[],
  marks: Vec2[] = [],
  paths: Vec2[][] = [],
): void {
  ctx.out.issues.push({ reason, layer, sources, paths, marks });
}

/** 線を 1 つ足す。上限を超えたら止める */
function pushPrim(ctx: Ctx, p: PolylinePrim): void {
  if (ctx.stopped) return;
  if (ctx.count >= IMPORT.maxPrimitives) {
    ctx.stopped = true;
    issue(ctx, 'too-many', p.layer, [p.source]);
    return;
  }
  ctx.count++;
  ctx.out.prims.push(p);
}

function finite(...xs: number[]): boolean {
  return xs.every((x) => Number.isFinite(x));
}

/** 要素の最初の点（読めなかった要素の位置の印） */
function firstPoint(e: RawEntity, m: Affine): Vec2[] {
  const x = codeNumber(e.codes, 10, Number.NaN);
  const y = codeNumber(e.codes, 20, Number.NaN);
  return finite(x, y) ? [applyAffine(m, x, y)] : [];
}

/** OCS の円弧（中心・半径・始まりの角度 [rad]・中心角 [rad]。負なら時計回り）の点。始点と終点を含む */
function arcPoints(
  m: Affine,
  cx: number,
  cy: number,
  r: number,
  startRad: number,
  sweepRad: number,
  includeStart: boolean,
): Vec2[] {
  const n = arcSegments(r * maxStretch(m), sweepRad);
  const pts: Vec2[] = [];
  for (let k = includeStart ? 0 : 1; k <= n; k++) {
    const t = startRad + (sweepRad * k) / n;
    pts.push(applyAffine(m, cx + r * Math.cos(t), cy + r * Math.sin(t)));
  }
  return pts;
}

interface BulgeVertex {
  x: number;
  y: number;
  bulge: number;
}

/**
 * 円弧（42 の値）のある頂点の列を折れ線にする（OCS → m）。closed なら最後の頂点から最初の頂点への辺も作る
 * （最後の頂点は繰り返さない）
 */
export function bulgePolyline(m: Affine, verts: readonly BulgeVertex[], closed: boolean): Vec2[] {
  const out: Vec2[] = [];
  const n = verts.length;
  for (let i = 0; i < n; i++) {
    const p = verts[i];
    if (!p) continue;
    out.push(applyAffine(m, p.x, p.y));
    const last = i === n - 1;
    if (last && !closed) break;
    const q = verts[(i + 1) % n];
    if (!q || p.bulge === 0) continue;
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const chord = Math.hypot(dx, dy);
    if (!(chord > 0)) continue;
    const theta = 4 * Math.atan(p.bulge);
    const half = theta / 2;
    // 中心は弦の中点から左の法線の向きに chord / (2 tan(θ/2))（θ が負や 180° を超えると反対の側になる）
    const h = chord / (2 * Math.tan(half));
    const cx = (p.x + q.x) / 2 - (dy / chord) * h;
    const cy = (p.y + q.y) / 2 + (dx / chord) * h;
    const r = Math.hypot(p.x - cx, p.y - cy);
    const start = Math.atan2(p.y - cy, p.x - cx);
    const pts = arcPoints(m, cx, cy, r, start, theta, false);
    pts.pop(); // 終点は次の頂点として足す
    out.push(...pts);
  }
  return out;
}

function lwpolylineVertices(e: RawEntity): BulgeVertex[] | null {
  const verts: BulgeVertex[] = [];
  let cur: BulgeVertex | null = null;
  for (const t of e.codes) {
    if (t.code === 10) {
      cur = { x: Number(t.value), y: Number.NaN, bulge: 0 };
      verts.push(cur);
    } else if (t.code === 20 && cur) cur.y = Number(t.value);
    else if (t.code === 42 && cur) cur.bulge = Number(t.value);
  }
  for (const v of verts) if (!finite(v.x, v.y, v.bulge)) return null;
  return verts;
}

/** POLYLINE のフラグ */
const PL_CLOSED = 1;
const PL_3D = 8;
const PL_MESH = 16;
const PL_POLYFACE = 64;
/** VERTEX のフラグ：スプラインのフレームの点（形の点ではない） */
const VX_SPLINE_FRAME = 16;

function polylineVertices(e: RawEntity): BulgeVertex[] | null {
  const verts: BulgeVertex[] = [];
  for (const v of e.children) {
    const flags = codeNumber(v.codes, 70, 0);
    if (Number.isFinite(flags) && (flags & VX_SPLINE_FRAME) !== 0) continue;
    const x = codeNumber(v.codes, 10, Number.NaN);
    const y = codeNumber(v.codes, 20, Number.NaN);
    const bulge = codeNumber(v.codes, 42, 0);
    if (!finite(x, y, bulge)) return null;
    verts.push({ x, y, bulge });
  }
  return verts;
}

/** MTEXT の書式（\P・{\f...;} など）を除く */
export function plainMText(s: string): string {
  return s
    .replace(/\\[Pp]/g, ' ')
    .replace(/\\~/g, ' ')
    .replace(/\\[A-Za-z][^;\\{}]*;/g, '')
    .replace(/\\[LlOoKk]/g, '')
    .replace(/[{}]/g, '')
    .trim();
}

function textPrim(ctx: Ctx, e: RawEntity, f: Frame, ocs: Affine | null): void {
  const isM = e.type === 'MTEXT';
  const m = isM ? f.m : ocs ? composeAffine(f.m, ocs) : null;
  if (!m) return;
  const x = codeNumber(e.codes, 10, Number.NaN);
  const y = codeNumber(e.codes, 20, Number.NaN);
  const h = codeNumber(e.codes, 40, 0);
  if (!finite(x, y, h)) return;
  let raw: string;
  if (isM) {
    const chunks = e.codes.filter((t) => t.code === 3).map((t) => t.value);
    raw = plainMText(decodeDxfString(chunks.join('') + (codeValue(e.codes, 1) ?? '')));
  } else raw = decodeDxfString(codeValue(e.codes, 1) ?? '').trim();
  if (raw === '') return;
  let dirX = 1;
  let dirY = 0;
  const dx = codeNumber(e.codes, 11, Number.NaN);
  const dy = codeNumber(e.codes, 21, Number.NaN);
  if (isM && finite(dx, dy) && Math.hypot(dx, dy) > 0) {
    dirX = dx;
    dirY = dy;
  } else {
    const rot = (codeNumber(e.codes, 50, 0) * Math.PI) / 180;
    if (Number.isFinite(rot)) {
      dirX = Math.cos(rot);
      dirY = Math.sin(rot);
    }
  }
  const at = applyAffine(m, x, y);
  const tip = applyAffine(m, x + dirX, y + dirY);
  ctx.out.texts.push({
    layer: layerOf(ctx.doc, e, f),
    text: raw,
    at,
    heightM: Math.abs(h) * maxStretch(m),
    rotationDeg: (Math.atan2(tip.y - at.y, tip.x - at.x) * 180) / Math.PI,
  });
}

function flattenEntity(ctx: Ctx, e: RawEntity, f: Frame): void {
  if (ctx.stopped) return;
  const type = e.type;
  if (SILENT.has(type)) return;
  const layer = layerOf(ctx.doc, e, f);
  const src = (): SourceRef => sourceOf(e, f);
  if (f.parentLayer === null && codeValue(e.codes, 67) === '1') {
    issue(ctx, 'paper-space', layer, [src()], firstPoint(e, f.m));
    return;
  }

  if (type === 'LINE') {
    const x1 = codeNumber(e.codes, 10, Number.NaN);
    const y1 = codeNumber(e.codes, 20, Number.NaN);
    const x2 = codeNumber(e.codes, 11, Number.NaN);
    const y2 = codeNumber(e.codes, 21, Number.NaN);
    if (!finite(x1, y1, x2, y2)) return issue(ctx, 'bad-value', layer, [src()]);
    const points = [applyAffine(f.m, x1, y1), applyAffine(f.m, x2, y2)];
    pushPrim(ctx, { layer, points, closed: false, source: src() });
    return;
  }

  const textual = type === 'TEXT' || type === 'MTEXT';
  const ocs = ocsAffine(e.codes);
  if (textual) return textPrim(ctx, e, f, ocs);
  if (!GEOMETRY.has(type)) {
    issue(ctx, 'unsupported', layer, [src()], firstPoint(e, f.m));
    return;
  }
  if (!ocs) {
    issue(ctx, 'extrusion', layer, [src()], firstPoint(e, f.m));
    return;
  }
  const m = composeAffine(f.m, ocs);

  if (type === 'ARC' || type === 'CIRCLE') {
    const cx = codeNumber(e.codes, 10, Number.NaN);
    const cy = codeNumber(e.codes, 20, Number.NaN);
    const r = codeNumber(e.codes, 40, Number.NaN);
    if (!finite(cx, cy, r) || !(r > 0)) return issue(ctx, 'bad-value', layer, [src()]);
    if (type === 'CIRCLE') {
      const n = Math.max(IMPORT.circleMinSegments, arcSegments(r * maxStretch(m), 2 * Math.PI));
      const points: Vec2[] = [];
      for (let k = 0; k < n; k++) {
        const t = (2 * Math.PI * k) / n;
        points.push(applyAffine(m, cx + r * Math.cos(t), cy + r * Math.sin(t)));
      }
      pushPrim(ctx, { layer, points, closed: true, source: src() });
      return;
    }
    const a0 = codeNumber(e.codes, 50, 0);
    const a1 = codeNumber(e.codes, 51, 360);
    if (!finite(a0, a1)) return issue(ctx, 'bad-value', layer, [src()]);
    let sweep = a1 - a0;
    while (sweep <= 0) sweep += 360;
    while (sweep > 360) sweep -= 360;
    const points = arcPoints(m, cx, cy, r, (a0 * Math.PI) / 180, (sweep * Math.PI) / 180, true);
    pushPrim(ctx, { layer, points, closed: false, source: src() });
    return;
  }

  if (type === 'LWPOLYLINE' || type === 'POLYLINE') {
    const flags = codeNumber(e.codes, 70, 0) || 0;
    if (type === 'POLYLINE' && (flags & (PL_MESH | PL_POLYFACE)) !== 0) {
      issue(ctx, 'unsupported', layer, [src()], firstPoint(e, f.m));
      return;
    }
    if (type === 'POLYLINE' && (flags & PL_3D) !== 0) {
      const first = e.children[0];
      issue(ctx, 'polyline3d', layer, [src()], first ? firstPoint(first, f.m) : []);
      return;
    }
    const verts = type === 'LWPOLYLINE' ? lwpolylineVertices(e) : polylineVertices(e);
    if (!verts) return issue(ctx, 'bad-value', layer, [src()]);
    if (verts.length < 2) {
      issue(
        ctx,
        'zero-area',
        layer,
        [src()],
        verts.map((v) => applyAffine(m, v.x, v.y)),
      );
      return;
    }
    const closed = (flags & PL_CLOSED) !== 0;
    pushPrim(ctx, { layer, points: bulgePolyline(m, verts, closed), closed, source: src() });
    return;
  }

  // INSERT
  const name = decodeDxfString(codeValue(e.codes, 2) ?? '');
  const block = ctx.doc.blocks.get(nameKey(name));
  const at = firstPoint(e, m);
  if (!block) return issue(ctx, 'block-missing', layer, [src()], at);
  if ((block.flags & (4 | 8)) !== 0) return issue(ctx, 'xref', layer, [src()], at);
  const key = nameKey(name);
  if (f.stack.includes(key)) return issue(ctx, 'block-cycle', layer, [src()], at);
  if (f.stack.length >= IMPORT.insertMaxDepth) return issue(ctx, 'block-depth', layer, [src()], at);
  const ix = codeNumber(e.codes, 10, 0);
  const iy = codeNumber(e.codes, 20, 0);
  const sx = codeNumber(e.codes, 41, 1);
  const sy = codeNumber(e.codes, 42, 1);
  const rot = codeNumber(e.codes, 50, 0);
  const cols = codeNumber(e.codes, 70, 1);
  const rows = codeNumber(e.codes, 71, 1);
  const colSp = codeNumber(e.codes, 44, 0);
  const rowSp = codeNumber(e.codes, 45, 0);
  if (!finite(ix, iy, sx, sy, rot, cols, rows, colSp, rowSp) || sx === 0 || sy === 0) {
    issue(ctx, 'bad-value', layer, [src()], at);
    return;
  }
  const nc = Math.max(1, Math.floor(cols));
  const nr = Math.max(1, Math.floor(rows));
  const array = nc > 1 || nr > 1;
  for (let r = 0; r < nr; r++) {
    for (let c = 0; c < nc; c++) {
      // 尺度は (p − 基点) に、配列の間隔は回転した向きに、最後に INSERT の位置へ移して OCS → WCS
      const local = composeAffine(
        translateAffine(ix, iy),
        composeAffine(
          rotateAffine(rot),
          composeAffine(
            translateAffine(c * colSp, r * rowSp),
            composeAffine(scaleAffine(sx, sy), translateAffine(-block.baseX, -block.baseY)),
          ),
        ),
      );
      const child: Frame = {
        m: composeAffine(m, local),
        parentLayer: layer,
        stack: [...f.stack, key],
        insertLines: [...f.insertLines, e.line],
        keyPrefix: `${f.keyPrefix}${e.line}${array ? `:${c},${r}` : ''}/`,
      };
      for (const be of block.entities) flattenEntity(ctx, be, child);
    }
  }
}

/** 文書の要素を線と文字にする。metersPerUnit は図面の 1 単位の長さ [m]（単位 × 縮尺） */
export function flattenDocument(doc: DxfDocument, metersPerUnit: number): FlattenResult {
  const ctx: Ctx = { doc, out: { prims: [], texts: [], issues: [] }, count: 0, stopped: false };
  const root: Frame = {
    m: scaleAffine(metersPerUnit),
    parentLayer: null,
    stack: [],
    insertLines: [],
    keyPrefix: '',
  };
  for (const e of doc.entities) flattenEntity(ctx, e, root);
  return ctx.out;
}
