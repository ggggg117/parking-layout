/**
 * clipper2 のラッパーと多角形のユーティリティ。
 *
 * - clipper2 には「ローカル座標（平面直角座標 − ローカル原点）× 1000 を整数に丸めたもの」を渡す（mm 単位）。
 *   平面直角座標のままだと値が 10⁸ mm 台になり、64bit 整数を Number で扱う JavaScript の実装では
 *   外積が 2⁵³ を超えうるため（設計書 §4.1、R4）。
 * - 外周は反時計回り（CCW）、穴は時計回り（CW）。y 軸は北向き（上向き）。
 * - React・DOM・Worker には依存しない純粋関数だけを置く。
 *
 * ライブラリ：clipper2-ts 3.0.1（バージョン固定）。仕様の clipper2-js 1.2.4 はオフセットと
 * PolyTree に移植時の不具合があるため差し替えた（docs/DECISIONS.md M1-2、docs/M1_report.md 7.1）。
 */

import {
  Clipper,
  Clipper64,
  ClipType,
  EndType,
  FillRule,
  JoinType,
  PolyTree64,
  type Path64,
  type Paths64,
  type PolyPath64,
} from 'clipper2-ts';
import type { PolygonM, Ring } from '../domain/types';
import { EPS_M, MM_PER_M, cross, distance, sub, type Vec2 } from './vec';

export type { Path64, Paths64 };

// ---------------------------------------------------------------------------
// ローカル座標フレーム（m の浮動小数点 ⇔ mm の整数）
// ---------------------------------------------------------------------------

export class LocalFrame {
  readonly origin: Vec2;

  constructor(origin: Vec2) {
    this.origin = { x: origin.x, y: origin.y };
  }

  /** 与えた頂点群の外接矩形の左下を 1m 単位に切り捨てた点を原点にする */
  static fromRings(rings: readonly Ring[]): LocalFrame {
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    for (const r of rings) {
      for (const v of r) {
        if (v.x < minX) minX = v.x;
        if (v.y < minY) minY = v.y;
      }
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY)) return new LocalFrame({ x: 0, y: 0 });
    return new LocalFrame({ x: Math.floor(minX), y: Math.floor(minY) });
  }

  toIntX(x: number): number {
    return Math.round((x - this.origin.x) * MM_PER_M);
  }

  toIntY(y: number): number {
    return Math.round((y - this.origin.y) * MM_PER_M);
  }

  fromInt(p: { x: number; y: number }): Vec2 {
    return { x: p.x / MM_PER_M + this.origin.x, y: p.y / MM_PER_M + this.origin.y };
  }

  ringToPath(ring: Ring): Path64 {
    return ring.map((v) => ({ x: this.toIntX(v.x), y: this.toIntY(v.y) }));
  }

  pathToRing(path: Path64): Ring {
    return path.map((p) => this.fromInt(p));
  }

  polygonToPaths(poly: PolygonM): Paths64 {
    return [
      this.ringToPath(ensureCCW(poly.outer)),
      ...poly.holes.map((h) => this.ringToPath(ensureCW(h))),
    ];
  }

  /** 複数の多角形（穴を含む）をまとめて Paths64 にする */
  polygonsToPaths(polys: readonly PolygonM[]): Paths64 {
    return polys.flatMap((p) => this.polygonToPaths(p));
  }

  ringsToPaths(rings: readonly Ring[]): Paths64 {
    return rings.map((r) => this.ringToPath(r));
  }

  islandToPolygon(island: IntIsland): PolygonM {
    return {
      outer: this.pathToRing(island.outer),
      holes: island.holes.map((h) => this.pathToRing(h)),
    };
  }
}

// ---------------------------------------------------------------------------
// clipper2 の演算（引数・戻り値は mm 整数の Paths64）
// ---------------------------------------------------------------------------

export type JoinKind = 'miter' | 'square' | 'round';

const JOIN: Record<JoinKind, JoinType> = {
  miter: JoinType.Miter,
  square: JoinType.Square,
  round: JoinType.Round,
};

/** 留め継ぎ（miter）の上限。直角の角はそのまま残り、鋭い角だけ面取りされる */
export const MITER_LIMIT = 2;

