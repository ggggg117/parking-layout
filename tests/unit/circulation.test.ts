/**
 * 動線の検証の単体テスト：グラフ（graph.ts）、通れる区間・切れ端・行き止まり・転回スペース・
 * 回転の扇形（circulation.ts）、可視グラフの最短経路（visibility.ts）、コネクタ（connectors.ts）。
 */

import { describe, expect, it } from 'vitest';
import { resolveStandards } from '../../src/config/standards';
import type { Entrance, Ring } from '../../src/domain/types';
import { pointInRing } from '../../src/geo/polygon';
import { EPS_M, distance, type Vec2 } from '../../src/geo/vec';
import {
  analyze,
  findDeadEnds,
  turnaroundRect,
  turnSector,
  usableRanges,
} from '../../src/layout/circulation';
import {
  connectorWidths,
  createConnectorContext,
  entranceInfos,
  routeEntrance,
} from '../../src/layout/connectors';
import { buildGraph, type NetAisle } from '../../src/layout/graph';
import { createDomain, shortestPath, visible } from '../../src/layout/visibility';

const std = resolveStandards();
const v = (x: number, y: number): Vec2 => ({ x, y });

function aisle(
  id: string,
  pts: Vec2[],
  widthM: number,
  direction?: 1 | -1,
  kind: NetAisle['kind'] = 'main',
): NetAisle {
  return {
    id,
    kind,
    pts,
    widthM,
    oneWay: direction !== undefined,
    ...(direction !== undefined ? { direction } : {}),
  };
}

describe('buildGraph', () => {
  it('交差する 2 本の車路を交点で分け、端点・交点・出入口をノードにする', () => {
    const g = buildGraph(
      [aisle('a', [v(0, 0), v(20, 0)], 6), aisle('b', [v(10, -10), v(10, 10)], 6)],
      [{ p: v(0, 0), entry: true, exit: true }],
    );
    expect(g.nodes).toHaveLength(5);
    expect(g.edges).toHaveLength(4);
    const center = g.nodes.findIndex((n) => distance(n.p, v(10, 0)) < EPS_M);
    expect(center).toBeGreaterThanOrEqual(0);
    expect(g.adj[center]).toHaveLength(4);
    expect(g.nodes.filter((n) => n.entrance)).toHaveLength(1);
    // s は車路の始点からの長さ
    const pieces = g.edges.filter((e) => e.aisleId === 'a').map((e) => [e.s0, e.s1].sort());
    expect(pieces.flat().sort((p, q) => p - q)).toEqual([0, 10, 10, 20]);
  });

  it('一方通行の向き：direction 1 は中心線の順方向だけ、−1 は逆方向だけ', () => {
    const g = buildGraph(
      [aisle('p', [v(0, 0), v(10, 0)], 3.5, 1), aisle('q', [v(0, 5), v(10, 5)], 3.5, -1)],
      [],
    );
    const p = g.edges.find((e) => e.aisleId === 'p');
    const q = g.edges.find((e) => e.aisleId === 'q');
    const forwardIsAtoB = (e: NonNullable<typeof p>): boolean =>
      (g.nodes[e.a] as { p: Vec2 }).p.x < (g.nodes[e.b] as { p: Vec2 }).p.x;
    expect(p && (forwardIsAtoB(p) ? p.fwd && !p.bwd : p.bwd && !p.fwd)).toBe(true);
    expect(q && (forwardIsAtoB(q) ? q.bwd && !q.fwd : q.fwd && !q.bwd)).toBe(true);
  });
});

/** 一方通行の U 字：下の主車路は東向き、横断車路は北向き、上の主車路は西向き */
function uLoop(crossDir: 1 | -1): NetAisle[] {
  return [
    aisle('in', [v(0, -6), v(0, 0)], 3.5, 1, 'connector'),
    aisle('lo', [v(0, 0), v(30, 0)], 3.5, 1),
    aisle('x', [v(30, 0), v(30, 10)], 3.5, crossDir, 'cross'),
    aisle('hi', [v(0, 10), v(30, 10)], 3.5, -1),
    aisle('out', [v(0, 10), v(0, 16)], 3.5, 1, 'connector'),
  ];
}
const uEntrances = [
  { p: v(0, -6), entry: true, exit: false },
  { p: v(0, 16), entry: false, exit: true },
];

