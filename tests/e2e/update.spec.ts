/**
 * 新しい版の知らせ（DECISIONS U-1）。ビルド結果（npm run test:e2e:preview）でだけ確かめる
 * （開発サーバーでは確かめないため）。公開中の index.html の取り寄せを差し替えて、本体のスクリプトの名前を変える。
 */

import { expect, test, type Page } from '@playwright/test';
import { addSouthEntrance, createRectSite, status, stubGsi, watchErrors } from './helpers';

test.skip(process.env['E2E_TARGET'] !== 'preview', 'ビルド結果でだけ確かめる');

const VERSION_CHECK = /\/index\.html\?v=\d+$/;

/**
 * 版の確認の取り寄せ（index.html?v=…）に、本体のスクリプトの名前を変えた HTML を返す。
 * when() が false のあいだは、そのまま返す
 */
async function publishNewVersion(page: Page, when: () => boolean = () => true): Promise<void> {
  await page.route(VERSION_CHECK, async (route) => {
    if (!when()) {
      await route.continue();
      return;
    }
    const res = await route.fetch();
    const html = (await res.text()).replace(
      /assets\/index-[^"']+\.js/,
      'assets/index-NEWVERSION.js',
    );
    await route.fulfill({ response: res, body: html });
  });
}

test('同じ版なら知らせない', async ({ page }) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  const checked = page.waitForRequest(VERSION_CHECK);
  await page.goto('/');
  await checked;
  await page.waitForTimeout(500);
  await expect(page.getByTestId('update-banner')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('新しい版が公開されていれば、再読み込みを促し、「あとで」で閉じる', async ({ page }) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await publishNewVersion(page);
  await page.goto('/');
  const banner = page.getByTestId('update-banner');
  await expect(banner).toContainText('新しい版があります。再読み込みしてください。');
  await banner.getByRole('button', { name: 'あとで' }).click();
  await expect(banner).toHaveCount(0);

  expect(errors).toEqual([]);
});

test('「再読み込み」でページを読み込み直す', async ({ page }) => {
  await stubGsi(page);
  await publishNewVersion(page);
  await page.goto('/');
  const banner = page.getByTestId('update-banner');
  await expect(banner).toBeVisible();
  // 読み込み直したあとは、公開中の版と同じになる（差し替えをやめる）
  await page.unroute(VERSION_CHECK);
  await Promise.all([
    page.waitForEvent('load'),
    banner.getByRole('button', { name: '再読み込み' }).click(),
  ]);
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  await page.waitForTimeout(500);
  await expect(banner).toHaveCount(0);
});

test('開いたあとに公開し直されて探索の Worker を読めなくなったときも、新しい版を知らせる', async ({
  page,
}) => {
  await stubGsi(page);
  let published = false;
  await publishNewVersion(page, () => published);
  // 公開し直しで、古い版の Worker のファイル（assets/worker-*.js）が消えた
  await page.route(/\/assets\/worker-[^/]*\.js(\?|$)/, (route) =>
    route.fulfill({ status: 404, body: 'not found' }),
  );
  await createRectSite(page);
  await expect(page.getByTestId('update-banner')).toHaveCount(0);
  published = true;
  await addSouthEntrance(page);
  await expect(status(page)).toHaveAttribute('data-status', 'error', { timeout: 30_000 });
  await expect(page.getByTestId('search-error')).toContainText('「再計算」で、もう一度試せます');
  await expect(page.getByTestId('update-banner')).toContainText('新しい版があります');
});
