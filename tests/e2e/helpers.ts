/**
 * E2E の共通の手順。地理院のタイルと逆ジオコーダは、テスト内で応答を差し替える
 * （作業環境から接続できないため）。
 */

import { expect, type Page } from '@playwright/test';

// 1×1 の灰色の PNG
export const TILE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGM4ceIEAAS0AlkWLoFAAAAAAElFTkSuQmCC',
  'base64',
);

export async function stubGsi(page: Page, muniCd = '13101'): Promise<{ tiles: string[] }> {
  const tiles: string[] = [];
  await page.route('**/cyberjapandata.gsi.go.jp/**', async (route) => {
    tiles.push(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: 'image/png',
      headers: { 'access-control-allow-origin': '*' },
      body: TILE_PNG,
    });
  });
  await page.route('**/mreversegeocoder.gsi.go.jp/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify({ results: { muniCd, lv01Nm: '' } }),
    });
  });
  return { tiles };
}

/** 数値で作図して、30m（東西）× 50m（南北）の敷地を作る。辺 1 が南、2 が東、3 が北、4 が西 */
export async function createRectSite(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  await page.waitForTimeout(500);
  await page.getByText('数値で作図する').click();
  await page.getByRole('button', { name: '閉じて敷地にする' }).click();
  await expect(page.getByTestId('site-area')).toHaveText('1,500.00 ㎡');
  // 地図が敷地に寄るのを待つ
  await page.waitForTimeout(800);
}

/** 地図上の辺の長さのラベルの中心（画面の座標）。南・東・北・西の順 */
export async function edgeLabelCenters(
  page: Page,
): Promise<Record<'south' | 'east' | 'north' | 'west', { x: number; y: number }>> {
  const pts = await page.locator('.map-label.edge').evaluateAll((els) =>
    els.map((e) => {
      const r = e.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }),
  );
  if (pts.length !== 4) throw new Error(`edge labels: ${pts.length}`);
  const by = (f: (a: { x: number; y: number }, b: { x: number; y: number }) => boolean) =>
    pts.reduce((a, b) => (f(b, a) ? b : a));
  return {
    south: by((a, b) => a.y > b.y),
    north: by((a, b) => a.y < b.y),
    east: by((a, b) => a.x > b.x),
    west: by((a, b) => a.x < b.x),
  };
}

/** 数値の入力欄に値を入れて確定する */
export async function fillNumber(page: Page, label: string, value: string): Promise<void> {
  const f = page.getByLabel(label, { exact: true });
  await f.click();
  await f.fill(value);
  await f.press('Enter');
}
