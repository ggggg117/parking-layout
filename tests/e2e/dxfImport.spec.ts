/**
 * M7-2 の E2E：DXF の読み込み（取り込みのダイアログ・割り当て・置き換え・Undo・探索）と、
 * 建物の辺の番号の表示・入口の辺の強調（M7-1-B）。独自の座標の図面は位置合わせ（M7-3）を通す
 * （位置合わせの操作そのものは dxfAlign.spec.ts）。
 * 図面は tests/fixtures/dxf の合成の DXF（scripts/gen_dxf_fixtures.py で作ったもの）。
 */

import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { addSouthEntrance, createRectSite, stubGsi, waitForSearch, watchErrors } from './helpers';
import { decodePng } from './png';

const FIXTURES = path.resolve('tests/fixtures/dxf');
const fixture = (name: string): string => path.join(FIXTURES, name);

const dialog = (page: Page) => page.getByTestId('import-dialog');

async function openApp(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  await page.waitForTimeout(500);
}

async function openDxf(page: Page, name: string): Promise<void> {
  await page.getByTestId('dxf-file-input').setInputFiles(fixture(name));
  await expect(dialog(page)).toBeVisible();
}

const layerSelect = (page: Page, name: string) =>
  dialog(page).getByLabel(`レイヤー「${name}」の割り当て`);

const alignBar = (page: Page) => page.getByTestId('align-bar');

/** 独自の座標の図面を、位置合わせで動かさずに確定する */
async function alignAndCommit(page: Page, button = '位置合わせに進む'): Promise<void> {
  await dialog(page).getByRole('button', { name: button, exact: true }).click();
  await expect(alignBar(page)).toBeVisible();
  await alignBar(page).getByRole('button', { name: '確定', exact: true }).click();
  await expect(alignBar(page)).toHaveCount(0);
}

