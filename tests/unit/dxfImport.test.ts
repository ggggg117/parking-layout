/**
 * DXF の読み取り（設計書 M7 §3）：文字コード、グループコード、ブロックの分解、押し出し方向、円弧の近似、
 * 線のつなぎ、検査、単位の判断。
 */

import { describe, expect, it } from 'vitest';
import { IMPORT } from '../../src/config/import';
import {
  buildDrawing,
  estimateUnit,
  headerUnitOf,
  readDxf,
  type DrawingBuild,
} from '../../src/import/dxf';
import { decodeDxf, decodeDxfString } from '../../src/import/dxf/decode';
import { arcSegments, bulgePolyline, IDENTITY, plainMText } from '../../src/import/dxf/flatten';
import { tokenize } from '../../src/import/dxf/tokens';
import { checkRing } from '../../src/import/dxf/validate';
import { edgeLengths, signedArea } from '../../src/geo/polygon';
import {
  bytesOf,
  dxfText,
  insert,
  line,
  lwpolyline,
  rect,
  type DxfSpec,
  type Pairs,
} from './dxfText';

function build(spec: DxfSpec, metersPerUnit = 1): DrawingBuild {
  const r = readDxf(bytesOf(dxfText(spec)));
  if (!r.ok) throw new Error(r.error);
  return buildDrawing(r.file.doc, metersPerUnit);
}

function reasons(b: DrawingBuild): string[] {
  return b.issues.map((x) => x.reason);
}

describe('① 形式の判定と文字コード', () => {
  it('バイナリ DXF は対応していない形式として知らせる', () => {
    const bin = new Uint8Array([...new TextEncoder().encode('AutoCAD Binary DXF\r\n\x1a\x00'), 1]);
    expect(readDxf(bin)).toEqual({ ok: false, error: 'binary' });
  });

  it('空のファイルと、DXF でないファイル', () => {
    expect(readDxf(new Uint8Array())).toEqual({ ok: false, error: 'empty' });
    expect(readDxf(bytesOf('hello\nworld\n'))).toMatchObject({ ok: false, error: 'not-dxf' });
    expect(readDxf(bytesOf('  0\nLINE\n  8\nA\n'))).toMatchObject({ ok: false, error: 'not-dxf' });
  });

  it('$DWGCODEPAGE が ANSI_932 なら Shift_JIS で読む', () => {
    const text = dxfText({
      header: [
        [9, '$ACADVER'],
        [1, 'AC1009'],
        [9, '$DWGCODEPAGE'],
        [3, 'ANSI_932'],
      ],
      layers: [{ name: '敷地' }],
      entities: [lwpolyline('敷地', rect(0, 0, 10, 10), true)],
    });
    const sjis = sjisBytes(text);
    const d = decodeDxf(sjis);
    expect(d).toMatchObject({ ok: true, encoding: 'shift_jis', reason: 'codepage' });
    const r = readDxf(sjis);
    expect(r.ok && buildDrawing(r.file.doc, 1).shapes[0]?.layer).toBe('敷地');
  });

  it('R2007（AC1021）以降は UTF-8 で読む', () => {
    const text = dxfText({
      header: [
        [9, '$ACADVER'],
        [1, 'AC1021'],
        [9, '$DWGCODEPAGE'],
        [3, 'ANSI_932'],
      ],
      entities: [lwpolyline('建物', rect(0, 0, 10, 10), true)],
    });
    expect(decodeDxf(bytesOf(text))).toMatchObject({ encoding: 'utf-8', reason: 'acadver' });
  });

  it('文字コードの指定がなければ UTF-8 で試し、だめなら Shift_JIS', () => {
    const text = dxfText({ entities: [lwpolyline('植栽', rect(0, 0, 10, 10), true)] });
    expect(decodeDxf(bytesOf(text))).toMatchObject({ encoding: 'utf-8', reason: 'utf8-valid' });
    const d = decodeDxf(sjisBytes(text));
    expect(d).toMatchObject({ encoding: 'shift_jis', reason: 'fallback' });
    expect(d.ok && d.text.includes('植栽')).toBe(true);
  });

  it('UTF-8 の BOM は除いて読む', () => {
    const text = dxfText({ entities: [lwpolyline('A', rect(0, 0, 10, 10), true)] });
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...bytesOf(text)]);
    expect(decodeDxf(bom)).toMatchObject({ encoding: 'utf-8', reason: 'bom' });
    expect(readDxf(bom).ok).toBe(true);
  });

  it('\\U+XXXX と \\M+1XXXX と %%d などの書き方を読む', () => {
    expect(decodeDxfString('\\U+6577\\U+5730')).toBe('敷地');
    // 「建」は Shift_JIS で 0x8C9A
    expect(decodeDxfString('\\M+18C9A物')).toBe('建物');
    expect(decodeDxfString('45%%d %%p0.5 %%c10 100%%%')).toBe('45° ±0.5 Ø10 100%');
    expect(decodeDxfString('ABC')).toBe('ABC');
  });

  it('レイヤー名の \\U+ の書き方も読む', () => {
    const b = build({ entities: [lwpolyline('\\U+6577\\U+5730', rect(0, 0, 10, 10), true)] });
    expect(b.shapes[0]?.layer).toBe('敷地');
  });
});

