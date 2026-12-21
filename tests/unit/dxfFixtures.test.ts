/**
 * テスト用の DXF（tests/fixtures/dxf、scripts/gen_dxf_fixtures.py で作る）の読み込み（設計書 M7 §7.2）。
 *
 *   - 寸法の一致：直線の辺の長さが元の図面と 1mm 以内。面積は「周長 × 1mm」以内
 *   - 文字コード（Shift_JIS のレイヤー名・文字）、単位（$INSUNITS・大きさからの判断）
 *   - 読み込めなかった要素の理由ごとの件数
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { IMPORT, type LengthUnit } from '../../src/config/import';
import {
  buildDrawing,
  estimateUnit,
  readDxf,
  type DrawingShape,
  type DxfFile,
} from '../../src/import/dxf';
import { edgeLengths, perimeter } from '../../src/geo/polygon';

const DIR = new URL('../fixtures/dxf/', import.meta.url).pathname;

interface ExpectedShape {
  layer: string;
  areaM2: number;
  edgesM?: number[];
  vertices?: number[][];
  perimeterM?: number;
  straightEdgesM?: number[];
}

interface ExpectedFile {
  encoding: 'utf-8' | 'shift_jis';
  headerUnit: LengthUnit | null;
  estimatedUnit?: LengthUnit;
  layers: string[];
  shapes: ExpectedShape[];
  issues: Record<string, number>;
  openGapM?: number;
  texts: string[];
}

const EXPECTED = JSON.parse(readFileSync(`${DIR}expected.json`, 'utf8')) as Record<
  string,
  ExpectedFile
>;

/** 1mm */
const TOL = 0.001;

function load(name: string): DxfFile {
  const r = readDxf(new Uint8Array(readFileSync(`${DIR}${name}`)));
  if (!r.ok) throw new Error(`${name}: ${r.error}`);
  return r.file;
}

/** 辺の長さの列が、回転（始まりの頂点の違い）を除いて tol 以内で一致するか */
function cyclicMatch(actual: number[], expected: number[], tol: number): boolean {
  if (actual.length !== expected.length) return false;
  const n = actual.length;
  for (let s = 0; s < n; s++) {
    let ok = true;
    for (let i = 0; i < n && ok; i++)
      ok = Math.abs((actual[(s + i) % n] ?? NaN) - (expected[i] ?? NaN)) <= tol;
    if (ok) return true;
  }
  return false;
}

/** 頂点の列が、回転を除いて tol 以内で一致するか */
function verticesMatch(shape: DrawingShape, expected: number[][], tol: number): boolean {
  const n = shape.ring.length;
  if (n !== expected.length) return false;
  for (let s = 0; s < n; s++) {
    let ok = true;
    for (let i = 0; i < n && ok; i++) {
      const p = shape.ring[(s + i) % n];
      const q = expected[i] ?? [];
      ok = !!p && Math.hypot(p.x - (q[0] ?? NaN), p.y - (q[1] ?? NaN)) <= tol;
    }
    if (ok) return true;
  }
  return false;
}

function unitOf(file: DxfFile): LengthUnit {
  if (file.headerUnit.kind === 'unit') return file.headerUnit.unit;
  const u = estimateUnit(file.doc);
  if (!u) throw new Error('unit');
  return u;
}

