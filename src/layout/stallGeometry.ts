/**
 * 区画の幾何（仕様 §6、設計書 §5.4、DECISIONS Q4）。純粋関数。
 *
 * 区画の幅 W・長さ L、車路の向きに対して角度 θ で駐車するとき：
 *   - 車路に直交する方向の奥行き      D = L·sinθ + W·cosθ
 *   - 車路に沿った方向の区画のピッチ  P = W / sinθ
 *   - 区画の形は、前辺の幅 P・奥行き D の平行四辺形（W × L の長方形をちょうど含む。Q4）
 *   - 平行四辺形の前辺と後辺の横ずれ  shear = D·cotθ（列の端の張り出し）
 *   - 仕様の「三角形の欠け」L·cosθ は参考値として残す（triangleLossSpec）
 */

import type { Standards } from '../config/standards';
import type { Ring, StallAngle, StallKind } from '../domain/types';
import { ensureCCW } from '../geo/polygon';
import { degToRad } from '../geo/vec';

export interface StallDims {
  /** 区画の幅 W [m] */
  W: number;
  /** 区画の長さ L [m] */
  L: number;
  /** 駐車角度 θ [deg] */
  angleDeg: StallAngle;
  /** 車路に直交する方向の奥行き D = L·sinθ + W·cosθ */
  D: number;
  /** 車路に沿った方向のピッチ P = W / sinθ */
  P: number;
  /** 平行四辺形の前辺と後辺の横ずれ D·cotθ（列の端の張り出し） */
  shear: number;
  /** cotθ（奥行き 1m あたりの横ずれ） */
  cot: number;
  /** 仕様 §6 の「列の端の三角形の欠け」L·cosθ（参考値。Q4） */
  triangleLossSpec: number;
}

/** θ = 90° のとき cos を 0 にそろえる（浮動小数点の誤差で 6e-17 などになるのを避ける） */
function trig(angleDeg: StallAngle): { sin: number; cos: number } {
  if (angleDeg === 90) return { sin: 1, cos: 0 };
  const r = degToRad(angleDeg);
  return { sin: Math.sin(r), cos: Math.cos(r) };
}

export function stallDims(kind: StallKind, angleDeg: StallAngle, std: Standards): StallDims {
  const { w: W, l: L } = std.stall[kind];
  const { sin, cos } = trig(angleDeg);
  const D = L * sin + W * cos;
  const cot = cos / sin;
  return {
    W,
    L,
    angleDeg,
    D,
    P: W / sin,
    shear: D * cot,
    cot,
    triangleLossSpec: L * cos,
  };
}

/** 駐車角度ごとの主車路の幅と通行方式（DECISIONS Q11：角度付きは一方通行） */
export function mainAisleSpec(
  angleDeg: StallAngle,
  std: Standards,
): { widthM: number; oneWay: boolean } {
  if (angleDeg === 90) return { widthM: std.aisleWidth[90].twoWay, oneWay: false };
  return { widthM: std.aisleWidth[angleDeg].oneWay, oneWay: true };
}

/**
 * 横断車路の幅と通行方式（DECISIONS Q1、M3 の確認）。
 *   - 90° の案（主車路が両面通行）：両面通行。幅は aisleWidth[90].twoWay
 *   - 角度付きの案（主車路が一方通行で交互の向き）：横断車路は一方通行のループの一部なので、
 *     一方通行。幅は主車路と同じ aisleWidth[θ].oneWay（M4 の確認。θ は駐車角度）
 */
export function crossAisleSpec(
  angleDeg: StallAngle,
  std: Standards,
): { widthM: number; oneWay: boolean } {
  if (angleDeg === 90) return { widthM: std.aisleWidth[90].twoWay, oneWay: false };
  return { widthM: std.aisleWidth[angleDeg].oneWay, oneWay: true };
}

/** 1 台あたりの理論最小面積 P × (D + 車路の幅 / 2)（枝刈りの上限の計算に使う。設計書 §5.4） */
export function minAreaPerStall(angleDeg: StallAngle, std: Standards): number {
  const d = stallDims('standard', angleDeg, std);
  return d.P * (d.D + mainAisleSpec(angleDeg, std).widthM / 2);
}

/**
 * 列の座標系（x が車路の向き、y が車路に直交する向き）での区画の平行四辺形。
 *
 * @param x0     前辺の左端の x
 * @param yFront 前辺（車路に接する辺）の y
 * @param yBack  後辺の y（列の帯の反対側）
 * @param slope  奥へ 1m 進むときの x のずれ（dx/dy）。±cotθ
 * @param P      前辺の幅
 * @returns 反時計回りの 4 頂点
 */
export function stallPolygon(
  x0: number,
  yFront: number,
  yBack: number,
  slope: number,
  P: number,
): Ring {
  const dx = slope * (yBack - yFront);
  return ensureCCW([
    { x: x0, y: yFront },
    { x: x0 + P, y: yFront },
    { x: x0 + P + dx, y: yBack },
    { x: x0 + dx, y: yBack },
  ]);
}
