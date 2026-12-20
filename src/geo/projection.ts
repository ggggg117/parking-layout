/**
 * WGS84（経緯度）⇔ 平面直角座標系（JGD2011、EPSG:6669〜6687）の変換と、系番号の判定。
 *
 * - 座標の規約：x = 東方向、y = 北方向（測量の X/Y とは逆）。単位は m。
 * - WGS84 と JGD2011 は同一とみなす（+towgs84=0,0,0,0,0,0,0）。
 * - 系番号は、敷地の重心がある都道府県（北海道は市町村）で決める（DECISIONS Q8）。
 *   都道府県・市町村は国土地理院の逆ジオコーダで取得し、接続できなければ原点が最も近い系を仮に選ぶ。
 */

import proj4 from 'proj4';
import type { PlaneZone, Ring } from '../domain/types';
import type { Vec2 } from './vec';
import { hokkaidoZone } from './hokkaidoZones';

export type LngLat = [lng: number, lat: number];

export const ZONES: readonly PlaneZone[] = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
];

export const ZONE_ROMAN: Readonly<Record<PlaneZone, string>> = {
  1: 'I',
  2: 'II',
  3: 'III',
  4: 'IV',
  5: 'V',
  6: 'VI',
  7: 'VII',
  8: 'VIII',
  9: 'IX',
  10: 'X',
  11: 'XI',
  12: 'XII',
  13: 'XIII',
  14: 'XIV',
  15: 'XV',
  16: 'XVI',
  17: 'XVII',
  18: 'XVIII',
  19: 'XIX',
};

/**
 * 各系の原点（度）。出典：平面直角座標系（平成14年国土交通省告示第9号）。
 * EPSG データベース（PROJ 9.8.1 / pyproj 3.8.0）の値と一致することを
 * tests/unit/projection.test.ts で確認している。
 */
export const ZONE_ORIGIN: Readonly<Record<PlaneZone, { lat0: number; lon0: number }>> = {
  1: { lat0: 33, lon0: 129 + 30 / 60 },
  2: { lat0: 33, lon0: 131 },
  3: { lat0: 36, lon0: 132 + 10 / 60 },
  4: { lat0: 33, lon0: 133 + 30 / 60 },
  5: { lat0: 36, lon0: 134 + 20 / 60 },
  6: { lat0: 36, lon0: 136 },
  7: { lat0: 36, lon0: 137 + 10 / 60 },
  8: { lat0: 36, lon0: 138 + 30 / 60 },
  9: { lat0: 36, lon0: 139 + 50 / 60 },
  10: { lat0: 40, lon0: 140 + 50 / 60 },
  11: { lat0: 44, lon0: 140 + 15 / 60 },
  12: { lat0: 44, lon0: 142 + 15 / 60 },
  13: { lat0: 44, lon0: 144 + 15 / 60 },
  14: { lat0: 26, lon0: 142 },
  15: { lat0: 26, lon0: 127 + 30 / 60 },
  16: { lat0: 26, lon0: 124 },
  17: { lat0: 26, lon0: 131 },
  18: { lat0: 20, lon0: 136 },
  19: { lat0: 26, lon0: 154 },
};

/** 平面直角座標系の縮尺係数（原点上） */
export const ZONE_SCALE_FACTOR = 0.9999;

export function epsgOfZone(zone: PlaneZone): number {
  return 6668 + zone;
}

export function isPlaneZone(n: number): n is PlaneZone {
  return Number.isInteger(n) && n >= 1 && n <= 19;
}

export function zoneLabel(zone: PlaneZone): string {
  return `${ZONE_ROMAN[zone]}系（EPSG:${epsgOfZone(zone)}）`;
}

export function proj4String(zone: PlaneZone): string {
  const { lat0, lon0 } = ZONE_ORIGIN[zone];
  return (
    `+proj=tmerc +lat_0=${lat0} +lon_0=${lon0} +k=${ZONE_SCALE_FACTOR} +x_0=0 +y_0=0 ` +
    '+ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs'
  );
}

const WGS84 = 'EPSG:4326';
const converters = new Map<PlaneZone, proj4.Converter>();

function converter(zone: PlaneZone): proj4.Converter {
  let c = converters.get(zone);
  if (!c) {
    const name = `EPSG:${epsgOfZone(zone)}`;
    proj4.defs(name, proj4String(zone));
    c = proj4(WGS84, name);
    converters.set(zone, c);
  }
  return c;
}

/** 経緯度 → 平面直角座標（x = 東、y = 北） */
export function toPlane(lngLat: LngLat, zone: PlaneZone): Vec2 {
  const [x, y] = converter(zone).forward([lngLat[0], lngLat[1]]);
  return { x: x as number, y: y as number };
}

