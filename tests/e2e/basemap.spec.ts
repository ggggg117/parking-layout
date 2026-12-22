/**
 * 背景の標準地図：ズーム 18 以上は国土地理院の最適化ベクトルタイル（線と面）で描き、
 * 読めないときは画像のタイルに戻す（DECISIONS V-1〜V-4）。
 *
 * 最適化ベクトルタイルは、東京駅付近のタイル 1 枚だけのテスト用の PMTiles を返す（helpers.ts）。
 * 東京駅の駅舎は「堅ろう建物」で、国土地理院のスタイルでは rgb(255,187,153) で塗る。
 * 画像のタイルは灰色（200,200,200）の 1 画素の PNG を返す。
 */

import { expect, test, type Page } from '@playwright/test';
import { createRectSite, stubGsi, watchErrors } from './helpers';
import { decodePng } from './png';

const attribution = (page: Page) => page.locator('.maplibregl-ctrl-attrib');

/** 地図の画面のうち、最適化ベクトルタイルの「堅ろう建物」の色の画素と、画像のタイルの灰色の画素の数 */
async function basemapPixels(page: Page): Promise<{ vector: number; raster: number }> {
  const shot = await page.getByTestId('map').screenshot({
    mask: [page.locator('.maplibregl-marker'), page.locator('.maplibregl-ctrl')],
  });
  const { data, channels } = decodePng(shot);
  let vector = 0;
  let raster = 0;
  for (let i = 0; i + 2 < data.length; i += channels) {
    const r = data[i] ?? 0;
    const g = data[i + 1] ?? 0;
    const b = data[i + 2] ?? 0;
    if (r > 250 && Math.abs(g - 187) <= 6 && Math.abs(b - 153) <= 6) vector++;
    if (Math.abs(r - 200) <= 2 && Math.abs(g - 200) <= 2 && Math.abs(b - 200) <= 2) raster++;
  }
  return { vector, raster };
}

/** 地図の大部分（目安）。画面の地図は 1,000 × 900 画素ほど */
const MOST = 200_000;
const FEW = 1_000;

test('敷地に寄ると、標準地図は最適化ベクトルタイルで描き、出典を出す。ズームを下げると画像のタイルに戻る', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const { tiles } = await stubGsi(page);
  await createRectSite(page);

  // 敷地に寄ったズーム 19：ベクトルタイル（PMTiles を Range で読む）で駅舎を塗り、画像のタイルは出さない
  await expect.poll(() => tiles.some((u) => u.endsWith('.pmtiles'))).toBe(true);
  await expect.poll(async () => (await basemapPixels(page)).vector).toBeGreaterThan(5000);
  expect((await basemapPixels(page)).raster).toBeLessThan(FEW);
  await expect(attribution(page)).toContainText('国土地理院最適化ベクトルタイル');

  // ズームを 2 つ下げる（17）と、文字のある画像のタイルに戻る
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: 'Zoom out' }).click();
    await page.waitForTimeout(600);
  }
  await expect.poll(async () => (await basemapPixels(page)).raster).toBeGreaterThan(MOST);
  expect((await basemapPixels(page)).vector).toBe(0);
  await expect(attribution(page)).toContainText('地理院タイル（国土地理院）');
  await expect(attribution(page)).not.toContainText('最適化ベクトルタイル');

  // 写真に切り替えても、ベクトルタイルは出ない
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await page.getByRole('button', { name: '空中写真' }).click();
  await expect.poll(async () => (await basemapPixels(page)).raster).toBeGreaterThan(MOST);
  expect((await basemapPixels(page)).vector).toBe(0);
  expect(errors).toEqual([]);
});

test('最適化ベクトルタイルを読めないときは、ズーム 18 より上も画像のタイル（引き伸ばし）で描く', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const warnings: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'warning') warnings.push(m.text());
  });
  await stubGsi(page);
  // 試験公開が止まった場合など
  await page.route('**/*.pmtiles', (route) => route.fulfill({ status: 404, body: 'not found' }));
  await createRectSite(page);

  await expect
    .poll(() => warnings.some((w) => w.includes('最適化ベクトルタイルを読めないため')))
    .toBe(true);
  // ズーム 19 でも、画像のタイルを引き伸ばして描く
  await expect.poll(async () => (await basemapPixels(page)).raster).toBeGreaterThan(MOST);
  expect((await basemapPixels(page)).vector).toBe(0);
  await expect(attribution(page)).toContainText('地理院タイル（国土地理院）');
  await expect(attribution(page)).not.toContainText('最適化ベクトルタイル');
  // 404 の読み込みの失敗（ブラウザが出す）のほかに、エラーはない
  expect(errors.filter((e) => !e.includes('404'))).toEqual([]);
});
