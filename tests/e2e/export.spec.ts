/**
 * M5 の E2E：右側のパネル「6. 出力・保存」。DXF・PDF・PNG をダウンロードでき、中身が正しい形であること。
 * プロジェクトを JSON に保存して開き直すと、入力と選択中の案が戻ること。
 * 敷地は layout.spec.ts と同じ 30m × 50m の長方形、南の辺の中央に出入口。
 */

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Download, type Page } from '@playwright/test';
import {
  addSouthEntrance,
  createRectSite,
  fillNumber,
  stubGsi,
  waitForSearch,
  watchErrors,
} from './helpers';

const FILE_STAMP = String.raw`\d{8}-\d{4}`;

async function download(page: Page, testId: string): Promise<{ dl: Download; body: Buffer }> {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId(testId).click()]);
  const path = await dl.path();
  return { dl, body: readFileSync(path) };
}

/** DXF のグループコードと値の組 */
function dxfPairs(text: string): Array<[string, string]> {
  const lines = text.split(/\r?\n/);
  const out: Array<[string, string]> = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    out.push([(lines[i] ?? '').trim(), lines[i + 1] ?? '']);
  }
  return out;
}

test('DXF・PDF・PNG をダウンロードできる', async ({ page }) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await createRectSite(page);
  await addSouthEntrance(page);
  await waitForSearch(page);
  const total = Number((await page.getByTestId('layout-total').textContent())?.replace(/,/g, ''));
  expect(total).toBeGreaterThan(0);

  // DXF：先頭にコメント（系番号）、レイヤー、区画の数だけの区画の線
  const dxf = await download(page, 'export-dxf');
  expect(dxf.dl.suggestedFilename()).toMatch(
    new RegExp(`^parking-layout_${FILE_STAMP}_plan1\\.dxf$`),
  );
  const text = dxf.body.toString('utf8');
  const pairs = dxfPairs(text);
  expect(pairs[0]).toEqual(['999', expect.stringContaining('駐車場レイアウト自動設計')]);
  expect(text).toContain('EPSG:6677');
  // LAYER のレコードの名前（コード 2）
  const layers: string[] = [];
  pairs.forEach(([c, v], i) => {
    if (c === '0' && v === 'LAYER') {
      const name = pairs.slice(i + 1, i + 12).find(([cc]) => cc === '2');
      if (name) layers.push(name[1]);
    }
  });
  expect(layers).toEqual(
    expect.arrayContaining([
      'SITE',
      'BUILDING',
      'STALL',
      'STALL_ACC',
      'STALL_KEI',
      'AISLE',
      'ARROW',
      'DIM',
      'TEXT',
    ]),
  );
  // LWPOLYLINE のレイヤー（コード 8）を数える
  const polyLayers: string[] = [];
  pairs.forEach(([c, v], i) => {
    if (c === '0' && v === 'LWPOLYLINE') {
      const layer = pairs.slice(i + 1, i + 12).find(([cc]) => cc === '8');
      if (layer) polyLayers.push(layer[1]);
    }
  });
  const stallPolys = polyLayers.filter((l) => l.startsWith('STALL')).length;
  expect(stallPolys).toBe(total);
  await expect(page.getByTestId('export-message')).toContainText('を保存しました');

  // PDF：縮尺 1/300 を選ぶ。30m × 50m はどの縮尺でも収まる
  const scale = page.getByTestId('pdf-scale');
  for (const v of ['200', '300', '500']) {
    await expect(scale.locator(`option[value="${v}"]`)).toHaveJSProperty('disabled', false);
  }
  await scale.selectOption('300');
  await expect(page.getByTestId('pdf-scale-notice')).toHaveCount(0);
  const pdf = await download(page, 'export-pdf');
  expect(pdf.dl.suggestedFilename()).toMatch(
    new RegExp(`^parking-layout_${FILE_STAMP}_plan1_1-300\\.pdf$`),
  );
  expect(pdf.body.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  const pdfText = pdf.body.toString('latin1');
  expect(pdfText).toContain('/BaseFont /NotoSansJP');
  const box = /\/MediaBox \[\s*0 0 ([\d.]+) ([\d.]+)/.exec(pdfText);
  expect(Number(box?.[1])).toBeCloseTo((420 / 25.4) * 72, 0);
  expect(Number(box?.[2])).toBeCloseTo((297 / 25.4) * 72, 0);

  // PNG：地図の canvas と同じ大きさ
  const png = await download(page, 'export-png');
  expect(png.dl.suggestedFilename()).toMatch(new RegExp(`^parking-layout_${FILE_STAMP}\\.png$`));
  expect(png.body.subarray(1, 4).toString('latin1')).toBe('PNG');
  const canvas = await page.locator('.maplibregl-canvas').evaluate((c) => ({
    w: Number(c.getAttribute('width')),
    h: Number(c.getAttribute('height')),
  }));
  expect(png.body.readUInt32BE(16)).toBe(canvas.w);
  expect(png.body.readUInt32BE(20)).toBe(canvas.h);

  expect(errors).toEqual([]);
});

test('プロジェクトを JSON に保存して開き直すと、入力と選択中の案が戻る', async ({ page }) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await createRectSite(page);
  await addSouthEntrance(page);
  await fillNumber(page, '軽自動車の区画の上限の割合', '50');
  await waitForSearch(page);

  // 案 2 を選んで保存する
  const cards = page.getByTestId('plan-card');
  await cards.nth(1).click();
  await expect(cards.nth(1)).toHaveAttribute('aria-pressed', 'true');
  const savedTotal = await page.getByTestId('layout-total').textContent();
  const saved = await download(page, 'save-project');
  expect(saved.dl.suggestedFilename()).toMatch(new RegExp(`^parking-layout_${FILE_STAMP}\\.json$`));
  const json = JSON.parse(saved.body.toString('utf8')) as {
    format: string;
    schemaVersion: number;
    project: { site: unknown; entrances: unknown[]; selectedPlanId: string | null };
    selectedResult: { id: string } | null;
  };
  expect(json.format).toBe('parking-layout/project');
  expect(json.schemaVersion).toBe(1);
  expect(json.project.site).not.toBeNull();
  expect(json.project.entrances).toHaveLength(1);
  expect(json.project.selectedPlanId).toBe(json.selectedResult?.id);
  // setInputFiles は日本語を含むパス（test-results のフォルダー名）のファイルを渡せないので、ASCII のパスに置く
  const dir = mkdtempSync(join(tmpdir(), 'parking-layout-e2e-'));
  const path = join(dir, 'project.json');
  writeFileSync(path, saved.body);

  // 入力を変える（出入口を消し、軽の割合を戻す）
  await page.getByTestId('entrance-table').getByRole('button', { name: '削除' }).click();
  await fillNumber(page, '軽自動車の区画の上限の割合', '0');
  await expect(page.getByTestId('entrance-table').locator('tbody tr')).toHaveCount(0);

  // 開く（確認のダイアログは「OK」）
  page.once('dialog', (d) => void d.accept());
  await page.getByTestId('open-project-input').setInputFiles(path);
  await expect(page.getByTestId('export-message')).toContainText('を開きました');
  await waitForSearch(page);
  await expect(page.getByTestId('site-area')).toHaveText('1,500.00 ㎡');
  await expect(page.getByTestId('entrance-table').locator('tbody tr')).toHaveCount(1);
  await expect(page.getByLabel('軽自動車の区画の上限の割合', { exact: true })).toHaveValue('50');
  await expect(cards.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('layout-total')).toHaveText(savedTotal ?? '');
  // 開くと元に戻す履歴は消える
  await expect(page.getByRole('button', { name: '元に戻す', exact: true }).first()).toBeDisabled();

  // このアプリのファイルでないものは開かない（いまのプロジェクトはそのまま）
  const badPath = join(dir, 'bad.json');
  writeFileSync(badPath, JSON.stringify({ hello: 'world' }));
  page.once('dialog', (d) => void d.accept());
  await page.getByTestId('open-project-input').setInputFiles(badPath);
  await expect(page.getByTestId('export-message')).toContainText(
    'このアプリで保存したプロジェクトのファイルではありません',
  );
  await expect(page.getByTestId('site-area')).toHaveText('1,500.00 ㎡');

  expect(errors).toEqual([]);
});

