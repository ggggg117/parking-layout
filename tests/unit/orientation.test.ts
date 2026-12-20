/**
 * 一方通行の向きを網全体から決める（layout/orientation.ts、DECISIONS M4-Q1）の単体テスト。
 * 小さな車路の網を作り、強連結な向き付けの有無・解の向き・解どうしの違いを確かめる。
 */

import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../../src/geo/vec';
import { analyze } from '../../src/layout/circulation';
import { buildGraph, type Graph, type NetAisle, type NetEntrance } from '../../src/layout/graph';
import type { AisleDir } from '../../src/layout/modules';
import { findOrientations, type OrientationOutcome } from '../../src/layout/orientation';

const P = (x: number, y: number): Vec2 => ({ x, y });

/** 一方通行の車路（向きは pts の順方向が 1） */
function one(id: string, kind: 'main' | 'cross', a: Vec2, b: Vec2, dir: AisleDir): NetAisle {
  return { id, kind, pts: [a, b], widthM: 4.5, oneWay: true, direction: dir };
}

function two(id: string, a: Vec2, b: Vec2): NetAisle {
  return { id, kind: 'connector', pts: [a, b], widthM: 6, oneWay: false };
}

const both = (p: Vec2): NetEntrance => ({ p, entry: true, exit: true });

function solve(
  aisles: NetAisle[],
  entrances: NetEntrance[],
  maxSteps = 2000,
): { g: Graph; out: OrientationOutcome } {
  const g = buildGraph(aisles, entrances);
  const units = new Map<string, AisleDir>();
  const primary = new Set<string>();
  for (const a of aisles) {
    if (a.kind === 'connector' || a.direction === undefined) continue;
    units.set(a.id, a.direction);
    if (a.kind === 'main') primary.add(a.id);
  }
  const out = findOrientations(
    { graph: g, stub: analyze(g).stub, units, primary },
    { maxSolutions: 4, maxSteps },
  );
  return { g, out };
}

/**
 * 向き付けを当てはめたグラフが、出入口（外のノード）を含めて強連結か（テストの中で別にたどる）。
 * 端の切れ端と、行き止まりの枝（出入口でない次数 1 のノードを繰り返し除いたもの）は除く
 */
function stronglyConnected(
  aisles: NetAisle[],
  entrances: NetEntrance[],
  dirs: ReadonlyMap<string, AisleDir>,
): boolean {
  const g = buildGraph(
    aisles.map((a) => {
      const d = dirs.get(a.id);
      return d === undefined ? a : { ...a, direction: d };
    }),
    entrances,
  );
  const stub = analyze(g).stub;
  const alive = g.edges.map((_, i) => !stub[i]);
  for (let changed = true; changed;) {
    changed = false;
    g.nodes.forEach((n, v) => {
      if (n.entrance) return;
      const live = (g.adj[v] as number[]).filter((ei) => alive[ei]);
      if (live.length === 1) {
        alive[live[0] as number] = false;
        changed = true;
      }
    });
  }
  const O = g.nodes.length;
  const fwd: number[][] = Array.from({ length: O + 1 }, () => []);
  const bwd: number[][] = Array.from({ length: O + 1 }, () => []);
  const link = (u: number, v: number): void => {
    (fwd[u] as number[]).push(v);
    (bwd[v] as number[]).push(u);
  };
  const used = new Set<number>([O]);
  g.edges.forEach((e, i) => {
    if (!alive[i]) return;
    used.add(e.a);
    used.add(e.b);
    if (e.fwd) link(e.a, e.b);
    if (e.bwd) link(e.b, e.a);
  });
  g.nodes.forEach((n, i) => {
    if (n.entry) link(O, i);
    if (n.exit) link(i, O);
  });
  const covers = (adj: number[][]): boolean => {
    const seen = new Set<number>([O]);
    const st = [O];
    while (st.length > 0) {
      const u = st.pop() as number;
      for (const w of adj[u] as number[]) {
        if (!seen.has(w)) {
          seen.add(w);
          st.push(w);
        }
      }
    }
    return [...used].every((v) => seen.has(v));
  };
  return covers(fwd) && covers(bwd);
}

