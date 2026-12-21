/**
 * DXF の出力（src/export/dxf.ts）。レイヤーと色、座標（平面直角座標のまま）、区画の番号、ヘッダーのコメント。
 * 固定ケース rect_30x50_cvs_center（中央にコンビニ、南に出入口）の 60° の案で確かめる。
 *
 * 書き出した DXF を CAD で開いて確かめるときは、DXF_OUT にファイル名を渡す
 * （例：DXF_OUT=/tmp/sample.dxf npx vitest run tests/unit/dxf.test.ts）。
 */

import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { STANDARDS, resolveStandards } from '../../src/config/standards';
import { createEvalContext, evaluateCandidate } from '../../src/layout/evaluate';
import { DXF_LAYERS, DXF_STYLE, buildDxf, readableAngleDeg } from '../../src/export/dxf';
import type { Vec2 } from '../../src/geo/vec';
import { drawingBounds, drawingData } from '../../src/export/drawingData';
import { loadFixture } from './fixtureLoader';

const fx = loadFixture('rect_30x50_cvs_center');
const ev = evaluateCandidate(createEvalContext(fx.input, STANDARDS), {
  axisDeg: 0,
  offsetM: 0,
  stallAngleDeg: 60,
  crossAisleMode: 'both',
});
const plan = ev.result;
const data = drawingData(fx.input, plan);
const dxf = buildDxf(data, { planLabel: 'test', createdAt: '2026-12-20T00:00:00Z' });
if (process.env.DXF_OUT) writeFileSync(process.env.DXF_OUT, dxf);

/** DXF のグループ（コード・値）の並び */
function groups(text: string): Array<[number, string]> {
  const lines = text.split(/\r?\n/);
  const out: Array<[number, string]> = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    out.push([Number((lines[i] as string).trim()), (lines[i + 1] as string).trim()]);
  }
  return out;
}

interface Entity {
  type: string;
  layer: string;
  codes: Array<[number, string]>;
}

/** ENTITIES の節の図形 */
function entities(text: string): Entity[] {
  const g = groups(text);
  const start = g.findIndex(
    ([c, v], i) => c === 2 && v === 'ENTITIES' && g[i - 1]?.[1] === 'SECTION',
  );
  const out: Entity[] = [];
  let cur: Entity | null = null;
  for (let i = start + 1; i < g.length; i++) {
    const [c, v] = g[i] as [number, string];
    if (c === 0) {
      if (v === 'ENDSEC') break;
      cur = { type: v, layer: '', codes: [] };
      out.push(cur);
    } else if (cur) {
      if (c === 8) cur.layer = v;
      cur.codes.push([c, v]);
    }
  }
  return out;
}

/** LAYER の表：名前 → 色 */
function layerTable(text: string): Map<string, number> {
  const g = groups(text);
  const out = new Map<string, number>();
  for (let i = 0; i < g.length; i++) {
    if (g[i]?.[0] !== 0 || g[i]?.[1] !== 'LAYER') continue;
    let name = '';
    let color = Number.NaN;
    for (let j = i + 1; j < g.length && g[j]?.[0] !== 0; j++) {
      const [c, v] = g[j] as [number, string];
      if (c === 2) name = v;
      if (c === 62) color = Number(v);
    }
    if (name) out.set(name, color);
  }
  return out;
}

const ents = entities(dxf);
const onLayer = (layer: string, type?: string): Entity[] =>
  ents.filter((e) => e.layer === layer && (type === undefined || e.type === type));

