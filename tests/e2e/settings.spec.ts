/**
 * M5 の E2E：右側のパネル「5. 設定」。軽自動車の区画の上限の割合（P8）と評価の重み（P7）と基準値を変えると
 * 計算し直し、「元に戻す」で戻ること。敷地は layout.spec.ts と同じ 30m × 50m の長方形、南の辺の中央に出入口。
 */

import { expect, test, type Page } from '@playwright/test';
import {
  addSouthEntrance,
  createRectSite,
  fillNumber,
  stubGsi,
  waitForSearch,
  watchErrors,
} from './helpers';

const breakdown = (page: Page) => page.getByTestId('layout-breakdown');

async function counts(page: Page): Promise<{ total: number; kei: number }> {
  const total = Number((await page.getByTestId('layout-total').textContent())?.replace(/,/g, ''));
  const m = /軽 (\d+)/.exec((await breakdown(page).textContent()) ?? '');
  return { total, kei: Number(m?.[1] ?? Number.NaN) };
}

test('軽自動車の区画の上限・評価の重み・基準値を変えると計算し直し、元に戻せる', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await createRectSite(page);
  await addSouthEntrance(page);
  await waitForSearch(page);
  const base = await counts(page);
  expect(base.kei).toBe(0);

  // 軽自動車の区画の上限を 50% にする（この敷地では、20% では最良の案は軽を使わない）
  const keiField = page.getByLabel('軽自動車の区画の上限の割合', { exact: true });
  await fillNumber(page, '軽自動車の区画の上限の割合', '50');
  await expect(keiField).toHaveValue('50');
  await waitForSearch(page);
  const withKei = await counts(page);
  expect(withKei.kei).toBeGreaterThan(0);
  expect(withKei.kei).toBeLessThanOrEqual(Math.floor(0.5 * withKei.total));
  expect(withKei.total).toBeGreaterThan(base.total);

  // 100% を超える値は受け付けない
  await fillNumber(page, '軽自動車の区画の上限の割合', '150');
  await expect(keiField).toHaveValue('50');

  // 元に戻す → 0%（軽なし）
  await page.getByRole('button', { name: '元に戻す' }).click();
  await expect(keiField).toHaveValue('0');
  await waitForSearch(page);
  expect(await counts(page)).toEqual(base);

  // 評価の重み：変えた欄は目印が付き、既定に戻せる
  await page.getByText('評価の重み', { exact: true }).click();
  await fillNumber(page, '評価の重み：平均歩行距離', '3');
  await expect(page.getByLabel('評価の重み：平均歩行距離')).toHaveValue('3.00');
  await waitForSearch(page);
  await page.getByRole('button', { name: '重みを既定に戻す' }).click();
  await expect(page.getByLabel('評価の重み：平均歩行距離')).toHaveValue('1.00');
  await waitForSearch(page);

  // 基準値：90° の主車路を 6.5m にすると台数は増えない。既定に戻すと元の台数
  await page.getByText('寸法・車路の幅など', { exact: true }).click();
  await fillNumber(page, '90° の主車路の幅（両面通行）', '6.5');
  await waitForSearch(page);
  expect((await counts(page)).total).toBeLessThanOrEqual(base.total);
  await page.getByRole('button', { name: '基準値をすべて既定に戻す' }).click();
  await expect(page.getByLabel('90° の主車路の幅（両面通行）', { exact: true })).toHaveValue(
    '6.00',
  );
  await waitForSearch(page);
  expect(await counts(page)).toEqual(base);

  expect(errors).toEqual([]);
});
