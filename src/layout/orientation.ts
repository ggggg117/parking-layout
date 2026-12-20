/**
 * 一方通行の向きを網全体から決める（DECISIONS M4-Q1）。純粋関数。React や Worker に依存しない。
 *
 * 車路の網は、一方通行の車路（向きを選べる）と両面通行の車路（コネクタなど）が混ざったもの。
 * 出入口を外のノード O につなぎ（入口だけの出入口は O → 出入口、出口だけは 出入口 → O、両方なら両向き）、
 * O を含めて強連結になる向き付けを探す。強連結なら、どの区間も入口から来て出口へ抜けられる。
 *
 * - 単位：一方通行の車路 1 本（主車路の区間・横断車路）。1 本の中のエッジはすべて同じ向きにする。
 *   一方通行のコネクタ（入口だけ・出口だけの出入口）は向きが決まっている。
 * - 核：端の切れ端を除き、出入口でない次数 1 のノードを繰り返し取り除いた残り（行き止まりの枝を除く）。
 *   O から向きを無視してたどれる部分だけを見る。
 * - 先に調べる条件（Boesch–Tindell）：核が連結で、両面通行でない橋がないこと。
 *   橋が一方通行なら、強連結な向き付けはない。
 * - 探索：単位ごとに向きを決めるバックトラック。決めていない単位を両向きとみなして強連結でなければ戻る。
 *   主車路の向きの組が違う解を、基準の向き（交互）に近い順に集める。基準を反転した側からも集める。
 */

import type { AisleDir } from './modules';
import type { GEdge, Graph } from './graph';

export interface OrientationInput {
  graph: Graph;
  /** エッジごとの端の切れ端（circulation.analyze の stub） */
  stub: readonly boolean[];
  /** 向きを選べる一方通行の車路と、基準の向き（中心線の順方向が 1） */
  units: ReadonlyMap<string, AisleDir>;
  /** 主車路（解どうしの違いを見る単位。先に決める） */
  primary: ReadonlySet<string>;
  /** 単位を決める順（小さいほど先）。なければキーの順 */
  order?: (a: string, b: string) => number;
}

export interface OrientationOptions {
  /** 集める解の最大数 */
  maxSolutions: number;
  /** 探索の手数の上限（片側ごと） */
  maxSteps: number;
}

export type OrientationOutcome =
  | { kind: 'solutions'; solutions: Map<string, AisleDir>[] }
  /** 強連結な向き付けがない（両面通行でない橋がある、または向きの決まった区間のために強連結でない） */
  | { kind: 'infeasible'; reason: 'bridge' | 'not-strong' | 'no-core' }
  /** 手数の上限までに解が見つからない */
  | { kind: 'exhausted' };

interface Arc {
  a: number;
  b: number;
  /** 両面通行 */
  two: boolean;
  /** 向きを選べる単位の番号（−1 なら向きが決まっている） */
  unit: number;
  /** 単位の向きが +1 のとき a → b に進む（決まっている区間は a → b が進める向き） */
  aligned: boolean;
}

