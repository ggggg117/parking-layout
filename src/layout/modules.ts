/**
 * 列モジュールの並べ方（仕様 7.2、設計書 §5.5）と横断車路（DECISIONS Q1）。純粋関数。
 *
 * 列の座標系（主車路が x の向き）で、y の向きに「区画の列 R（奥行き D）」と「主車路 A（幅 a）」を
 * 隙間なく積み重ねる。仕様の「ダブル」（R A R）、「シングル」（R A／A R）、「外周」（境界側の R が
 * 隣の A を共有）は、すべて次の文法で表せる。
 *
 *   状態：S（開始）／A（車路の直後）／F（直前の車路を向いた列の直後）／P（次の車路を向く列の直後）
 *   遷移：S → A, P, 終了    A → F, 終了    F → A, P, 終了    P → A（必ず）
 *
 * 動的計画法で、台数が最大になる並べ方を求める。同点なら車路の本数が少ない方、さらに同点なら
 * 列の数が少ない方を選ぶ。
 *
 * 横断車路（Q1）：隣り合う主車路の組ごとに、車路に直交する帯（幅 = 90° の両面通行の車路幅）を
 * 端に置く。横断車路で減る台数（2 本の車路の間の列の分）も動的計画法の中で数えるので、
 * 横断車路のモードごとに最適な並べ方を選ぶ。
 *
 * 軽自動車の列（DECISIONS Q3・P8）：標準の列（奥行き D・ピッチ P）を積んだ先の余りに、軽自動車の列
 * （奥行き Dk・ピッチ Pk）を maxRows 本まで置ける。奥行きが D に足りない余りの帯には軽の列が入り、
 * 軽の列どうしのダブル（Dk + a + Dk）も作れる。軽の列は標準の列のあとにだけ置く（標準の列の位置は
 * M4 までと同じ。余りの大きさは開始位置の探索で変わる）。軽の区画は「上限の割合」（keiRatio）までに
 * する：軽の台数 ≤ keiRatio × 総台数（solveWithKei）。keiRatio が 0 なら軽の列を考えない
 * （M4 までと同じ結果）。
 *
 * 角度付きの区画（一方通行）：主車路の向きを y の順に交互（firstDir, −firstDir, …）にする。
 * 区画は進行方向へ傾ける（奥の辺が進行方向へ D·cotθ ずれる）。横断車路は一方通行のループの一部で、
 * 下の車路の下流側の端では上へ、上流側の端では下へ向かう（M4 の確認）。
 */

import type { CrossAisleMode, PolygonM, Ring } from '../domain/types';
import { EPS_M } from '../geo/vec';
import {
  countInIntervals,
  freeIntervals,
  intersectIntervals,
  type Band,
  type Interval,
} from './intervals';

export type RowFace = 'below' | 'above';
export type AisleDir = 1 | -1;
/** 列の種類：標準の区画の列か、軽自動車の区画の列か */
export type RowKind = 'standard' | 'kei';

/** 軽自動車の列の寸法と上限（DECISIONS Q3・P8） */
export interface KeiRowSpec {
  /** 列の奥行き Dk */
  D: number;
  /** 区画のピッチ Pk */
  P: number;
  /** 軽の区画の上限の割合（0 より大きい） */
  ratio: number;
  /** 軽の列の数の上限（1 つの島） */
  maxRows: number;
}

export interface StripPlanInput {
  /** 島（列の座標系に回したもの） */
  polys: readonly PolygonM[];
  /** 積み始める y（島の y の最小値 ＋ 開始位置） */
  y0: number;
  /** 島の y の最大値 */
  yMax: number;
  /** 列の奥行き */
  D: number;
  /** 主車路の幅 */
  a: number;
  /** 区画のピッチ */
  P: number;
  /** cotθ（90° なら 0） */
  cot: number;
  crossWidth: number;
  crossMode: CrossAisleMode;
  /** 出入口の位置（列の座標系の x の平均）。片側の端の横断車路を、こちらに近い端に置く */
  entranceX: number | null;
  /** いちばん下の主車路の進行方向（一方通行の向きを反転して再試行するときは −1）。既定は 1 */
  firstDir?: AisleDir;
  /** 軽自動車の列（なければ標準の列だけ） */
  kei?: KeiRowSpec | null;
}