export function union(a: Paths64, b?: Paths64): Paths64 {
  return b === undefined
    ? Clipper.union(a, FillRule.NonZero)
    : Clipper.union(a, b, FillRule.NonZero);
}

export function difference(a: Paths64, b: Paths64): Paths64 {
  if (b.length === 0) return union(a);
  return Clipper.difference(a, b, FillRule.NonZero);
}

export function intersect(a: Paths64, b: Paths64): Paths64 {
  return Clipper.intersect(a, b, FillRule.NonZero);
}

/**
 * 多角形を deltaM [m] だけ外側（負なら内側）にオフセットする。
 * 留め継ぎ（miter）なので、凸の角（建物の角、敷地の出隅）は直角のまま残る。
 * 内側へのオフセットでは、入隅（内角 > 180°）も直角の角になる。正確な「距離 deltaM 以内を削る」
 * （入隅は円弧）よりも、入隅の近くを (1 − π/4)·deltaM² だけ多く削るので、安全側になる。
 */
export function offset(paths: Paths64, deltaM: number, join: JoinKind = 'miter'): Paths64 {
  if (paths.length === 0) return [];
  if (Math.abs(deltaM) * MM_PER_M < 0.5) return union(paths);
  return Clipper.inflatePaths(paths, deltaM * MM_PER_M, JOIN[join], EndType.Polygon, MITER_LIMIT);
}

/** 面積 [m²]（外周は正、穴は負として合計する） */
export function areaM2(paths: Paths64): number {
  return Clipper.areaPaths(paths) / (MM_PER_M * MM_PER_M);
}

/** 外周 1 つとその穴の組（mm 整数） */
export interface IntIsland {
  outer: Path64;
  holes: Path64[];
}

/** 多角形の集合を「外周 + 穴」の島に分ける。穴の中にある島も 1 つの島として取り出す */
export function splitIslands(paths: Paths64): IntIsland[] {
  const tree = new PolyTree64();
  const c = new Clipper64();
  c.addSubject(paths);
  c.execute(ClipType.Union, FillRule.NonZero, tree);
  const out: IntIsland[] = [];
  const visitOuter = (node: PolyPath64): void => {
    if (!node.poly) return;
    const island: IntIsland = { outer: node.poly, holes: [] };
    for (let i = 0; i < node.count; i++) {
      const hole = node.child(i);
      if (hole.poly) island.holes.push(hole.poly);
      for (let j = 0; j < hole.count; j++) visitOuter(hole.child(j));
    }
    out.push(island);
  };
  for (let i = 0; i < tree.count; i++) visitOuter(tree.child(i));
  return out;
}

export function islandAreaM2(island: IntIsland): number {
  let a = Clipper.area(island.outer);
  for (const h of island.holes) a += Clipper.area(h);
  return a / (MM_PER_M * MM_PER_M);
}

export function islandToPaths(island: IntIsland): Paths64 {
  return [island.outer, ...island.holes];
}

/** 面積が minAreaM2 未満の島を捨てる */
export function dropFragments(islands: IntIsland[], minAreaM2: number): IntIsland[] {
  return islands.filter((is) => islandAreaM2(is) >= minAreaM2);
}

// ---------------------------------------------------------------------------
// 頂点列（m の浮動小数点）のユーティリティ
// ---------------------------------------------------------------------------

/** 符号付き面積 [m²]。反時計回りなら正 */
export function signedArea(ring: Ring): number {
  let s = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i] as Vec2;
    const b = ring[(i + 1) % n] as Vec2;
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

/** 多角形（穴を含む）の面積 [m²] */
export function polygonArea(poly: PolygonM): number {
  let a = Math.abs(signedArea(poly.outer));
  for (const h of poly.holes) a -= Math.abs(signedArea(h));
  return a;
}

export function ensureCCW(ring: Ring): Ring {
  return signedArea(ring) < 0 ? [...ring].reverse() : [...ring];
}

export function ensureCW(ring: Ring): Ring {
  return signedArea(ring) > 0 ? [...ring].reverse() : [...ring];
}

/** 辺 i（頂点 i → 頂点 i+1）の長さ [m] */
export function edgeLengths(ring: Ring): number[] {
  const n = ring.length;
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(distance(ring[i] as Vec2, ring[(i + 1) % n] as Vec2));
  return out;
}