/** 平面直角座標（x = 東、y = 北） → 経緯度 */
export function toLngLat(v: Vec2, zone: PlaneZone): LngLat {
  const [lng, lat] = converter(zone).inverse([v.x, v.y]);
  return [lng as number, lat as number];
}

/**
 * 子午線収差：点 v での真北の向きの、座標北（+y）からの角度 [deg]。東回り（時計回り）を正とする。
 * 系の原点の経線より東では負（真北は座標北より西）、西では正。大きさはおよそ Δλ·sin φ
 * （PDF の方位記号に使う。DECISIONS Q13-4）
 */
export function meridianConvergenceDeg(v: Vec2, zone: PlaneZone): number {
  const [lng, lat] = toLngLat(v, zone);
  const n = toPlane([lng, lat + 1e-4], zone);
  return (Math.atan2(n.x - v.x, n.y - v.y) * 180) / Math.PI;
}

export function ringToPlane(ring: readonly LngLat[], zone: PlaneZone): Ring {
  return ring.map((p) => toPlane(p, zone));
}

export function ringToLngLat(ring: Ring, zone: PlaneZone): LngLat[] {
  return ring.map((v) => toLngLat(v, zone));
}

/** ある系の平面座標を、別の系の平面座標に変換し直す（系番号を手動で変えたとき） */
export function reprojectRing(ring: Ring, from: PlaneZone, to: PlaneZone): Ring {
  if (from === to) return ring.map((v) => ({ ...v }));
  return ring.map((v) => toPlane(toLngLat(v, from), to));
}

// ---------------------------------------------------------------------------
// 系番号の判定
// ---------------------------------------------------------------------------

/**
 * 都道府県コード → 系番号。複数の系にまたがる北海道（01）・東京都（13）・鹿児島県（46）・
 * 沖縄県（47）は zoneFromLocation で個別に判定するため、ここには入れない。
 * 出典：平面直角座標系（平成14年国土交通省告示第9号）。TODO: 要原典確認
 */
export const PREF_ZONE: Readonly<Record<string, PlaneZone>> = {
  '02': 10, // 青森県
  '03': 10, // 岩手県
  '04': 10, // 宮城県
  '05': 10, // 秋田県
  '06': 10, // 山形県
  '07': 9, // 福島県
  '08': 9, // 茨城県
  '09': 9, // 栃木県
  '10': 9, // 群馬県
  '11': 9, // 埼玉県
  '12': 9, // 千葉県
  '14': 9, // 神奈川県
  '15': 8, // 新潟県
  '16': 7, // 富山県
  '17': 7, // 石川県
  '18': 6, // 福井県
  '19': 8, // 山梨県
  '20': 8, // 長野県
  '21': 7, // 岐阜県
  '22': 8, // 静岡県
  '23': 7, // 愛知県
  '24': 6, // 三重県
  '25': 6, // 滋賀県
  '26': 6, // 京都府
  '27': 6, // 大阪府
  '28': 5, // 兵庫県
  '29': 6, // 奈良県
  '30': 6, // 和歌山県
  '31': 5, // 鳥取県
  '32': 3, // 島根県
  '33': 5, // 岡山県
  '34': 3, // 広島県
  '35': 3, // 山口県
  '36': 4, // 徳島県
  '37': 4, // 香川県
  '38': 4, // 愛媛県
  '39': 4, // 高知県
  '40': 2, // 福岡県
  '41': 2, // 佐賀県
  '42': 1, // 長崎県
  '43': 2, // 熊本県
  '44': 2, // 大分県
  '45': 2, // 宮崎県
};

/** 東京都：北緯 28° より南は経度で XVIII・XIV・XIX に分かれる */
function tokyoZone(lng: number, lat: number): PlaneZone {
  if (lat >= 28) return 9;
  if (lng < 140.5) return 18; // 沖ノ鳥島
  if (lng < 143) return 14; // 小笠原諸島
  return 19; // 南鳥島
}

/** 沖縄県：経度で XVI・XV・XVII に分かれる */
function okinawaZone(lng: number): PlaneZone {
  if (lng < 126) return 16;
  if (lng < 130) return 15;
  return 17;
}

/**
 * 鹿児島県：北緯 27°〜32°、東経 128°18′〜130°（奄美群島は 130°13′ まで）の島しょ部は I 系、
 * それ以外は II 系。本土は東経 130° より東にあるため、経緯度の範囲だけで判定できる。
 */
