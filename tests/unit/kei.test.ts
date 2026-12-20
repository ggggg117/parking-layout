/**
 * 軽自動車の区画（DECISIONS Q3・P8）：列の並べ方（動的計画法）と、上限の割合。
 *
 * 90° の寸法：標準 D = 5.0・P = 2.5、軽 Dk = 3.6・Pk = 2.0、主車路 a = 6.0。
 * 幅 30m の長方形なら、標準の列は 12 台、軽の列は 15 台。
 */

import { describe, expect, it } from 'vitest';
import { STANDARDS, resolveStandards } from '../../src/config/standards';
import type { CandidateParams, Ring } from '../../src/domain/types';
import { capKeiStalls, createEvalContext, evaluateCandidate } from '../../src/layout/evaluate';
import { createStripContext, planStrips, type KeiRowSpec } from '../../src/layout/modules';
import type { PackedStall } from '../../src/layout/packer';
import { stallFitsKind } from '../../src/layout/edits';
import { checkLayout } from './layoutChecks';
import { loadFixture } from './fixtureLoader';

const rect = (w: number, h: number): Ring => [
  { x: 0, y: 0 },
  { x: w, y: 0 },
  { x: w, y: h },
  { x: 0, y: h },
];

function plan(h: number, ratio: number) {
  const kei: KeiRowSpec | null = ratio > 0 ? { D: 3.6, P: 2.0, ratio, maxRows: 2 } : null;
  return planStrips(
    createStripContext({
      polys: [{ outer: rect(30, h), holes: [] }],
      y0: 0,
      yMax: h,
      D: 5,
      a: 6,
      P: 2.5,
      cot: 0,
      crossWidth: 6,
      crossMode: 'none',
      entranceX: null,
      kei,
    }),
  );
}

const kinds = (p: ReturnType<typeof plan>): string =>
  p.strips.map((s) => (s.kind === 'aisle' ? 'A' : s.rowKind === 'kei' ? 'k' : 'R')).join('');

describe('軽自動車の列（動的計画法）', () => {
  it('割合が 0 なら軽の列を置かない（M4 までと同じ）', () => {
    const p = plan(16, 0);
    expect(kinds(p)).toBe('RAR');
    expect(p.stalls).toBe(24);
    expect(p.kei).toBe(0);
  });

  it('奥行き 14.6m：標準のダブル（16m）は入らない。余りの帯に軽の列を置くと 12 + 15 = 27 台', () => {
    expect(plan(14.6, 0).stalls).toBe(12);
    const p = plan(14.6, 0.6);
    expect(p.stalls).toBe(27);
    expect(p.kei).toBe(15);
    expect([...kinds(p)].sort()).toEqual(['A', 'R', 'k']);
  });

  it('上限の割合を守る：軽 15 台は 27 台の 55.6%。上限 50% なら軽を使わない', () => {
    const p = plan(14.6, 0.5);
    expect(p.stalls).toBe(12);
    expect(p.kei).toBe(0);
  });

  it('割合が 100% なら軽だけのダブル（3.6 + 6 + 3.6）も使う：奥行き 16m で 30 台', () => {
    const p = plan(16, 1);
    expect(p.stalls).toBe(30);
    expect(p.kei).toBe(30);
    expect(kinds(p)).toBe('kAk');
  });

  it('奥行き 30m・上限 30%：上限を守る並べ方のうち台数が最大', () => {
    const p0 = plan(30, 0);
    const p = plan(30, 0.3);
    expect(p.kei).toBeLessThanOrEqual(0.3 * p.stalls + 1e-9);
    expect(p.stalls).toBeGreaterThanOrEqual(p0.stalls);
  });
});

describe('軽自動車の区画の上限（配置の後）', () => {
  const st = (kind: PackedStall['kind']): PackedStall => ({
    kind,
    polygon: [],
    angleDeg: 90,
    rowKey: 'r',
    aisleKey: 'a',
    front: [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
    ],
    slot: { interval: 0, index: 0 },
  });

  it('標準の区画が減って割合を超えたら、後ろの列の軽の区画から除く', () => {
    // 標準 6・軽 4（40%）。上限 30% → 軽を 2 台除くと 2/8 = 25%（1 台では 3/9 = 33%）
    const cache = [
      [
        [st('standard'), st('standard'), st('standard')],
        [st('kei'), st('kei')],
      ],
      [[st('standard'), st('standard'), st('standard'), st('kei'), st('kei')]],
    ];
    capKeiStalls(cache, 0.3);
    const flat = cache.flat(2);
    expect(flat.filter((s) => s.kind === 'kei')).toHaveLength(2);
    expect(flat).toHaveLength(8);
    // 後ろ（2 つ目の島）から除いた
    expect(cache[1]?.[0]?.filter((s) => s.kind === 'kei')).toHaveLength(0);
    expect(cache[0]?.[1]).toHaveLength(2);
  });

  it('上限を超えていなければ何もしない', () => {
    const cache = [[[st('standard'), st('standard'), st('kei')]]];
    capKeiStalls(cache, 0.5);
    expect(cache.flat(2)).toHaveLength(3);
  });
});

describe('軽自動車の区画を含む完全評価', () => {
  const fx = loadFixture('rect_30x50');
  const params = (angle: 90 | 60, axisDeg: number): CandidateParams => ({
    axisDeg,
    offsetM: 0,
    stallAngleDeg: angle,
    crossAisleMode: angle === 90 ? 'none' : 'both',
  });

  for (const [angle, axis] of [
    [90, 0],
    [90, 90],
    [60, 0],
  ] as const) {
    it(`rect_30x50・${angle}°・軸 ${axis}°：上限 25% で台数は増えるか同じ。軽の区画は 2.0 × 3.6m を含み、重ならない`, () => {
      const std = resolveStandards({ keiRatioDefault: 0.25 });
      const base = evaluateCandidate(createEvalContext(fx.input, STANDARDS), params(angle, axis));
      const ctx = createEvalContext(fx.input, std);
      const ev = evaluateCandidate(ctx, params(angle, axis));
      const m = ev.result.metrics;
      expect(m.kei).toBeLessThanOrEqual(Math.floor(0.25 * m.total + 1e-9));
      expect(m.total).toBeGreaterThanOrEqual(base.result.metrics.total);
      for (const s of ev.result.stalls) expect(stallFitsKind(s.polygon, s.kind, std)).toBe(true);
      expect(checkLayout(ev.result, fx.input.entrances, ctx.buildable.islands)).toEqual([]);
    });
  }
});
