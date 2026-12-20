/**
 * 座標変換のテスト（仕様 §4 の受け入れ基準）。
 *
 * 参照値 tests/fixtures/projection_ref.json は、proj4js とは独立した実装の pyproj（PROJ）で生成した
 * （scripts/gen_projection_ref.py）。
 */

import { describe, expect, it } from 'vitest';
import ref from '../fixtures/projection_ref.json';
import {
  meridianConvergenceDeg,
  ZONES,
  ZONE_ORIGIN,
  ZONE_SCALE_FACTOR,
  epsgOfZone,
  isPlaneZone,
  reprojectRing,
  toLngLat,
  toPlane,
  type LngLat,
} from '../../src/geo/projection';
import { signedArea } from '../../src/geo/polygon';
import { distance, type Vec2 } from '../../src/geo/vec';
import type { PlaneZone, Ring } from '../../src/domain/types';

/** 受け入れ基準：頂点の誤差 1mm 以下 */
const MAX_VERTEX_ERR_M = 0.001;
/** 受け入れ基準：面積の誤差 0.1% 以下 */
const MAX_AREA_REL_ERR = 0.001;

/** 経緯度の差を、その地点での地表の距離 [m] に換算する（1mm の判定に十分な精度） */
function lngLatErrorM(a: LngLat, b: LngLat): number {
  const latRad = (a[1] * Math.PI) / 180;
  const mPerDegLat = 111_320;
  const dx = (a[0] - b[0]) * mPerDegLat * Math.cos(latRad);
  const dy = (a[1] - b[1]) * mPerDegLat;
  return Math.hypot(dx, dy);
}

function zoneOf(n: number): PlaneZone {
  if (!isPlaneZone(n)) throw new Error(`invalid zone ${n}`);
  return n;
}

describe('系の定義が EPSG データベース（PROJ）と一致する', () => {
  it('19 系すべてが参照値にある', () => {
    expect(ref.zones.map((z) => z.zone)).toEqual([...ZONES]);
  });

  for (const z of ref.zones) {
    it(`${z.zone} 系（EPSG:${z.epsg}）の原点・縮尺係数・楕円体`, () => {
      const zone = zoneOf(z.zone);
      expect(epsgOfZone(zone)).toBe(z.epsg);
      expect(ZONE_ORIGIN[zone].lat0).toBeCloseTo(z.lat0, 9);
      expect(ZONE_ORIGIN[zone].lon0).toBeCloseTo(z.lon0, 9);
      expect(ZONE_SCALE_FACTOR).toBe(z.k);
      expect(z.x0).toBe(0);
      expect(z.y0).toBe(0);
      expect(z.ellps).toBe('GRS80');
    });
  }
});

describe('proj4js の変換結果が PROJ の参照値と 1mm 以内で一致する', () => {
  for (const z of ref.zones) {
    it(`${z.zone} 系：原点から ±130km × ±100km の 9 点`, () => {
      const zone = zoneOf(z.zone);
      for (const p of z.points) {
        const plane = toPlane([p.lon, p.lat], zone);
        expect(distance(plane, { x: p.x, y: p.y })).toBeLessThanOrEqual(MAX_VERTEX_ERR_M);
        const ll = toLngLat({ x: p.x, y: p.y }, zone);
        expect(lngLatErrorM(ll, [p.lon, p.lat])).toBeLessThanOrEqual(MAX_VERTEX_ERR_M);
      }
    });
  }
});