/** 核のノードと区間（O はノード番号 graph.nodes.length） */
function core(input: OrientationInput): { arcs: Arc[]; nodes: number[]; O: number } {
  const { graph: g, stub } = input;
  const O = g.nodes.length;
  const unitIds = [...input.units.keys()];
  const unitOf = new Map(unitIds.map((k, i) => [k, i]));
  const arcs: Arc[] = [];
  g.edges.forEach((e: GEdge, i) => {
    if (stub[i]) return;
    const u = unitOf.get(e.aisleId);
    if (u !== undefined) arcs.push({ a: e.a, b: e.b, two: false, unit: u, aligned: true });
    else if (e.fwd && e.bwd) arcs.push({ a: e.a, b: e.b, two: true, unit: -1, aligned: true });
    else if (e.fwd) arcs.push({ a: e.a, b: e.b, two: false, unit: -1, aligned: true });
    else if (e.bwd) arcs.push({ a: e.b, b: e.a, two: false, unit: -1, aligned: true });
  });
  g.nodes.forEach((n, i) => {
    if (!n.entrance) return;
    if (n.entry && n.exit) arcs.push({ a: O, b: i, two: true, unit: -1, aligned: true });
    else if (n.entry) arcs.push({ a: O, b: i, two: false, unit: -1, aligned: true });
    else if (n.exit) arcs.push({ a: i, b: O, two: false, unit: -1, aligned: true });
  });

  // O から向きを無視してたどれる部分
  const N = O + 1;
  const alive = arcs.map(() => true);
  const incident = (): number[][] => {
    const inc: number[][] = Array.from({ length: N }, () => []);
    arcs.forEach((r, i) => {
      if (!alive[i]) return;
      (inc[r.a] as number[]).push(i);
      (inc[r.b] as number[]).push(i);
    });
    return inc;
  };
  let inc = incident();
  const reach = new Array<boolean>(N).fill(false);
  reach[O] = true;
  const stack = [O];
  while (stack.length > 0) {
    const u = stack.pop() as number;
    for (const ai of inc[u] as number[]) {
      const r = arcs[ai] as Arc;
      const v = r.a === u ? r.b : r.a;
      if (!reach[v]) {
        reach[v] = true;
        stack.push(v);
      }
    }
  }
  arcs.forEach((r, i) => {
    if (!reach[r.a] || !reach[r.b]) alive[i] = false;
  });
  inc = incident();

  // 行き止まりの枝を除く（O と出入口は残す）
  const deg = inc.map((l) => l.length);
  const queue: number[] = [];
  for (let v = 0; v < O; v++) {
    if (reach[v] && deg[v] === 1 && !(g.nodes[v]?.entrance ?? false)) queue.push(v);
  }
  while (queue.length > 0) {
    const v = queue.pop() as number;
    for (const ai of inc[v] as number[]) {
      if (!alive[ai]) continue;
      alive[ai] = false;
      const r = arcs[ai] as Arc;
      const w = r.a === v ? r.b : r.a;
      deg[v] = (deg[v] as number) - 1;
      deg[w] = (deg[w] as number) - 1;
      if (w !== O && deg[w] === 1 && !(g.nodes[w]?.entrance ?? false)) queue.push(w);
    }
  }
  const kept = arcs.filter((_, i) => alive[i]);
  const used = new Set<number>();
  for (const r of kept) {
    used.add(r.a);
    used.add(r.b);
  }
  return { arcs: kept, nodes: [...used], O };
}

/** 無向の多重グラフの橋（区間の番号） */
function bridges(arcs: readonly Arc[], N: number): number[] {
  const inc: number[][] = Array.from({ length: N }, () => []);
  arcs.forEach((r, i) => {
    (inc[r.a] as number[]).push(i);
    (inc[r.b] as number[]).push(i);
  });
  const disc = new Array<number>(N).fill(-1);
  const low = new Array<number>(N).fill(0);
  const out: number[] = [];
  let time = 0;
  for (let s = 0; s < N; s++) {
    if (disc[s] !== -1 || (inc[s] as number[]).length === 0) continue;
    // 反復版の DFS（親の区間の番号で、平行な区間を区別する）
    const st: { v: number; pe: number; k: number }[] = [{ v: s, pe: -1, k: 0 }];
    disc[s] = low[s] = time++;
    while (st.length > 0) {
      const top = st[st.length - 1] as { v: number; pe: number; k: number };
      const list = inc[top.v] as number[];
      if (top.k < list.length) {
        const ai = list[top.k++] as number;
        if (ai === top.pe) continue;
        const r = arcs[ai] as Arc;
        const w = r.a === top.v ? r.b : r.a;
        if (disc[w] === -1) {
          disc[w] = low[w] = time++;
          st.push({ v: w, pe: ai, k: 0 });
        } else {
          low[top.v] = Math.min(low[top.v] as number, disc[w] as number);
        }
      } else {
        st.pop();
        const parent = st[st.length - 1];
        if (parent) {
          low[parent.v] = Math.min(low[parent.v] as number, low[top.v] as number);
          if ((low[top.v] as number) > (disc[parent.v] as number)) out.push(top.pe);
        }
      }
    }
  }
  return out;
}

/**
 * 強連結か。assign[unit] が 0 の単位は両向きとみなす
 */
