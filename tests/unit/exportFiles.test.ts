/**
 * 出力のファイル名（export/fileName.ts）と、PNG の文字の要素の角の丸め（export/png.ts）。
 */

import { describe, expect, it } from 'vitest';
import { exportFileName, fileStamp } from '../../src/export/fileName';
import { radiusToPx } from '../../src/export/png';

describe('exportFileName', () => {
  const at = new Date(2026, 11, 5, 9, 7, 30);

  it('日時は端末の時刻の YYYYMMDD-HHMM', () => {
    expect(fileStamp(at)).toBe('20261205-0907');
  });

  it('接頭辞・日時・付け足しの部分を _ でつなぐ', () => {
    expect(exportFileName(at, 'json')).toBe('parking-layout_20261205-0907.json');
    expect(exportFileName(at, 'pdf', ['plan2', '1-300'])).toBe(
      'parking-layout_20261205-0907_plan2_1-300.pdf',
    );
  });

  it('ASCII だけ', () => {
    expect(exportFileName(at, 'dxf', ['plan1'])).toMatch(/^[\x20-\x7e]+$/);
  });
});

describe('radiusToPx', () => {
  it('px はそのまま、% は短い辺に対する割合', () => {
    expect(radiusToPx('4px', 40, 20)).toBe(4);
    expect(radiusToPx('50%', 26, 26)).toBe(13);
    expect(radiusToPx('50%', 40, 20)).toBe(10);
    expect(radiusToPx('3px 5px', 40, 20)).toBe(3);
    expect(radiusToPx('', 40, 20)).toBe(0);
  });
});