test('Jw_cad 風の図面（Shift_JIS・単位なし）を読み込み、敷地・建物・除外エリアを取り込める', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await openApp(page);
  await openDxf(page, 'jw_sjis.dxf');
  // ダイアログは画面に重ねて出す（地図の大きさを変えない）
  await expect(page.locator('.import-backdrop')).toHaveCSS('position', 'fixed');
  const canvasHeight = await page.locator('.maplibregl-canvas').evaluate((c) => c.clientHeight);
  expect(canvasHeight).toBeGreaterThan(500);

  // 文字コード・単位の判断・図形の大きさ
  await expect(dialog(page).getByTestId('import-encoding')).toContainText('Shift_JIS');
  await expect(dialog(page).getByTestId('import-unit')).toHaveValue('mm');
  await expect(dialog(page).getByTestId('import-unit-note')).toContainText(
    '図形の大きさから mm と判断しました',
  );
  await expect(dialog(page).getByTestId('import-size')).toContainText('1,992.27 ㎡');
  // 敷地はないので、独自の座標（地図の中心に置く）
  await expect(dialog(page).getByTestId('import-coord-local')).toBeChecked();

  // レイヤーの名前から割り当てを決める
  await expect(layerSelect(page, '0-1 敷地境界')).toHaveValue('site');
  await expect(layerSelect(page, '0-2 建物')).toHaveValue('building');
  await expect(layerSelect(page, '1-0 植栽')).toHaveValue('exclusion');
  await expect(dialog(page).getByTestId('import-summary')).toContainText(
    '取り込むもの：敷地 1・建物 1・除外エリア 2',
  );
  await expect(dialog(page).getByTestId('import-issues')).toHaveText(
    '読み込めなかった要素はありません。',
  );

  // 独自の座標なので位置合わせに進む（今は何もないので、置き換えの確認は出ない）。
  // 位置合わせのあいだは、背景を空中写真にし、入力パネルを操作できないようにする
  await dialog(page).getByRole('button', { name: '位置合わせに進む', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(alignBar(page)).toBeVisible();
  await expect(page.getByRole('button', { name: '空中写真' })).toHaveClass(/active/);
  await expect(page.getByTestId('side-panel')).toHaveClass(/locked/);
  await expect(page.getByText('図面の位置合わせ中です。')).toBeVisible();
  // 確定するまではプロジェクトに書き込まない
  await expect(page.getByTestId('site-area')).toHaveCount(0);
  await alignBar(page).getByRole('button', { name: '確定', exact: true }).click();
  await expect(alignBar(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: '標準地図' })).toHaveClass(/active/);
  await expect(page.getByTestId('side-panel')).not.toHaveClass(/locked/);
  await expect(page.getByTestId('site-area')).toHaveText('1,992.27 ㎡');
  await expect(page.getByTestId('building-shape')).toHaveText('多角形（頂点 6）');
  await expect(page.getByTestId('building-panel')).toContainText('建物の面積 350.00 ㎡');
  await expect(page.getByTestId('exclusion-table').locator('tbody tr')).toHaveCount(2);
  // 平面直角座標系は逆ジオコーダで判定する（差し替えた応答は千代田区 → 系 9）
  await expect(page.getByTestId('zone-status')).toContainText('自動判定');
  await expect(page.getByLabel('平面直角座標系', { exact: true })).toHaveValue('9');

  // 取り込みは 1 回の Undo で戻る
  await page.getByRole('button', { name: '元に戻す' }).click();
  await expect(page.getByTestId('site-area')).toHaveCount(0);
  await expect(page.getByTestId('building-shape')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('読み込めなかった要素を理由ごとに数え、押すとプレビューで強調する', async ({ page }) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await openApp(page);
  await openDxf(page, 'broken.dxf');

  const issues = dialog(page).getByTestId('import-issues');
  for (const reason of [
    'open',
    'self-intersect',
    'branch',
    'zero-area',
    'unsupported',
    'polyline3d',
    'overlap',
  ]) {
    await expect(issues.locator(`li[data-reason="${reason}"]`)).toContainText('1 件');
  }
  // 一覧を開くと、隙間の大きさが出る。押すと強調し、もう一度押すと外す
  await issues.getByText('一覧（押すとプレビューで強調）').click();
  await expect(issues).toContainText('隙間 5.0 mm');
  const first = issues.locator('.link-btn').first();
  await first.click();
  await expect(first).toHaveClass(/\bon\b/);
  await first.click();
  await expect(first).not.toHaveClass(/\bon\b/);

  // 閉じた図形は敷地と DUP の 2 つ。敷地だけ取り込める
  await expect(dialog(page).getByTestId('import-summary')).toContainText(
    '取り込むもの：敷地 1・建物 0・除外エリア 0',
  );
  await dialog(page).getByRole('button', { name: 'やめる' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByTestId('site-area')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('DXF でないファイルは、理由を出して取り込まない', async ({ page }) => {
  await stubGsi(page);
  await openApp(page);
  await page.getByTestId('dxf-file-input').setInputFiles({
    name: 'note.dxf',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from('これは図面ではありません\n'),
  });
  await expect(dialog(page).getByTestId('import-error')).toBeVisible();
  await dialog(page).getByRole('button', { name: '閉じる' }).click();
  await expect(dialog(page)).toHaveCount(0);
});

test('今の敷地を置き換えるときは確認し、取り込んだ敷地で案が出る', async ({ page }) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await createRectSite(page);
  await openDxf(page, 'units_unknown_m.dxf');

  await expect(dialog(page).getByTestId('import-unit')).toHaveValue('m');
  await expect(dialog(page).getByTestId('import-summary')).toContainText(
    '取り込むもの：敷地 1・建物 1・除外エリア 0',
  );
  // 1 回目の「位置合わせに進む」で置き換えの確認を出す。「戻る」で確認を消す
  await dialog(page).getByRole('button', { name: '位置合わせに進む', exact: true }).click();
  const confirm = dialog(page).getByTestId('import-confirm');
  await expect(confirm).toContainText('位置合わせのあと「確定」すると、次のようになります');
  await expect(confirm).toContainText('今の敷地は、図面の敷地に置き換わります');
  await dialog(page).getByRole('button', { name: '戻る' }).click();
  await expect(dialog(page).getByTestId('import-confirm')).toHaveCount(0);
  await dialog(page).getByRole('button', { name: '位置合わせに進む', exact: true }).click();
  // 図面の中心は今の敷地の重心に置く。位置合わせのあいだは今の敷地のまま
  await dialog(page).getByRole('button', { name: '置き換えて位置合わせに進む' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(alignBar(page)).toBeVisible();
  await expect(page.getByTestId('site-area')).toHaveText('1,500.00 ㎡');
  await alignBar(page).getByRole('button', { name: '確定', exact: true }).click();
  await expect(alignBar(page)).toHaveCount(0);

  // 45m × 30m の敷地と 15m × 12m の建物。辺 1 は南の 45m
  await expect(page.getByTestId('site-area')).toHaveText('1,350.00 ㎡');
  await expect(page.getByTestId('building-panel')).toContainText('建物の面積 180.00 ㎡');
  await page.waitForTimeout(800);

  // Undo で元の敷地（30m × 50m）に戻り、Redo でまた取り込んだ敷地になる
  await page.getByRole('button', { name: '元に戻す' }).click();
  await expect(page.getByTestId('site-area')).toHaveText('1,500.00 ㎡');
  await page.getByRole('button', { name: 'やり直す' }).click();
  await expect(page.getByTestId('site-area')).toHaveText('1,350.00 ㎡');
  await page.waitForTimeout(800);

  // 南の辺を道路にして出入口を置くと、案が出る
  await addSouthEntrance(page);
  await waitForSearch(page);
  const total = Number((await page.getByTestId('layout-total').textContent())?.replace(/,/g, ''));
  expect(total).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

/**
 * 画面の矩形の中で、入口の辺を強調する線の色（青緑 #0b7285 を半透明で重ねた色。赤より緑と青が強い）の
 * 画素の数
 */
async function tealPixels(
  page: Page,
  clip: { x: number; y: number; width: number; height: number },
): Promise<number> {
  const { data, channels } = decodePng(await page.screenshot({ clip }));
  let n = 0;
  for (let i = 0; i + 2 < data.length; i += channels) {
    const r = data[i] ?? 0;
    const g = data[i + 1] ?? 0;
    const b = data[i + 2] ?? 0;
    if (g - r > 30 && b - r > 20) n++;
  }
  return n;
}

test('建物を選ぶと建物の辺の番号を出し、入口の辺を入力しているあいだはその辺を太く示す', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await openApp(page);
  await openDxf(page, 'jw_sjis.dxf');
  await alignAndCommit(page);
  await expect(page.getByTestId('site-area')).toHaveText('1,992.27 ㎡');
  await page.waitForTimeout(1000);

  const edgeLabels = page.locator('.map-label.building-edge');
  const entranceLabel = page.locator('.map-label.building-edge.entrance');
  // 選ぶ前は出さない
  await expect(edgeLabels).toHaveCount(0);

  // 建物を押して選ぶ（建物のラベルは押せないので、その位置を押すと建物を押したことになる）
  const box = await page.locator('.map-label.building').boundingBox();
  if (!box) throw new Error('building label not found');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(edgeLabels).toHaveText(['辺 1', '辺 2', '辺 3', '辺 4', '辺 5', '辺 6']);
  // 入口の辺の番号は塗りつぶしで示す（入口はいちばん長い辺 = 辺 2 の 25m）
  const select = page.getByLabel('建物の入口の辺');
  await expect(select).toHaveValue('1');
  await expect(entranceLabel).toHaveText('辺 2');

  // 入口を辺 3（北の 10m）に変える
  await select.focus();
  await select.selectOption('2');
  await expect(entranceLabel).toHaveText('辺 3');
  await select.blur();
  await page.waitForTimeout(300);

  // 辺 3 は北向きの 10m（画面で約 80px）で、番号のすぐ下に辺がある。中点には入口の点があるので、
  // 番号の右の、辺の上の帯で線の色を数える
  const lb = await entranceLabel.boundingBox();
  if (!lb) throw new Error('entrance label not found');
  const clip = { x: lb.x + lb.width + 2, y: lb.y + lb.height - 4, width: 14, height: 12 };
  const before = await tealPixels(page, clip);
  expect(before).toBe(0);

  // 入口の辺を入力しているあいだは、その辺を太い線で示す
  await select.focus();
  await expect.poll(() => tealPixels(page, clip)).toBeGreaterThan(30);
  await select.blur();
  await expect.poll(() => tealPixels(page, clip)).toBe(0);

  // 地図の何もないところを押して選択を外すと、番号を消す
  await page.mouse.click(box.x + box.width / 2 + 300, box.y + box.height / 2 - 250);
  await expect(edgeLabels).toHaveCount(0);

  // 選んでいなくても、入口の辺を入力しているあいだは番号を出す
  await select.focus();
  await expect(edgeLabels).toHaveCount(6);
  await expect(entranceLabel).toHaveText('辺 3');
  expect(errors).toEqual([]);
});

test('置き換えの確認に、今の除外エリアの件数を出す（平面直角座標の図面と独自の座標の図面）', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await openApp(page);

  // 平面直角座標の図面は、位置合わせなしで取り込む（敷地・L 字の建物・植栽 1 つ）
  await openDxf(page, 'plane_m.dxf');
  await expect(dialog(page).getByTestId('import-coord-plane')).toBeChecked();
  await dialog(page).getByRole('button', { name: '取り込む', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(alignBar(page)).toHaveCount(0);
  await expect(page.getByTestId('site-area')).toHaveText('3,270.14 ㎡');
  await expect(page.getByTestId('exclusion-table').locator('tbody tr')).toHaveCount(1);
  await page.waitForTimeout(800);

  // もう一度読み込むと、敷地・建物・除外エリアの置き換えを確かめる
  await openDxf(page, 'plane_m.dxf');
  await dialog(page).getByRole('button', { name: '取り込む', exact: true }).click();
  const confirm = dialog(page).getByTestId('import-confirm');
  await expect(confirm).toContainText('取り込むと、次のようになります');
  await expect(confirm).toContainText('今の敷地は、図面の敷地に置き換わります');
  await expect(confirm).toContainText('今の建物は、図面の建物に置き換わります');
  await expect(confirm).toContainText(
    '今の除外エリア 1 件は削除されます（図面の除外エリア 1 件を取り込みます）',
  );
  await dialog(page).getByRole('button', { name: 'やめる' }).click();
  await expect(dialog(page)).toHaveCount(0);

  // 独自の座標の図面（除外エリア 2 つ）でも、位置合わせに進む前に件数を出す
  await openDxf(page, 'jw_sjis.dxf');
  await dialog(page).getByRole('button', { name: '位置合わせに進む', exact: true }).click();
  await expect(confirm).toContainText('位置合わせのあと「確定」すると、次のようになります');
  await expect(confirm).toContainText(
    '今の除外エリア 1 件は削除されます（図面の除外エリア 2 件を取り込みます）',
  );
  await dialog(page).getByRole('button', { name: '置き換えて位置合わせに進む' }).click();
  await expect(alignBar(page)).toBeVisible();
  // 位置合わせを「やめる」と、何も変えない
  await alignBar(page).getByRole('button', { name: 'やめる', exact: true }).click();
  await expect(alignBar(page)).toHaveCount(0);
  await expect(page.getByTestId('site-area')).toHaveText('3,270.14 ㎡');
  await expect(page.getByTestId('exclusion-table').locator('tbody tr')).toHaveCount(1);
  expect(errors).toEqual([]);
});
