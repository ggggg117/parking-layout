/**
 * 固定ケース（仕様 10.1）の探索の結果（M4 の完了条件）。手計算の過程は tests/fixtures/README.md。
 *
 * - rect_30x50・rect_40x60_cvs（A）・rect_40x60_cvs_b（B）・rect_30x50_cvs_center：探索の 1 位が、
 *   手計算の最良案の台数 ±1
 *   （DECISIONS M4：1 位 ≥ 手計算 − 1。手計算より 2 台以上多ければ、手で確かめて期待値を更新する）
 * - rect_30x50_cvs_center：建物のわきの帯が 5m でも、角度付きの案が除外されずに残る
 *   （一方通行の向きを網全体から決める。DECISIONS M4-Q1）
 * - 向きに関係なく出入口からつながらない主車路は、その車路と区画を除いて案を残す。一方通行が原因で
 *   回れないもの（橋・行き止まり）は除外し、原因の内訳を数える（DECISIONS P6）
 * - l_shape：全区画に到達でき、重なりがゼロ
 * - trapezoid：最良の角度が最長辺と平行（±2°）
 * - flag_lot：竿の部分に区画を置かず、コネクタだけが通る
 * - obstacle：除外エリアに重なる区画がゼロ
 *
 * 1〜3 位のすべての案で、10.2 の性質（tests/unit/layoutChecks.ts）も確かめる。
 */

import { describe, expect, it } from 'vitest';
import { STANDARDS } from '../../src/config/standards';
import type { CandidateParams, LayoutResult, Ring } from '../../src/domain/types';
import { convexRingsOverlap } from '../../src/geo/polygon';
import { EPS_M, axisAngleDiffDeg, type Vec2 } from '../../src/geo/vec';
import { createEvalContext, evaluateCandidate } from '../../src/layout/evaluate';
import { checkInputs } from '../../src/layout/inputChecks';
import { edgeAxisDeg } from '../../src/layout/axis';
import { localEvaluator } from '../../src/layout/localEvaluator';
import { runSearch, type SearchResult } from '../../src/layout/search';
import { createEmptyProject } from '../../src/domain/project';
import { loadFixture, type Fixture } from './fixtureLoader';
import { checkLayout, overlapArea } from './layoutChecks';

const TIMEOUT = 60_000;
const cache = new Map<string, Promise<{ fx: Fixture; res: SearchResult }>>();

/** 固定ケースを読み込んで、90°・60°・45° のすべてで探索する（同じ名前は 1 回だけ） */
function searched(name: string): Promise<{ fx: Fixture; res: SearchResult }> {
  let p = cache.get(name);
  if (!p) {
    const fx = loadFixture(name);
    const { ctx, evaluator } = localEvaluator(fx.input, STANDARDS);
    p = runSearch(fx.input.site, fx.input.building, STANDARDS, evaluator, {
      stallAngles: [90, 60, 45],
      concurrency: 1,
      buildableAreaM2: ctx.buildable.areaM2,
    }).then((res) => ({ fx, res }));
    cache.set(name, p);
  }
  return p;
}

function expectValid(fx: Fixture, plans: readonly LayoutResult[]): void {
  const islands = createEvalContext(fx.input, STANDARDS).buildable.islands;
  for (const p of plans) {
    expect(checkLayout(p, fx.input.entrances, islands), p.id).toEqual([]);
    expect(p.metrics.total).toBe(p.stalls.length);
  }
  // 上位 3 案は互いに軸の角度が 10° 以上違う
  for (let i = 0; i < plans.length; i++) {
    for (let j = i + 1; j < plans.length; j++) {
      const a = plans[i] as LayoutResult;
      const b = plans[j] as LayoutResult;
      expect(axisAngleDiffDeg(a.axisDeg, b.axisDeg)).toBeGreaterThanOrEqual(10 - 1e-9);
    }
  }
}

describe.each(['rect_30x50', 'rect_40x60_cvs', 'rect_40x60_cvs_b', 'rect_30x50_cvs_center'])(
  '%s：探索の 1 位',
  (name) => {
    const fx = loadFixture(name);
    const hand = fx.search?.handBest;

    it('手計算の最良案の候補を完全評価すると、手計算どおりの台数', () => {
      expect(hand).toBeDefined();
      if (!hand) return;
      const ev = evaluateCandidate(createEvalContext(fx.input, STANDARDS), hand.params);
      expect(ev.excluded).toBeNull();
      expect(ev.result.metrics.total).toBe(hand.total);
    });

    it(
      `1 位は手計算の最良案（${hand?.total ?? '?'} 台）±1 で、3 案とも 10.2 の性質を満たす`,
      async () => {
        const { res } = await searched(name);
        const best = res.plans[0];
        expect(best).toBeDefined();
        if (!best || !hand) return;
        expect(Math.abs(best.metrics.total - hand.total)).toBeLessThanOrEqual(1);
        expect(res.plans).toHaveLength(3);
        expectValid(fx, res.plans);
      },
      TIMEOUT,
    );
  },
);