/** 横断車路の帯と、主車路の区間のどちらの端にあるか */
export interface CrossBand {
  ring: Ring;
  side: 'start' | 'end';
}

export interface AisleStrip {
  kind: 'aisle';
  /** 下から数えた主車路の番号 */
  index: number;
  ya: number;
  yb: number;
  dir: AisleDir;
}

export interface RowStrip {
  kind: 'row';
  /** 下から数えた列の番号 */
  index: number;
  ya: number;
  yb: number;
  face: RowFace;
  /** 向いている主車路の番号 */
  aisleIndex: number;
  /** せん断の傾き dx/dy */
  slope: number;
  /** 前辺（車路に接する辺）の y */
  yFront: number;
  /** 列の種類（標準・軽自動車） */
  rowKind: RowKind;
}

export type Strip = AisleStrip | RowStrip;

export interface StripPlan {
  strips: Strip[];
  /** 横断車路を除いたあとの台数（動的計画法の値） */
  stalls: number;
  /** そのうち軽自動車の区画 */
  kei: number;
  aisles: number;
  rows: number;
}

/** 列の位置と向き（台数の計算に使う） */
export interface RowSpec {
  ya: number;
  face: RowFace;
  /** 向いている車路の進行方向 */
  dir: AisleDir;
  /** 列の種類。既定は標準 */
  kind?: RowKind;
}

export interface StripContext {
  readonly input: StripPlanInput;
  /** 列の奥行きとピッチ（列の種類ごと） */
  rowDims(kind: RowKind): { D: number; P: number };
  /** 主車路の帯 [ya, ya + a] を置ける x 区間 */
  aisleFree(ya: number): Interval[];
  rowBand(row: RowSpec): Band;
  /** 列の区画を置ける x' 区間（向いている車路の区間との共通部分） */
  rowFree(row: RowSpec, obstacles?: readonly Ring[]): Interval[];
  rowValue(row: RowSpec, obstacles?: readonly Ring[]): number;
  /**
   * 列の台数の上限：向いている主車路の区間ごとに、区画の傾き（進行方向 ±1）の台数の多い方を足したもの。
   * 一方通行の向き付け（M4-Q1）で主車路の区間ごとに向きが変わっても、列の台数はこれを超えない。
   * 90° では傾きがないので rowValue と同じ（DECISIONS M5-Q2-2）
   */
  rowBoundValue(row: RowSpec, obstacles?: readonly Ring[]): number;
  /** 下の主車路（ya = lowerYa）と上の主車路（ya = upperYa）をつなぐ横断車路の帯 */
  crossBands(lowerYa: number, upperYa: number): CrossBand[];
  /** crossBands の帯の形だけ（障害物として使う） */
  crossRings(lowerYa: number, upperYa: number): Ring[];
}

const key = (y: number): number => Math.round(y * 1e6);

function rect(l: number, r: number, y1: number, y2: number): Ring {
  return [
    { x: l, y: y1 },
    { x: r, y: y1 },
    { x: r, y: y2 },
    { x: l, y: y2 },
  ];
}

function containing(segs: readonly Interval[], c: Interval): number {
  return segs.findIndex((s) => s[0] <= c[0] + EPS_M && c[1] <= s[1] + EPS_M);
}

