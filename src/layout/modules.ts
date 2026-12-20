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
}

export type Strip = AisleStrip | RowStrip;

export interface StripPlan {
  strips: Strip[];
  /** 横断車路を除いたあとの台数（動的計画法の値） */
  stalls: number;
  aisles: number;
  rows: number;
}

/** 列の位置と向き（台数の計算に使う） */
export interface RowSpec {
  ya: number;
  face: RowFace;
  /** 向いている車路の進行方向 */
  dir: AisleDir;
}

export interface StripContext {
  readonly input: StripPlanInput;
  /** 主車路の帯 [ya, ya + a] を置ける x 区間 */
  aisleFree(ya: number): Interval[];
  rowBand(row: RowSpec): Band;
  /** 列の区画を置ける x' 区間（向いている車路の区間との共通部分） */
  rowFree(row: RowSpec, obstacles?: readonly Ring[]): Interval[];
  rowValue(row: RowSpec, obstacles?: readonly Ring[]): number;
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
  const { polys, D, a, P, cot, crossWidth: w, crossMode, entranceX } = input;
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
    return {
      ya: row.ya,
      yb: row.ya + D,
      slope: below ? row.dir * cot : -row.dir * cot,
      yFront: below ? row.ya : row.ya + D,
    };
  };

  const facedAisleYa = (row: RowSpec): number => (row.face === 'below' ? row.ya - a : row.ya + D);

  const rowFree = (row: RowSpec, obstacles: readonly Ring[] = []): Interval[] =>
    intersectIntervals(freeIntervals(polys, rowBand(row), obstacles), aisleFree(facedAisleYa(row)));

  const rowValue = (row: RowSpec, obstacles: readonly Ring[] = []): number => {
    if (obstacles.length > 0) return countInIntervals(rowFree(row, obstacles), P);
    const k = `${key(row.ya)}|${row.face}|${row.dir}`;
    let v = rowMemo.get(k);
    if (v === undefined) {
      v = countInIntervals(rowFree(row), P);
      rowMemo.set(k, v);
    }
    return v;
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

  return { input, aisleFree, rowBand, rowFree, rowValue, crossBands, crossRings };
}

// ---------------------------------------------------------------------------
// 動的計画法
// ---------------------------------------------------------------------------

type State = 'S' | 'A' | 'F' | 'P';
/** 置いた主車路の本数：0、奇数、2 以上の偶数 */
type K = 0 | 1 | 2;
type Choice = 'end' | 'A' | 'F' | 'P';

interface Value {
  stalls: number;
  aisles: number;
  rows: number;
}

interface Memo {
  value: Value;
  choice: Choice;
}

const ZERO: Value = { stalls: 0, aisles: 0, rows: 0 };

function better(p: Value, q: Value): boolean {
  if (p.stalls !== q.stalls) return p.stalls > q.stalls;
  if (p.aisles !== q.aisles) return p.aisles < q.aisles;
  return p.rows < q.rows;
}

function plus(v: Value, stalls: number, aisles: number, rows: number): Value {
  return { stalls: v.stalls + stalls, aisles: v.aisles + aisles, rows: v.rows + rows };
}

const nextK = (k: K): K => (k === 1 ? 2 : 1);

export function planStrips(ctx: StripContext): StripPlan {
  const { y0, yMax, D, a } = ctx.input;
  const f: AisleDir = ctx.input.firstDir ?? 1;
  /** 次に置く主車路の進行方向（下から交互に f, −f, …） */
  const nextDir = (k: K): AisleDir => (k === 1 ? -f : f) as AisleDir;
  /** 最後に置いた主車路の進行方向 */
  const lastDir = (k: K): AisleDir => (k === 1 ? f : -f) as AisleDir;
  const memo = new Map<string, Memo | null>();
  const fits = (y: number): boolean => y <= yMax + EPS_M;

  /** 2 本の主車路の間の列が、横断車路で失う台数 */
  const crossLoss = (y: number, s: State, k: K): number => {
    if (k === 0 || (s !== 'F' && s !== 'P')) return 0;
    const rows: RowSpec[] =
      s === 'F'
        ? [{ ya: y - D, face: 'below', dir: lastDir(k) }]
        : [
            { ya: y - 2 * D, face: 'below', dir: lastDir(k) },
            { ya: y - D, face: 'above', dir: nextDir(k) },
          ];
    const lowerYa = (s === 'F' ? y - D : y - 2 * D) - a;
    const bands = ctx.crossRings(lowerYa, y);
    if (bands.length === 0) return 0;
    let loss = 0;
    for (const r of rows) loss += ctx.rowValue(r) - ctx.rowValue(r, bands);
    return loss;
  };

  const best = (y: number, s: State, k: K): Memo | null => {
    const mk = `${key(y)}|${s}|${k}`;
    if (memo.has(mk)) return memo.get(mk) ?? null;
    let res: Memo | null = null;
    const consider = (v: Value, choice: Choice): void => {
      if (!res || better(v, res.value)) res = { value: v, choice };
    };
    if (s !== 'P') consider(ZERO, 'end');
    if (s !== 'A' && fits(y + a)) {
      const next = best(y + a, 'A', nextK(k));
      if (next) consider(plus(next.value, -crossLoss(y, s, k), 1, 0), 'A');
    }
    if (s === 'A' && fits(y + D)) {
      const next = best(y + D, 'F', k);
      const gain = ctx.rowValue({ ya: y, face: 'below', dir: lastDir(k) });
      if (next) consider(plus(next.value, gain, 0, 1), 'F');
    }
    if ((s === 'S' || s === 'F') && fits(y + D + a)) {
      const next = best(y + D, 'P', k);
      const gain = ctx.rowValue({ ya: y, face: 'above', dir: nextDir(k) });
      if (next) consider(plus(next.value, gain, 0, 1), 'P');
    }
    memo.set(mk, res);
    return res;
  };

  const root = best(y0, 'S', 0);
  const strips: Strip[] = [];
  if (!root) return { strips, stalls: 0, aisles: 0, rows: 0 };

  // 選んだ遷移をたどって帯の列を作る
  let y = y0;
  let s: State = 'S';
  let k: K = 0;
  let aisleCount = 0;
  let rowCount = 0;
  for (;;) {
    const m = memo.get(`${key(y)}|${s}|${k}`);
    if (!m || m.choice === 'end') break;
    if (m.choice === 'A') {
      strips.push({ kind: 'aisle', index: aisleCount, ya: y, yb: y + a, dir: nextDir(k) });
      aisleCount++;
      y += a;
      s = 'A';
      k = nextK(k);
    } else {
      const face: RowFace = m.choice === 'F' ? 'below' : 'above';
      const dir = face === 'below' ? lastDir(k) : nextDir(k);
      const band = ctx.rowBand({ ya: y, face, dir });
      strips.push({
        kind: 'row',
        index: rowCount,
        ya: y,
        yb: y + D,
        face,
        aisleIndex: face === 'below' ? aisleCount - 1 : aisleCount,
        slope: band.slope,
        yFront: band.yFront,
      });
      rowCount++;
      y += D;
      s = m.choice;
    }
  }
  return { strips, ...root.value };
}