function kagoshimaZone(lng: number, lat: number): PlaneZone {
  const west = 128 + 18 / 60;
  const inBox = lat >= 27 && lat <= 32 && lng >= west;
  if (inBox && lng <= 130) return 1;
  const amami = lat >= 27 && lat < 28.8 && lng >= west && lng <= 130 + 13 / 60;
  if (amami) return 1;
  return 2;
}

/** 地方公共団体コードを 5 桁にそろえる（逆ジオコーダは先頭の 0 を落とすことがある） */
export function normalizeMuniCd(muniCd: string): string | null {
  const digits = muniCd.trim();
  if (!/^\d{4,5}$/.test(digits)) return null;
  return digits.padStart(5, '0');
}

/**
 * 都道府県コード（2 桁）・地方公共団体コード（5 桁）・経緯度から系番号を決める。
 * 判定できない場合は null。
 */
export function zoneFromLocation(
  prefCode: string,
  muniCd: string | null,
  lng: number,
  lat: number,
): PlaneZone | null {
  switch (prefCode) {
    case '01':
      return muniCd ? hokkaidoZone(muniCd) : 12;
    case '13':
      return tokyoZone(lng, lat);
    case '46':
      return kagoshimaZone(lng, lat);
    case '47':
      return okinawaZone(lng);
    default:
      return PREF_ZONE[prefCode] ?? null;
  }
}

/** 原点が最も近い系（逆ジオコーダに接続できないときの仮の判定。系の境界付近では誤る） */
export function nearestZoneByOrigin(lng: number, lat: number): PlaneZone {
  let best: PlaneZone = 9;
  let bestD = Number.POSITIVE_INFINITY;
  for (const z of ZONES) {
    const { lat0, lon0 } = ZONE_ORIGIN[z];
    const k = Math.cos((((lat + lat0) / 2) * Math.PI) / 180);
    const d = Math.hypot((lng - lon0) * k, lat - lat0);
    if (d < bestD) {
      bestD = d;
      best = z;
    }
  }
  return best;
}

export const GSI_REVERSE_GEOCODER_URL =
  'https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress';

export function gsiReverseGeocoderUrl(lng: number, lat: number): string {
  return `${GSI_REVERSE_GEOCODER_URL}?lat=${lat.toFixed(7)}&lon=${lng.toFixed(7)}`;
}

/** 逆ジオコーダの応答から地方公共団体コード（5 桁）を取り出す。取り出せなければ null */
export function parseGsiReverseGeocode(json: unknown): string | null {
  if (typeof json !== 'object' || json === null) return null;
  const results = (json as { results?: unknown }).results;
  if (typeof results !== 'object' || results === null) return null;
  const muniCd = (results as { muniCd?: unknown }).muniCd;
  if (typeof muniCd !== 'string') return null;
  return normalizeMuniCd(muniCd);
}

export interface ZoneDetection {
  zone: PlaneZone;
  source: 'api' | 'fallback';
  prefCode?: string;
  muniCd?: string;
  /** fallback になった理由 */
  reason?: string;
}

export type FetchJson = (url: string, signal: AbortSignal) => Promise<unknown>;

const defaultFetchJson: FetchJson = async (url, signal) => {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json() as Promise<unknown>;
};

/**
 * 経緯度から系番号を判定する。逆ジオコーダに接続できない・判定できない場合は、
 * 原点が最も近い系を返し source = 'fallback' とする（UI で ZONE_AUTO_FALLBACK の警告を出す）。
 */
export async function detectZone(
  lngLat: LngLat,
  options: { fetchJson?: FetchJson; timeoutMs?: number } = {},
): Promise<ZoneDetection> {
  const [lng, lat] = lngLat;
  const fetchJson = options.fetchJson ?? defaultFetchJson;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 5000);
  const fallback = (reason: string): ZoneDetection => ({
    zone: nearestZoneByOrigin(lng, lat),
    source: 'fallback',
    reason,
  });
  try {
    const json = await fetchJson(gsiReverseGeocoderUrl(lng, lat), controller.signal);
    const muniCd = parseGsiReverseGeocode(json);
    if (!muniCd) return fallback('逆ジオコーダが市区町村を返しませんでした（国外・海上など）');
    const prefCode = muniCd.slice(0, 2);
    const zone = zoneFromLocation(prefCode, muniCd, lng, lat);
    if (zone === null) return fallback(`都道府県コード ${prefCode} に対応する系がありません`);
    return { zone, source: 'api', prefCode, muniCd };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return fallback(`逆ジオコーダに接続できませんでした（${msg}）`);
  } finally {
    clearTimeout(timer);
  }
}
