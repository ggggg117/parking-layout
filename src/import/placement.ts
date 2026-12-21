/**
 * 取り込む図形を平面直角座標に置く（設計書 M7 §6、DECISIONS M7-G）。純粋関数。
 *
 *   - 平面直角座標の図面：そのまま置く（図面の x = 東、y = 北）。「X・Y を入れ替える」なら x と y を入れ替える
 *     （測量の X（北）・Y（東）の順に書かれた図面。入れ替えると左右が反転するので、向きは反時計回りにそろえる）
 *   - 独自の座標の図面：割り当てた図形の外接矩形の中心を、基準の点（今の敷地の重心、なければ地図の中心）に
 *     移す。回転はしない（地図上での移動・回転・2 点合わせは M7-3）
 *
 * どちらも長さと面積は変わらない（移動と入れ替えだけ）。
 */

import { IMPORT } from '../config/import';
import type { Ring } from '../domain/types';
import { ensureCCW } from '../geo/polygon';
import { distance, type Vec2 } from '../geo/vec';
import { boundsCenter, boundsOf } from './dxf';
import type { DrawingShape } from './dxf/types';

export type CoordMode = 'plane' | 'local';

export interface Placement {
  mode: CoordMode;
  /** 平面直角座標の図面で x と y を入れ替える */
  swapXY: boolean;
  /** 独自の座標の図面の移動量 [m] */
  offset: Vec2;
}

export function placePoint(p: Vec2, pl: Placement): Vec2 {
  if (pl.mode === 'plane') return pl.swapXY ? { x: p.y, y: p.x } : { x: p.x, y: p.y };
  return { x: p.x + pl.offset.x, y: p.y + pl.offset.y };
}

/** 図形を置く（反時計回りにそろえる） */
export function placeRing(ring: Ring, pl: Placement): Ring {
  return ensureCCW(ring.map((p) => placePoint(p, pl)));
}

/** 図形の外接矩形の中心（図面の座標 [m]）。図形がなければ null */
export function shapesCenter(shapes: readonly DrawingShape[]): Vec2 | null {
  const b = boundsOf(shapes.flatMap((s) => s.ring));
  return b ? boundsCenter(b) : null;
}

/** 独自の座標の図面の移動量：図形の中心を anchor に移す */
export function localOffset(shapes: readonly DrawingShape[], anchor: Vec2): Vec2 {
  const c = shapesCenter(shapes) ?? { x: 0, y: 0 };
  return { x: anchor.x - c.x, y: anchor.y - c.y };
}

/** 座標の種類の初期値：図形の中心が原点から IMPORT.planeMinOffsetM 以上なら平面直角座標 */
export function guessCoordMode(shapes: readonly DrawingShape[]): CoordMode {
  const c = shapesCenter(shapes);
  return c && distance(c, { x: 0, y: 0 }) >= IMPORT.planeMinOffsetM ? 'plane' : 'local';
}

/** X・Y の入れ替えを示す理由 */
export type SwapHint = 'out-of-zone' | 'closer-to-reference';

/**
 * 今の置き方（current）と、入れ替えた置き方（swapped）を比べ、入れ替えたほうがよさそうなら理由を返す
 * （DECISIONS M7-G）。どちらも系の原点からの平面直角座標 [m]。reference は今の敷地の重心か地図の中心
 *   - 'out-of-zone'：今の置き方は東西の範囲（IMPORT.zoneMaxEastM）を超え、入れ替えると入る
 *   - 'closer-to-reference'：入れ替えると reference までの距離が IMPORT.swapCloserRatio 倍以下になる
 */
export function swapHint(current: Vec2, swapped: Vec2, reference: Vec2 | null): SwapHint | null {
  const lim = IMPORT.zoneMaxEastM;
  if (Math.abs(current.x) > lim && Math.abs(swapped.x) <= lim) return 'out-of-zone';
  if (reference) {
    const dc = distance(current, reference);
    const ds = distance(swapped, reference);
    if (ds < dc * IMPORT.swapCloserRatio) return 'closer-to-reference';
  }
  return null;
}