describe('DXF の出力', () => {
  it('先頭のコメント（999）に系番号と軸の向き（x ＝ 東、y ＝ 北）を書く', () => {
    const head = groups(dxf).slice(0, 6);
    expect(head.every(([c]) => c === 999)).toBe(true);
    const text = head.map(([, v]) => v).join('\n');
    expect(text).toContain('JGD2011 / Japan Plane Rectangular CS IX (EPSG:6677)');
    expect(text).toContain('x = East, y = North');
    expect(text).toContain('x ＝ 東、y ＝ 北（測量の X/Y とは逆）');
    // 単位は m（$INSUNITS = 6）
    expect(dxf).toMatch(/\$INSUNITS\n70\n6\n/);
  });

  it('レイヤーの名前と色（仕様 9）', () => {
    const t = layerTable(dxf);
    for (const [name, color] of Object.entries(DXF_LAYERS)) expect(t.get(name)).toBe(color);
    expect(DXF_LAYERS).toEqual({
      SITE: 7,
      BUILDING: 2,
      STALL: 4,
      STALL_ACC: 5,
      STALL_KEI: 3,
      AISLE: 8,
      ARROW: 3,
      DIM: 1,
      TEXT: 7,
    });
  });

  it('区画は STALL（車いす使用者用は STALL_ACC）、番号は TEXT に、区画の数だけある', () => {
    const acc = plan.stalls.filter((s) => s.kind === 'accessible').length;
    expect(plan.stalls.length).toBeGreaterThan(5);
    expect(acc).toBeGreaterThan(0);
    expect(onLayer('STALL', 'LWPOLYLINE')).toHaveLength(plan.stalls.length - acc);
    expect(onLayer('STALL_ACC', 'LWPOLYLINE')).toHaveLength(acc);
    const texts = onLayer('TEXT', 'TEXT').map((e) => e.codes.find(([c]) => c === 1)?.[1]);
    for (const s of plan.stalls) expect(texts).toContain(String(s.number));
    // 出入口の番号
    expect(texts).toContain('E1 IN/OUT');
  });

  it('軽自動車の区画は STALL_KEI（緑）に置く（DECISIONS M5-Q1-1）', () => {
    // 軽の上限 50% の rect_30x50 の 90°・軸 90°・横断車路 両端の案（画面の E2E の 1 位と同じ形）
    const fk = loadFixture('rect_30x50');
    const std = resolveStandards({ keiRatioDefault: 0.5 });
    const kplan = evaluateCandidate(createEvalContext(fk.input, std), {
      axisDeg: 90,
      offsetM: 0,
      stallAngleDeg: 90,
      crossAisleMode: 'both',
    }).result;
    const kei = kplan.stalls.filter((s) => s.kind === 'kei').length;
    const acc = kplan.stalls.filter((s) => s.kind === 'accessible').length;
    expect(kei).toBeGreaterThan(0);
    const kdxf = buildDxf(drawingData(fk.input, kplan), {
      planLabel: 'kei',
      createdAt: '2026-12-20T00:00:00Z',
    });
    const ents = entities(kdxf);
    const n = (layer: string): number =>
      ents.filter((e) => e.type === 'LWPOLYLINE' && e.layer === layer).length;
    expect(n('STALL_KEI')).toBe(kei);
    expect(n('STALL')).toBe(kplan.stalls.length - kei - acc);
    expect(n('STALL_ACC')).toBe(acc);
    expect(layerTable(kdxf).get('STALL_KEI')).toBe(3);
  });

  it('敷地・建物・車路・矢印・寸法がそれぞれのレイヤーにある', () => {
    expect(onLayer('SITE', 'LWPOLYLINE').length).toBeGreaterThanOrEqual(1);
    expect(onLayer('BUILDING', 'LWPOLYLINE')).toHaveLength(1);
    expect(onLayer('AISLE', 'LWPOLYLINE').length).toBe(
      data.aisles.length + data.turnarounds.length + data.cornerCuts.length,
    );
    expect(onLayer('ARROW', 'LWPOLYLINE').length).toBe(data.arrows.length);
    expect(data.arrows.length).toBeGreaterThan(0); // 60° は一方通行
    // 寸法：辺ごとに補助線 2・寸法線 1・斜線 2 の線と、長さの文字
    expect(onLayer('DIM', 'LINE')).toHaveLength(data.edges.length * 5);
    const dimTexts = onLayer('DIM', 'TEXT').map((e) => e.codes.find(([c]) => c === 1)?.[1]);
    expect(dimTexts.sort()).toEqual(['30.00', '30.00', '50.00', '50.00']);
  });

  it('出入口の番号は敷地の内側に置き、辺の寸法の文字と重ならない', () => {
    const pos = (e: Entity): Vec2 => {
      const num = (c: number): number => Number(e.codes.find(([cc]) => cc === c)?.[1]);
      // 中央寄せの文字は、位置合わせの点（11・21）が文字の中心
      return Number.isFinite(num(11)) ? { x: num(11), y: num(21) } : { x: num(10), y: num(20) };
    };
    const label = onLayer('TEXT', 'TEXT').find((e) =>
      e.codes.some(([c, v]) => c === 1 && v.startsWith('E1 ')),
    );
    if (!label) throw new Error('entrance label');
    const p = pos(label);
    const b = drawingBounds(data);
    expect(p.x).toBeGreaterThan(b.minX);
    expect(p.x).toBeLessThan(b.maxX);
    expect(p.y).toBeGreaterThan(b.minY);
    expect(p.y).toBeLessThan(b.maxY);
    const minGap = DXF_STYLE.dimTextHeightM + DXF_STYLE.entranceTextHeightM;
    for (const d of onLayer('DIM', 'TEXT')) {
      const q = pos(d);
      expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeGreaterThan(minGap);
    }
  });

  it('座標は平面直角座標のまま（敷地の頂点がそのまま出る）', () => {
    const site = onLayer('SITE', 'LWPOLYLINE')[0];
    if (!site) throw new Error('site polyline');
    const xs = site.codes.filter(([c]) => c === 10).map(([, v]) => Number(v));
    const ys = site.codes.filter(([c]) => c === 20).map(([, v]) => Number(v));
    const b = drawingBounds(data);
    expect(Math.min(...xs)).toBeCloseTo(b.minX, 9);
    expect(Math.max(...ys)).toBeCloseTo(b.maxY, 9);
    expect(b.maxX - b.minX).toBeCloseTo(30, 9);
    expect(b.maxY - b.minY).toBeCloseTo(50, 9);
    // 原点から離れた位置（固定ケースの origin）にある
    expect(b.minX).toBeCloseTo(fx.input.site.boundary.outer[0]?.x ?? Number.NaN, 9);
  });

  it('文字の向きは読める向き（−90° より大きく 90° 以下）', () => {
    const o = { x: 0, y: 0 };
    expect(readableAngleDeg(o, { x: 1, y: 0 })).toBeCloseTo(0, 12);
    expect(readableAngleDeg(o, { x: -1, y: 0 })).toBeCloseTo(0, 12);
    expect(readableAngleDeg(o, { x: 0, y: 1 })).toBeCloseTo(90, 12);
    expect(readableAngleDeg(o, { x: 0, y: -1 })).toBeCloseTo(90, 12);
    expect(readableAngleDeg(o, { x: -1, y: -1 })).toBeCloseTo(45, 12);
  });

  it('建物の入口の印（入口の点の円と、外へ出す線）を BUILDING に描く', () => {
    expect(onLayer('BUILDING', 'CIRCLE')).toHaveLength(1);
    expect(onLayer('BUILDING', 'LINE')).toHaveLength(1);
    const c = onLayer('BUILDING', 'CIRCLE')[0];
    if (!c || !data.buildingEntrance) throw new Error('entrance');
    const num = (code: number): number => Number(c.codes.find(([k]) => k === code)?.[1]);
    expect(num(10)).toBeCloseTo(data.buildingEntrance.point.x, 9);
    expect(num(20)).toBeCloseTo(data.buildingEntrance.point.y, 9);
    expect(num(40)).toBeCloseTo(DXF_STYLE.buildingEntranceRadiusM, 9);
  });

  it('L 字の建物は、外形の 6 つの頂点がそのまま BUILDING の閉じた線になる（M7-1）', () => {
    const outline = [
      { x: -9, y: -6.5 },
      { x: 9, y: -6.5 },
      { x: 9, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 6.5 },
      { x: -9, y: 6.5 },
    ];
    const lb = {
      ...(fx.input.building as NonNullable<typeof fx.input.building>),
      shape: { kind: 'polygon' as const, outline },
      entrance: { edgeIndex: 0, t: 0.5 },
    };
    const linput = { ...fx.input, building: lb };
    const lplan = evaluateCandidate(createEvalContext(linput, STANDARDS), {
      axisDeg: 0,
      offsetM: 0,
      stallAngleDeg: 90,
      crossAisleMode: 'none',
    }).result;
    const ldata = drawingData(linput, lplan);
    const lents = entities(buildDxf(ldata, { planLabel: 'L', createdAt: '2026-12-21T00:00:00Z' }));
    const polys = lents.filter((e) => e.layer === 'BUILDING' && e.type === 'LWPOLYLINE');
    expect(polys).toHaveLength(1);
    const xs = (polys[0]?.codes ?? []).filter(([k]) => k === 10).map(([, v]) => Number(v));
    const ys = (polys[0]?.codes ?? []).filter(([k]) => k === 20).map(([, v]) => Number(v));
    expect(xs).toHaveLength(6);
    const c = lb.center;
    // 回転角は固定ケースのまま（180°）：ローカル (x, y) → (−x, −y)
    const r = (lb.rotationDeg * Math.PI) / 180;
    outline.forEach((p, i) => {
      const wx = c.x + p.x * Math.cos(r) - p.y * Math.sin(r);
      const wy = c.y + p.x * Math.sin(r) + p.y * Math.cos(r);
      expect(Math.abs((xs[i] ?? Number.NaN) - wx)).toBeLessThan(1e-3);
      expect(Math.abs((ys[i] ?? Number.NaN) - wy)).toBeLessThan(1e-3);
    });
    // 辺の長さ（18・6.5・9・6.5・9・13）が 1mm 以内で一致する
    const lens = xs.map((x, i) => {
      const j = (i + 1) % xs.length;
      return Math.hypot((xs[j] as number) - x, (ys[j] as number) - (ys[i] as number));
    });
    [18, 6.5, 9, 6.5, 9, 13].forEach((len, i) =>
      expect(Math.abs((lens[i] ?? 0) - len)).toBeLessThan(1e-3),
    );
  });
});
