/**
 * M2 の E2E：建物・出入口・除外エリア・セットバックと、配置可能領域（仕様 7.1）の面積。
 * 敷地は数値で作図した 30m（東西）× 50m（南北）の長方形（1,500㎡）。辺 1 が南の辺。
 */

import { expect, test, type Page } from '@playwright/test';
import { createRectSite, edgeLabelCenters, fillNumber, stubGsi } from './helpers';

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  return errors;
}

async function buildingLabelCenter(page: Page): Promise<{ x: number; y: number }> {
  const box = await page.locator('.map-label.building').boundingBox();
  if (!box) throw new Error('building label not found');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function drag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  await page.mouse.move(from.x, from.y, { steps: 4 });
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(200);
}

test('建物のプリセットを置くと、建物＋歩行帯を除いた面積になり、正面が道路を向く', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await createRectSite(page);
  const area = page.getByTestId('buildable-area');
  await expect(area).toHaveText('1,500.00 ㎡');

  await page.getByLabel('辺 1 は道路に接する').check();
  await page.getByRole('button', { name: /コンビニ/ }).click();
  // 間口 18 × 奥行き 13、歩行帯は正面 2m・側面と背面 1m
  // 1,500 − (18 + 1 + 1) × (13 + 2 + 1) = 1,180
  await expect(page.getByLabel('建物の間口')).toHaveValue('18.00');
  await expect(page.getByLabel('建物の奥行き')).toHaveValue('13.00');
  await expect(page.getByLabel('建物の歩行帯（正面）')).toHaveValue('2.00');
  await expect(page.getByLabel('建物の歩行帯（背面）')).toHaveValue('1.00');
  await expect(area).toHaveText('1,180.00 ㎡');
  // 南の道路に正面を向ける：正面（ローカル +y）が南 → 東から反時計回りに 180°
  await expect(page.getByLabel('建物の回転角')).toHaveValue('180.0');
  await expect(page.getByTestId('buildable-islands')).toHaveText('1');

  // 入れ替えると (13 + 2) × (18 + 3) = 315
  await page.getByRole('button', { name: '間口と奥行きを入れ替える' }).click();
  await expect(page.getByLabel('建物の間口')).toHaveValue('13.00');
  await expect(area).toHaveText('1,185.00 ㎡');

  // 正面の歩行帯だけ 0 → (13 + 2) × (18 + 1) = 285
  await fillNumber(page, '建物の歩行帯（正面）', '0');
  await expect(area).toHaveText('1,215.00 ㎡');
  for (const side of ['背面', '左', '右']) await fillNumber(page, `建物の歩行帯（${side}）`, '0');
  await expect(area).toHaveText('1,266.00 ㎡');

  // 敷地の幅いっぱいの建物は、配置可能領域を南北の 2 つの島に分ける
  await fillNumber(page, '建物の間口', '30');
  await expect(page.getByTestId('buildable-islands')).toHaveText('2');

  await page.getByRole('button', { name: '建物を削除' }).click();
  await expect(area).toHaveText('1,500.00 ㎡');
  expect(errors).toEqual([]);
});

test('建物は地図上でドラッグして動かし、ハンドルで回転できる', async ({ page }) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await createRectSite(page);
  await page.getByLabel('辺 1 は道路に接する').check();
  await page.getByRole('button', { name: /コンビニ/ }).click();
  const cx = page.getByLabel('建物の中心 x');
  const cy = page.getByLabel('建物の中心 y');
  const x0 = Number(await cx.inputValue());
  const y0 = Number(await cy.inputValue());

  // 本体（ラベルの少し下）をつかんで右上へ
  const c = await buildingLabelCenter(page);
  await drag(page, { x: c.x, y: c.y + 25 }, { x: c.x + 40, y: c.y - 5 });
  await expect.poll(async () => Number(await cx.inputValue()) - x0).toBeGreaterThan(2);
  await expect.poll(async () => Number(await cy.inputValue()) - y0).toBeGreaterThan(2);
  // 地図は動いていない（敷地は同じ）
  await expect(page.getByTestId('site-area')).toHaveText('1,500.00 ㎡');

  // 回転のハンドルを建物の東へ動かすと、正面が東を向く（270°）
  const h = await page.getByTestId('rotate-handle').boundingBox();
  if (!h) throw new Error('rotate handle not found');
  const c2 = await buildingLabelCenter(page);
  await drag(page, { x: h.x + h.width / 2, y: h.y + h.height / 2 }, { x: c2.x + 150, y: c2.y });
  await expect
    .poll(async () => Number(await page.getByLabel('建物の回転角').inputValue()))
    .toBeGreaterThan(265);
  expect(Number(await page.getByLabel('建物の回転角').inputValue())).toBeLessThan(275);
  expect(errors).toEqual([]);
});

