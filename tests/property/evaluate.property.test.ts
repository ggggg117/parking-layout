/**
 * 1 つの候補の完全評価（layout/evaluate.ts）のプロパティベーステスト（仕様 10.2）。
 * ランダムな凸多角形と星形の凹多角形の敷地に、建物・除外エリア・出入口（0〜2 か所、種類もランダム）・
 * 候補をランダムに与えて、次が常に成り立つことを確かめる。
 *   1. 区画どうしが重ならない（共通部分の面積 < 1e-4 ㎡）
 *   2. すべての区画が配置可能領域の内側にある
 *   3. すべての区画が、いずれかの出入口から到達できる（車路のグラフを、テストの中で別にたどる）
 *   4. 区画と車路（主車路・横断車路・コネクタ）、転回スペース、隅切りが重ならない
 *   5. 車いす使用者用区画の数が必要数以上（足りない案は除外の印が付く）
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { resolveStandards } from '../../src/config/standards';
import { createSite } from '../../src/domain/project';
import type { Aisle, CandidateParams, Entrance, Ring, Stall } from '../../src/domain/types';
import {
  containsConvexRing,
  convexRingsOverlap,
  ensureCCW,
  signedArea,
} from '../../src/geo/polygon';
import {
  EPS_AREA_M2,
  EPS_GEOM_M,
  EPS_M,
  distance,
  dot,
  normalize,
  sub,
  type Vec2,
} from '../../src/geo/vec';
import { requiredAccessible } from '../../src/layout/accessible';
import { createEvalContext, evaluateCandidate } from '../../src/layout/evaluate';
import { buildGraph, type GEdge } from '../../src/layout/graph';
import { aisleRects } from '../../src/layout/metrics';
import { buildingArb, exclusionsArb, setbackArb, siteRing } from './generators';

const std = resolveStandards();

const paramsArb: fc.Arbitrary<CandidateParams> = fc.record({
  axisDeg: fc.integer({ min: 0, max: 1799 }).map((v) => v / 10),
  offsetM: fc.integer({ min: 0, max: 160 }).map((v) => v / 10),
  stallAngleDeg: fc.constantFrom(90 as const, 60 as const, 45 as const),
  crossAisleMode: fc.constantFrom('none' as const, 'oneEnd' as const, 'both' as const),
});

const entrancesArb = fc.array(
  fc.record({
    edge: fc.nat(),
    t: fc.integer({ min: 0, max: 100 }).map((v) => v / 100),
    kind: fc.constantFrom('both' as const, 'both' as const, 'in' as const, 'out' as const),
  }),
  { minLength: 0, maxLength: 2 },
);

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function box(r: Ring): Box {
  const xs = r.map((v) => v.x);
  const ys = r.map((v) => v.y);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

const boxesMeet = (a: Box, b: Box): boolean =>
  a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/**
 * 多角形 subject と凸多角形 clip（反時計回り）の共通部分の面積。浮動小数点のまま
 * Sutherland–Hodgman で切り取る（subject が凹でも、切り取った結果の面積は正しい。
 * 結果が分かれるときにできる往復の辺は面積に寄与しない）。clipper の mm への丸めを避けるため。
 */
function overlapArea(subject: Ring, clip: Ring): number {
  let out: Vec2[] = [...subject];
  const n = clip.length;
  for (let i = 0; i < n && out.length > 0; i++) {
    const a = clip[i] as Vec2;
    const b = clip[(i + 1) % n] as Vec2;
    const side = (p: Vec2): number => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    const input = out;
    out = [];
    for (let k = 0; k < input.length; k++) {
      const p = input[k] as Vec2;
      const q = input[(k + 1) % input.length] as Vec2;
      const sp = side(p);
      const sq = side(q);
      if (sp >= 0) out.push(p);
      if (sp >= 0 !== sq >= 0) {
        const t = sp / (sp - sq);
        out.push({ x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) });
      }
    }
  }
  return Math.abs(signedArea(out));
}

