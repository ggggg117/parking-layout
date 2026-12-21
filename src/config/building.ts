/**
 * 建物の幾何の決め事（法規の基準値ではない。基準値は standards.ts）。
 */

export interface BuildingGeometryParams {
  /**
   * 歩行帯の面の決め方（DECISIONS M7-B）：外向きの向きが入口の辺（正面）の向きとこの角度以内の辺は正面 [deg]
   */
  frontMaxDeg: number;
  /** 外向きの向きが正面の向きとこの角度以上違う辺は背面 [deg]。その間は左右 */
  backMinDeg: number;
  /** 多角形の歩行帯の凸の角を延ばして交わらせるとき、角からの距離の上限（歩行帯の幅の倍数）。超えたら面取り */
  walkwayMiterLimit: number;
  /**
   * 多角形の歩行帯の輪郭から、ほぼ一直線の頂点を除くときの許容誤差 [m]。
   * clipper に渡すとき mm に丸めるので、丸めでできる小さな折れ（1mm 程度）を除く
   */
  collinearTolM: number;
}

export const BUILDING_GEOMETRY: BuildingGeometryParams = {
  frontMaxDeg: 45,
  backMinDeg: 135,
  walkwayMiterLimit: 2,
  collinearTolM: 0.002,
};