function strong(
  arcs: readonly Arc[],
  nodes: readonly number[],
  O: number,
  assign: readonly number[],
  fwdAdj: number[][],
  bwdAdj: number[][],
): boolean {
  for (const v of nodes) {
    (fwdAdj[v] as number[]).length = 0;
    (bwdAdj[v] as number[]).length = 0;
  }
  for (const r of arcs) {
    let ab: boolean;
    let ba: boolean;
    if (r.two) {
      ab = ba = true;
    } else if (r.unit < 0) {
      ab = true;
      ba = false;
    } else {
      const d = assign[r.unit] as number;
      ab = d === 0 || (d === 1) === r.aligned;
      ba = d === 0 || (d === -1) === r.aligned;
    }
    if (ab) {
      (fwdAdj[r.a] as number[]).push(r.b);
      (bwdAdj[r.b] as number[]).push(r.a);
    }
    if (ba) {
      (fwdAdj[r.b] as number[]).push(r.a);
      (bwdAdj[r.a] as number[]).push(r.b);
    }
  }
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
    return seen.size === nodes.length;
  };
  return covers(fwdAdj) && covers(bwdAdj);
}

export function findOrientations(
  input: OrientationInput,
  opts: OrientationOptions,
): OrientationOutcome {
  const { arcs, nodes, O } = core(input);
  if (arcs.length === 0 || !nodes.includes(O)) return { kind: 'infeasible', reason: 'no-core' };
  const N = O + 1;
  for (const bi of bridges(arcs, N)) {
    if (!(arcs[bi] as Arc).two) return { kind: 'infeasible', reason: 'bridge' };
  }
  const unitIds = [...input.units.keys()];
  const fwdAdj: number[][] = Array.from({ length: N }, () => []);
  const bwdAdj: number[][] = Array.from({ length: N }, () => []);
  const assign = unitIds.map(() => 0);
  if (!strong(arcs, nodes, O, assign, fwdAdj, bwdAdj)) {
    return { kind: 'infeasible', reason: 'not-strong' };
  }

  // 決める単位：核に区間がある単位。主車路が先
  const inCore = [...new Set(arcs.filter((r) => r.unit >= 0).map((r) => r.unit))];
  const cmp = input.order ?? ((a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0));
  const prim = (u: number): boolean => input.primary.has(unitIds[u] as string);
  inCore.sort(
    (p, q) => Number(prim(q)) - Number(prim(p)) || cmp(unitIds[p] as string, unitIds[q] as string),
  );
  const base = unitIds.map((k) => input.units.get(k) as AisleDir);
  let lastPrimary = -1;
  inCore.forEach((u, i) => {
    if (prim(u)) lastPrimary = i;
  });

  const solutions: Map<string, AisleDir>[] = [];
  const seen = new Set<string>();
  const signature = (): string =>
    inCore
      .filter(prim)
      .map((u) => (assign[u] === 1 ? '+' : '-'))
      .join('');

  const run = (flip: boolean, want: number): void => {
    let steps = 0;
    let found = 0;
    let jumpTo = Number.POSITIVE_INFINITY;
    const dfs = (i: number): void => {
      if (found >= want || steps >= opts.maxSteps) return;
      if (i === inCore.length) {
        const sig = signature();
        if (!seen.has(sig)) {
          seen.add(sig);
          const m = new Map<string, AisleDir>();
          for (const u of inCore) m.set(unitIds[u] as string, assign[u] as AisleDir);
          solutions.push(m);
          found++;
        }
        // 主車路の向きの組が違う解へ進む
        jumpTo = lastPrimary;
        return;
      }
      const u = inCore[i] as number;
      const first = (flip ? -(base[u] as number) : (base[u] as number)) as AisleDir;
      for (const d of [first, -first as AisleDir]) {
        if (found >= want || steps >= opts.maxSteps) break;
        steps++;
        assign[u] = d;
        if (strong(arcs, nodes, O, assign, fwdAdj, bwdAdj)) dfs(i + 1);
        assign[u] = 0;
        if (i > jumpTo) return;
        if (i === jumpTo) jumpTo = Number.POSITIVE_INFINITY;
      }
    };
    dfs(0);
  };

  const half = Math.ceil(opts.maxSolutions / 2);
  run(false, half);
  run(true, opts.maxSolutions - solutions.length);
  if (solutions.length === 0) return { kind: 'exhausted' };
  return { kind: 'solutions', solutions };
}