describe('② グループコード', () => {
  it('CRLF・前後の空白・行番号', () => {
    const t = tokenize('  0\r\nSECTION\r\n  2\r\nENTITIES\r\n  0\r\nENDSEC\r\n  0\r\nEOF\r\n');
    expect(t.ok).toBe(true);
    expect(t.tokens.map((x) => [x.code, x.value, x.line])).toEqual([
      [0, 'SECTION', 1],
      [2, 'ENTITIES', 3],
      [0, 'ENDSEC', 5],
      [0, 'EOF', 7],
    ]);
  });

  it('グループコードの行が数でなければ、その行番号を返す', () => {
    const t = tokenize('  0\nSECTION\nX\nY\n');
    expect(t).toMatchObject({ ok: false, line: 3 });
  });

  it('CRLF の DXF も同じに読む', () => {
    const spec: DxfSpec = { entities: [lwpolyline('A', rect(0, 0, 3, 4), true)] };
    const r = readDxf(bytesOf(dxfText(spec, '\r\n')));
    expect(r.ok && buildDrawing(r.file.doc, 1).shapes[0]?.areaM2).toBeCloseTo(12, 12);
  });
});

describe('③④ 要素と、ブロックの分解', () => {
  const square: Pairs = lwpolyline('0', rect(-1, -1, 1, 1), true);

  it('INSERT：挿入点・尺度・回転。ブロックの中のレイヤー 0 は INSERT のレイヤーになる', () => {
    const b = build({
      blocks: [{ name: 'SQ', entities: [square] }],
      entities: [insert('EXCL', 'SQ', [10, 20], { sx: 2, sy: 2, rot: 45 })],
    });
    const s = b.shapes[0];
    expect(s?.layer).toBe('EXCL');
    expect(s?.areaM2).toBeCloseTo(16, 9);
    // 45° 回した一辺 4 の正方形：頂点は中心から 2√2
    for (const p of s?.ring ?? [])
      expect(Math.hypot(p.x - 10, p.y - 20)).toBeCloseTo(2 * Math.SQRT2, 9);
    expect(s?.ring.some((p) => Math.abs(p.x - 10) < 1e-9 && p.y > 20)).toBe(true);
  });

  it('ブロックの基点を引いてから置く', () => {
    const b = build({
      blocks: [{ name: 'B', base: [5, 5], entities: [lwpolyline('0', rect(5, 5, 7, 6), true)] }],
      entities: [insert('X', 'B', [100, 100])],
    });
    const xs = (b.shapes[0]?.ring ?? []).map((p) => p.x);
    expect(Math.min(...xs)).toBeCloseTo(100, 12);
    expect(Math.max(...xs)).toBeCloseTo(102, 12);
  });

  it('負の尺度は左右の反転（向きは反時計回りにそろえる）', () => {
    const tri: Pairs = lwpolyline(
      '0',
      [
        [0, 0],
        [4, 0],
        [0, 3],
      ],
      true,
    );
    const b = build({
      blocks: [{ name: 'T', entities: [tri] }],
      entities: [insert('X', 'T', [0, 0], { sx: -1 })],
    });
    const ring = b.shapes[0]?.ring ?? [];
    expect(signedArea(ring)).toBeCloseTo(6, 12);
    expect(Math.min(...ring.map((p) => p.x))).toBeCloseTo(-4, 12);
  });

  it('入れ子のブロック（レイヤー 0 は外側の INSERT のレイヤーまで受け継ぐ）', () => {
    const b = build({
      blocks: [
        { name: 'SQ', entities: [square] },
        { name: 'PAIR', entities: [insert('0', 'SQ', [0, 0]), insert('0', 'SQ', [5, 0])] },
      ],
      entities: [insert('TREE', 'PAIR', [100, 0], { rot: 90 })],
    });
    expect(b.shapes.map((s) => s.layer)).toEqual(['TREE', 'TREE']);
    const centers = b.shapes.map((s) => {
      const xs = s.ring.map((p) => p.x);
      const ys = s.ring.map((p) => p.y);
      return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    });
    expect(centers[0]?.[0]).toBeCloseTo(100, 9);
    expect(centers[1]?.[0]).toBeCloseTo(100, 9);
    expect(centers[1]?.[1]).toBeCloseTo(5, 9);
  });

  it('ブロックの中のレイヤー 0 以外の要素は、自分のレイヤーのまま', () => {
    const b = build({
      blocks: [{ name: 'B', entities: [lwpolyline('KEEP', rect(0, 0, 1, 1), true)] }],
      entities: [insert('OUTER', 'B', [0, 0])],
    });
    expect(b.shapes[0]?.layer).toBe('KEEP');
  });

  it('行と列の配列（MINSERT）', () => {
    const b = build({
      blocks: [{ name: 'SQ', entities: [square] }],
      entities: [
        insert('A', 'SQ', [0, 0], {
          extra: [
            [70, 3],
            [71, 2],
            [44, 10],
            [45, 20],
          ],
        }),
      ],
    });
    expect(b.shapes.length).toBe(6);
    expect(new Set(b.shapes.map((s) => s.id)).size).toBe(6);
  });

  it('自分自身を含むブロック・深すぎる入れ子・ないブロック・外部参照は理由を付ける', () => {
    const cyc = build({
      blocks: [
        { name: 'A', entities: [insert('0', 'B', [0, 0])] },
        { name: 'B', entities: [insert('0', 'A', [0, 0]), square] },
      ],
      entities: [insert('L', 'A', [0, 0])],
    });
    expect(reasons(cyc)).toContain('block-cycle');
    expect(cyc.shapes.length).toBe(1); // B の中の正方形は読む

    const deep: DxfSpec = { blocks: [], entities: [insert('L', 'D0', [0, 0])] };
    for (let i = 0; i < IMPORT.insertMaxDepth + 2; i++)
      deep.blocks?.push({ name: `D${i}`, entities: [insert('0', `D${i + 1}`, [0, 0])] });
    expect(reasons(build(deep))).toEqual(['block-depth']);

    expect(reasons(build({ entities: [insert('L', 'NONE', [0, 0])] }))).toEqual(['block-missing']);
    const xref = build({
      blocks: [{ name: 'X', flags: 4, entities: [square] }],
      entities: [insert('L', 'X', [0, 0])],
    });
    expect(reasons(xref)).toEqual(['xref']);
  });

  it('押し出し方向 (0,0,−1) は x を反転して読む。ほかの向きは対応していない', () => {
    const ext: Pairs = [
      [210, 0],
      [220, 0],
      [230, -1],
    ];
    const arc: Pairs = [
      [0, 'ARC'],
      [8, 'A'],
      [10, 10],
      [20, 0],
      [40, 5],
      [50, 0],
      [51, 90],
      ...ext,
    ];
    const b = build({ entities: [arc] });
    const pts = b.lines[0]?.points ?? [];
    // OCS の (15, 0) → (−15, 0)、(10, 5) → (−10, 5)
    expect(pts[0]?.x).toBeCloseTo(-15, 9);
    expect(pts[0]?.y).toBeCloseTo(0, 9);
    expect(pts[pts.length - 1]?.x).toBeCloseTo(-10, 9);
    expect(pts[pts.length - 1]?.y).toBeCloseTo(5, 9);

    const poly = build({ entities: [lwpolyline('A', rect(1, 0, 3, 2), true, [], ext)] });
    const xs = (poly.shapes[0]?.ring ?? []).map((p) => p.x);
    expect(Math.min(...xs)).toBeCloseTo(-3, 12);

    // LINE は WCS なので、押し出し方向に関係なくそのまま
    const ln = build({ entities: [[...line('A', [1, 2], [3, 4]), ...ext]] });
    expect(ln.lines[0]?.points[0]).toEqual({ x: 1, y: 2 });

    const tilted: Pairs = [...arc.slice(0, -3), [210, 0], [220, 1], [230, 0]];
    expect(reasons(build({ entities: [tilted] }))).toEqual(['extrusion']);
  });

  it('対応していない要素・3D ポリライン・用紙空間の要素は理由を付ける。文字は読まない', () => {
    const b = build({
      entities: [
        [
          [0, 'ELLIPSE'],
          [8, 'E'],
          [10, 0],
          [20, 0],
        ],
        [
          [0, 'HATCH'],
          [8, 'H'],
        ],
        [
          [0, 'POLYLINE'],
          [8, 'P'],
          [66, 1],
          [70, 8],
        ],
        [
          [0, 'VERTEX'],
          [8, 'P'],
          [10, 0],
          [20, 0],
          [30, 1],
        ],
        [
          [0, 'SEQEND'],
          [8, 'P'],
        ],
        [...lwpolyline('PS', rect(0, 0, 1, 1), true), [67, 1]],
        [
          [0, 'TEXT'],
          [8, 'T'],
          [10, 1],
          [20, 2],
          [40, 0.5],
          [1, 'ABC'],
        ],
      ],
    });
    expect(reasons(b)).toEqual(['unsupported', 'unsupported', 'polyline3d', 'paper-space']);
    expect(b.issues[0]?.sources[0]).toMatchObject({ type: 'ELLIPSE' });
    expect(b.texts).toEqual([
      { layer: 'T', text: 'ABC', at: { x: 1, y: 2 }, heightM: 0.5, rotationDeg: 0 },
    ]);
    expect(b.shapes.length).toBe(0);
  });

  it('POLYLINE（旧形式）の 2D：膨らみも読み、スプラインの制御点は使わない', () => {
    const v = (x: number, y: number, extra: Pairs = []): Pairs => [
      [0, 'VERTEX'],
      [8, 'P'],
      [10, x],
      [20, y],
      ...extra,
    ];
    const b = build({
      entities: [
        [
          [0, 'POLYLINE'],
          [8, 'P'],
          [66, 1],
          [70, 1],
        ],
        v(0, 0),
        v(10, 0),
        v(99, 99, [[70, 16]]),
        v(10, 10),
        v(0, 10),
        [
          [0, 'SEQEND'],
          [8, 'P'],
        ],
      ],
    });
    expect(b.shapes[0]?.areaM2).toBeCloseTo(100, 12);
  });

  it('MTEXT の書式を除いて読む', () => {
    expect(plainMText('{\\fMS Gothic|b0;敷地}\\P面積')).toBe('敷地 面積');
  });
});