describe('analyze / usableRanges', () => {
  it('一方通行のループ：入口から入って出口へ抜けられる向きなら、すべて通れる', () => {
    const g = buildGraph(uLoop(1), uEntrances);
    const an = analyze(g);
    expect(an.usable.every((u) => u)).toBe(true);
    const r = usableRanges(g, an);
    expect(r.get('lo')).toEqual([[0, 30]]);
    expect(r.get('hi')).toEqual([[0, 30]]);
  });

  it('横断車路の向きが逆なら、主車路はどれも通れない（入口から出口へ抜けられない）', () => {
    const g = buildGraph(uLoop(-1), uEntrances);
    const an = analyze(g);
    const r = usableRanges(g, an);
    expect(r.get('lo')).toEqual([]);
    expect(r.get('hi')).toEqual([]);
  });

  it('出入口がない（assumeAll）ときは、すべてを通れるものとする', () => {
    const g = buildGraph(uLoop(-1), []);
    expect(analyze(g, true).usable.every((u) => u)).toBe(true);
  });

  it('交差点から先の短い端（幅の半分以下）は切れ端', () => {
    // 主車路の端が、横断車路の中心線から 2 m だけ先に出ている（横断車路の幅 6 m の半分以下）
    const g = buildGraph(
      [
        aisle('c', [v(0, -6), v(0, 0)], 6, undefined, 'connector'),
        aisle('m', [v(0, 0), v(32, 0)], 6),
        aisle('x', [v(30, -8), v(30, 8)], 6, undefined, 'cross'),
      ],
      [{ p: v(0, -6), entry: true, exit: true }],
    );
    const an = analyze(g);
    const tip = g.edges.findIndex((e) => e.aisleId === 'm' && Math.abs(e.len - 2) < EPS_M);
    expect(tip).toBeGreaterThanOrEqual(0);
    expect(an.stub[tip]).toBe(true);
    expect(an.usable[tip]).toBe(true);
    const long = g.edges.findIndex((e) => e.aisleId === 'm' && Math.abs(e.len - 30) < EPS_M);
    expect(an.stub[long]).toBe(false);
  });
});

describe('findDeadEnds / turnaroundRect', () => {
  it('両面通行の行き止まり：端から最寄りの分岐（出入口）までの長さ', () => {
    const g = buildGraph(
      [
        aisle('c', [v(0, -6), v(0, 0)], 6, undefined, 'connector'),
        aisle('m', [v(0, 0), v(40, 0)], 6),
      ],
      [{ p: v(0, -6), entry: true, exit: true }],
    );
    const an = analyze(g);
    const des = findDeadEnds(g, an);
    // 西の端（0,0）は分岐、東の端（40,0）が行き止まり：40 m ＋ コネクタ 6 m（出入口まで）
    expect(des).toHaveLength(1);
    const de = des[0];
    expect(de && distance((g.nodes[de.leaf] as { p: Vec2 }).p, v(40, 0))).toBeLessThan(EPS_M);
    expect(de?.length).toBeCloseTo(46, 6);
  });

  it('転回スペースは、端から車路に沿って長さ L、車路の縁から奥行き D の長方形', () => {
    const g = buildGraph(
      [
        aisle('c', [v(0, -6), v(0, 0)], 6, undefined, 'connector'),
        aisle('m', [v(0, 0), v(40, 0)], 6),
      ],
      [{ p: v(0, -6), entry: true, exit: true }],
    );
    const de = findDeadEnds(g, analyze(g))[0];
    expect(de).toBeDefined();
    if (!de) return;
    const rect = turnaroundRect(g, de, 1, 5, 5) as Ring;
    const xs = rect.map((p) => p.x);
    const ys = rect.map((p) => p.y);
    // 東の端から西へ 5 m、車路の左（端から見て内側へ向かう向きの左 = 南）
    expect(Math.min(...xs)).toBeCloseTo(35, 9);
    expect(Math.max(...xs)).toBeCloseTo(40, 9);
    expect(Math.max(...ys)).toBeCloseTo(-3, 9);
    expect(Math.min(...ys)).toBeCloseTo(-8, 9);
  });
});