export function createStripContext(input: StripPlanInput): StripContext {
  const { polys, a, cot, crossWidth: w, crossMode, entranceX } = input;
  const dimsStd = { D: input.D, P: input.P };
  const dimsKei = input.kei ? { D: input.kei.D, P: input.kei.P } : dimsStd;
  const rowDims = (kind: RowKind): { D: number; P: number } => (kind === 'kei' ? dimsKei : dimsStd);
  const aisleMemo = new Map<number, Interval[]>();
  const rowMemo = new Map<string, number>();
  const crossMemo = new Map<string, CrossBand[]>();
  const crossRingMemo = new Map<string, Ring[]>();

  const aisleFree = (ya: number): Interval[] => {
    const k = key(ya);
    let v = aisleMemo.get(k);
    if (!v) {
      v = freeIntervals(polys, { ya, yb: ya + a, slope: 0, yFront: ya });
      aisleMemo.set(k, v);
    }
    return v;
  };

  const rowBand = (row: RowSpec): Band => {
    // 奥へ進むと進行方向へずれる。下の車路を向く列は奥が +y、上の車路を向く列は奥が −y
    const below = row.face === 'below';
    const { D } = rowDims(row.kind ?? 'standard');
    return {
      ya: row.ya,
      yb: row.ya + D,
      slope: below ? row.dir * cot : -row.dir * cot,
      yFront: below ? row.ya : row.ya + D,
    };
  };

  const facedAisleYa = (row: RowSpec): number =>
    row.face === 'below' ? row.ya - a : row.ya + rowDims(row.kind ?? 'standard').D;

  const rowFree = (row: RowSpec, obstacles: readonly Ring[] = []): Interval[] =>
    intersectIntervals(freeIntervals(polys, rowBand(row), obstacles), aisleFree(facedAisleYa(row)));

  const rowValue = (row: RowSpec, obstacles: readonly Ring[] = []): number => {
    const kind = row.kind ?? 'standard';
    const { P } = rowDims(kind);
    if (obstacles.length > 0) return countInIntervals(rowFree(row, obstacles), P);
    const k = `${key(row.ya)}|${row.face}|${row.dir}|${kind}`;
    let v = rowMemo.get(k);
    if (v === undefined) {
      v = countInIntervals(rowFree(row), P);
      rowMemo.set(k, v);
    }
    return v;
  };

  const boundMemo = new Map<string, number>();
  const rowBoundValue = (row: RowSpec, obstacles: readonly Ring[] = []): number => {
    if (cot === 0) return rowValue(row, obstacles);
    const kind = row.kind ?? 'standard';
    const k = `${key(row.ya)}|${row.face}|${kind}`;
    if (obstacles.length === 0) {
      const v = boundMemo.get(k);
      if (v !== undefined) return v;
    }
    const { P } = rowDims(kind);
    const free = ([1, -1] as const).map((dir) =>
      freeIntervals(polys, rowBand({ ...row, dir }), obstacles),
    );
    let n = 0;
    for (const seg of aisleFree(facedAisleYa(row))) {
      n += Math.max(...free.map((f) => countInIntervals(intersectIntervals(f, [seg]), P)));
    }
    if (obstacles.length === 0) boundMemo.set(k, n);
    return n;
  };

  const crossBands = (lowerYa: number, upperYa: number): CrossBand[] => {
    if (crossMode === 'none') return [];
    const mk = `${key(lowerYa)}|${key(upperYa)}`;
    const cached = crossMemo.get(mk);
    if (cached) return cached;
    const y1 = lowerYa;
    const y2 = upperYa + a;
    const C = freeIntervals(polys, { ya: y1, yb: y2, slope: 0, yFront: y1 });
    const segLo = aisleFree(lowerYa);
    const segHi = aisleFree(upperYa);
    // 2 本の車路のどの部分（区間）どうしをつなぐかで分ける（U 字形の島など）
    const groups = new Map<string, Interval[]>();
    for (const c of C) {
      if (c[1] - c[0] < w - EPS_M) continue;
      const i = containing(segLo, c);
      const j = containing(segHi, c);
      if (i < 0 || j < 0) continue;
      const g = `${i}|${j}`;
      const list = groups.get(g);
      if (list) list.push(c);
      else groups.set(g, [c]);
    }
    const out: CrossBand[] = [];
    for (const list of groups.values()) {
      const first = list[0] as Interval;
      const last = list[list.length - 1] as Interval;
      const start: Interval = [first[0], first[0] + w];
      const end: Interval = [last[1] - w, last[1]];
      if (crossMode === 'oneEnd') {
        let pick = start;
        let side: CrossBand['side'] = 'start';
        if (entranceX !== null) {
          const ds = Math.abs(entranceX - (start[0] + start[1]) / 2);
          const de = Math.abs(entranceX - (end[0] + end[1]) / 2);
          if (de < ds - EPS_M) {
            pick = end;
            side = 'end';
          }
        }
        out.push({ ring: rect(pick[0], pick[1], y1, y2), side });
      } else {
        out.push({ ring: rect(start[0], start[1], y1, y2), side: 'start' });
        // 2 本の間隔が横断車路の幅以上ある場合だけ、反対側の端にも置く（設計書 §5.6）
        if (end[0] - start[1] >= w - EPS_M) {
          out.push({ ring: rect(end[0], end[1], y1, y2), side: 'end' });
        }
      }
    }
    crossMemo.set(mk, out);
    return out;
  };

  const crossRings = (lowerYa: number, upperYa: number): Ring[] => {
    const mk = `${key(lowerYa)}|${key(upperYa)}`;
    let v = crossRingMemo.get(mk);
    if (!v) {
      v = crossBands(lowerYa, upperYa).map((b) => b.ring);
      crossRingMemo.set(mk, v);
    }
    return v;
  };

  return {
    input,
    rowDims,
    aisleFree,
    rowBand,
    rowFree,
    rowValue,
    rowBoundValue,
    crossBands,
    crossRings,
  };
}