export function perimeter(ring: Ring): number {
  return edgeLengths(ring).reduce((s, l) => s + l, 0);
}

/**
 * 各頂点の内角 [deg]（0〜360）。頂点列の向きによらず、多角形の内側で測る。
 * 退化した頂点（隣の頂点と重なる）は NaN。
 */
export function interiorAnglesDeg(ring: Ring): number[] {
  const n = ring.length;
  const ccw = signedArea(ring) >= 0;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const prev = ring[(i - 1 + n) % n] as Vec2;
    const cur = ring[i] as Vec2;
    const next = ring[(i + 1) % n] as Vec2;
    const a = sub(prev, cur);
    const b = sub(next, cur);
    if (Math.hypot(a.x, a.y) < EPS_M || Math.hypot(b.x, b.y) < EPS_M) {
      out.push(Number.NaN);
      continue;
    }
    // b から a へ反時計回りに測った角度。CCW の多角形ではこれが内角になる
    let ang = (Math.atan2(cross(b, a), b.x * a.x + b.y * a.y) * 180) / Math.PI;
    if (ang < 0) ang += 360;
    out.push(ccw ? ang : 360 - ang);
  }
  return out;
}

/** 辺 i の方位角 [deg]（北から時計回り、0〜360） */
export function edgeBearingsDeg(ring: Ring): number[] {
  const n = ring.length;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = ring[i] as Vec2;
    const b = ring[(i + 1) % n] as Vec2;
    let deg = (Math.atan2(b.x - a.x, b.y - a.y) * 180) / Math.PI;
    if (deg < 0) deg += 360;
    out.push(deg);
  }
  return out;
}

/** 多角形の重心（面積重心）。面積がほぼ 0 なら頂点の平均 */
export function ringCentroid(ring: Ring): Vec2 {
  const n = ring.length;
  if (n === 0) return { x: 0, y: 0 };
  const o = ring[0] as Vec2; // 桁落ちを避けるため最初の頂点を基準にする
  let a2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++) {
    const p = sub(ring[i] as Vec2, o);
    const q = sub(ring[(i + 1) % n] as Vec2, o);
    const c = p.x * q.y - q.x * p.y;
    a2 += c;
    cx += (p.x + q.x) * c;
    cy += (p.y + q.y) * c;
  }
  if (Math.abs(a2) < 1e-12) {
    const sx = ring.reduce((s, v) => s + v.x, 0) / n;
    const sy = ring.reduce((s, v) => s + v.y, 0) / n;
    return { x: sx, y: sy };
  }
  return { x: o.x + cx / (3 * a2), y: o.y + cy / (3 * a2) };
}

/** 線分 ab と cd が、端点以外の点で交差するか（端点の接触と一直線上の重なりは除く） */
export function segmentsProperlyIntersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const d1 = cross(sub(b, a), sub(c, a));
  const d2 = cross(sub(b, a), sub(d, a));
  const d3 = cross(sub(d, c), sub(a, c));
  const d4 = cross(sub(d, c), sub(b, c));
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/** 自己交差のない単純な多角形か（隣り合わない辺どうしが交差しないか） */
export function isSimpleRing(ring: Ring): boolean {
  const n = ring.length;
  if (n < 3) return false;
  for (let i = 0; i < n; i++) {
    const a = ring[i] as Vec2;
    const b = ring[(i + 1) % n] as Vec2;
    if (distance(a, b) < EPS_M) return false;
    for (let j = i + 1; j < n; j++) {
      if (j === i || (j + 1) % n === i || (i + 1) % n === j) continue;
      const c = ring[j] as Vec2;
      const d = ring[(j + 1) % n] as Vec2;
      if (segmentsProperlyIntersect(a, b, c, d)) return false;
    }
  }
  return Math.abs(signedArea(ring)) > EPS_M * EPS_M;
}

/** 点が頂点列の内側にあるか（偶奇規則。境界上の点の扱いは不定） */
export function pointInRing(p: Vec2, ring: Ring): boolean {
  let inside = false;
  const n = ring.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = ring[i] as Vec2;
    const b = ring[j] as Vec2;
    if (a.y > p.y !== b.y > p.y) {
      const x = ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x;
      if (p.x < x) inside = !inside;
    }
  }
  return inside;
}