describe('turnSector（回転の検証。DECISIONS Q10）', () => {
  /**
   * 直交する交差点（進入 u1 = 東、退出 u2 = 北）。扇形の頂点が 2 本の車路の帯の和の中にあるか。
   * 帯 1：|y| ≤ w1/2 かつ x ≤ w2/2、帯 2：|x| ≤ w2/2 かつ y ≥ −w1/2。
   */
  function insideBands(p: Vec2, w1: number, w2: number): boolean {
    const t = 1e-6;
    const inBand1 = Math.abs(p.y) <= w1 / 2 + t && p.x <= w2 / 2 + t;
    const inBand2 = Math.abs(p.x) <= w2 / 2 + t && p.y >= -w1 / 2 - t;
    return inBand1 || inBand2;
  }

  const inPiece = (pieces: Ring[], q: Vec2): boolean => pieces.some((pc) => pointInRing(q, pc));

  it.each([
    [6, 6],
    [4.5, 4.5],
    [3.5, 3.5],
    [3.5, 6],
  ])(
    '直交する交差点（幅 %s m → %s m）では、扇形は車路の帯の中に収まる（隅切りは不要）',
    (w1, w2) => {
      const sec = turnSector(v(0, 0), v(1, 0), w1, v(0, 1), w2, std);
      expect(sec).not.toBeNull();
      const pieces = sec?.pieces ?? [];
      for (const pc of pieces) {
        for (const p of pc) expect(insideBands(p, w1, w2)).toBe(true);
      }
      // 内側の隅（帯の外）のすぐ外の点は、扇形に入らない
      expect(inPiece(pieces, v(-w2 / 2 - 0.05, w1 / 2 + 0.05))).toBe(false);
    },
  );

  it('鋭い折り返し（120° の曲がり）では、扇形が内側の隅から帯の外にはみ出す（隅切りが要る）', () => {
    const a = (120 * Math.PI) / 180;
    const u2 = v(Math.cos(a), Math.sin(a));
    const sec = turnSector(v(0, 0), v(1, 0), 3.5, u2, 3.5, std);
    expect(sec).not.toBeNull();
    // 15° 刻みで 8 つの五角形
    expect(sec?.pieces).toHaveLength(8);
    // 内側の縁どうしの交点（内側の隅）：y = 1.75 と、退出の帯の内側の縁
    const nIn = v(-u2.y, u2.x);
    const x = (1.75 - 1.75 * nIn.y) / nIn.x; // p·nIn = 1.75 かつ y = 1.75
    const apex = v(x, 1.75);
    // 隅から、2 本の内側の縁の間（帯の外）へ少し入った点
    const bis = { x: -1 + u2.x, y: u2.y };
    const len = Math.hypot(bis.x, bis.y);
    const q = v(apex.x + (0.1 * bis.x) / len, apex.y + (0.1 * bis.y) / len);
    const inIn = (p: Vec2): boolean => p.x <= 1e-6 && Math.abs(p.y) <= 1.75 + 1e-6;
    const inOut = (p: Vec2): boolean =>
      p.x * u2.x + p.y * u2.y >= -1e-6 && Math.abs(p.x * u2.y - p.y * u2.x) <= 1.75 + 1e-6;
    expect(inIn(q) || inOut(q)).toBe(false);
    expect(inPiece(sec?.pieces ?? [], q)).toBe(true);
  });

  it('ほぼまっすぐ（5° 未満）や折り返し（175° 超）は扇形を作らない', () => {
    const small = (3 * Math.PI) / 180;
    expect(turnSector(v(0, 0), v(1, 0), 6, v(Math.cos(small), Math.sin(small)), 6, std)).toBeNull();
    expect(turnSector(v(0, 0), v(1, 0), 6, v(-1, 0.01), 6, std)).toBeNull();
  });
});