describe('受け入れ基準：100m × 100m の正方形の往復変換', () => {
  for (const z of ref.zones) {
    for (const [si, sq] of z.squares.entries()) {
      const where = si === 0 ? '原点' : '原点から東 130km・北 50km';
      it(`${z.zone} 系・${where}：平面 → WGS84 → 平面`, () => {
        const zone = zoneOf(z.zone);
        const ring: Ring = sq.planeCorners.map((c) => ({ x: c.x, y: c.y }));
        const back = ring.map((v) => toPlane(toLngLat(v, zone), zone));
        const maxErr = Math.max(...ring.map((v, i) => distance(v, back[i] as Vec2)));
        expect(maxErr).toBeLessThanOrEqual(MAX_VERTEX_ERR_M);
        const a0 = signedArea(ring);
        const a1 = signedArea(back);
        expect(Math.abs(a1 - a0) / a0).toBeLessThanOrEqual(MAX_AREA_REL_ERR);
      });

      it(`${z.zone} 系・${where}：WGS84 → 平面 → WGS84`, () => {
        const zone = zoneOf(z.zone);
        const lls: LngLat[] = sq.lonLatCorners.map((c) => [c.lon, c.lat]);
        const plane = lls.map((ll) => toPlane(ll, zone));
        const back = plane.map((v) => toLngLat(v, zone));
        const maxErr = Math.max(...lls.map((ll, i) => lngLatErrorM(ll, back[i] as LngLat)));
        expect(maxErr).toBeLessThanOrEqual(MAX_VERTEX_ERR_M);
        // 平面上の面積は、PROJ で作った正方形の面積（10,000㎡）と 0.1% 以内で一致する
        expect(Math.abs(signedArea(plane) - sq.planeAreaM2) / sq.planeAreaM2).toBeLessThanOrEqual(
          MAX_AREA_REL_ERR,
        );
      });

      it(`${z.zone} 系・${where}：参考値 平面上の面積と楕円体上の面積の差`, () => {
        // DECISIONS Q13-2：合否の基準は往復前後の比較。楕円体上の面積との差は参考値として記録する。
        // 縮尺係数（原点で 0.9999）の影響で ±0.02% 程度になる。
        const rel = (sq.planeAreaM2 - sq.ellipsoidAreaM2) / sq.ellipsoidAreaM2;
        expect(Math.abs(rel)).toBeLessThan(MAX_AREA_REL_ERR);
      });
    }
  }
});

describe('系番号の変更（座標の変換し直し）', () => {
  it('IX 系 → VIII 系 → IX 系で 1mm 以内に戻る', () => {
    const ring: Ring = [
      { x: -12_000, y: -35_000 },
      { x: -11_900, y: -35_000 },
      { x: -11_900, y: -34_900 },
      { x: -12_000, y: -34_900 },
    ];
    const there = reprojectRing(ring, 9, 8);
    const back = reprojectRing(there, 8, 9);
    for (const [i, v] of ring.entries()) {
      expect(distance(v, back[i] as Vec2)).toBeLessThanOrEqual(MAX_VERTEX_ERR_M);
    }
    // 別の系では座標の値そのものが大きく変わる
    expect(distance(ring[0] as Vec2, there[0] as Vec2)).toBeGreaterThan(1000);
  });

  it('同じ系なら座標は変わらない（コピーを返す）', () => {
    const ring: Ring = [{ x: 1, y: 2 }];
    const out = reprojectRing(ring, 9, 9);
    expect(out).toEqual(ring);
    expect(out[0]).not.toBe(ring[0]);
  });
});

describe('子午線収差（PDF の方位記号）', () => {
  it('系の原点の経線上では 0、東では負（真北は座標北より西）、西では正。大きさは Δλ·sin φ に近い', () => {
    const at = (lng: number, lat: number): number =>
      meridianConvergenceDeg(toPlane([lng, lat], 9), 9);
    // IX 系の原点：東経 139°50′、北緯 36°
    expect(at(139 + 50 / 60, 36)).toBeCloseTo(0, 6);
    const east = at(140.12, 35.61);
    const west = at(139.5, 35.61);
    expect(east).toBeLessThan(0);
    expect(west).toBeGreaterThan(0);
    const approx = (lng: number, lat: number): number =>
      (lng - (139 + 50 / 60)) * Math.sin((lat * Math.PI) / 180);
    expect(-east).toBeCloseTo(approx(140.12, 35.61), 2);
    expect(-west).toBeCloseTo(approx(139.5, 35.61), 2);
  });
});
