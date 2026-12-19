/**
 * 系番号の判定のテスト（DECISIONS Q8）。
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  detectZone,
  gsiReverseGeocoderUrl,
  nearestZoneByOrigin,
  normalizeMuniCd,
  parseGsiReverseGeocode,
  zoneFromLocation,
} from '../../src/geo/projection';
import { HOKKAIDO_ZONE_XI, HOKKAIDO_ZONE_XIII, hokkaidoZone } from '../../src/geo/hokkaidoZones';

function loadHokkaidoMunis(): Map<string, string> {
  const path = fileURLToPath(new URL('../fixtures/hokkaido_munis.tsv', import.meta.url));
  const map = new Map<string, string>();
  for (const line of readFileSync(path, 'utf-8').split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const [code, name] = line.split('\t');
    if (code && name) map.set(code, name);
  }
  return map;
}

describe('都道府県と経緯度から系番号を決める', () => {
  // [説明, 都道府県コード, 地方公共団体コード, 経度, 緯度, 期待する系]
  const cases: Array<[string, string, string | null, number, number, number]> = [
    ['札幌市中央区', '01', '01101', 141.35, 43.06, 12],
    ['函館市', '01', '01202', 140.73, 41.77, 11],
    ['釧路市', '01', '01206', 144.38, 42.98, 13],
    ['美幌町（オホーツクのうち XIII 系）', '01', '01543', 144.16, 43.83, 13],
    ['遠軽町（オホーツクのうち XII 系）', '01', '01555', 143.53, 44.06, 12],
    ['豊浦町（胆振のうち XI 系）', '01', '01571', 140.71, 42.58, 11],
    ['白老町（胆振のうち XII 系）', '01', '01578', 141.36, 42.55, 12],
    ['北海道で市町村コード不明', '01', null, 141.35, 43.06, 12],
    ['東京都千代田区', '13', '13101', 139.75, 35.69, 9],
    ['八丈島（北緯 28° 以北なので IX 系）', '13', '13401', 139.79, 33.11, 9],
    ['父島（XIV 系）', '13', '13421', 142.19, 27.09, 14],
    ['沖ノ鳥島（XVIII 系）', '13', '13421', 136.08, 20.42, 18],
    ['南鳥島（XIX 系）', '13', '13421', 153.98, 24.28, 19],
    ['那覇市（XV 系）', '47', '47201', 127.68, 26.21, 15],
    ['石垣市（XVI 系）', '47', '47207', 124.16, 24.34, 16],
    ['南大東村（XVII 系）', '47', '47357', 131.23, 25.83, 17],
    ['鹿児島市（II 系）', '46', '46201', 130.56, 31.6, 2],
    ['奄美市（I 系）', '46', '46222', 129.49, 28.38, 1],
    ['喜界町（奄美群島・東経 130° 超でも I 系）', '46', '46529', 130.01, 28.32, 1],
    ['屋久島町（東経 130° より東なので II 系）', '46', '46505', 130.53, 30.35, 2],
    ['甑島（薩摩川内市・I 系の区域内）', '46', '46215', 129.75, 31.75, 1],
    ['長崎市（I 系）', '42', '42201', 129.87, 32.75, 1],
    ['大阪市（VI 系）', '27', '27100', 135.5, 34.69, 6],
    ['広島市（III 系）', '34', '34100', 132.46, 34.39, 3],
    ['高知市（IV 系）', '39', '39201', 133.53, 33.56, 4],
    ['神戸市（V 系）', '28', '28100', 135.18, 34.69, 5],
    ['名古屋市（VII 系）', '23', '23100', 136.91, 35.18, 7],
    ['新潟市（VIII 系）', '15', '15100', 139.02, 37.92, 8],
    ['仙台市（X 系）', '04', '04100', 140.87, 38.27, 10],
  ];
  for (const [name, pref, muni, lng, lat, zone] of cases) {
    it(name, () => {
      expect(zoneFromLocation(pref, muni, lng, lat)).toBe(zone);
    });
  }

  it('存在しない都道府県コードは null', () => {
    expect(zoneFromLocation('99', null, 139, 35)).toBeNull();
  });
});

describe('北海道の市町村表が郵便番号データと一致する', () => {
  const munis = loadHokkaidoMunis();

  it('郵便番号データに北海道の 188 コード（札幌市は 10 区）がある', () => {
    expect(munis.size).toBe(188);
  });

  it('XI 系・XIII 系の表のコードと名称が郵便番号データと一致する（北方領土の 6 村を除く）', () => {
    const northernTerritories = new Set(['01695', '01696', '01697', '01698', '01699', '01700']);
    for (const table of [HOKKAIDO_ZONE_XI, HOKKAIDO_ZONE_XIII]) {
      for (const [code, name] of Object.entries(table)) {
        if (northernTerritories.has(code)) continue;
        const official = munis.get(code);
        expect(official, `${code} ${name}`).toBeDefined();
        expect(official?.endsWith(name), `${code}: ${official} は ${name} で終わる`).toBe(true);
      }
    }
  });

  it('すべての市町村が XI・XII・XIII のいずれかになる', () => {
    const counts = { 11: 0, 12: 0, 13: 0 };
    for (const code of munis.keys()) counts[hokkaidoZone(code) as 11 | 12 | 13]++;
    expect(counts[11]).toBe(Object.keys(HOKKAIDO_ZONE_XI).length);
    expect(counts[13]).toBe(Object.keys(HOKKAIDO_ZONE_XIII).length - 6);
    expect(counts[11] + counts[12] + counts[13]).toBe(188);
  });
});

describe('逆ジオコーダの応答の解釈', () => {
  it('先頭の 0 が落ちたコードを 5 桁にそろえる', () => {
    expect(normalizeMuniCd('1101')).toBe('01101');
    expect(normalizeMuniCd('13101')).toBe('13101');
    expect(normalizeMuniCd('abc')).toBeNull();
    expect(normalizeMuniCd('')).toBeNull();
  });

  it('応答から地方公共団体コードを取り出す', () => {
    expect(parseGsiReverseGeocode({ results: { muniCd: '13101', lv01Nm: '丸の内一丁目' } })).toBe(
      '13101',
    );
    expect(parseGsiReverseGeocode({ results: { muniCd: '1202' } })).toBe('01202');
    expect(parseGsiReverseGeocode({})).toBeNull();
    expect(parseGsiReverseGeocode(null)).toBeNull();
    expect(parseGsiReverseGeocode({ results: { muniCd: 13101 } })).toBeNull();
  });

  it('URL に緯度・経度を入れる', () => {
    expect(gsiReverseGeocoderUrl(139.7671, 35.6812)).toBe(
      'https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?lat=35.6812000&lon=139.7671000',
    );
  });
});

describe('detectZone', () => {
  it('逆ジオコーダが市町村を返せば、その系を使う', async () => {
    const r = await detectZone([140.73, 41.77], {
      fetchJson: async () => ({ results: { muniCd: '1202', lv01Nm: '' } }),
    });
    expect(r).toEqual({ zone: 11, source: 'api', prefCode: '01', muniCd: '01202' });
  });

  it('接続できなければ、原点が最も近い系を仮に選ぶ', async () => {
    const r = await detectZone([139.7671, 35.6812], {
      fetchJson: async () => {
        throw new Error('network down');
      },
    });
    expect(r.source).toBe('fallback');
    expect(r.zone).toBe(9);
    expect(r.reason).toContain('network down');
  });

  it('国外・海上（空の応答）でも仮の系を返す', async () => {
    const r = await detectZone([135.5, 34.69], { fetchJson: async () => ({}) });
    expect(r.source).toBe('fallback');
    expect(r.zone).toBe(6);
  });

  it('タイムアウトしたら仮の系を返す', async () => {
    const r = await detectZone([139.7671, 35.6812], {
      timeoutMs: 10,
      fetchJson: (_url, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    });
    expect(r.source).toBe('fallback');
  });
});

describe('原点が最も近い系（仮の判定）', () => {
  it('主要都市では正しい系になる', () => {
    expect(nearestZoneByOrigin(139.7671, 35.6812)).toBe(9); // 東京
    expect(nearestZoneByOrigin(135.5, 34.69)).toBe(6); // 大阪
    expect(nearestZoneByOrigin(141.35, 43.06)).toBe(12); // 札幌
    expect(nearestZoneByOrigin(127.68, 26.21)).toBe(15); // 那覇
  });
});
