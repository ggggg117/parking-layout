/**
 * M7-3 の E2E：独自の座標の図面の位置合わせ（図形のドラッグ・回転のハンドル・回転角の入力・
 * 2 点合わせ・初めの位置に戻す・設定に戻る・確定）。
 *
 * 図面は tests/fixtures/dxf/units_unknown_m.dxf（敷地 45m × 30m、建物 15m × 12m。単位は m と判断）。
 * 地図に描いた敷地の線の色（#0b5cad）の画素から、敷地の 4 つの角の画面の位置を求めて操作する。
 */

import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fillNumber, stubGsi, watchErrors } from './helpers';
import { decodePng } from './png';

const FIXTURE = path.resolve('tests/fixtures/dxf/units_unknown_m.dxf');

type Pt = { x: number; y: number };

const dialog = (page: Page) => page.getByTestId('import-dialog');
const alignBar = (page: Page) => page.getByTestId('align-bar');
const hint = (page: Page) => page.getByTestId('align-hint');
const angleField = (page: Page) => page.getByLabel('図面の回転角', { exact: true });

async function openAlignment(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  await page.waitForTimeout(500);
  await page.getByTestId('dxf-file-input').setInputFiles(FIXTURE);
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByTestId('import-coord-local')).toBeChecked();
  await dialog(page).getByRole('button', { name: '位置合わせに進む', exact: true }).click();
  await expect(alignBar(page)).toBeVisible();
  // 地図が図形に寄るのを待つ
  await page.waitForTimeout(800);
}