// ---------------------------------------------------------------------------
// 動的計画法
// ---------------------------------------------------------------------------

type State = 'S' | 'A' | 'F' | 'P';
/** 置いた主車路の本数：0、奇数、2 以上の偶数 */
type K = 0 | 1 | 2;
/** 遷移：主車路、列（F：下の車路を向く、P：上の車路を向く。k は軽自動車の列） */
type Step = 'A' | 'F' | 'P' | 'Fk' | 'Pk';

/** 状態：y、状態、車路の本数、直前の車路のあとの列の種類の並び（横断車路で失う台数の計算に使う） */
interface Pos {
  y: number;
  s: State;
  k: K;
  tail: string;
}

interface Value {
  stalls: number;
  kei: number;
  aisles: number;
  rows: number;
}

const ZERO: Value = { stalls: 0, kei: 0, aisles: 0, rows: 0 };

/** 台数が多い → 車路が少ない → 列が少ない → 軽が少ない */
function better(p: Value, q: Value): boolean {
  if (p.stalls !== q.stalls) return p.stalls > q.stalls;
  if (p.aisles !== q.aisles) return p.aisles < q.aisles;
  if (p.rows !== q.rows) return p.rows < q.rows;
  return p.kei < q.kei;
}

function plus(v: Value, w: Value): Value {
  return {
    stalls: v.stalls + w.stalls,
    kei: v.kei + w.kei,
    aisles: v.aisles + w.aisles,
    rows: v.rows + w.rows,
  };
}

const nextK = (k: K): K => (k === 1 ? 2 : 1);

/** 列の種類の記号（直前の列の種類の並び） */
const KIND_CODE: Record<RowKind, string> = { standard: 's', kei: 'k' };
const kindOf = (c: string | undefined): RowKind => (c === 'k' ? 'kei' : 'standard');
const stepKind = (step: Step): RowKind => (step === 'Fk' || step === 'Pk' ? 'kei' : 'standard');
const posKey = (p: Pos): string => `${key(p.y)}|${p.s}|${p.k}|${p.tail}`;

/**
 * 動的計画法の目的：plan は実際の並べ方（列の台数は交互の向きで数える）。bound は台数の上限
 * （列の台数は rowBoundValue。一方通行の向きに関係しない）
 */
type SolveMode = 'plan' | 'bound';