/** 区画の前辺（車路の帯の縁に乗る辺）の中点の、車路の中心線に沿った位置 */
function frontS(stall: Stall, aisle: Aisle): number | null {
  const a = aisle.centerline[0] as Vec2;
  const b = aisle.centerline[aisle.centerline.length - 1] as Vec2;
  const u = normalize(sub(b, a));
  const nrm = { x: -u.y, y: u.x };
  const off = (p: Vec2): number => Math.abs(dot(sub(p, a), nrm));
  const n = stall.polygon.length;
  for (let k = 0; k < n; k++) {
    const p = stall.polygon[k] as Vec2;
    const q = stall.polygon[(k + 1) % n] as Vec2;
    if (Math.abs(off(p) - aisle.widthM / 2) < 1e-6 && Math.abs(off(q) - aisle.widthM / 2) < 1e-6) {
      return dot(sub({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, a), u);
    }
  }
  return null;
}

describe('完全評価の性質（仕様 10.2）', () => {
  it('どんな敷地・建物・除外エリア・出入口・候補でも 1〜5 が成り立つ', () => {
    fc.assert(
      fc.property(
        siteRing,
        setbackArb,
        buildingArb,
        exclusionsArb,
        paramsArb,
        entrancesArb,
        (outer, setbackM, building, exclusions, params, ents) => {
          const n = outer.length;
          const site = {
            ...createSite(outer, 9),
            setbackM,
            roadEdges: [...new Set(ents.map((e) => e.edge % n))],
          };
          const entrances: Entrance[] = ents.map((e, i) => ({
            id: `e${i + 1}`,
            edgeIndex: e.edge % n,
            t: e.t,
            widthM: 6,
            kind: e.kind,
          }));
          const input = { site, building, entrances, exclusions, feeCharged: false };
          const ctx = createEvalContext(input, std);
          const ev = evaluateCandidate(ctx, params);
          const r = ev.result;
          const stalls = r.stalls.map((s) => ({ s, b: box(s.polygon) }));

          // 1. 区画どうしが重ならない
          for (let i = 0; i < stalls.length; i++) {
            for (let j = i + 1; j < stalls.length; j++) {
              const p = stalls[i] as (typeof stalls)[number];
              const q = stalls[j] as (typeof stalls)[number];
              if (!boxesMeet(p.b, q.b)) continue;
              if (convexRingsOverlap(p.s.polygon, q.s.polygon, EPS_GEOM_M)) {
                expect(overlapArea(p.s.polygon, ensureCCW(q.s.polygon))).toBeLessThan(EPS_AREA_M2);
              }
            }
          }

          // 2. 配置可能領域の内側
          for (const { s } of stalls) {
            expect(
              ctx.buildable.islands.some((is) => containsConvexRing(is, s.polygon, EPS_M)),
            ).toBe(true);
          }

          // 4. 区画と車路・コネクタ・転回スペースが重ならない
          const obstacles = [
            ...[...r.aisles, ...r.connectors].flatMap((a) => aisleRects(a)),
            ...r.turnarounds,
          ].map((x) => ({ x, b: box(x) }));
          for (const { s, b } of stalls) {
            for (const o of obstacles) {
              if (!boxesMeet(b, o.b)) continue;
              if (convexRingsOverlap(s.polygon, o.x, EPS_GEOM_M)) {
                expect(overlapArea(o.x, ensureCCW(s.polygon))).toBeLessThan(EPS_AREA_M2);
              }
            }
          }

          // 隅切り（回転の扇形。凹の多角形なので clipper で面積を測る）
          const cuts = r.cornerCuts.map((x) => ({ x, b: box(x) }));
          for (const { s, b } of stalls) {
            for (const c of cuts) {
              if (!boxesMeet(b, c.b)) continue;
              expect(overlapArea(c.x, ensureCCW(s.polygon))).toBeLessThan(EPS_AREA_M2);
            }
          }

          // 3. 出入口から到達できる：コネクタの始点（出入口）から、向きを守ってグラフをたどる
          // 出入口がないときは、すべての車路を通れるものとする（到達の確認はしない）
          if (r.stalls.length > 0 && entrances.length > 0) {
            const entryIds = new Set(
              entrances.filter((e) => e.kind !== 'out').map((e) => `cn-${e.id}`),
            );
            if (entryIds.size === 0) entrances.forEach((e) => entryIds.add(`cn-${e.id}`));
            const starts = r.connectors
              .filter((c) => entryIds.has(c.id))
              .map((c) => ({ p: c.centerline[0] as Vec2, entry: true, exit: true }));
            expect(starts.length).toBeGreaterThan(0);
            const g = buildGraph(
              [...r.aisles, ...r.connectors].map((a) => ({
                id: a.id,
                kind: a.kind,
                pts: a.centerline,
                widthM: a.widthM,
                oneWay: a.oneWay,
                ...(a.direction !== undefined ? { direction: a.direction } : {}),
              })),
              starts,
            );
            const seen = g.nodes.map((nd) => nd.entrance);
            const queue = seen.flatMap((v, i) => (v ? [i] : []));
            while (queue.length > 0) {
              const u = queue.shift() as number;
              for (const ei of g.adj[u] as number[]) {
                const e = g.edges[ei] as GEdge;
                const v = e.a === u && e.fwd ? e.b : e.b === u && e.bwd ? e.a : -1;
                if (v >= 0 && !seen[v]) {
                  seen[v] = true;
                  queue.push(v);
                }
              }
            }
            const byId = new Map(r.aisles.map((a) => [a.id, a]));
            for (const { s } of stalls) {
              const aisle = byId.get(s.aisleId);
              expect(aisle).toBeDefined();
              if (!aisle) continue;
              const sv = frontS(s, aisle);
              expect(sv).not.toBeNull();
              if (sv === null) continue;
              const edges = g.edges.filter(
                (e) =>
                  e.aisleId === aisle.id && e.s0 - 1e-6 <= sv + 1e-3 && sv - 1e-3 <= e.s1 + 1e-6,
              );
              // 区画の前辺の中点が乗る区間に、入口から（向きを守って）入れる
              const ok = edges.some((e) => {
                if (e.fwd && seen[e.a]) return true;
                if (e.bwd && seen[e.b]) return true;
                // 横断車路の帯の中の短い切れ端は、交差点に来られればよい
                const leafA = (g.adj[e.a] as number[]).length === 1;
                const leafB = (g.adj[e.b] as number[]).length === 1;
                return (leafA && seen[e.b] === true) || (leafB && seen[e.a] === true);
              });
              expect(ok).toBe(true);
              // 区画の前辺が中心線の範囲の中にある
              const len = distance(aisle.centerline[0] as Vec2, aisle.centerline[1] as Vec2);
              expect(sv).toBeGreaterThan(-1e-3);
              expect(sv).toBeLessThan(len + 1e-3);
            }
          }

          // 5. 車いす使用者用区画の数（除外の印がない案は必要数以上。足りない案には印が付く）
          const need = requiredAccessible(r.metrics.total, std.accessibleCountRule);
          if (ev.excluded === null) {
            expect(r.metrics.accessible).toBeGreaterThanOrEqual(need);
          } else if (ev.excluded === 'ACCESSIBLE_SHORTFALL') {
            expect(r.metrics.accessible).toBeLessThan(need);
          }
          expect(r.metrics.total).toBe(r.stalls.length);
        },
      ),
      { numRuns: Number(process.env.PROP_RUNS ?? 200) },
    );
  }, 600_000);
});