describe('円弧の近似（§3.3）', () => {
  it('弦の高さは 1mm 以下', () => {
    for (const r of [0.5, 3, 10, 50, 300]) {
      const n = arcSegments(r, Math.PI);
      const step = Math.PI / n;
      expect(r * (1 - Math.cos(step / 2))).toBeLessThanOrEqual(IMPORT.arcChordHeightM + 1e-12);
    }
    // 半径 10m なら 約 1.6° ごと
    expect((180 / arcSegments(10, Math.PI)).toFixed(1)).toBe('1.6');
  });

  it('膨らみ：正は反時計回り（左から右への弦なら下に膨らむ）、1 は半円', () => {
    const pts = bulgePolyline(
      IDENTITY,
      [
        { x: 0, y: 0, bulge: 1 },
        { x: 2, y: 0, bulge: 0 },
      ],
      false,
    );
    expect(pts[0]).toEqual({ x: 0, y: 0 });
    expect(pts[pts.length - 1]).toEqual({ x: 2, y: 0 });
    for (const p of pts) expect(Math.hypot(p.x - 1, p.y)).toBeCloseTo(1, 9);
    expect(Math.min(...pts.map((p) => p.y))).toBeCloseTo(-1, 3);
    expect(Math.max(...pts.map((p) => p.y))).toBeCloseTo(0, 12);
  });

  it('閉じた LWPOLYLINE の最後の辺の膨らみも読む（半径 1 の円＝2 つの半円）', () => {
    const b = build({
      entities: [
        lwpolyline(
          'C',
          [
            [0, 0],
            [2, 0],
          ],
          true,
          [1, 1],
        ),
      ],
    });
    const s = b.shapes[0];
    expect(s?.areaM2).toBeCloseTo(Math.PI, 2);
    expect(Math.PI - (s?.areaM2 ?? 0)).toBeLessThanOrEqual(2 * Math.PI * IMPORT.arcChordHeightM);
  });
});

