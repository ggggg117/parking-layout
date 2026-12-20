/**
 * M4 の E2E：探索（Worker）・案の比較・集計・地図の区画の番号・一方通行の向き（M4-Q1）。
 * 敷地は数値で作図した 30m（東西）× 50m（南北）の長方形（1,500㎡）で、南の辺が道路、
 * 出入口は南の辺の中央。固定ケース rect_30x50（tests/fixtures/README.md の M4 の節）と同じ条件で、
 * 手計算の最良は 53 台。
 */

import { expect, test, type Page } from '@playwright/test';
import { createRectSite, edgeLabelCenters, fillNumber, stubGsi } from './helpers';

/** 探索の待ち時間の上限（初回は Worker の起動を含む） */
const SEARCH_TIMEOUT = 30_000;
/** 入力を変えてから探索が始まるまで（デバウンス 300ms ＋ 余裕） */
const DEBOUNCE_WAIT = 500;

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  return errors;
}

const status = (page: Page) => page.getByTestId('search-status');
const cards = (page: Page) => page.getByTestId('plan-card');
const total = (page: Page) => page.getByTestId('layout-total');

/** 入力を変えたあと、新しい入力での探索が終わるのを待つ */
async function waitForSearch(page: Page): Promise<void> {
  await page.waitForTimeout(DEBOUNCE_WAIT);
  await expect(status(page)).toHaveAttribute('data-status', 'done', { timeout: SEARCH_TIMEOUT });
  await expect(page.locator('.plan-card.faded')).toHaveCount(0);
}

/** 南の辺を道路にして、その中央（始点から 15m）に出入口を置く */
async function addSouthEntrance(page: Page): Promise<void> {
  await page.getByLabel('辺 1 は道路に接する').check();
  await page.getByRole('button', { name: '地図上で出入口を置く' }).click();
  const { south } = await edgeLabelCenters(page);
  await page.mouse.click(south.x, south.y + 6);
  await expect(page.getByTestId('entrance-table').locator('tbody tr')).toHaveCount(1);
  await fillNumber(page, '出入口 1 の位置（辺の始点から中心まで）', '15');
  await expect(page.getByLabel('出入口 1 の位置（辺の始点から中心まで）')).toHaveValue('15.00');
}

async function cardTotal(page: Page, i: number): Promise<number> {
  return Number(await cards(page).nth(i).getByTestId('plan-total').textContent());
}

test('探索すると 3 案が出て、1 位は手計算（53 台）±1。案を選ぶと集計が切り替わる', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await createRectSite(page);
  await addSouthEntrance(page);
  await waitForSearch(page);

  await expect(cards(page)).toHaveCount(3);
  await expect(page.getByTestId('search-summary')).toContainText('秒');
  const first = await cardTotal(page, 0);
  expect(first).toBeGreaterThanOrEqual(52);
  expect(first).toBeLessThanOrEqual(54);
  // 台数の多い順
  expect(await cardTotal(page, 1)).toBeLessThanOrEqual(first);
  expect(await cardTotal(page, 2)).toBeLessThanOrEqual(await cardTotal(page, 1));

  // 最初は 1 位を選んでいる
  await expect(cards(page).nth(0)).toHaveAttribute('aria-pressed', 'true');
  await expect(total(page)).toHaveText(String(first));
  // 53 台：車いす使用者用区画は 53 × 2/100 → 2 台。行き止まりはない（両端の横断車路でループ）
  await expect(page.getByTestId('layout-breakdown')).toContainText('車いす使用者用 2');
  await expect(page.getByTestId('layout-aisles')).toContainText('横断車路');

  // 3 位を選ぶと、集計が 3 位の台数になる
  const third = await cardTotal(page, 2);
  await cards(page).nth(2).click();
  await expect(cards(page).nth(2)).toHaveAttribute('aria-pressed', 'true');
  await expect(cards(page).nth(0)).toHaveAttribute('aria-pressed', 'false');
  await expect(total(page)).toHaveText(String(third));

  // 地図に区画の番号が出る（敷地に寄せたズームは表示の下限より大きい）。ズームアウトすると消える。
  // 区画の番号が出ているあいだは、敷地の面積のラベルを隠す（重なるため）
  const labels = page.locator('.map-label.stall-number');
  const areaLabel = page.locator('.map-label.area');
  await expect.poll(() => labels.count()).toBeGreaterThan(0);
  await expect(labels.first()).toHaveText(/^\d+$/);
  await expect(areaLabel).toHaveCount(0);
  const box = await page.locator('.maplibregl-canvas').boundingBox();
  if (!box) throw new Error('map canvas not found');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 6; i++) {
    await page.mouse.wheel(0, 500);
    await page.waitForTimeout(150);
  }
  await expect(labels).toHaveCount(0);
  await expect(areaLabel).toHaveCount(1);
  await expect(areaLabel).toContainText('㎡');

  expect(errors).toEqual([]);
});