describe('visibility（可視グラフ）', () => {
  // L 字の領域：横 0〜20 × 0〜5 と 縦 15〜20 × 0〜20
  const L: Ring = [v(0, 0), v(20, 0), v(20, 20), v(15, 20), v(15, 5), v(0, 5)];
  const dom = createDomain([{ outer: L, holes: [] }]);

  it('凹の角をまたぐ 2 点は見通せない、同じ腕の中なら見通せる', () => {
    expect(visible(dom, v(2, 2), v(18, 18))).toBe(false);
    expect(visible(dom, v(2, 2), v(18, 2))).toBe(true);
    // 境界の上を通るのは可
    expect(visible(dom, v(0, 5), v(15, 5))).toBe(true);
  });

  it('最短経路は凹の角（15, 5）を経由する', () => {
    const p = v(2, 2);
    const target = { a: v(16, 18), b: v(19, 18) };
    const res = shortestPath(dom, [{ a: p, b: p }], [target]);
    expect(res).not.toBeNull();
    if (!res) return;
    expect(res.path.some((q) => distance(q, v(15, 5)) < EPS_M)).toBe(true);
    const expected = distance(p, v(15, 5)) + distance(v(15, 5), v(16, 18));
    expect(res.length).toBeCloseTo(expected, 6);
  });
});

describe('connectors', () => {
  it('試す幅：6 m から 0.5 m 刻みで、一方通行の法定最小値 3.5 m まで', () => {
    expect(connectorWidths(6, std)).toEqual([6, 5.5, 5, 4.5, 4, 3.5]);
    expect(connectorWidths(3.8, std)).toEqual([3.8, 3.5]);
    // 法定最小値より狭い出入口は、その幅だけ（警告は別に出る）
    expect(connectorWidths(3, std)).toEqual([3]);
  });

  it('入口・出口の片方しかないときは、すべてを両方に使えるものとみなす', () => {
    const ring: Ring = [v(0, 0), v(30, 0), v(30, 30), v(0, 30)];
    const e = (id: string, kind: Entrance['kind']): Entrance => ({
      id,
      edgeIndex: 0,
      t: 0.5,
      widthM: 6,
      kind,
    });
    const onlyIn = entranceInfos(ring, [e('a', 'in')]);
    expect(onlyIn.map((x) => [x.entry, x.exit])).toEqual([[true, true]]);
    const mixed = entranceInfos(ring, [e('a', 'in'), e('b', 'out')]);
    expect(mixed.map((x) => [x.entry, x.exit])).toEqual([
      [true, false],
      [false, true],
    ]);
  });

  it('旗竿地：幅 4 m の竿を、幅 4 m のコネクタで通す（狭めた印が付く）', () => {
    // 竿：x 13〜17 × y 0〜20、本体：0〜30 × 20〜50。道路は南の辺（竿の先）
    const ring: Ring = [
      v(13, 0),
      v(17, 0),
      v(17, 20),
      v(30, 20),
      v(30, 50),
      v(0, 50),
      v(0, 20),
      v(13, 20),
    ];
    const entrance: Entrance = { id: 'e1', edgeIndex: 0, t: 0.5, widthM: 4, kind: 'both' };
    const ctx = createConnectorContext([{ outer: ring, holes: [] }], ring, [entrance], std);
    const info = ctx.entrances[0];
    expect(info).toBeDefined();
    if (!info) return;
    const c = routeEntrance(ctx, info, [{ a: v(3, 35), b: v(27, 35) }]);
    expect(c).not.toBeNull();
    expect(c?.widthM).toBe(4);
    expect(c?.narrowed).toBe(true);
    expect(c?.oneWay).toBe(false);
    // 竿の中心線（x = 15）を通って本体の車路まで
    expect(c?.path[0]).toEqual(v(15, 0));
    const last = c?.path.at(-1);
    expect(last?.y).toBeCloseTo(35, 6);
    expect(c?.path.every((p) => p.y > 20 + EPS_M || Math.abs(p.x - 15) < 0.02)).toBe(true);
  });
});
