/**
 * PDF のフォント（public/fonts の Noto Sans JP のサブセット）に、src/ に書いた文字がすべて入っていること。
 * 足りなければ scripts/subset_font.py を実行し直す。
 *
 * フォントの cmap（文字 → 字形）を読むだけの、最小限の TrueType の読み取り（形式 4 と 12）。
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PDF_FONT_FILE } from '../../src/export/pdfDocument';

const ROOT = new URL('../../', import.meta.url).pathname;

/**
 * PDF に書かない文字（Noto Sans JP にない）：画面のボタンの記号（✕ ⟳ ↶ ↷）と、
 * コメントの上付き数字（geo/polygon.ts の 10⁸・2⁵³）
 */
const NOT_IN_PDF = new Set(['✕', '⟳', '↶', '↷', '⁸', '⁵']);

/** フォントの cmap に入っている文字の番号 */
function cmapCodePoints(buf: Buffer): Set<number> {
  const numTables = buf.readUInt16BE(4);
  let cmap = -1;
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + 16 * i;
    if (buf.toString('latin1', rec, rec + 4) === 'cmap') cmap = buf.readUInt32BE(rec + 8);
  }
  if (cmap < 0) throw new Error('no cmap');
  const out = new Set<number>();
  const n = buf.readUInt16BE(cmap + 2);
  for (let i = 0; i < n; i++) {
    const sub = cmap + buf.readUInt32BE(cmap + 4 + 8 * i + 4);
    const format = buf.readUInt16BE(sub);
    if (format === 4) {
      const segX2 = buf.readUInt16BE(sub + 6);
      const ends = sub + 14;
      const starts = ends + segX2 + 2;
      const deltas = starts + segX2;
      const offsets = deltas + segX2;
      for (let s = 0; s < segX2 / 2; s++) {
        const end = buf.readUInt16BE(ends + 2 * s);
        const start = buf.readUInt16BE(starts + 2 * s);
        const delta = buf.readInt16BE(deltas + 2 * s);
        const roff = buf.readUInt16BE(offsets + 2 * s);
        for (let c = start; c <= end && c !== 0xffff; c++) {
          let g: number;
          if (roff === 0) g = (c + delta) & 0xffff;
          else {
            const at = offsets + 2 * s + roff + 2 * (c - start);
            g = buf.readUInt16BE(at);
            if (g !== 0) g = (g + delta) & 0xffff;
          }
          if (g !== 0) out.add(c);
        }
      }
    } else if (format === 12) {
      const groups = buf.readUInt32BE(sub + 12);
      for (let gi = 0; gi < groups; gi++) {
        const g = sub + 16 + 12 * gi;
        const start = buf.readUInt32BE(g);
        const end = buf.readUInt32BE(g + 4);
        for (let c = start; c <= end; c++) out.add(c);
      }
    }
  }
  return out;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}

describe('PDF のフォント（Noto Sans JP のサブセット）', () => {
  const font = readFileSync(join(ROOT, 'public/fonts', PDF_FONT_FILE));
  const cps = cmapCodePoints(font);

  it('ASCII の印字可能な文字と、かな・よく使う記号が入っている', () => {
    for (let c = 0x20; c <= 0x7e; c++) expect(cps.has(c)).toBe(true);
    for (const ch of 'あアー・、。（）「」㎡°×÷—')
      expect(cps.has(ch.codePointAt(0) ?? 0)).toBe(true);
  });

  it('src/ の .ts・.tsx に書いた文字（PDF に書かないものを除く）がすべて入っている', () => {
    const missing = new Set<string>();
    for (const f of sourceFiles(join(ROOT, 'src'))) {
      for (const ch of readFileSync(f, 'utf8')) {
        const c = ch.codePointAt(0) ?? 0;
        if (c > 0x7e && !/\s/.test(ch) && !NOT_IN_PDF.has(ch) && !cps.has(c)) missing.add(ch);
      }
    }
    expect([...missing].join('')).toBe('');
  });

  it('ライセンス（SIL OFL 1.1）を同梱している', () => {
    const ofl = readFileSync(join(ROOT, 'public/fonts/OFL.txt'), 'utf8');
    expect(ofl).toContain('SIL OPEN FONT LICENSE Version 1.1');
  });
});
