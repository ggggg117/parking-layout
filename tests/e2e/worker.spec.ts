/**
 * 探索の Worker が使えないとき（DECISIONS S-1）：「計算中（準備）」のまま止まらず、理由と「再計算」を出す。
 * 直ったあと「再計算」で Worker を作り直して探索できる。
 * Worker のスクリプト（開発サーバーでは src/compute/worker.ts、ビルドでは assets/worker-*.js）の応答を
 * 差し替えて、読み込みの失敗と、読み込み中の例外を起こす。
 */

import { expect, test, type Page, type Route } from '@playwright/test';
import { addSouthEntrance, createRectSite, status, stubGsi, waitForSearch } from './helpers';

const WORKER_SCRIPT = /\/(src\/compute\/worker\.ts|assets\/worker-[^/]*\.js)(\?|$)/;

async function breakWorker(page: Page, handler: (route: Route) => Promise<void>): Promise<void> {
  await page.route(WORKER_SCRIPT, handler);
}

for (const c of [
  {
    name: '読み込めない（404）',
    handler: (route: Route) => route.fulfill({ status: 404, body: 'not found' }),
    text: '探索の計算（Worker）を読み込めませんでした',
  },
  {
    name: '読み込み中に例外',
    handler: (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/javascript',
        body: "throw new Error('テスト用の失敗');",
      }),
    text: 'テスト用の失敗',
  },
]) {
  test(`探索の Worker が${c.name}：エラーと再計算を出し、直れば再計算で探索できる`, async ({
    page,
  }) => {
    await stubGsi(page);
    await breakWorker(page, c.handler);
    await createRectSite(page);
    await addSouthEntrance(page);

    await expect(status(page)).toHaveAttribute('data-status', 'error', { timeout: 15_000 });
    await expect(page.getByTestId('search-error')).toContainText(c.text);
    await expect(page.getByTestId('search-error')).toContainText('「再計算」で、もう一度試せます');
    await expect(page.getByTestId('plan-card')).toHaveCount(0);

    await page.unroute(WORKER_SCRIPT);
    await page.getByRole('button', { name: '再計算' }).click();
    await waitForSearch(page);
    await expect(page.getByTestId('plan-card')).toHaveCount(3);
    await expect(page.getByTestId('search-error')).toHaveCount(0);
  });
}
