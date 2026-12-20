/**
 * 固定ケース（仕様 10.1）のうち rect 系（M3 の完了条件）。
 * 手計算の過程は tests/fixtures/README.md に書いた。期待値は「1 つの候補（軸の角度・開始位置・
 * 駐車角度・横断車路のモード）を指定したときの台数」で、仕様の基準は手計算の台数 ±1。
 */

import { describe, expect, it } from 'vitest';
import { STANDARDS } from '../../src/config/standards';
import { add, rotate, sub, type Vec2 } from '../../src/geo/vec';
import { computeBuildable } from '../../src/layout/buildable';
import { placeCandidate, type LayoutInput } from '../../src/layout/pipeline';
import { fixtureNames, loadFixture } from './fixtureLoader';

const RECT = fixtureNames('rect_');

/** 敷地・建物・除外エリアをまとめて、点 c のまわりに deg 度回す（出入口は辺の番号と t なのでそのまま） */
function rotateInput(input: LayoutInput, c: Vec2, deg: number): LayoutInput {
  const r = (p: Vec2): Vec2 => add(rotate(sub(p, c), deg), c);
  return {
    ...input,
    site: { ...input.site, boundary: { outer: input.site.boundary.outer.map(r), holes: [] } },
    building: input.building
      ? {
          ...input.building,
          center: r(input.building.center),
          rotationDeg: input.building.rotationDeg + deg,
        }
      : null,
    exclusions: input.exclusions.map((x) => ({ ...x, polygon: x.polygon.map(r) })),
  };
}

describe('固定ケースがそろっている', () => {
  it('rect_30x50 と rect_40x60_cvs（A：建物を道路側）、rect_40x60_cvs_b（B：建物を奥）、rect_30x50_cvs_center（中央にコンビニ）がある', () => {
    expect(RECT).toEqual([
      'rect_30x50',
      'rect_30x50_cvs_center',
      'rect_40x60_cvs',
      'rect_40x60_cvs_b',
    ]);
  });
});

for (const name of RECT) {
  const fx = loadFixture(name);

  describe(`${name}：${fx.summary}`, () => {
    if (fx.buildableAreaM2 !== undefined) {
      const want = fx.buildableAreaM2;
      it(`配置可能領域の面積 ${want} ㎡`, () => {
        expect(computeBuildable(fx.input, STANDARDS).areaM2).toBeCloseTo(want, 3);
      });
    }

    for (const c of fx.cases) {
      const p = c.params;
      const label = `${c.id}：軸 ${p.axisDeg}°・${p.stallAngleDeg}°・横断車路 ${p.crossAisleMode} → ${c.expected.total} 台`;

      it(`${label}（仕様の基準：手計算 ±1）`, () => {
        const { result, rejected } = placeCandidate(fx.input, p, STANDARDS);
        expect(Math.abs(result.metrics.total - c.expected.total)).toBeLessThanOrEqual(1);
        // 最後の確認（C1・横断車路との重なり）で落ちる区画はない
        expect(rejected).toBe(0);
      });

      it(`${label}（参考：手計算と完全に一致する）`, () => {
        const { result } = placeCandidate(fx.input, p, STANDARDS);
        expect(result.metrics.total).toBe(c.expected.total);
        if (c.expected.parkingAreaM2 !== undefined) {
          // clipper の mm への丸めの分だけずれる
          expect(Math.abs(result.metrics.parkingAreaM2 - c.expected.parkingAreaM2)).toBeLessThan(
            0.05,
          );
        }
      });
    }

    // 1 つの候補の台数（M3 の期待値）がある固定ケースだけ
    if (fx.cases.length > 0) {
      it('座標が大きくても同じ台数（10 万 m ずらす）', () => {
        const far = loadFixture(name, { x: -45_000.37, y: 98_000.81 });
        for (const c of fx.cases) {
          expect(placeCandidate(far.input, c.params, STANDARDS).result.metrics.total).toBe(
            c.expected.total,
          );
        }
      });

      it('敷地ごと回しても、軸を同じだけ回せば同じ台数', () => {
        for (const deg of [27, 133.5]) {
          const rot = rotateInput(fx.input, { x: 1015, y: 2020 }, deg);
          for (const c of fx.cases) {
            const params = { ...c.params, axisDeg: (c.params.axisDeg + deg) % 180 };
            // 180° を超えて回した場合は、軸の向きが反転するので開始位置の基準（y の最小）が変わる。
            // ここでは 180° 未満の回転だけを確かめる
            const got = placeCandidate(rot, params, STANDARDS).result.metrics.total;
            if (c.params.axisDeg + deg < 180) expect(got).toBe(c.expected.total);
          }
        }
      });
    }
  });
}