/** 点が多角形（穴を除く）の内側にあるか */
export function pointInPolygon(p: Vec2, poly: PolygonM): boolean {
  if (!pointInRing(p, poly.outer)) return false;
  for (const h of poly.holes) if (pointInRing(p, h)) return false;
  return true;
}

/** 凸多角形か（頂点がすべて同じ向きに曲がるか） */
export function isConvexRing(ring: Ring): boolean {
  const n = ring.length;
  if (n < 3) return false;
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i] as Vec2;
    const b = ring[(i + 1) % n] as Vec2;
    const c = ring[(i + 2) % n] as Vec2;
    const z = cross(sub(b, a), sub(c, b));
    if (Math.abs(z) < 1e-12) continue;
    const s = z > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return sign !== 0;
}

/**
 * 線分 pq が、凸多角形 ring を tol だけ内側に縮めた領域の内部を通るか（Cyrus–Beck のクリッピング）。
 * ring は凸であること。
 */
export function segmentCrossesConvexInterior(p: Vec2, q: Vec2, ring: Ring, tol: number): boolean {
  const ccwRing = ensureCCW(ring);
  const n = ccwRing.length;
  const d = sub(q, p);
  let tEnter = 0;
  let tExit = 1;
  for (let i = 0; i < n; i++) {
    const a = ccwRing[i] as Vec2;
    const b = ccwRing[(i + 1) % n] as Vec2;
    const e = sub(b, a);
    const len = Math.hypot(e.x, e.y);
    if (len < 1e-12) continue;
    // CCW の多角形の外向き法線
    const nx = e.y / len;
    const ny = -e.x / len;
    // 縮めた領域の内側：n·(x − a) + tol < 0
    const num = nx * (p.x - a.x) + ny * (p.y - a.y) + tol;
    const den = nx * d.x + ny * d.y;
    if (Math.abs(den) < 1e-15) {
      if (num >= 0) return false;
      continue;
    }
    const t = -num / den;
    if (den < 0) {
      if (t > tEnter) tEnter = t;
    } else if (t < tExit) {
      tExit = t;
    }
    if (tEnter >= tExit) return false;
  }
  return (tExit - tEnter) * Math.hypot(d.x, d.y) > 1e-9;
}

/** 点 p から線分 ab までの距離 */
export function pointSegmentDistance(p: Vec2, a: Vec2, b: Vec2): number {
  const ab = sub(b, a);
  const len2 = ab.x * ab.x + ab.y * ab.y;
  if (!(len2 > 0)) return distance(p, a);
  const t = Math.min(1, Math.max(0, ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y) / len2));
  return distance(p, { x: a.x + ab.x * t, y: a.y + ab.y * t });
}

/**
 * 線分 pq が、単純な多角形 ring（凹でもよい）の内部を通るか。境界から tol 以内の部分（辺の上を通る、
 * 頂点に触れる）は内部に数えない。凸なら segmentCrossesConvexInterior と同じ。
 * pq を ring の辺との交点で区切り、区切った各部分の中点が内部（境界から tol より離れた内側）にあるかで決める
 */
export function segmentCrossesRingInterior(p: Vec2, q: Vec2, ring: Ring, tol: number): boolean {
  if (isConvexRing(ring)) return segmentCrossesConvexInterior(p, q, ring, tol);
  const d = sub(q, p);
  const len = Math.hypot(d.x, d.y);
  if (len < 1e-12) return false;
  const ts: number[] = [0, 1];
  const n = ring.length;
  const along = (v: Vec2): number => ((v.x - p.x) * d.x + (v.y - p.y) * d.y) / (len * len);
  for (let i = 0; i < n; i++) {
    const a = ring[i] as Vec2;
    const b = ring[(i + 1) % n] as Vec2;
    const e = sub(b, a);
    const den = cross(d, e);
    if (Math.abs(den) < 1e-15) {
      // 平行：一直線上なら、辺の端点の位置で区切る
      if (Math.abs(cross(d, sub(a, p))) / len <= tol) ts.push(along(a), along(b));
      continue;
    }
    const ap = sub(a, p);
    const t = cross(ap, e) / den;
    const u = cross(ap, d) / den;
    if (u >= -1e-12 && u <= 1 + 1e-12) ts.push(t);
  }
  const sorted = ts.filter((t) => t >= 0 && t <= 1).sort((x, y) => x - y);
  for (let k = 0; k + 1 < sorted.length; k++) {
    const t0 = sorted[k] as number;
    const t1 = sorted[k + 1] as number;
    if ((t1 - t0) * len <= 1e-9) continue;
    const tm = (t0 + t1) / 2;
    const m = { x: p.x + d.x * tm, y: p.y + d.y * tm };
    if (!pointInRing(m, ring)) continue;
    let near = false;
    for (let i = 0; i < n && !near; i++) {
      near = pointSegmentDistance(m, ring[i] as Vec2, ring[(i + 1) % n] as Vec2) <= tol;
    }
    if (!near) return true;
  }
  return false;
}