test('PDF の縮尺：敷地が A3 の枠に収まらない縮尺は選べない', async ({ page }) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await page.goto('/');
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  await page.waitForTimeout(500);
  // 東西 100m × 南北 60m（1/200・1/300 では図面の枠 266mm × 253mm に収まらない）
  await page.getByText('数値で作図する').click();
  await fillNumber(page, '数値作図 辺 1 の長さ', '100');
  await fillNumber(page, '数値作図 辺 2 の長さ', '60');
  await fillNumber(page, '数値作図 辺 3 の長さ', '100');
  await page.getByRole('button', { name: '閉じて敷地にする' }).click();
  await expect(page.getByTestId('site-area')).toHaveText('6,000.00 ㎡');

  const scale = page.getByTestId('pdf-scale');
  // option の disabled は toBeDisabled で判定できないので、プロパティを見る
  await expect(scale.locator('option[value="200"]')).toHaveJSProperty('disabled', true);
  await expect(scale.locator('option[value="300"]')).toHaveJSProperty('disabled', true);
  await expect(scale.locator('option[value="500"]')).toHaveJSProperty('disabled', false);
  await expect(scale).toHaveValue('500');
  const notice = page.getByTestId('pdf-scale-notice');
  await expect(notice).toHaveAttribute('data-code', 'PDF_SCALE_NOT_FIT');
  await expect(notice).toContainText('1/200 では収まらないため、1/500 で出力します');

  // 南北を 150m にのばす（東の辺）→ どの縮尺でも収まらない
  await fillNumber(page, '辺 2 の長さ', '150');
  await expect(scale).toBeDisabled();
  await expect(notice).toContainText('1/500 でも A3 の図面の枠に収まりません');
  await expect(page.getByTestId('export-pdf')).toBeDisabled();

  expect(errors).toEqual([]);
});