describe('rect_30x50_cvs_center：建物のわきの帯が 5m でも角度付きの案が残る（DECISIONS M4-Q1）', () => {
  const fx = loadFixture('rect_30x50_cvs_center');
  const ctx = createEvalContext(fx.input, STANDARDS);
  const angled = fx.search?.handAngled ?? [];

  it('手計算の 2 案（60°・45°、軸 0°）がある', () => {
    expect(angled.map((h) => h.params.stallAngleDeg)).toEqual([60, 45]);
  });

  for (const hand of angled) {
    const p = hand.params;
    it(`${p.stallAngleDeg}°・軸 ${p.axisDeg}°・開始位置 ${p.offsetM}m：除外されず、手計算どおり ${hand.total} 台。外周を回る一方通行`, () => {
      const ev = evaluateCandidate(ctx, p);
      expect(ev.excluded).toBeNull();
      expect(ev.result.metrics.total).toBe(hand.total);
      expect(ev.result.warnings.map((w) => w.code)).not.toContain('ONE_WAY_UNSOLVABLE');
      // 交互の向きでは、わきの帯の横断車路が段ごとに逆向きになり、真ん中の主車路の切れ端のところで
      // 流れが途切れる。網全体から決めた向きでは、建物の前と裏の全幅の 2 本が逆向きになり、建物のまわりを回る
      // （横断車路の向きまでの確認は tests/unit/lean.test.ts の checkRing）
      const full = ev.result.aisles.filter(
        (a) =>
          a.kind === 'main' &&
          Math.abs((a.centerline[1] as Vec2).x - (a.centerline[0] as Vec2).x) > 29,
      );
      expect(full).toHaveLength(2);
      expect(full[0]?.direction).toBe(-(full[1]?.direction ?? 0));
      expectValid(fx, [ev.result]);
    });
  }

  it.each([[60], [45]] as const)(
    '%i° だけで探索しても案が残り、1 位は手計算 − 1 以上',
    async (angle) => {
      const { evaluator } = localEvaluator(fx.input, STANDARDS);
      const res = await runSearch(fx.input.site, fx.input.building, STANDARDS, evaluator, {
        stallAngles: [angle],
        concurrency: 1,
        buildableAreaM2: ctx.buildable.areaM2,
      });
      const hand = angled.find((h) => h.params.stallAngleDeg === angle);
      expect(res.plans.length).toBeGreaterThan(0);
      expect(res.excludedCount).toBeLessThan(res.fullCount);
      expect((res.plans[0] as LayoutResult).metrics.total).toBeGreaterThanOrEqual(
        (hand?.total ?? 0) - 1,
      );
      expectValid(fx, res.plans);
    },
    TIMEOUT,
  );
});

describe('向きに関係なくつながらない主車路は、その車路と区画を除いて案を残す（DECISIONS P6・案 C）', () => {
  const params = (axisDeg: number, stallAngleDeg: 60 | 45): CandidateParams => ({
    axisDeg,
    offsetM: 0,
    stallAngleDeg,
    crossAisleMode: 'both',
  });

  it.each([
    ['rect_30x50', 40, 60, 20],
    ['rect_30x50_cvs_center', 90, 60, 9],
    ['rect_30x50_cvs_center', 90, 45, 7],
  ] as const)(
    '%s・軸 %i°・%i°：除外されず、つながらない主車路を除いた %i 台の案になる',
    (name, axisDeg, angle, total) => {
      const fx = loadFixture(name);
      const ev = evaluateCandidate(createEvalContext(fx.input, STANDARDS), params(axisDeg, angle));
      expect(ev.excluded).toBeNull();
      expect(ev.cause).toBeNull();
      expect(ev.result.metrics.total).toBe(total);
      const w = ev.result.warnings.find((x) => x.code === 'UNREACHABLE_REMOVED');
      expect(w?.message).toMatch(/出入口からつながらない主車路 \d+ 本を除きました/);
      // 残った区画はすべて出入口から到達できる（10.2 の性質。車路のグラフを別にたどる）
      expectValid(fx, [ev.result]);
    },
  );

  it.each([
    ['rect_40x60_cvs', 0, 60, 'oneWayBridge'],
    ['rect_40x60_cvs', 0, 45, 'oneWayBridge'],
    ['rect_30x50_cvs_center', 40, 60, 'oneWayDeadEnd'],
  ] as const)(
    '%s・軸 %i°・%i°：一方通行が原因で回れないものは今のまま除外する（原因：%s）',
    (name, axisDeg, angle, cause) => {
      const fx = loadFixture(name);
      const ev = evaluateCandidate(createEvalContext(fx.input, STANDARDS), params(axisDeg, angle));
      expect(ev.excluded).toBe('ONE_WAY_UNSOLVABLE');
      expect(ev.cause).toBe(cause);
      expect(ev.result.warnings.map((w) => w.code)).toContain('ONE_WAY_UNSOLVABLE');
    },
  );

  it(
    '探索の除外の内訳（excludedBy）の合計は、除外した候補の数に等しい（A・60° だけ）',
    async () => {
      const fx = loadFixture('rect_40x60_cvs');
      const { ctx, evaluator } = localEvaluator(fx.input, STANDARDS);
      const res = await runSearch(fx.input.site, fx.input.building, STANDARDS, evaluator, {
        stallAngles: [60],
        concurrency: 1,
        buildableAreaM2: ctx.buildable.areaM2,
      });
      const sum = Object.values(res.excludedBy).reduce((a, b) => a + b, 0);
      expect(res.excludedCount).toBeGreaterThan(0);
      expect(sum).toBe(res.excludedCount);
      expect(res.excludedBy.oneWayBridge).toBeGreaterThan(0);
      expect(res.excludedBy.oneWayDeadEnd).toBeGreaterThan(0);
      expect(res.plans.length).toBe(3);
      expectValid(fx, res.plans);
    },
    TIMEOUT,
  );
});