/** 帯を積む遷移（動的計画法の両方の向きで使う） */
function createWalker(ctx: StripContext, mode: SolveMode = 'plan') {
  const value = (row: RowSpec, obstacles?: readonly Ring[]): number =>
    mode === 'bound' ? ctx.rowBoundValue(row, obstacles) : ctx.rowValue(row, obstacles);
  const { y0, yMax, a } = ctx.input;
  const f: AisleDir = ctx.input.firstDir ?? 1;
  /** 次に置く主車路の進行方向（下から交互に f, −f, …） */
  const nextDir = (k: K): AisleDir => (k === 1 ? -f : f) as AisleDir;
  /** 最後に置いた主車路の進行方向 */
  const lastDir = (k: K): AisleDir => (k === 1 ? f : -f) as AisleDir;
  const fits = (y: number): boolean => y <= yMax + EPS_M;
  const depth = (kind: RowKind): number => ctx.rowDims(kind).D;
  const lossMemo = new Map<string, [number, number]>();

  /** 2 本の主車路の間の列が、横断車路で失う台数（うち軽） */
  const crossLossOf = (p: Pos): [number, number] => {
    const { y, s, k, tail } = p;
    const rows: RowSpec[] = [];
    let lowerYa: number;
    if (s === 'F') {
      const kf = kindOf(tail[0]);
      const ya = y - depth(kf);
      rows.push({ ya, face: 'below', dir: lastDir(k), kind: kf });
      lowerYa = ya - a;
    } else {
      const kf = kindOf(tail[0]);
      const kp = kindOf(tail[1]);
      const yp = y - depth(kp);
      const yf = yp - depth(kf);
      rows.push({ ya: yf, face: 'below', dir: lastDir(k), kind: kf });
      rows.push({ ya: yp, face: 'above', dir: nextDir(k), kind: kp });
      lowerYa = yf - a;
    }
    const bands = ctx.crossRings(lowerYa, y);
    if (bands.length === 0) return [0, 0];
    let loss = 0;
    let lossKei = 0;
    for (const r of rows) {
      const d = value(r) - value(r, bands);
      loss += d;
      if (r.kind === 'kei') lossKei += d;
    }
    return [loss, lossKei];
  };
  const crossLoss = (p: Pos): [number, number] => {
    if (p.k === 0 || (p.s !== 'F' && p.s !== 'P')) return [0, 0];
    const lk = posKey(p);
    let v = lossMemo.get(lk);
    if (!v) {
      v = crossLossOf(p);
      lossMemo.set(lk, v);
    }
    return v;
  };

  /** p から step で進んだ先の状態と、増える値。進めなければ null */
  const advance = (p: Pos, step: Step): { to: Pos; gain: Value } | null => {
    const { y, s, k, tail } = p;
    if (step === 'A') {
      if (s === 'A' || !fits(y + a)) return null;
      const [loss, lossKei] = crossLoss(p);
      return {
        to: { y: y + a, s: 'A', k: nextK(k), tail: '' },
        gain: { stalls: -loss, kei: -lossKei, aisles: 1, rows: 0 },
      };
    }
    const kind = stepKind(step);
    const D = depth(kind);
    const code = KIND_CODE[kind];
    if (step === 'F' || step === 'Fk') {
      if (s !== 'A' || !fits(y + D)) return null;
      const n = value({ ya: y, face: 'below', dir: lastDir(k), kind });
      return {
        to: { y: y + D, s: 'F', k, tail: code },
        gain: { stalls: n, kei: kind === 'kei' ? n : 0, aisles: 0, rows: 1 },
      };
    }
    if ((s !== 'S' && s !== 'F') || !fits(y + D + a)) return null;
    const n = value({ ya: y, face: 'above', dir: nextDir(k), kind });
    return {
      to: { y: y + D, s: 'P', k, tail: s === 'F' ? tail + code : code },
      gain: { stalls: n, kei: kind === 'kei' ? n : 0, aisles: 0, rows: 1 },
    };
  };

  /** 選んだ遷移の並びから帯の列を作る */
  const build = (steps: readonly Step[], value: Value): StripPlan => {
    const strips: Strip[] = [];
    let p: Pos = { y: y0, s: 'S', k: 0, tail: '' };
    let aisleCount = 0;
    let rowCount = 0;
    for (const step of steps) {
      if (step === 'A') {
        strips.push({ kind: 'aisle', index: aisleCount, ya: p.y, yb: p.y + a, dir: nextDir(p.k) });
        aisleCount++;
      } else {
        const rowKind = stepKind(step);
        const face: RowFace = step === 'F' || step === 'Fk' ? 'below' : 'above';
        const dir = face === 'below' ? lastDir(p.k) : nextDir(p.k);
        const band = ctx.rowBand({ ya: p.y, face, dir, kind: rowKind });
        strips.push({
          kind: 'row',
          index: rowCount,
          ya: p.y,
          yb: p.y + depth(rowKind),
          face,
          aisleIndex: face === 'below' ? aisleCount - 1 : aisleCount,
          slope: band.slope,
          yFront: band.yFront,
          rowKind,
        });
        rowCount++;
      }
      const next = advance(p, step);
      if (!next) break;
      p = next.to;
    }
    return { strips, ...value };
  };

  return { start: { y: y0, s: 'S', k: 0, tail: '' } as Pos, advance, build };
}

