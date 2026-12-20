/**
 * ベクトル演算と許容誤差の定数。
 *
 * 座標の規約：x = 東方向、y = 北方向（測量の X/Y とは逆）。単位は m。
 * 浮動小数点の値を === で比較しないこと。nearlyEqual などのヘルパーを使う。
 */

export type Vec2 = { x: number; y: number };

/** 長さの許容誤差：1mm */
export const EPS_M = 1e-3;
/** 浮動小数点の誤差だけを許す長さの許容誤差 [m]（区画と車路の重なりの判定などに使う） */
export const EPS_GEOM_M = 1e-6;
/** 重なりとみなす面積の下限 [m²]（仕様 10.2） */
export const EPS_AREA_M2 = 1e-4;
/** 角度の許容誤差 [deg] */
export const EPS_ANGLE_DEG = 1e-6;
/** clipper2 に渡すときのスケール（m → mm 整数） */
export const MM_PER_M = 1000;

export function nearlyEqual(a: number, b: number, eps: number = EPS_M): boolean {
  return Math.abs(a - b) <= eps;
}

export function vec(x: number, y: number): Vec2 {
  return { x, y };
}

export function add(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x + b.x, y: a.y + b.y };
}

export function sub(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x - b.x, y: a.y - b.y };
}

export function scale(a: Vec2, k: number): Vec2 {
  return { x: a.x * k, y: a.y * k };
}

export function dot(a: Vec2, b: Vec2): number {
  return a.x * b.x + a.y * b.y;
}

/** 2 次元の外積（z 成分） */
export function cross(a: Vec2, b: Vec2): number {
  return a.x * b.y - a.y * b.x;
}

export function length(a: Vec2): number {
  return Math.hypot(a.x, a.y);
}

export function distance(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function normalize(a: Vec2): Vec2 {
  const len = length(a);
  if (len <= Number.EPSILON) return { x: 0, y: 0 };
  return { x: a.x / len, y: a.y / len };
}

/** 原点まわりに反時計回りに deg 度回転する */
export function rotate(a: Vec2, deg: number): Vec2 {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return { x: a.x * c - a.y * s, y: a.x * s + a.y * c };
}

export function nearlyEqualVec(a: Vec2, b: Vec2, eps: number = EPS_M): boolean {
  return distance(a, b) <= eps;
}

export function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function radToDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

/** 角度を [0, 360) に正規化する */
export function normalizeDeg360(deg: number): number {
  const r = deg % 360;
  return r < 0 ? r + 360 : r;
}

/** 軸の角度を [0, 180) に正規化する（軸は向きを持たない） */
export function normalizeAxisDeg(deg: number): number {
  const r = deg % 180;
  return r < 0 ? r + 180 : r;
}

/** 2 本の軸のなす角 [0, 90]（180° の剰余で比較） */
export function axisAngleDiffDeg(a: number, b: number): number {
  const d = Math.abs(normalizeAxisDeg(a) - normalizeAxisDeg(b));
  return Math.min(d, 180 - d);
}
