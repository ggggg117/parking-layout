/**
 * M3 の E2E：1 つの候補での配置と集計。
 * 敷地は数値で作図した 30m（東西）× 50m（南北）の長方形（1,500㎡）で、固定ケース rect_30x50
 * （tests/fixtures/README.md）と同じ台数になることを確かめる。
 */

import { expect, test, type Page } from '@playwright/test';
import { createRectSite, fillNumber, stubGsi } from './helpers';

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  return errors;
}

const total = (page: Page) => page.getByTestId('layout-total');

test('30×50 の敷地：軸・横断車路・駐車角度を変えると、手計算どおりの台数になる', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await createRectSite(page);

  // 既定：軸 0°（主車路が東西）、90°、横断車路は片側の端 → 固定ケース 1-2 の 60 台
  await expect(total(page)).toHaveText('60');
  await expect(page.getByTestId('layout-breakdown')).toHaveText('標準 60・軽 0・車いす使用者用 0');
  await expect(page.getByTestId('layout-parking-area')).toHaveText('1,410.00 ㎡');
  await expect(page.getByTestId('layout-aisles')).toContainText('主車路 3 本');
  await expect(page.getByTestId('layout-aisles')).toContainText('横断車路 2 本');

  // 横断車路なし → 72 台（1-1）、1 台あたり 20.00㎡、占有率 96%
  await page.getByLabel('横断車路').selectOption('none');
  await expect(total(page)).toHaveText('72');
  await expect(page.getByTestId('layout-m2-per-stall')).toHaveText('20.00 ㎡');
  await expect(page.getByTestId('layout-coverage')).toHaveText('96%');

  // 両端 → 52 台（1-3）
  await page.getByLabel('横断車路').selectOption('both');
  await expect(total(page)).toHaveText('52');

  // いちばん長い辺（南北 50m）に平行 → 軸 90°。両端 55 台（1-6）、なし 60 台（1-4）、片側 57 台（1-5）
  await page.getByRole('button', { name: 'いちばん長い辺に平行' }).click();
  await expect(page.getByLabel('軸の角度', { exact: true })).toHaveValue('90.0');
  await expect(total(page)).toHaveText('55');
  await page.getByLabel('横断車路').selectOption('none');
  await expect(total(page)).toHaveText('60');
  await page.getByLabel('横断車路').selectOption('oneEnd');
  await expect(total(page)).toHaveText('57');

  // 60° → 一方通行。横断車路は両端に固定。軸 90° は 44 台（1-9）、軸 0° は 38 台（1-7）
  await page.getByLabel('駐車角度').selectOption('60');
  await expect(page.getByLabel('横断車路')).toBeDisabled();
  await expect(page.getByLabel('横断車路')).toHaveValue('both');
  await expect(total(page)).toHaveText('44');
  await expect(page.getByTestId('layout-aisles')).toContainText('一方通行');
  await fillNumber(page, '軸の角度', '0');
  await expect(total(page)).toHaveText('38');

  // 45°・軸 0° → 24 台（1-8）
  await page.getByLabel('駐車角度').selectOption('45');
  await expect(total(page)).toHaveText('24');

  // 角度は 0〜180° にそろえる（270° → 90°）
  await page.getByLabel('駐車角度').selectOption('90');
  await fillNumber(page, '軸の角度', '270');
  await expect(page.getByLabel('軸の角度', { exact: true })).toHaveValue('90.0');

  expect(errors).toEqual([]);
});

test('開始位置をずらすと配置が変わり、駐車場法の警告は面積と有料／無料で切り替わる', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await createRectSite(page);
  await page.getByLabel('横断車路').selectOption('none');
  await expect(total(page)).toHaveText('72');

  // 開始位置 3m：帯が 3m 上にずれ、50m に収まる列が減る（R A R R A R の 48m は入らない）
  await fillNumber(page, '開始位置', '3');
  await expect(total(page)).not.toHaveText('72');
  await fillNumber(page, '開始位置', '0');
  await expect(total(page)).toHaveText('72');

  // 区画＋車路 1,440㎡ ≥ 500㎡：技術的基準の警告。有料にすると届出の警告も出る
  const warnings = page.getByTestId('layout-warnings');
  await expect(warnings.locator('[data-code="PARKING_ACT_TECH_STANDARD"]')).toBeVisible();
  await expect(warnings.locator('[data-code="PARKING_ACT_NOTIFICATION"]')).toHaveCount(0);
  await page.getByLabel('料金を徴収する（駐車場法の届出の判定に使う）').check();
  await expect(warnings.locator('[data-code="PARKING_ACT_NOTIFICATION"]')).toBeVisible();

  expect(errors).toEqual([]);
});

test('建物を置くと配置し直し、地図の表示を切り替えられる', async ({ page }) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await createRectSite(page);
  await page.getByLabel('横断車路').selectOption('none');
  await expect(total(page)).toHaveText('72');

  // コンビニ（間口 18 × 奥行き 13m、歩行帯 正面 2m・ほか 1m）を重心に置く → 台数が減る
  await page.getByRole('button', { name: /コンビニ/ }).click();
  await expect(page.getByTestId('buildable-area')).toHaveText('1,180.00 ㎡');
  const n = Number(await total(page).textContent());
  expect(n).toBeGreaterThan(0);
  expect(n).toBeLessThan(72);
  await expect(page.getByTestId('metrics-table')).toContainText('234.00 ㎡');

  // 地図の表示を消しても集計は残る
  await page.getByTestId('candidate-panel').getByLabel('地図に表示する').uncheck();
  await expect(total(page)).toHaveText(String(n));

  expect(errors).toEqual([]);
});