describe.each(Object.keys(EXPECTED))('テスト用の DXF：%s', (name) => {
  const exp = EXPECTED[name] as ExpectedFile;
  const file = load(name);
  const unit = unitOf(file);
  const build = buildDrawing(file.doc, IMPORT.metersPerUnit[unit]);

  it('文字コードと単位', () => {
    expect(file.encoding).toBe(exp.encoding);
    if (exp.headerUnit) {
      expect(file.headerUnit).toMatchObject({ kind: 'unit', unit: exp.headerUnit });
    } else {
      expect(file.headerUnit.kind).toBe('none');
      expect(estimateUnit(file.doc)).toBe(exp.estimatedUnit);
    }
  });

  it('レイヤーの名前（テーブルの順）', () => {
    expect(build.layers).toEqual(exp.layers);
  });

  it('閉じた図形の数・面積（周長 × 1mm 以内）・直線の辺の長さ（1mm 以内）', () => {
    expect(build.shapes.length).toBe(exp.shapes.length);
    const remaining = [...build.shapes];
    for (const e of exp.shapes) {
      // 同じレイヤーで面積が最も近い図形と比べる
      const cands = remaining.filter((s) => s.layer === e.layer);
      cands.sort((a, b) => Math.abs(a.areaM2 - e.areaM2) - Math.abs(b.areaM2 - e.areaM2));
      const s = cands[0];
      expect(s, `${e.layer} ${e.areaM2}`).toBeDefined();
      if (!s) continue;
      remaining.splice(remaining.indexOf(s), 1);
      const per = perimeter(s.ring);
      expect(Math.abs(s.areaM2 - e.areaM2)).toBeLessThanOrEqual(per * TOL);
      if (e.edgesM) {
        expect(cyclicMatch(edgeLengths(s.ring), e.edgesM, TOL)).toBe(true);
        // 直線だけの図形では、ずれは浮動小数点の誤差だけ
        expect(Math.abs(s.areaM2 - e.areaM2)).toBeLessThan(1e-6);
      }
      if (e.vertices) expect(verticesMatch(s, e.vertices, TOL)).toBe(true);
      if (e.perimeterM !== undefined) expect(Math.abs(per - e.perimeterM)).toBeLessThan(per * TOL);
      if (e.straightEdgesM) {
        const lens = edgeLengths(s.ring);
        for (const want of e.straightEdgesM)
          expect(lens.some((l) => Math.abs(l - want) <= TOL)).toBe(true);
      }
      // 反時計回り
      let a2 = 0;
      s.ring.forEach((p, i) => {
        const q = s.ring[(i + 1) % s.ring.length] ?? p;
        a2 += p.x * q.y - q.x * p.y;
      });
      expect(a2).toBeGreaterThan(0);
    }
  });

  it('読み込めなかった要素の理由ごとの件数', () => {
    const counts: Record<string, number> = {};
    for (const x of build.issues) counts[x.reason] = (counts[x.reason] ?? 0) + 1;
    expect(counts).toEqual(exp.issues);
    if (exp.openGapM !== undefined) {
      const open = build.issues.find((x) => x.reason === 'open' && x.layer === 'OPEN');
      expect(open?.gapM).toBeCloseTo(exp.openGapM, 9);
    }
    for (const x of build.issues) {
      expect(x.sources.length).toBeGreaterThan(0);
      for (const s of x.sources) expect(s.line).toBeGreaterThan(0);
    }
  });

  it('文字（プレビュー用）', () => {
    expect(build.texts.map((t) => t.text)).toEqual(exp.texts);
  });
});

describe('テスト用の DXF：細かい確認', () => {
  it('jw_sjis：Shift_JIS のレイヤー名と、ANSI_932 から決めた文字コード', () => {
    const f = load('jw_sjis.dxf');
    expect(f.encodingReason).toBe('codepage');
    expect([...f.doc.layers.values()].map((l) => l.name)).toContain('0-1 敷地境界');
  });

  it('broken：閉じていない線の隙間は 5mm、分岐は T 字の点、重なりは向きが逆でも見つける', () => {
    const b = buildDrawing(load('broken.dxf').doc, 1);
    const branch = b.issues.find((x) => x.reason === 'branch');
    expect(branch?.sources.map((s) => s.type)).toEqual(['LINE', 'LINE', 'LINE']);
    expect(branch?.marks).toEqual([{ x: 10, y: 40 }]);
    const overlap = b.issues.find((x) => x.reason === 'overlap');
    expect(overlap?.layer).toBe('DUP');
    // 重なった線を除けば、DUP の 4 本は閉じた図形になる
    expect(b.shapes.some((s) => s.layer === 'DUP' && Math.abs(s.areaM2 - 25) < 1e-9)).toBe(true);
  });

  it('local_mm：ブロックの中の要素の鍵は、INSERT の行番号を含み、ファイルの中で一意', () => {
    const b = buildDrawing(load('local_mm.dxf').doc, 0.001);
    const ids = b.shapes.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    const nested = b.shapes.filter((s) => s.sources[0]?.insertLines.length === 2);
    expect(nested.length).toBe(2);
  });

  it('単位を変えると、同じ図形が単位の比で大きくなる（縮尺も同じ）', () => {
    const doc = load('units_unknown_m.dxf').doc;
    const a = buildDrawing(doc, 1);
    const b = buildDrawing(doc, 0.001 * 100); // mm・1/100
    const sa = a.shapes.find((s) => s.layer === 'SITE');
    const sb = b.shapes.find((s) => s.layer === 'SITE');
    expect(sb?.areaM2 ?? 0).toBeCloseTo((sa?.areaM2 ?? 0) * 0.01, 6);
  });
});