describe('⑤ 線のつなぎ（§3.4）', () => {
  const sq = rect(0, 0, 10, 10);

  it('順と向きがばらばらの LINE も、端点が 1mm 以内なら閉じた図形にする', () => {
    const b = build({
      entities: [
        line('S', [10, 10], [10, 0]),
        line('S', [0, 0], [10, 0.0004]),
        line('S', [0, 10], [0, 0]),
        line('S', [10, 10.0008], [0, 10]),
      ],
    });
    expect(b.issues).toEqual([]);
    expect(b.shapes.length).toBe(1);
    expect(b.shapes[0]?.sources.length).toBe(4);
    for (const l of edgeLengths(b.shapes[0]?.ring ?? []))
      expect(Math.abs(l - 10)).toBeLessThan(0.001);
  });

  it('レイヤーをまたいではつながない', () => {
    const b = build({
      entities: [
        line('A', [0, 0], [10, 0]),
        line('A', [10, 0], [10, 10]),
        line('B', [10, 10], [0, 10]),
        line('B', [0, 10], [0, 0]),
      ],
    });
    expect(b.shapes.length).toBe(0);
    expect(reasons(b)).toEqual(['open', 'open']);
  });

  it('閉じていない連なりは隙間の長さを示す', () => {
    const b = build({
      entities: [
        line('S', [0, 0], [10, 0]),
        line('S', [10, 0], [10, 10]),
        line('S', [10, 10], [0, 10]),
        line('S', [0, 10], [0, 0.002]),
      ],
    });
    expect(b.issues.length).toBe(1);
    expect(b.issues[0]?.reason).toBe('open');
    expect(b.issues[0]?.gapM).toBeCloseTo(0.002, 9);
    expect(b.issues[0]?.sources.length).toBe(4);
  });

  it('円弧と線をつないだ図形（角の丸い四角形）', () => {
    const arc = (cx: number, cy: number, a0: number, a1: number): Pairs => [
      [0, 'ARC'],
      [8, 'S'],
      [10, cx],
      [20, cy],
      [40, 2],
      [50, a0],
      [51, a1],
    ];
    const b = build({
      entities: [
        line('S', [2, 0], [8, 0]),
        arc(8, 2, 270, 360),
        line('S', [10, 2], [10, 8]),
        arc(8, 8, 0, 90),
        line('S', [8, 10], [2, 10]),
        arc(2, 8, 90, 180),
        line('S', [0, 8], [0, 2]),
        arc(2, 2, 180, 270),
      ],
    });
    expect(b.issues).toEqual([]);
    const exact = 100 - (16 - 4 * Math.PI);
    expect(Math.abs((b.shapes[0]?.areaM2 ?? 0) - exact)).toBeLessThan(40 * IMPORT.arcChordHeightM);
  });

  it('閉じた LWPOLYLINE はつながずにそのまま。始点と終点が同じ閉じていない線も閉じた図形', () => {
    const b = build({
      entities: [
        lwpolyline('A', sq, true),
        lwpolyline('A', [...rect(20, 0, 30, 10), [20, 0]], false),
      ],
    });
    expect(b.shapes.length).toBe(2);
  });
});