/** 標準の列だけで、台数が最大になる並べ方（後ろ向きの動的計画法。M4 までと同じ） */
function solveStandard(ctx: StripContext, mode: SolveMode = 'plan'): StripPlan {
  const w = createWalker(ctx, mode);
  const memo = new Map<string, { value: Value; choice: Step | 'end' } | null>();
  const best = (p: Pos): { value: Value; choice: Step | 'end' } | null => {
    const mk = posKey(p);
    if (memo.has(mk)) return memo.get(mk) ?? null;
    let res: { value: Value; choice: Step | 'end' } | null = null;
    const consider = (v: Value, choice: Step | 'end'): void => {
      if (!res || better(v, res.value)) res = { value: v, choice };
    };
    if (p.s !== 'P') consider(ZERO, 'end');
    for (const step of ['A', 'F', 'P'] as const) {
      const r = w.advance(p, step);
      if (!r) continue;
      const next = best(r.to);
      if (next) consider(plus(next.value, r.gain), step);
    }
    memo.set(mk, res);
    return res;
  };
  const root = best(w.start);
  if (!root) return { strips: [], stalls: 0, kei: 0, aisles: 0, rows: 0 };
  const steps: Step[] = [];
  let p = w.start;
  for (;;) {
    const m = memo.get(posKey(p));
    if (!m || m.choice === 'end') break;
    steps.push(m.choice);
    const r = w.advance(p, m.choice);
    if (!r) break;
    p = r.to;
  }
  return w.build(steps, root.value);
}

/**
 * 軽自動車の列を含む並べ方（DECISIONS Q3・P8）。標準の列を積んだ先に、軽の列を maxRows 本まで置く。
 *
 * 前向きの動的計画法で、標準の列だけで各状態に至る最大の台数を求め、各状態から軽の列で終える
 * 並べ方をすべて試す。上限の割合（軽 ≤ r × 総台数）を守るもののうち、台数が最大のものを選ぶ。
 * 軽の台数は終わりの部分だけで決まり、手前の台数は多いほど上限も守りやすいので、これで最適になる。
 *
 * mode が bound のときは、台数の上限だけを返す（strips は空）。列の台数は rowBoundValue で数え、
 * 上限の割合は、完全評価で超えた分の軽の区画を除いたあと（capKeiStalls）の台数の上限で扱う：
 * 標準 S 台・軽 K 台の並べ方の台数は、軽を除いたあと min(S + K, floor(S ÷ (1 − r))) を超えない
 * （軽 ≤ r × 総台数 なので 総台数 × (1 − r) ≤ S）。軽を使わない並べ方も含めた最大を返す
 */
