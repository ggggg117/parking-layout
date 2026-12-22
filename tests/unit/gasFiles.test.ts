/**
 * GAS 版の貼り付け用ファイル（scripts/gas/gasFiles.ts）：分けた part をつなぐと元の JavaScript に戻る、
 * part ごとの SHA-256・Code.gs の part の一覧・Code.gs が動く・コピー用のページ。
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { makeCopyPage, makeGasFiles, type GasBuild } from '../../scripts/gas/gasFiles';
import { PDF_FONT_FILE } from '../../src/export/pdfFontFile';

/** 圧縮しにくい文字列（決まった乱数） */
function noise(n: number): string {
  let x = 12345;
  let out = '';
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) % 2147483648;
    out += String.fromCharCode(0x3041 + (x % 80));
  }
  return out;
}

const JS = [
  "const s = '</script><!-- 駐車場 -->';",
  `const long = '${noise(5_000)}';`,
  'export { s, long };',
].join('\n');
const CSS = '.a { color: red; } /* </style> */';

function build(partChars = 1_000): GasBuild {
  return makeGasFiles({
    js: JS,
    css: CSS,
    version: 'abc1234（2026-12-21）',
    title: 'テスト',
    partChars,
    lineChars: 76,
  });
}

function file(b: GasBuild, name: string): string {
  const f = b.files.find((x) => x.name === name);
  if (!f) throw new Error(`${name} がありません`);
  return f.content;
}

describe('GAS 版の貼り付け用ファイル', () => {
  it('part をつないで展開すると元の JavaScript に戻る。part は上限の大きさ以下', () => {
    const b = build();
    expect(b.parts.length).toBeGreaterThan(1);
    const bodies = b.parts.map((p) => file(b, `${p.name}.html`).replace(/\s+/g, ''));
    for (const [i, body] of bodies.entries()) {
      expect(body.length).toBeLessThanOrEqual(1_000);
      expect(body).toMatch(/^[A-Za-z0-9+/=]+$/);
      expect(createHash('sha256').update(body).digest('hex')).toBe(b.parts[i]?.sha256);
    }
    const js = gunzipSync(Buffer.from(bodies.join(''), 'base64')).toString('utf8');
    expect(js).toBe(JS);
  });

  it('ファイルは Code.gs・index.html・part1… の順。index.html は CSS と part の SHA-256 を持つ', () => {
    const b = build();
    expect(b.files.map((f) => f.name)).toEqual([
      'Code.gs',
      'index.html',
      ...b.parts.map((p) => `${p.name}.html`),
    ]);
    const index = file(b, 'index.html');
    expect(index).toContain('.a { color: red; }');
    // CSS の中の </style> で要素が閉じないようにする
    expect(index).not.toContain('/* </style> */');
    for (const p of b.parts) expect(index).toContain(p.sha256);
    expect(index).toContain('abc1234（2026-12-21）');
  });

  it('Code.gs が動く：doGet は index.html にタイトルと viewport を付け、getPart は part だけを返す', () => {
    const b = build();
    const calls: string[] = [];
    const out = (name: string) => {
      calls.push(name);
      const o = {
        title: '',
        meta: [] as string[],
        getContent: () => file(b, `${name}.html`),
        setTitle: (t: string) => ((o.title = t), o),
        addMetaTag: (n: string, c: string) => (o.meta.push(`${n}=${c}`), o),
      };
      return o;
    };
    const ctx: Record<string, unknown> = { HtmlService: { createHtmlOutputFromFile: out } };
    createContext(ctx);
    runInContext(file(b, 'Code.gs'), ctx);
    const doGet = ctx['doGet'] as () => { title: string; meta: string[] };
    const getPart = ctx['getPart'] as (n: string) => string;
    const page = doGet();
    expect(page.title).toBe('テスト');
    expect(page.meta).toEqual(['viewport=width=device-width, initial-scale=1']);
    expect(getPart('part1')).toBe(file(b, 'part1.html'));
    expect(() => getPart('index')).toThrow('part の名前が違います');
    expect(calls).toEqual(['index', 'part1']);
  });

  it('コピー用のページに、すべてのファイルのコピーと保存がある', () => {
    const b = build();
    const page = makeCopyPage(b, 'abc1234（2026-12-21）', 'テスト');
    for (const f of b.files) {
      expect(page).toContain(`data-file="${f.name}"`);
      expect(page).toContain(`href="files/${f.name}.txt"`);
    }
    expect(page).toContain('abc1234（2026-12-21）');
  });

  it('GAS 版で埋め込むフォントは、GitHub Pages 版と同じファイル', () => {
    const src = readFileSync(new URL('../../src/platform/pdfFont.gas.ts', import.meta.url), 'utf8');
    expect(src).toContain(`public/fonts/${PDF_FONT_FILE}?inline`);
  });
});
