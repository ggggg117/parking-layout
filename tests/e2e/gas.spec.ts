/**
 * GAS 版の E2E（npm run test:e2e:gas）。scripts/gas/mockServer.ts が、Apps Script のウェブアプリを模して
 * dist-gas/files（貼り付け用のファイル）を配信する：Code.gs の doGet・getPart を動かし、アプリを
 * Apps Script と同じ属性の sandbox の iframe（別のオリジン）で開き、google.script.run を模す。
 *
 * 確かめること：分けた part をつないで起動できる・地図のタイル（MapLibre の Worker）・逆ジオコーダ・
 * 探索（探索の Worker）・DXF と PDF（埋め込んだフォント）の出力・DXF の取り込みと位置合わせ・
 * 新しい版の知らせを出さない・貼り付けの間違いを知らせる。
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type BrowserContext, type FrameLocator, type Page } from '@playwright/test';
import { DEBOUNCE_WAIT, SEARCH_TIMEOUT, TILE_PNG, watchErrors } from './helpers';

/** 地理院のタイルと逆ジオコーダの応答を差し替える（iframe と Worker の通信も含めるため、context で） */
async function stubGsiContext(ctx: BrowserContext): Promise<{ tiles: string[] }> {
  const tiles: string[] = [];
  await ctx.route('**/cyberjapandata.gsi.go.jp/**', async (route) => {
    tiles.push(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: 'image/png',
      headers: { 'access-control-allow-origin': '*' },
      body: TILE_PNG,
    });
  });
  await ctx.route('**/mreversegeocoder.gsi.go.jp/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify({ results: { muniCd: '13101', lv01Nm: '' } }),
    });
  });
  return { tiles };
}

async function openGasApp(page: Page, query = ''): Promise<FrameLocator> {
  await page.goto(`/${query}`);
  return page.frameLocator('iframe');
}

/** iframe の中の要素を押して、ダウンロードを受け取る */
async function download(page: Page, app: FrameLocator, testId: string): Promise<Buffer> {
  const [dl] = await Promise.all([page.waitForEvent('download'), app.getByTestId(testId).click()]);
  return readFileSync(await dl.path());
}

test('GAS 版：sandbox の iframe で開き、探索・DXF と PDF の出力・DXF の取り込みができる', async ({
  page,
  context,
}) => {
  const errors = watchErrors(page);
  const { tiles } = await stubGsiContext(context);
  const app = await openGasApp(page);
  await expect(page).toHaveTitle('駐車場レイアウト自動設計');
  await expect(app.locator('.maplibregl-canvas')).toBeVisible();
  await expect(app.locator('#gas-loading')).toHaveCount(0);

  // 数値で 30m × 50m の敷地を作る。地図のタイルを読み、逆ジオコーダで系を判定する
  await app.getByText('数値で作図する').click();
  await app.getByRole('button', { name: '閉じて敷地にする' }).click();
  await expect(app.getByTestId('site-area')).toHaveText('1,500.00 ㎡');
  await expect(app.getByTestId('zone-status')).toContainText('自動判定');
  expect(tiles.length).toBeGreaterThan(0);
  await page.waitForTimeout(800);

  // 南の辺を道路にして、辺の長さのラベルのすぐ外を押して出入口を置く
  await app.getByLabel('辺 1 は道路に接する').check();
  await app.getByRole('button', { name: '地図上で出入口を置く' }).click();
  const labels = await app.locator('.map-label.edge').evaluateAll((els) =>
    els.map((e) => {
      const r = e.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }),
  );
  const south = labels.reduce((a, b) => (b.y > a.y ? b : a));
  // ラベルの座標は iframe の中の座標。iframe は画面いっぱいなので、そのまま押せる
  await page.mouse.click(south.x, south.y + 6);
  await expect(app.getByTestId('entrance-table').locator('tbody tr')).toHaveCount(1);

  // 探索（埋め込んだ探索の Worker）で案が出る
  await page.waitForTimeout(DEBOUNCE_WAIT);
  await expect(app.getByTestId('search-status')).toHaveAttribute('data-status', 'done', {
    timeout: SEARCH_TIMEOUT,
  });
  const total = Number((await app.getByTestId('layout-total').textContent())?.replace(/,/g, ''));
  expect(total).toBeGreaterThan(0);

  // DXF と PDF（埋め込んだフォント）をダウンロードできる
  const dxf = await download(page, app, 'export-dxf');
  expect(dxf.toString('utf8')).toContain('EPSG:6677');
  const pdf = await download(page, app, 'export-pdf');
  expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  expect(pdf.toString('latin1')).toContain('NotoSansJP');

  // DXF を読み込み、位置合わせをして確定する
  await app
    .getByTestId('dxf-file-input')
    .setInputFiles(path.resolve('tests/fixtures/dxf/units_unknown_m.dxf'));
  const dialog = app.getByTestId('import-dialog');
  await dialog.getByRole('button', { name: '位置合わせに進む', exact: true }).click();
  await dialog.getByRole('button', { name: '置き換えて位置合わせに進む' }).click();
  const bar = app.getByTestId('align-bar');
  await expect(bar).toBeVisible();
  await bar.getByRole('button', { name: '確定', exact: true }).click();
  await expect(app.getByTestId('site-area')).toHaveText('1,350.00 ㎡');

  // 新しい版の知らせ（GitHub Pages 版だけの仕組み）は出さない
  await expect(app.getByTestId('update-banner')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('GAS 版：part の貼り付けが途中で切れていたら、どのファイルかを知らせる', async ({
  page,
  context,
}) => {
  await stubGsiContext(context);
  const app = await openGasApp(page, '?corrupt=part2');
  const box = app.locator('#gas-loading');
  await expect(box).toContainText('読み込めませんでした');
  await expect(box).toContainText('part2 の中身が index.html と合いません');
  await expect(app.locator('.maplibregl-canvas')).toHaveCount(0);
});