function solveWithKei(ctx: StripContext, kei: KeiRowSpec, mode: SolveMode = 'plan'): StripPlan {
  const w = createWalker(ctx, mode);
  const ratio = kei.ratio;
  // 1. 標準の列だけでたどれる状態と遷移（y の順に処理する。遷移で y は必ず増える）
  interface Node {
    p: Pos;
    value: Value | null;
    prev: string | null;
    step: Step | null;
    edges: Array<{ step: Step; to: string; gain: Value }>;
  }
  const nodes = new Map<string, Node>();
  const startKey = posKey(w.start);
  nodes.set(startKey, { p: w.start, value: ZERO, prev: null, step: null, edges: [] });
  const stack: string[] = [startKey];
  while (stack.length > 0) {
    const node = nodes.get(stack.pop() as string) as Node;
    for (const step of ['A', 'F', 'P'] as const) {
      const r = w.advance(node.p, step);
      if (!r) continue;
      const k = posKey(r.to);
      node.edges.push({ step, to: k, gain: r.gain });
      if (!nodes.has(k)) {
        nodes.set(k, { p: r.to, value: null, prev: null, step: null, edges: [] });
        stack.push(k);
      }
    }
  }
  const order = [...nodes.entries()].sort((x, y) => x[1].p.y - y[1].p.y);
  for (const [k, node] of order) {
    if (!node.value) continue;
    for (const e of node.edges) {
      const to = nodes.get(e.to) as Node;
      const v = plus(node.value, e.gain);
      if (!to.value || better(v, to.value)) {
        to.value = v;
        to.prev = k;
        to.step = e.step;
      }
    }
  }

  // 2. 各状態から、軽の列で終える並べ方（軽の列は 1 本以上 maxRows 本まで。空の終わり方は別に数える）
  const endings = (p: Pos, m: number, hasKei: boolean): Array<{ value: Value; steps: Step[] }> => {
    const out: Array<{ value: Value; steps: Step[] }> = [];
    if (hasKei && p.s !== 'P') out.push({ value: ZERO, steps: [] });
    for (const step of ['A', 'Fk', 'Pk'] as const) {
      if (step !== 'A' && m >= kei.maxRows) continue;
      const r = w.advance(p, step);
      if (!r) continue;
      const m2 = step === 'A' ? m : m + 1;
      for (const e of endings(r.to, m2, hasKei || step !== 'A')) {
        out.push({ value: plus(r.gain, e.value), steps: [step, ...e.steps] });
      }
    }
    return out;
  };

  // 標準の列だけで終える並べ方のうち最良のもの（軽は 0 台なので上限を必ず守る）
  let best: { value: Value; at: string; tail: Step[] } | null = null;
  const reached = order.filter(([, n]) => n.value !== null) as Array<
    [string, Node & { value: Value }]
  >;
  for (const [k, node] of reached) {
    if (node.p.s === 'P') continue;
    if (!best || better(node.value, best.value)) best = { value: node.value, at: k, tail: [] };
  }
  // 軽の列で増える台数の上限：1 列の台数は、帯の長さ（多角形の x の範囲）を Pk で割った数を超えない。
  // これに届かない状態は、軽の列で終えても最良を超えないので、終わり方を数えない（結果は変わらない）
  let xMin = Number.POSITIVE_INFINITY;
  let xMax = Number.NEGATIVE_INFINITY;
  for (const poly of ctx.input.polys)
    for (const q of poly.outer) {
      xMin = Math.min(xMin, q.x);
      xMax = Math.max(xMax, q.x);
    }
  const keiGainMax = kei.maxRows * (Math.floor(Math.max(0, xMax - xMin) / kei.P) + 1);
  reached.sort((x, y) => y[1].value.stalls - x[1].value.stalls);
  if (mode === 'bound') {
    const capped = (v: Value): number =>
      ratio >= 1
        ? v.stalls
        : Math.min(v.stalls, Math.floor((v.stalls - v.kei + 1e-6) / (1 - ratio)));
    let bound = best ? best.value.stalls : 0;
    for (const [, node] of reached) {
      if (node.value.stalls + keiGainMax < bound) break;
      for (const e of endings(node.p, 0, false)) {
        bound = Math.max(bound, capped(plus(node.value, e.value)));
      }
    }
    return { strips: [], stalls: bound, kei: 0, aisles: 0, rows: 0 };
  }
  for (const [k, node] of reached) {
    if (best && node.value.stalls + keiGainMax < best.value.stalls) break;
    for (const e of endings(node.p, 0, false)) {
      const v = plus(node.value, e.value);
      if (v.kei > ratio * v.stalls + 1e-9) continue;
      if (!best || better(v, best.value)) best = { value: v, at: k, tail: e.steps };
    }
  }
  if (!best) return { strips: [], stalls: 0, kei: 0, aisles: 0, rows: 0 };

  // 3. 手前の遷移をたどる
  const head: Step[] = [];
  let cur: string | null = best.at;
  while (cur !== null) {
    const node = nodes.get(cur);
    if (!node || node.step === null) break;
    head.push(node.step);
    cur = node.prev;
  }
  head.reverse();
  return w.build([...head, ...best.tail], best.value);
}

/** 台数が最大になる帯の並べ方。軽自動車の列があれば、軽の台数を上限の割合までにする */
export function planStrips(ctx: StripContext): StripPlan {
  const kei = ctx.input.kei;
  if (!kei || kei.ratio <= 0 || kei.maxRows <= 0) return solveStandard(ctx);
  return solveWithKei(ctx, kei);
}

/**
 * 完全評価の台数の上限（探索の枝刈りに使う。DECISIONS M5-Q2-2）。完全評価は、planStrips の並べ方を
 * いちばん下の主車路の向き firstDir = ±1 の両方で作り、一方通行の向き付けで主車路の区間ごとに向きを
 * 変えることがある。区画の傾きは向きで変わり、斜めの辺に沿う列の台数も変わるので、列の台数を
 * 両方の傾きの多い方（区間ごと）で数えた動的計画法の値を上限にする。コネクタ・転回スペース・
 * 車いす使用者用区画・軽の上限の処理は台数を増やさない。90° では planStrips の台数と同じ
 */
export function stripsUpperBound(ctx: StripContext): number {
  const kei = ctx.input.kei;
  if (!kei || kei.ratio <= 0 || kei.maxRows <= 0) return solveStandard(ctx, 'bound').stalls;
  return solveWithKei(ctx, kei, 'bound').stalls;
}