test('入力を変えると案が薄くなって計算し直し、中止すると前の案を残す', async ({ page }) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await createRectSite(page);
  await addSouthEntrance(page);
  await waitForSearch(page);
  const before = await cardTotal(page, 0);

  // セットバック 1m：計算が終わるまで前の案を薄く表示し、終わると台数が変わる
  await fillNumber(page, 'セットバック', '1');
  await expect(page.locator('.plan-card.faded')).toHaveCount(3);
  await waitForSearch(page);
  await expect(cards(page)).toHaveCount(3);
  const after = await cardTotal(page, 0);
  expect(after).toBeLessThan(before);

  // 再計算してすぐ中止 → 中止の表示になり、前の 3 案は残る
  await page.getByRole('button', { name: '再計算' }).click();
  await expect(status(page)).toHaveAttribute('data-status', 'running');
  await page.getByRole('button', { name: '中止' }).click();
  await expect(status(page)).toHaveAttribute('data-status', 'cancelled');
  await expect(page.getByTestId('search-summary')).toContainText('中止しました');
  await expect(cards(page)).toHaveCount(3);
  expect(await cardTotal(page, 0)).toBe(after);

  expect(errors).toEqual([]);
});

test('探索する駐車角度を選べ、1 つも選ばないと案を出さずに知らせる', async ({ page }) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await createRectSite(page);
  await addSouthEntrance(page);
  await waitForSearch(page);

  const group = page.getByRole('group', { name: '探索する駐車角度' });
  // 90° だけで探索しても、1 位は手計算（53 台）−1 以上
  await group.getByLabel('60°').uncheck();
  await group.getByLabel('45°').uncheck();
  await waitForSearch(page);
  await expect(cards(page)).toHaveCount(3);
  expect(await cardTotal(page, 0)).toBeGreaterThanOrEqual(52);

  // 1 つも選ばない
  await group.getByLabel('90°').uncheck();
  await expect(status(page)).toHaveAttribute('data-status', 'error', { timeout: SEARCH_TIMEOUT });
  await expect(status(page)).toContainText('探索する駐車角度を 1 つ以上選んでください');
  await expect(cards(page)).toHaveCount(0);
  await expect(page.getByTestId('layout-total')).toHaveCount(0);

  // 60° だけ：一方通行の案が出る
  await group.getByLabel('60°').check();
  await waitForSearch(page);
  await expect(cards(page).first()).toBeVisible();
  await expect(page.getByTestId('layout-aisles')).toContainText('一方通行');

  expect(errors).toEqual([]);
});

test('駐車場法の警告は面積と有料／無料で切り替わり、建物を置くと配置し直す', async ({ page }) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await createRectSite(page);
  await addSouthEntrance(page);
  await waitForSearch(page);

  // 区画＋車路 ≥ 500㎡：技術的基準の警告。有料にすると届出の警告も出る
  const warnings = page.getByTestId('layout-warnings');
  await expect(warnings.locator('[data-code="PARKING_ACT_TECH_STANDARD"]')).toBeVisible();
  await expect(warnings.locator('[data-code="PARKING_ACT_NOTIFICATION"]')).toHaveCount(0);
  await page.getByLabel('料金を徴収する（駐車場法の届出の判定に使う）').check();
  await waitForSearch(page);
  await expect(warnings.locator('[data-code="PARKING_ACT_NOTIFICATION"]')).toBeVisible();

  // コンビニ（間口 18 × 奥行き 13m、歩行帯 正面 2m・ほか 1m）を置く → 台数が減る
  const before = await cardTotal(page, 0);
  await page.getByRole('button', { name: /コンビニ/ }).click();
  await expect(page.getByTestId('buildable-area')).toHaveText('1,180.00 ㎡');
  await waitForSearch(page);
  const n = await cardTotal(page, 0);
  expect(n).toBeGreaterThan(0);
  expect(n).toBeLessThan(before);
  await expect(page.getByTestId('metrics-table')).toContainText('234.00 ㎡');
  // 建物があると、建物の入口までの歩行距離を出す
  await expect(page.getByTestId('layout-walk')).toContainText('m');

  // 地図の表示を消しても集計は残る
  await page.getByLabel('選んだ案を地図に表示する').uncheck();
  await expect(total(page)).toHaveText(String(n));
  await expect(page.locator('.map-label.stall-number')).toHaveCount(0);
  await expect(page.locator('.map-label.area')).toHaveCount(1);

  expect(errors).toEqual([]);
});

test('中央にコンビニを置いても、60° だけで探索すると一方通行の案が出る（建物のまわりを回る）', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await createRectSite(page);
  await addSouthEntrance(page);
  // コンビニのプリセットは敷地の中央に置く（固定ケース rect_30x50_cvs_center と同じ）。
  // 建物のわきの帯は 5m で、M4 では角度付きの案がすべて除外されていた（DECISIONS M4-Q1）
  await page.getByRole('button', { name: /コンビニ/ }).click();
  const group = page.getByRole('group', { name: '探索する駐車角度' });
  await group.getByLabel('90°').uncheck();
  await group.getByLabel('45°').uncheck();
  await waitForSearch(page);
  await expect(cards(page).first()).toBeVisible();
  // 手計算（60°・軸 0°）は 18 台。1 位は手計算 − 1 以上
  expect(await cardTotal(page, 0)).toBeGreaterThanOrEqual(17);
  await expect(page.getByTestId('layout-aisles')).toContainText('一方通行');
  await expect(
    page.getByTestId('layout-warnings').locator('[data-code="ONE_WAY_UNSOLVABLE"]'),
  ).toHaveCount(0);

  expect(errors).toEqual([]);
});