describe('⑥ 検査（§3.5）', () => {
  it('続いて同じ点は除いて読む', () => {
    const c = checkRing(
      [
        { x: 0, y: 0 },
        { x: 0.0002, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 10 },
        { x: 0, y: 10 },
        { x: 0, y: 0.0001 },
      ],
      IMPORT.joinTolM,
    );
    expect(c.ok && c.ring.length).toBe(4);
  });

  it('面積がない・自己交差', () => {
    const tol = IMPORT.joinTolM;
    expect(
      checkRing(
        [
          { x: 0, y: 0 },
          { x: 1, y: 0 },
        ],
        tol,
      ),
    ).toMatchObject({ reason: 'zero-area' });
    expect(
      checkRing(
        [
          { x: 0, y: 0 },
          { x: 5, y: 0 },
          { x: 10, y: 0 },
        ],
        tol,
      ),
    ).toMatchObject({ reason: 'zero-area' });
    expect(
      checkRing(
        [
          { x: 0, y: 0 },
          { x: 10, y: 10 },
          { x: 10, y: 0 },
          { x: 0, y: 10 },
        ],
        tol,
      ),
    ).toMatchObject({ reason: 'self-intersect' });
  });

  it('時計回りの図形は反時計回りにする', () => {
    const c = checkRing(
      [...rect(0, 0, 4, 3)].reverse().map(([x, y]) => ({ x, y })),
      0.001,
    );
    expect(c.ok && signedArea(c.ring)).toBeCloseTo(12, 12);
  });
});