async function centerOf(loc: Locator): Promise<Pt> {
  const b = await loc.boundingBox();
  if (!b) throw new Error('element not found');
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

async function angle(page: Page): Promise<number> {
  return Number(await angleField(page).inputValue());
}

function near(a: Pt, b: Pt, tol: number): void {
  expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(tol);
}

/**
 * 敷地の線の色（#0b5cad）の画素の外接矩形から、回転していない敷地の 4 つの角（画面の座標）を求める。
 * 地図の上の印・ボタン・ツールバーは塗りつぶして（マゼンタ）数えない
 */
async function siteCorners(page: Page): Promise<{ sw: Pt; se: Pt; ne: Pt; nw: Pt }> {
  const map = page.getByTestId('map');
  const box = await map.boundingBox();
  if (!box) throw new Error('map not found');
  const shot = await map.screenshot({
    mask: [
      page.locator('.maplibregl-marker'),
      page.locator('.basemap-switch'),
      page.locator('.maplibregl-ctrl'),
      alignBar(page),
    ],
  });
  const { width, data, channels } = decodePng(shot);
  const k = width / box.width;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0, px = 0; i + 2 < data.length; i += channels, px++) {
    const r = data[i] ?? 0;
    const g = data[i + 1] ?? 0;
    const b = data[i + 2] ?? 0;
    if (r < 60 && g < 130 && b > 140 && b - r > 100) {
      const x = px % width;
      const y = Math.floor(px / width);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  if (!Number.isFinite(minX)) throw new Error('site outline not found');
  const at = (x: number, y: number): Pt => ({ x: box.x + x / k, y: box.y + y / k });
  return { sw: at(minX, maxY), se: at(maxX, maxY), ne: at(maxX, minY), nw: at(minX, minY) };
}

test('2 点で合わせると、図面の寸法のまま点 1 を重ねて向きをそろえ、確定で取り込む', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await openAlignment(page);
  const c = await siteCorners(page);
  // 45m の辺が 30m の辺より長く見える（図形の向き・縮尺のまま表示している）
  expect((c.se.x - c.sw.x) / (c.sw.y - c.nw.y)).toBeCloseTo(1.5, 1);

  await alignBar(page).getByRole('button', { name: '2 点で合わせる' }).click();
  await expect(hint(page)).toContainText('1/4');
  // 2 点合わせのあいだは確定できない
  await expect(alignBar(page).getByRole('button', { name: '確定', exact: true })).toBeDisabled();
  // 頂点から離れたところを押すと、頂点の近くを押すように知らせる
  await page.mouse.click((c.sw.x + c.se.x) / 2 - 40, (c.sw.y + c.nw.y) / 2);
  await expect(alignBar(page)).toContainText('図形の頂点の近くを押してください。');

  // 図面の点 1：南西の角の少し外を押すと、頂点に吸い付く
  await page.mouse.click(c.sw.x - 8, c.sw.y + 6);
  await expect(hint(page)).toContainText('2/4');
  const d1 = await centerOf(page.getByTestId('align-pick-d1'));
  near(d1, c.sw, 4);

  // 地図の点 1：右上の場所。図形は点 1 がそこに重なるように動く
  const m1 = { x: d1.x + 120, y: d1.y - 60 };
  await page.mouse.click(m1.x, m1.y);
  await expect(hint(page)).toContainText('3/4');
  const se = { x: c.se.x + 120, y: c.se.y - 60 };

  // 図面の点 2：点 1 と同じ頂点は選べない。南東の角を押す
  await page.mouse.click(m1.x, m1.y);
  await expect(alignBar(page)).toContainText('点 1 とは別の頂点を押してください。');
  await page.mouse.click(se.x + 6, se.y + 5);
  await expect(hint(page)).toContainText('4/4');
  const d2 = await centerOf(page.getByTestId('align-pick-d2'));
  const m1Mark = await centerOf(page.getByTestId('align-pick-m1'));
  near(d2, se, 4);
  near(m1Mark, m1, 2);

  // 地図の点 2：点 1 から北東 45° の方向に、図面と同じ長さ
  const len = Math.hypot(d2.x - m1Mark.x, d2.y - m1Mark.y);
  await page.mouse.click(m1Mark.x + len / Math.SQRT2, m1Mark.y - len / Math.SQRT2);
  await expect(hint(page)).toContainText('図形をドラッグして動かし');
  expect(Math.abs((await angle(page)) - 45)).toBeLessThan(0.6);
  const ratio = page.getByTestId('align-ratio');
  await expect(ratio).toBeVisible();
  await expect(ratio).not.toContainText('単位か縮尺が違う');

  // 確定：大きさは変えない（敷地 1,350 ㎡、辺 45m・30m、建物 180 ㎡）。辺 1（東向き）は北東向きになる
  await alignBar(page).getByRole('button', { name: '確定', exact: true }).click();
  await expect(alignBar(page)).toHaveCount(0);
  await expect(page.getByTestId('site-area')).toHaveText('1,350.00 ㎡');
  await expect(page.getByLabel('辺 1 の長さ', { exact: true })).toHaveValue('45.000');
  await expect(page.getByLabel('辺 2 の長さ', { exact: true })).toHaveValue('30.000');
  await expect(page.getByTestId('building-panel')).toContainText('建物の面積 180.00 ㎡');
  const bearing = await page
    .getByTestId('edge-table')
    .locator('tbody tr')
    .first()
    .locator('td')
    .nth(3)
    .textContent();
  expect(Math.abs(Number.parseFloat(bearing ?? '') - 45)).toBeLessThan(1.5);
  // 敷地を取り込んだので、逆ジオコーダで系を判定する（差し替えた応答は千代田区 → 系 9）
  await expect(page.getByTestId('zone-status')).toContainText('自動判定');
  await expect(page.getByLabel('平面直角座標系', { exact: true })).toHaveValue('9');

  // 取り込みは 1 回の Undo で戻る
  await page.getByRole('button', { name: '元に戻す' }).click();
  await expect(page.getByTestId('site-area')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('図形のドラッグ・回転のハンドル・回転角の入力・初めの位置に戻す・縮尺の違いの知らせ・設定に戻る', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await openAlignment(page);
  const handle = page.getByTestId('align-rotate-handle');
  const h0 = await centerOf(handle);
  const c = await siteCorners(page);
  const center0 = { x: (c.sw.x + c.ne.x) / 2, y: (c.sw.y + c.ne.y) / 2 };
  // 回転のハンドルは図形の中心の真上（北）にある
  expect(Math.abs(h0.x - center0.x)).toBeLessThan(4);
  const radius = center0.y - h0.y;
  expect(radius).toBeGreaterThan((c.sw.y - c.nw.y) / 2);

  // ドラッグで動かす（建物のない、敷地の北西の部分をつかむ）
  const grab = { x: c.nw.x + (c.ne.x - c.nw.x) * 0.1, y: c.nw.y + (c.sw.y - c.nw.y) * 0.15 };
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x + 40, grab.y + 20, { steps: 4 });
  await page.mouse.move(grab.x + 80, grab.y + 40, { steps: 4 });
  await page.mouse.up();
  const h1 = await centerOf(handle);
  near(h1, { x: h0.x + 80, y: h0.y + 40 }, 4);
  expect(await angle(page)).toBe(0);
  const center1 = { x: center0.x + 80, y: center0.y + 40 };

  // 回転のハンドルを中心の東へドラッグすると、時計回りに 90° 回る
  await page.mouse.move(h1.x, h1.y);
  await page.mouse.down();
  await page.mouse.move(center1.x + radius * 0.7, center1.y - radius * 0.7, { steps: 5 });
  await page.mouse.move(center1.x + radius, center1.y, { steps: 5 });
  await page.mouse.up();
  expect(Math.abs((await angle(page)) + 90)).toBeLessThan(1.5);
  near(await centerOf(handle), { x: center1.x + radius, y: center1.y }, 4);

  // 回転角を数値で入れる（中心は動かさない。30° は反時計回り）
  await fillNumber(page, '図面の回転角', '30');
  await expect(angleField(page)).toHaveValue('30.0');
  near(
    await centerOf(handle),
    {
      x: center1.x - radius * Math.sin(Math.PI / 6),
      y: center1.y - radius * Math.cos(Math.PI / 6),
    },
    4,
  );

  // 初めの位置に戻す
  await alignBar(page).getByRole('button', { name: '初めの位置に戻す' }).click();
  await expect(angleField(page)).toHaveValue('0.0');
  near(await centerOf(handle), h0, 3);

  // 2 点合わせは Esc でやめられる
  await alignBar(page).getByRole('button', { name: '2 点で合わせる' }).click();
  await expect(hint(page)).toContainText('1/4');
  await page.keyboard.press('Escape');
  await expect(hint(page)).toContainText('図形をドラッグして動かし');

  // 地図の 2 点の距離が図面より 5% 長いと、単位か縮尺の違いを知らせる（大きさは変えない）
  await alignBar(page).getByRole('button', { name: '2 点で合わせる' }).click();
  await page.mouse.click(c.sw.x, c.sw.y);
  await expect(hint(page)).toContainText('2/4');
  const d1 = await centerOf(page.getByTestId('align-pick-d1'));
  await page.mouse.click(d1.x, d1.y);
  await expect(hint(page)).toContainText('3/4');
  await page.mouse.click(c.se.x, c.se.y);
  await expect(hint(page)).toContainText('4/4');
  const m1 = await centerOf(page.getByTestId('align-pick-m1'));
  const d2 = await centerOf(page.getByTestId('align-pick-d2'));
  await page.mouse.click(m1.x + (d2.x - m1.x) * 1.05, m1.y + (d2.y - m1.y) * 1.05);
  const ratio = page.getByTestId('align-ratio');
  await expect(ratio).toContainText('長い');
  await expect(ratio).toContainText('単位か縮尺が違う可能性があります');
  expect(Math.abs(await angle(page))).toBeLessThan(1);

  // 設定に戻る：ダイアログに戻り、背景も戻す。やめると何も取り込まない
  await alignBar(page).getByRole('button', { name: '設定に戻る' }).click();
  await expect(alignBar(page)).toHaveCount(0);
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByTestId('import-unit')).toHaveValue('m');
  await expect(page.getByRole('button', { name: '標準地図' })).toHaveClass(/active/);
  await dialog(page).getByRole('button', { name: 'やめる' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByTestId('site-area')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test.describe('スマートフォンの画面', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('ツールバーは地図の下に出し、図形と回転のハンドルを指でドラッグできる', async ({ page }) => {
    const errors = watchErrors(page);
    await stubGsi(page);
    await openAlignment(page);
    // ツールバーは地図に重ねない
    const mapBox = await page.getByTestId('map').boundingBox();
    const barBox = await alignBar(page).boundingBox();
    if (!mapBox || !barBox) throw new Error('map or bar not found');
    expect(barBox.y).toBeGreaterThanOrEqual(mapBox.y + mapBox.height - 1);

    const handle = page.getByTestId('align-rotate-handle');
    const h0 = await centerOf(handle);
    const c = await siteCorners(page);
    const cdp = await page.context().newCDPSession(page);
    const drag = async (from: Pt, to: Pt): Promise<void> => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
      for (let i = 1; i <= 10; i++) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [
            { x: from.x + ((to.x - from.x) * i) / 10, y: from.y + ((to.y - from.y) * i) / 10 },
          ],
        });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };

    // 1 本の指で図形（敷地の北西の部分）をつかんで右下へ。地図は動かず、図形と回転のハンドルが動く
    const grab = { x: c.nw.x + (c.ne.x - c.nw.x) * 0.1, y: c.nw.y + (c.sw.y - c.nw.y) * 0.15 };
    await drag(grab, { x: grab.x + 40, y: grab.y + 20 });
    await expect.poll(async () => (await centerOf(handle)).x - h0.x).toBeGreaterThan(30);
    const h1 = await centerOf(handle);
    near(h1, { x: h0.x + 40, y: h0.y + 20 }, 4);

    // 回転のハンドルを中心の東へ指でドラッグすると、時計回りに 90° 回る
    const center1 = { x: (c.sw.x + c.ne.x) / 2 + 40, y: (c.sw.y + c.ne.y) / 2 + 20 };
    const radius = center1.y - h1.y;
    await drag(h1, { x: center1.x + radius, y: center1.y });
    await expect.poll(async () => Math.abs((await angle(page)) + 90)).toBeLessThan(2);

    await alignBar(page).getByRole('button', { name: '確定', exact: true }).tap();
    await expect(alignBar(page)).toHaveCount(0);
    await expect(page.getByTestId('site-area')).toHaveText('1,350.00 ㎡');
    expect(errors).toEqual([]);
  });
});