function forEachEdge(poly: PolygonM, fn: (a: Vec2, b: Vec2) => boolean): boolean {
  for (const r of [poly.outer, ...poly.holes]) {
    const n = r.length;
    for (let i = 0; i < n; i++) {
      if (fn(r[i] as Vec2, r[(i + 1) % n] as Vec2)) return true;
    }
  }
  return false;
}

/**
 * 凸多角形 ring（区画）が、多角形 A の内側に収まるか（許容誤差 tol）。
 *
 * 仕様 7.3 の「4 頂点がすべて A の内側」だけでは、凹形状の切れ込みや区画より小さな穴（柱など）を
 * 見落とすため、次の 2 条件で判定する（承認済みの変更 C1）。
 *   1. A のどの辺も、ring を tol だけ縮めた領域の内部を通らない
 *      （＝ A の境界が区画の内部に入り込んでいない。小さな穴もこれで検出できる）
 *   2. ring の重心が A の内側にある（＝ 区画全体が A の外側ではない）
 * 1 が成り立てば、縮めた区画の内部は A の内側か外側のどちらか一方に丸ごと入るので、2 で決まる。
 * 頂点が A の外に tol 以内だけはみ出すことは許容する。
 */
export function containsConvexRing(A: PolygonM, ring: Ring, tol: number = EPS_M): boolean {
  if (!isConvexRing(ring)) {
    throw new Error('containsConvexRing: ring は凸多角形である必要があります');
  }
  const crosses = forEachEdge(A, (a, b) => segmentCrossesConvexInterior(a, b, ring, tol));
  if (crosses) return false;
  return pointInPolygon(ringCentroid(ring), A);
}

// 別の方法による包含判定（M4 のプロパティテストで containsConvexRing と突き合わせる）は、
// 「ring − offset(A, +tol) が空」で判定する予定（M4 で追加する）。
// 注意：「ring − A の面積が小さい」で判定する方法は使わない。区画の角が 10cm はみ出しても
// はみ出した部分の面積は小さく、収まっていると誤判定するため。

/**
 * 2 つの凸多角形の内部が、tol を超えて重なるか（分離軸の判定）。
 * 辺を接するだけ、または tol 以内の食い込みは重なりとみなさない。
 */
export function convexRingsOverlap(a: Ring, b: Ring, tol: number = EPS_M): boolean {
  for (const ring of [a, b]) {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const p = ring[i] as Vec2;
      const q = ring[(i + 1) % n] as Vec2;
      const ex = q.x - p.x;
      const ey = q.y - p.y;
      const len = Math.hypot(ex, ey);
      if (len < 1e-12) continue;
      const nx = -ey / len;
      const ny = ex / len;
      let aMin = Number.POSITIVE_INFINITY;
      let aMax = Number.NEGATIVE_INFINITY;
      for (const v of a) {
        const d = v.x * nx + v.y * ny;
        if (d < aMin) aMin = d;
        if (d > aMax) aMax = d;
      }
      let bMin = Number.POSITIVE_INFINITY;
      let bMax = Number.NEGATIVE_INFINITY;
      for (const v of b) {
        const d = v.x * nx + v.y * ny;
        if (d < bMin) bMin = d;
        if (d > bMax) bMax = d;
      }
      if (Math.min(aMax, bMax) - Math.max(aMin, bMin) <= tol) return false;
    }
  }
  return true;
}