test('出入口は道路の辺にだけ置け、交差点・道路の曲がり角に近いと警告し、道路の印を外すと消える', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await createRectSite(page);
  const place = page.getByRole('button', { name: '地図上で出入口を置く' });
  await expect(place).toBeDisabled();

  await page.getByLabel('辺 1 は道路に接する').check();
  await place.click();
  // 南の辺の中点の少し外側をクリック → 南の辺の中央（始点から 15m）に吸い付く
  const { south } = await edgeLabelCenters(page);
  await page.mouse.click(south.x, south.y + 6);
  const rows = page.getByTestId('entrance-table').locator('tbody tr');
  await expect(rows).toHaveCount(1);
  const pos = page.getByLabel('出入口 1 の位置（辺の始点から中心まで）');
  // クリックの位置の画素の丸めで数 cm ずれる
  await expect.poll(async () => Math.abs(Number(await pos.inputValue()) - 15)).toBeLessThan(0.3);
  await expect(page.getByLabel('出入口 1 の幅')).toHaveValue('6.00');
  await expect(page.locator('[data-code="ENTRANCE_NEAR_CORNER"]')).toHaveCount(0);

  // 印を西へドラッグ → 辺に沿って動き、開口が頂点に接する位置（3m）で止まる
  const m = await page.getByTestId('entrance-handle').boundingBox();
  if (!m) throw new Error('entrance handle not found');
  await drag(
    page,
    { x: m.x + m.width / 2, y: m.y + m.height / 2 },
    { x: m.x + m.width / 2 - 160, y: m.y - 40 },
  );
  await expect(pos).toHaveValue('3.00');
  // 南西の頂点は隣地との境界（西の辺は道路ではない）なので、角としない
  const nearCorner = page.locator('[data-code="ENTRANCE_NEAR_CORNER"]');
  await expect(nearCorner).toHaveCount(0);

  // 西の辺も道路にすると、南西の頂点は角地の角（自動で「交差点」）になり、警告が出る
  await page.getByLabel('辺 4 は道路に接する').check();
  const sw = page.getByLabel('頂点 1 は交差点・道路の曲がり角');
  await expect(sw).toBeChecked();
  await expect(sw).toBeDisabled();
  await expect(nearCorner).toBeVisible();

  // 数値で位置を戻すと警告は消える
  await fillNumber(page, '出入口 1 の位置（辺の始点から中心まで）', '12');
  await expect(pos).toHaveValue('12.00');
  await expect(nearCorner).toHaveCount(0);

  // 南東の頂点に手動で「交差点」の印を付ける：中心 24m → 開口の端から 3m で警告
  await fillNumber(page, '出入口 1 の位置（辺の始点から中心まで）', '24');
  await expect(nearCorner).toHaveCount(0);
  const se = page.getByLabel('頂点 2 は交差点・道路の曲がり角');
  await se.check();
  await expect(nearCorner).toBeVisible();
  await expect(nearCorner).toContainText('頂点 2');
  await se.uncheck();
  await expect(nearCorner).toHaveCount(0);

  // 道路の印を外すと、その辺の出入口は消える
  await page.getByLabel('辺 1 は道路に接する').uncheck();
  await expect(page.getByTestId('entrance-table')).toHaveCount(0);
  await expect(page.getByRole('alert')).toContainText('辺 1 の出入口 1 か所を削除しました');
  expect(errors).toEqual([]);
});

test('除外エリア（数値の長方形・地図上の作図）とセットバックを配置可能領域から除く', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await createRectSite(page);
  const area = page.getByTestId('buildable-area');
  const rows = page.getByTestId('exclusion-table').locator('tbody tr');

  await page.getByRole('button', { name: '追加', exact: true }).click();
  await expect(rows).toHaveCount(1);
  await expect(area).toHaveText('1,475.00 ㎡');

  // 北西のすみに除外エリアを描く。敷地は描き直されない
  const { north, west } = await edgeLabelCenters(page);
  await page.getByRole('button', { name: '地図上で除外エリアを描く' }).click();
  const x0 = west.x + 30;
  const y0 = north.y + 30;
  for (const [x, y] of [
    [x0, y0],
    [x0 + 60, y0],
    [x0 + 60, y0 + 40],
    [x0, y0 + 40],
  ] as const) {
    await page.mouse.move(x, y, { steps: 3 });
    await page.mouse.click(x, y);
    await page.waitForTimeout(150);
  }
  await page.mouse.click(x0, y0);
  await expect(rows).toHaveCount(2);
  await expect(page.getByTestId('site-area')).toHaveText('1,500.00 ㎡');
  const drawn = 1475 - Number((await area.textContent())?.replace(/[^\d.]/g, ''));
  expect(drawn).toBeGreaterThan(10);

  // 地図上で描いた方を消す
  await rows.nth(1).getByRole('button', { name: '削除' }).click();
  await expect(rows).toHaveCount(1);
  await expect(area).toHaveText('1,475.00 ㎡');

  // セットバック 1m：28 × 48 = 1,344 から 5 × 5 を除く
  await fillNumber(page, 'セットバック', '1');
  await expect(area).toHaveText('1,319.00 ㎡');
  await rows.nth(0).getByRole('button', { name: '削除' }).click();
  await expect(area).toHaveText('1,344.00 ㎡');
  expect(errors).toEqual([]);
});

test.describe('スマートフォンの画面', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('地図が上、パネルが下に並び、建物を指でドラッグして動かせる', async ({ page }) => {
    const errors = watchErrors(page);
    await stubGsi(page);
    await createRectSite(page);
    // 地図は画面の上半分に見えている
    const mapBox = await page.getByTestId('map').boundingBox();
    if (!mapBox) throw new Error('map not found');
    expect(mapBox.width).toBeGreaterThan(300);
    expect(mapBox.height).toBeGreaterThan(300);

    await page.getByRole('button', { name: /コンビニ/ }).click();
    const cx = page.getByLabel('建物の中心 x');
    const x0 = Number(await cx.inputValue());
    const label = await buildingLabelCenter(page);
    // ラベルの少し下（建物の本体）を 1 本の指でつかんで右へ
    const from = { x: label.x, y: label.y + 12 };
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
    for (let i = 1; i <= 10; i++) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: from.x + 4 * i, y: from.y }],
      });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(async () => Number(await cx.inputValue()) - x0).toBeGreaterThan(1);
    // 地図は動いていない（敷地の面積も同じ）
    await expect(page.getByTestId('site-area')).toHaveText('1,500.00 ㎡');
    expect(errors).toEqual([]);
  });
});
