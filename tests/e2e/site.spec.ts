/**
 * M1 の E2E：敷地の作図と数値編集。
 * 地理院のタイルと逆ジオコーダは、テスト内で応答を差し替える（作業環境から接続できないため）。
 */

import { expect, test, type Page } from '@playwright/test';

// 1×1 の灰色の PNG
const TILE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGM4ceIEAAS0AlkWLoFAAAAAAElFTkSuQmCC',
  'base64',
);

async function stubGsi(page: Page, muniCd = '13101'): Promise<{ tiles: string[] }> {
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

test('免責表示が常に出ている', async ({ page }) => {
  await stubGsi(page);
  await page.goto('/');
  await expect(page.getByRole('contentinfo')).toHaveText(
    '本ツールの結果は参考値です。最終確認は設計者が行ってください。',
  );
});

/** 地図の中央に 240px × 180px の長方形を描き始める（4 点目まで。閉じるのは呼び出し側） */
async function clickRectangle(page: Page): Promise<{ cx: number; cy: number }> {
  const map = page.getByTestId('map');
  // Terra Draw は地図の load 後に作られるので、キャンバスが出てから少し待つ
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  await page.waitForTimeout(500);

  await page.getByRole('button', { name: '地図上で敷地を描く' }).click();
  const box = await map.boundingBox();
  if (!box) throw new Error('map not found');
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const pts: Array<[number, number]> = [
    [cx - 120, cy + 90],
    [cx + 120, cy + 90],
    [cx + 120, cy - 90],
    [cx - 120, cy - 90],
  ];
  for (const [x, y] of pts) {
    await page.mouse.move(x, y, { steps: 4 });
    await page.mouse.click(x, y);
    await page.waitForTimeout(150);
  }
  return { cx, cy };
}

/** 頂点を (fromX, fromY) から (toX, toY) へドラッグする */
async function dragVertex(page: Page, from: [number, number], to: [number, number]): Promise<void> {
  await page.mouse.move(from[0], from[1], { steps: 4 });
  await page.mouse.down();
  await page.mouse.move(to[0], to[1], { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(200);
}

test('地図上で敷地を描き、系番号を自動判定し、辺の長さを数値で変える', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));
  await stubGsi(page);
  await page.goto('/');
  await clickRectangle(page);
  // 作図中は辺の長さを表示する
  await expect(page.getByTestId('draft-summary')).toContainText('作図中：頂点');
  await expect(page.locator('.map-label.edge').first()).toBeVisible();
  // Enter キーで閉じる
  await page.keyboard.press('Enter');

  await expect(page.getByTestId('edge-table').locator('tbody tr')).toHaveCount(4);
  await expect(page.getByTestId('zone-status')).toContainText(
    '自動判定（地方公共団体コード 13101）',
  );
  await expect(page.getByLabel('平面直角座標系')).toHaveValue('9');
  await expect(page.locator('.map-label.area')).toBeVisible();
  await expect(page.locator('.map-label.angle')).toHaveCount(4);
  // ラベルは文字の幅に収まる（マーカーの位置合わせが効いている）
  const labelBox = await page.locator('.map-label.area').boundingBox();
  expect(labelBox?.width ?? Infinity).toBeLessThan(200);

  // 辺 1 の長さを 40m にする
  const edge1 = page.getByLabel('辺 1 の長さ', { exact: true });
  await edge1.fill('40');
  await edge1.press('Enter');
  await expect(edge1).toHaveValue('40.000');

  await page.screenshot({ path: 'test-results/m1-drawn.png' });
  // 地図のワーカーやタイルの読み込みエラーが出ていないこと
  expect(errors).toEqual([]);
});