describe('単位（§3.6）', () => {
  it('$INSUNITS：4 = mm、5 = cm、6 = m。ほかは確かめてもらう。0 とないときは判断する', () => {
    expect(headerUnitOf(4)).toEqual({ kind: 'unit', unit: 'mm', code: 4 });
    expect(headerUnitOf(5)).toEqual({ kind: 'unit', unit: 'cm', code: 5 });
    expect(headerUnitOf(6)).toEqual({ kind: 'unit', unit: 'm', code: 6 });
    expect(headerUnitOf(1)).toEqual({ kind: 'other', code: 1 });
    expect(headerUnitOf(0)).toEqual({ kind: 'none' });
    expect(headerUnitOf(undefined)).toEqual({ kind: 'none' });
  });

  it('いちばん大きい図形が 5m〜2km になる単位を mm・m・cm の順に探す', () => {
    const docOf = (side: number) => {
      const r = readDxf(
        bytesOf(dxfText({ entities: [lwpolyline('A', rect(0, 0, side, side / 2), true)] })),
      );
      if (!r.ok) throw new Error('read');
      return r.file.doc;
    };
    expect(estimateUnit(docOf(52300))).toBe('mm');
    expect(estimateUnit(docOf(52.3))).toBe('m');
    expect(estimateUnit(docOf(3000))).toBe('cm'); // mm では 3m、m では 3km、cm なら 30m
    expect(estimateUnit(docOf(3_000_000))).toBeNull(); // mm で 3km、cm で 30km、m で 3000km
  });
});

function sjisBytes(text: string): Uint8Array {
  // Node の TextEncoder は UTF-8 だけなので、テストに出てくる文字だけの Shift_JIS の表で書く
  const table: Record<string, number[]> = {
    敷: [0x95, 0x7e],
    地: [0x92, 0x6e],
    植: [0x90, 0x41],
    栽: [0x8d, 0xcd],
  };
  const out: number[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x80) out.push(code);
    else {
      const b = table[ch];
      if (!b) throw new Error(`no sjis for ${ch}`);
      out.push(...b);
    }
  }
  return new Uint8Array(out);
}
