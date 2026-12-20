/**
 * M5 の E2E：区画の手動編集（選択・削除・種類の変更・ロック・リセット）と Undo/Redo。
 * パソコン（マウス・キーボード）と、スマートフォン（タッチ）の両方で確かめる。
 * 敷地は layout.spec.ts と同じ 30m × 50m の長方形、南の辺の中央に出入口。
 */

import { devices, expect, test, type Page } from '@playwright/test';
import {
  addSouthEntrance,
  createRectSite,
  status,
  stubGsi,
  waitForSearch,
  watchErrors,
  SEARCH_TIMEOUT,
} from './helpers';

const total = (page: Page) => page.getByTestId('layout-total');
const toolbar = (page: Page) => page.getByTestId('edit-toolbar');
const selectedCount = (page: Page) => page.getByTestId('selected-count');
const lockedLabels = (page: Page) => page.locator('.map-label.stall-number.locked');

async function totalNow(page: Page): Promise<number> {
  return Number((await total(page).textContent())?.replace(/,/g, ''));
}

/**
 * 地図に見えている区画の番号のラベルの中心（画面の座標）。ラベルは押せない（pointer-events: none）ので、
 * その位置を押すと、下の区画を押したことになる。ツールバーに隠れない、地図の上側のラベルから選ぶ
 */
async function stallPoints(page: Page): Promise<Array<{ n: string; x: number; y: number }>> {
  const canvas = await page.locator('.maplibregl-canvas').boundingBox();
  if (!canvas) throw new Error('map canvas not found');
  const pts = await page.locator('.map-label.stall-number').evaluateAll((els) =>
    els.map((e) => {
      const r = e.getBoundingClientRect();
      return { n: e.textContent ?? '', x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }),
  );
  return pts.filter(
    (p) =>
      p.x > canvas.x + 40 &&
      p.x < canvas.x + canvas.width - 60 &&
      p.y > canvas.y + 60 &&
      p.y < canvas.y + canvas.height * 0.6,
  );
}

async function setup(page: Page): Promise<void> {
  await stubGsi(page);
  await createRectSite(page);
  await addSouthEntrance(page);
  await waitForSearch(page);
}

test('区画をクリックで選び、削除・Undo/Redo・種類の変更・ロック・リセットができる', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await setup(page);
  const t0 = await totalNow(page);
  await expect(toolbar(page)).toContainText('区画をタップして選択');
  await expect.poll(async () => (await stallPoints(page)).length).toBeGreaterThan(3);
  const [a, b, c] = await stallPoints(page);
  if (!a || !b || !c) throw new Error('stall labels not found');

  // クリックで選び、Delete キーで削除する
  await page.mouse.click(a.x, a.y);
  await expect(selectedCount(page)).toHaveText('1 台を選択');
  await page.keyboard.press('Delete');
  await expect(total(page)).toHaveText(String(t0 - 1));
  await expect(page.getByTestId('plan-edited').first()).toBeVisible();
  await expect(page.getByTestId('edit-notice')).toContainText('削除 1 台');
  // 手動編集では再計算しない
  await page.waitForTimeout(600);
  await expect(status(page)).toHaveAttribute('data-status', 'done');

  // Undo/Redo（キーボードとツールバーのボタン）
  await page.keyboard.press('Control+z');
  await expect(total(page)).toHaveText(String(t0));
  await expect(page.getByTestId('edit-notice')).toHaveCount(0);
  await page.keyboard.press('Control+Shift+z');
  await expect(total(page)).toHaveText(String(t0 - 1));
  await page.getByRole('button', { name: '元に戻す' }).click();
  await expect(total(page)).toHaveText(String(t0));

  // 種類を変えると自動でロックする（番号のラベルが黒になる）
  await page.mouse.click(b.x, b.y);
  await expect(selectedCount(page)).toHaveText('1 台を選択');
  await toolbar(page).getByRole('button', { name: '軽', exact: true }).click();
  await expect(lockedLabels(page)).toHaveCount(1);
  await expect(page.getByTestId('layout-breakdown')).toContainText('軽 1');
  await expect(toolbar(page).getByRole('button', { name: '軽', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByTestId('edit-notice')).toContainText('ロック 1 台');
  await expect(page.getByTestId('edit-notice')).toContainText('に固定して探します');

  // Shift を押しながらクリックすると選択に足す。ロックする
  await page.keyboard.down('Shift');
  await page.mouse.click(c.x, c.y);
  await page.keyboard.up('Shift');
  await expect(selectedCount(page)).toHaveText('2 台を選択');
  await toolbar(page).getByRole('button', { name: 'ロック', exact: true }).click();
  await expect(lockedLabels(page)).toHaveCount(2);
  await expect(toolbar(page).getByRole('button', { name: 'ロック', exact: true })).toHaveCount(0);

  // 再計算すると、ロックした区画を残し、軸と駐車角度を固定して探す
  await page.getByRole('button', { name: '再計算' }).click();
  await expect(status(page)).toHaveAttribute('data-status', 'done', { timeout: SEARCH_TIMEOUT });
  await expect(page.locator('.plan-card')).not.toHaveCount(0);
  await expect(page.getByTestId('edit-notice')).not.toContainText('固定する前');
  await expect(page.getByTestId('layout-breakdown')).toContainText('軽 1');
  await expect.poll(() => lockedLabels(page).count()).toBe(2);

  // Esc で選択を外す。リセットすると手動編集がなくなり、Undo で戻る
  await page.keyboard.press('Escape');
  await expect(selectedCount(page)).toHaveCount(0);
  await toolbar(page).getByRole('button', { name: '手動編集をリセット' }).click();
  await expect(page.getByTestId('edit-notice')).toHaveCount(0);
  await expect(lockedLabels(page)).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(lockedLabels(page)).toHaveCount(2);

  expect(errors).toEqual([]);
});

test.describe('スマートフォン（タッチ）', () => {
  // 端末の設定のうち、ブラウザの種類（describe の中では変えられない）を除いたもの
  const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['Pixel 7'];
  test.use({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch });

  test('タップで区画を選び、複数選択で 2 台を選んで削除し、元に戻せる', async ({ page }) => {
    const errors = watchErrors(page);
    await setup(page);
    const t0 = await totalNow(page);
    // 区画の番号が出るまで拡大する
    const zoomIn = page.getByRole('button', { name: 'Zoom in' });
    for (let i = 0; i < 3 && (await stallPoints(page)).length < 3; i++) {
      await zoomIn.tap();
      await page.waitForTimeout(600);
    }
    const [a, b] = await stallPoints(page);
    if (!a || !b) throw new Error('stall labels not found');

    await page.touchscreen.tap(a.x, a.y);
    await expect(selectedCount(page)).toHaveText('1 台を選択');
    // 複数選択をオンにして、もう 1 台をタップする
    await toolbar(page).getByRole('button', { name: '複数選択' }).tap();
    await page.touchscreen.tap(b.x, b.y);
    await expect(selectedCount(page)).toHaveText('2 台を選択');
    await toolbar(page).getByRole('button', { name: '削除' }).tap();
    await expect(total(page)).toHaveText(String(t0 - 2));
    await toolbar(page).getByRole('button', { name: '元に戻す' }).tap();
    await expect(total(page)).toHaveText(String(t0));
    expect(errors).toEqual([]);
  });
});