test('地図上で頂点をドラッグすると敷地が変わり、辺が交差する動かし方は受け付けない', async ({
  page,
}) => {
  await stubGsi(page);
  await page.goto('/');
  const { cx, cy } = await clickRectangle(page);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('edge-table').locator('tbody tr')).toHaveCount(4);

  const area = page.getByTestId('site-area');
  const parseArea = async (): Promise<number> =>
    Number((await area.innerText()).replace(/[^0-9.]/g, ''));
  const before = await parseArea();

  // 右上の頂点（頂点 3）を右へ 40px 動かす → 台形になり、面積は 1/12 増える
  await dragVertex(page, [cx + 120, cy - 90], [cx + 160, cy - 90]);
  await expect.poll(parseArea).toBeGreaterThan(before * 1.05);
  const afterDrag = await parseArea();
  expect(afterDrag / before).toBeGreaterThan(1.07);
  expect(afterDrag / before).toBeLessThan(1.1);

  // 頂点 3 を左の辺（頂点 4→1）の向こうへ動かそうとしても、辺が交差する手前で止まる
  await dragVertex(page, [cx + 160, cy - 90], [cx - 160, cy + 40]);
  await page.waitForTimeout(300);
  const xOf = async (i: number): Promise<number> =>
    Number(await page.getByLabel(`頂点 ${i} の x`, { exact: true }).inputValue());
  await expect(page.getByTestId('vertex-table').locator('tbody tr')).toHaveCount(4);
  expect(await xOf(3)).toBeGreaterThan(await xOf(4));
  // 単純な四角形のまま（内角の和が 360°）
  const angles = await page
    .getByTestId('vertex-table')
    .locator('tbody tr td:nth-child(4)')
    .allInnerTexts();
  const sum = angles.reduce((acc, t) => acc + Number(t.replace('°', '')), 0);
  expect(Math.abs(sum - 360)).toBeLessThan(0.5);
});

test('数値で作図すると 30m × 50m の敷地（1,500㎡）になり、系を変えて戻しても面積が変わらない', async ({
  page,
}) => {
  await stubGsi(page, '13101');
  await page.goto('/');
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  await page.getByText('数値で作図する').click();
  await page.getByRole('button', { name: '閉じて敷地にする' }).click();
  await expect(page.getByTestId('site-area')).toHaveText('1,500.00 ㎡');
  await expect(page.getByTestId('vertex-table').locator('tbody tr')).toHaveCount(4);
  const zone = page.getByLabel('平面直角座標系');
  await expect(zone).toHaveValue('9');
  // 系を手動で VIII にすると「手動で選択」になる（縮尺係数の違いで面積はわずかに変わる）
  await zone.selectOption('8');
  await expect(page.getByTestId('zone-status')).toHaveText('手動で選択');
  // IX に戻すと元の面積に戻る（往復の誤差は 1mm 未満）
  await zone.selectOption('9');
  await expect(page.getByTestId('site-area')).toHaveText('1,500.00 ㎡');
});

test('逆ジオコーダに接続できないときは、仮の系と警告を出す', async ({ page }) => {
  await page.route('**/cyberjapandata.gsi.go.jp/**', (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: TILE_PNG }),
  );
  await page.route('**/mreversegeocoder.gsi.go.jp/**', (route) => route.abort('failed'));
  await page.goto('/');
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  await page.getByText('数値で作図する').click();
  await page.getByRole('button', { name: '閉じて敷地にする' }).click();
  await expect(page.getByTestId('zone-status')).toHaveText('仮の判定（原点が最も近い系）');
  await expect(page.getByRole('alert')).toContainText('系番号を自動で判定できませんでした');
  await expect(page.getByLabel('平面直角座標系')).toHaveValue('9');
});

test('背景を空中写真に切り替える', async ({ page }) => {
  const { tiles } = await stubGsi(page);
  await page.goto('/');
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  await page.getByRole('button', { name: '空中写真' }).click();
  await expect.poll(() => tiles.some((u) => u.includes('/seamlessphoto/'))).toBe(true);
  expect(tiles.some((u) => u.includes('/std/'))).toBe(true);
});
