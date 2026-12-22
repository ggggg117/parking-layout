/**
 * E2E の共通の手順。地理院のタイルと逆ジオコーダは、テスト内で応答を差し替える
 * （作業環境から接続できないため）。
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type Page, type Route } from '@playwright/test';

// 1×1 の灰色の PNG
export const TILE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGM4ceIEAAS0AlkWLoFAAAAAAElFTkSuQmCC',
  'base64',
);

/**
 * 最適化ベクトルタイルの代わり：東京駅付近のズーム 16 のタイル 1 枚だけの PMTiles
 * （scripts/gen_pmtiles_fixture.ts。数値で作図する敷地は、初期表示の東京駅付近にできる）
 */
export const GSI_VECTOR_PMTILES = readFileSync(
  path.resolve('tests/fixtures/gsi_vector_tokyo.pmtiles'),
);

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-expose-headers': 'content-range, content-length, etag',
};

/**
 * 地理院のタイルのサーバーの代わり。最適化ベクトルタイル（*.pmtiles）は、Range の要求に合わせて
 * テスト用の PMTiles の一部を返す（206）。ほかのタイルは灰色の PNG を返す
 */
export async function fulfillGsiTile(route: Route): Promise<void> {
  const req = route.request();
  if (!new URL(req.url()).pathname.endsWith('.pmtiles')) {
    await route.fulfill({ status: 200, contentType: 'image/png', headers: CORS, body: TILE_PNG });
    return;
  }
  const file = GSI_VECTOR_PMTILES;
  const m = /^bytes=(\d+)-(\d+)$/.exec((await req.headerValue('range')) ?? '');
  if (!m) {
    await route.fulfill({ status: 200, headers: CORS, body: file });
    return;
  }
  const start = Number(m[1]);
  const end = Math.min(Number(m[2]), file.length - 1);
  if (start >= file.length) {
    await route.fulfill({
      status: 416,
      headers: { ...CORS, 'content-range': `bytes */${file.length}` },
    });
    return;
  }
  await route.fulfill({
    status: 206,
    contentType: 'application/octet-stream',
    headers: { ...CORS, 'content-range': `bytes ${start}-${end}/${file.length}` },
    body: file.subarray(start, end + 1),
  });
}

/** 逆ジオコーダの代わり */
export async function fulfillReverseGeocoder(route: Route, muniCd = '13101'): Promise<void> {
  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    headers: { 'access-control-allow-origin': '*' },
    body: JSON.stringify({ results: { muniCd, lv01Nm: '' } }),
  });
}

export async function stubGsi(page: Page, muniCd = '13101'): Promise<{ tiles: string[] }> {
  const tiles: string[] = [];
  await page.route('**/cyberjapandata.gsi.go.jp/**', async (route) => {
    tiles.push(route.request().url());
    await fulfillGsiTile(route);
  });
  await page.route('**/mreversegeocoder.gsi.go.jp/**', (route) =>
    fulfillReverseGeocoder(route, muniCd),
  );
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

/** 探索の待ち時間の上限（初回は Worker の起動を含む） */
export const SEARCH_TIMEOUT = 30_000;
/** 入力を変えてから探索が始まるまで（デバウンス 300ms ＋ 余裕） */
export const DEBOUNCE_WAIT = 500;

/** ページのエラーとコンソールのエラーを集める */
export function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  return errors;
}

export const status = (page: Page) => page.getByTestId('search-status');

/** 入力を変えたあと、新しい入力での探索が終わるのを待つ */
export async function waitForSearch(page: Page): Promise<void> {
  await page.waitForTimeout(DEBOUNCE_WAIT);
  await expect(status(page)).toHaveAttribute('data-status', 'done', { timeout: SEARCH_TIMEOUT });
  await expect(page.locator('.plan-card.faded')).toHaveCount(0);
}

/** 南の辺を道路にして、その中央（始点から 15m）に出入口を置く */
export async function addSouthEntrance(page: Page): Promise<void> {
  await page.getByLabel('辺 1 は道路に接する').check();
  await page.getByRole('button', { name: '地図上で出入口を置く' }).click();
  const { south } = await edgeLabelCenters(page);
  await page.mouse.click(south.x, south.y + 6);
  await expect(page.getByTestId('entrance-table').locator('tbody tr')).toHaveCount(1);
  await fillNumber(page, '出入口 1 の位置（辺の始点から中心まで）', '15');
  await expect(page.getByLabel('出入口 1 の位置（辺の始点から中心まで）')).toHaveValue('15.00');
}

/**
 * 指を離す前に止めておく時間。動いたまま離すと Chrome が慣性のスクロール（fling）を始め、
 * 直後のタップはその慣性を止めるだけで click にならない（Chrome のタップの抑止）。
 * Chrome は指が 80ms 動かなければ止まったとみなすので、それより長くする。
 */
const TOUCH_REST_MS = 150;

/**
 * 1 本の指で from から to へドラッグする（CDP のタッチ。Playwright にはタッチのドラッグがない）。
 * 人が物を置くときと同じく、to で止まってから指を離す。
 */
export async function touchDrag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
  steps = 10,
): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [
        { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps },
      ],
    });
  }
  await page.waitForTimeout(TOUCH_REST_MS);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}