describe('l_shape：L 字形', () => {
  it(
    '全区画に到達でき、重なりがゼロ（上位 3 案とも）',
    async () => {
      const { fx, res } = await searched('l_shape');
      expect(res.plans.length).toBeGreaterThan(0);
      expect((res.plans[0] as LayoutResult).metrics.total).toBeGreaterThan(0);
      expectValid(fx, res.plans);
    },
    TIMEOUT,
  );
});

describe('trapezoid：台形', () => {
  it(
    '最良の案の軸の角度が、最長辺（下底）と平行（±2°）',
    async () => {
      const { fx, res } = await searched('trapezoid');
      const ring = fx.input.site.boundary.outer;
      const lengths = ring.map((p, i) => {
        const q = ring[(i + 1) % ring.length] as Vec2;
        return Math.hypot(q.x - p.x, q.y - p.y);
      });
      const longest = lengths.indexOf(Math.max(...lengths));
      const want = edgeAxisDeg(ring, longest);
      const best = res.plans[0] as LayoutResult;
      expect(axisAngleDiffDeg(best.axisDeg, want)).toBeLessThanOrEqual(2);
      expectValid(fx, res.plans);
    },
    TIMEOUT,
  );
});

describe('flag_lot：旗竿地（竿の幅 4m）', () => {
  /** 竿の部分（y < 20）。座標は origin（1000, 2000）からの相対値 */
  const poleTop = 2000 + 20;
  const inPole = (r: Ring): boolean => r.some((p) => p.y < poleTop - 1e-6);

  it(
    '竿の部分に区画を置かず、コネクタ（幅 4m）だけが竿を通り、狭いことを警告する',
    async () => {
      const { fx, res } = await searched('flag_lot');
      expect(res.plans.length).toBeGreaterThan(0);
      for (const p of res.plans) {
        expect(p.stalls.filter((s) => inPole(s.polygon))).toEqual([]);
        expect(p.aisles.filter((a) => inPole(a.centerline))).toEqual([]);
        expect(p.connectors).toHaveLength(1);
        const c = p.connectors[0];
        expect(c?.widthM).toBe(4);
        // 竿の中では中心線が竿の中心（x = 15）を通る
        for (const q of c?.centerline ?? []) {
          if (q.y < poleTop) expect(Math.abs(q.x - 1015)).toBeLessThan(0.02);
        }
        const codes = p.warnings.map((w) => w.code);
        expect(codes).toContain('CONNECTOR_NARROWED');
        expect(codes).toContain('SHARED_PASSAGE_NARROW');
        expect(codes).toContain('AISLE_BELOW_LEGAL_MIN');
      }
      expectValid(fx, res.plans);
      // 出入口の幅（6m の指定）は、辺の長さ 4m まで狭める（入力の確認）
      const project = {
        ...createEmptyProject(),
        site: fx.input.site,
        entrances: [...fx.input.entrances],
      };
      const inputCodes = checkInputs(project, STANDARDS, null).map((w) => w.code);
      expect(inputCodes).toContain('ENTRANCE_NARROWED');
    },
    TIMEOUT,
  );
});

describe('obstacle：中央に 10×10m の除外エリア', () => {
  it(
    '除外エリアに重なる区画がゼロ（上位 3 案とも。許容誤差 1mm）',
    async () => {
      const { fx, res } = await searched('obstacle');
      const ex = fx.input.exclusions[0]?.polygon as Ring;
      expect(res.plans.length).toBeGreaterThan(0);
      for (const p of res.plans) {
        // 配置可能領域は clipper の mm の整数で計算するので、除外エリアの縁は最大 0.5mm ずれる。
        // 区画が A に収まる判定（仕様 7.3・C1）と同じ許容誤差 1mm で、食い込みがないことを確かめる
        for (const s of p.stalls)
          expect(convexRingsOverlap(s.polygon, ex, EPS_M), s.id).toBe(false);
        // 参考：食い込みの面積は、区画の辺の長さ × 1mm 未満
        for (const s of p.stalls) expect(overlapArea(ex, s.polygon)).toBeLessThan(5 * EPS_M);
      }
      expectValid(fx, res.plans);
    },
    TIMEOUT,
  );
});