describe('一方通行の向き付け（Boesch–Tindell）', () => {
  // 30m × 10m のループ：下の主車路・上の主車路・両端の横断車路。南の出入口から両面通行のコネクタ
  const loop = (m1: AisleDir, c0: AisleDir): NetAisle[] => [
    one('m0', 'main', P(0, 0), P(30, 0), 1),
    one('m1', 'main', P(0, 10), P(30, 10), m1),
    one('c0', 'cross', P(0, 0), P(0, 10), c0),
    one('c1', 'cross', P(30, 0), P(30, 10), 1),
    two('cn', P(15, -5), P(15, 0)),
  ];
  const ent = [both(P(15, -5))];

  it('基準の向きでループになっていれば、最初の解は基準の向き', () => {
    const aisles = loop(-1, -1);
    const { out } = solve(aisles, ent);
    expect(out.kind).toBe('solutions');
    if (out.kind !== 'solutions') return;
    expect(Object.fromEntries(out.solutions[0] ?? [])).toEqual({ m0: 1, m1: -1, c0: -1, c1: 1 });
    // 反転した向き（時計回り）も解として集める
    expect(out.solutions.map((m) => m.get('m0'))).toEqual([1, -1]);
    for (const s of out.solutions) expect(stronglyConnected(aisles, ent, s)).toBe(true);
  });

  it('基準の向きでループにならなくても、強連結な向き付けを探す', () => {
    // 上下の主車路が同じ向き（交互の向きが崩れたとき）
    const aisles = loop(1, 1);
    const { out } = solve(aisles, ent);
    expect(out.kind).toBe('solutions');
    if (out.kind !== 'solutions') return;
    for (const s of out.solutions) {
      expect(s.get('m0')).not.toBe(s.get('m1'));
      expect(stronglyConnected(aisles, ent, s)).toBe(true);
    }
  });

  it('建物で真ん中の主車路が短く分かれても、外周のループの向き付けがある（コンビニのわきの 5m）', () => {
    // 主車路 3 本（真ん中は両わきの 5m だけ）、横断車路はわきの帯の中。交互の向きでは
    // 下と上の主車路が同じ向きになり、ループが作れない
    const aisles: NetAisle[] = [
      one('a0', 'main', P(0, 0), P(30, 0), 1),
      one('a1-0', 'main', P(0, 15), P(5, 15), -1),
      one('a1-1', 'main', P(25, 15), P(30, 15), -1),
      one('a2', 'main', P(0, 30), P(30, 30), 1),
      one('c0-0', 'cross', P(2.25, 0), P(2.25, 15), -1),
      one('c0-1', 'cross', P(27.25, 0), P(27.25, 15), 1),
      one('c1-0', 'cross', P(2.25, 15), P(2.25, 30), 1),
      one('c1-1', 'cross', P(27.25, 15), P(27.25, 30), -1),
      two('cn', P(15, -5), P(15, 0)),
    ];
    const { out } = solve(aisles, ent);
    expect(out.kind).toBe('solutions');
    if (out.kind !== 'solutions') return;
    expect(out.solutions.length).toBeGreaterThanOrEqual(2);
    for (const s of out.solutions) {
      expect(s.get('a0')).not.toBe(s.get('a2'));
      // 西の横断車路 2 本と東の横断車路 2 本は、それぞれ同じ向きにつながる
      expect(s.get('c0-0')).toBe(s.get('c1-0'));
      expect(s.get('c0-1')).toBe(s.get('c1-1'));
      expect(stronglyConnected(aisles, ent, s)).toBe(true);
    }
    // 解どうしは、主車路の向きの組が違う
    const sig = out.solutions.map((m) => ['a0', 'a1-0', 'a1-1', 'a2'].map((k) => m.get(k)).join());
    expect(new Set(sig).size).toBe(sig.length);
  });

  it('一方通行の橋があれば、強連結な向き付けはない', () => {
    // ループ 2 つを、一方通行の横断車路 1 本でつなぐ
    const upper: NetAisle[] = [
      one('m2', 'main', P(0, 20), P(30, 20), 1),
      one('m3', 'main', P(0, 30), P(30, 30), -1),
      one('c2', 'cross', P(0, 20), P(0, 30), -1),
      one('c3', 'cross', P(30, 20), P(30, 30), 1),
    ];
    const bridge = one('cb', 'cross', P(15, 10), P(15, 20), 1);
    const { out } = solve([...loop(-1, -1), ...upper, bridge], ent);
    expect(out).toEqual({ kind: 'infeasible', reason: 'bridge' });
    // 橋が両面通行なら、向き付けがある
    const { out: out2 } = solve([...loop(-1, -1), ...upper, two('cb', P(15, 10), P(15, 20))], ent);
    expect(out2.kind).toBe('solutions');
  });

  it('行き止まりの枝は除いて考える', () => {
    // ループの上に、横断車路 1 本でつながる主車路（行き止まり）を足す
    const aisles = [
      ...loop(-1, -1),
      one('cd', 'cross', P(15, 10), P(15, 20), 1),
      one('md', 'main', P(0, 20), P(30, 20), 1),
    ];
    const { out } = solve(aisles, ent);
    expect(out.kind).toBe('solutions');
    if (out.kind !== 'solutions') return;
    // 行き止まりの枝の単位は解に含めない（呼び出し側で基準の向きのまま）
    expect(out.solutions[0]?.has('cd')).toBe(false);
    expect(out.solutions[0]?.has('md')).toBe(false);
  });

  it('入口だけ・出口だけの出入口：向きの決まったコネクタを含めて強連結にする', () => {
    const aisles: NetAisle[] = [
      ...loop(-1, -1).filter((a) => a.id !== 'cn'),
      {
        id: 'cin',
        kind: 'connector',
        pts: [P(10, -5), P(10, 0)],
        widthM: 3.5,
        oneWay: true,
        direction: 1,
      },
      {
        id: 'cout',
        kind: 'connector',
        pts: [P(20, -5), P(20, 0)],
        widthM: 3.5,
        oneWay: true,
        direction: -1,
      },
    ];
    const ents: NetEntrance[] = [
      { p: P(10, -5), entry: true, exit: false },
      { p: P(20, -5), entry: false, exit: true },
    ];
    const { out } = solve(aisles, ents);
    expect(out.kind).toBe('solutions');
    if (out.kind !== 'solutions') return;
    expect(out.solutions.length).toBe(2);
    for (const s of out.solutions) expect(stronglyConnected(aisles, ents, s)).toBe(true);
    // 出口がなければ、強連結な向き付けはない
    const { out: none } = solve(aisles, [ents[0] as NetEntrance]);
    expect(none.kind).toBe('infeasible');
  });

  it('手数の上限までに解が見つからなければ exhausted', () => {
    const { out } = solve(loop(1, 1), ent, 1);
    expect(out.kind).toBe('exhausted');
  });
});
