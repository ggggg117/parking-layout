/**
 * M7-1 の E2E：多角形（L 字）の建物を数値で置き、配置可能領域・入口・探索・DXF の出力を確かめる。
 * 敷地は 30m（東西）× 50m（南北）の長方形（1,500㎡）、南の辺の中央に出入口。
 */

import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import {
  addSouthEntrance,
  createRectSite,
  fillNumber,
  stubGsi,
  waitForSearch,
  watchErrors,
} from './helpers';

/** 18m × 13m から北東の 9m × 6.5m を切り欠いた L 字（面積 175.5㎡）。敷地の重心からの東・北の距離 */
const L_TEXT = ['-9, -6.5', '9, -6.5', '9, 0', '0, 0', '0, 6.5', '-9, 6.5'].join('\n');
/** 辺の長さ（辺 1〜6） */
const L_EDGES = [18, 6.5, 9, 6.5, 9, 13];

async function placeL(page: Page): Promise<void> {
  await page.getByText('多角形の建物を数値で入力する').click();
  await page.getByLabel('多角形の建物の頂点').fill(L_TEXT);
  await page.getByRole('button', { name: 'この形で置く' }).click();
  await expect(page.getByTestId('building-shape')).toHaveText('多角形（頂点 6）');
}

/** DXF の BUILDING のレイヤーの閉じた線の頂点 */
function buildingPolylines(text: string): Array<Array<{ x: number; y: number }>> {
  const lines = text.split(/\r?\n/);
  const pairs: Array<[string, string]> = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    pairs.push([(lines[i] ?? '').trim(), (lines[i + 1] ?? '').trim()]);
  }
  const out: Array<Array<{ x: number; y: number }>> = [];
  for (let i = 0; i < pairs.length; i++) {
    if (pairs[i]?.[0] !== '0' || pairs[i]?.[1] !== 'LWPOLYLINE') continue;
    let layer = '';
    const pts: Array<{ x: number; y: number }> = [];
    for (let j = i + 1; j < pairs.length && pairs[j]?.[0] !== '0'; j++) {
      const [c, v] = pairs[j] as [string, string];
      if (c === '8') layer = v;
      if (c === '10') pts.push({ x: Number(v), y: Number.NaN });
      if (c === '20') {
        const last = pts[pts.length - 1];
        if (last) last.y = Number(v);
      }
    }
    if (layer === 'BUILDING') out.push(pts);
  }
  return out;
}

test('L 字の建物を数値で置くと、建物＋歩行帯を除いた面積になり、探索と DXF の出力ができる', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await createRectSite(page);
  await addSouthEntrance(page);
  await placeL(page);

  // 入口はいちばん長い辺（辺 1、南の 18m）の中点。歩行帯は正面 2m・ほか 1m
  await expect(page.getByLabel('建物の入口の辺')).toHaveValue('0');
  await expect(page.getByLabel('建物の入口の位置')).toHaveValue('9.00');
  await expect(page.getByTestId('building-panel')).toContainText('建物の面積 175.50 ㎡');
  await expect(page.locator('.map-label.building')).toHaveText('建物 175.50 ㎡');
  // 建物＋歩行帯 = 175.5 + 周長 62 × 1 + 正面の追加 18 × 1 + 角（凸 5 − 凹 1）+ 正面の角の追加 2 = 261.5
  await expect(page.getByTestId('buildable-area')).toHaveText('1,238.50 ㎡');
  // 長方形の間口・奥行きの欄はない
  await expect(page.getByLabel('建物の間口')).toHaveCount(0);
  await expect(page.getByTestId('building-entrance-handle')).toBeVisible();

  // 探索して、DXF に L 字の外形（6 つの頂点）が出る
  await waitForSearch(page);
  const total = Number((await page.getByTestId('layout-total').textContent())?.replace(/,/g, ''));
  expect(total).toBeGreaterThan(0);
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('export-dxf').click(),
  ]);
  const text = readFileSync(await dl.path(), 'utf8');
  const polys = buildingPolylines(text);
  expect(polys).toHaveLength(1);
  const ring = polys[0] ?? [];
  expect(ring).toHaveLength(6);
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length] ?? p;
    expect(Math.abs(Math.hypot(q.x - p.x, q.y - p.y) - (L_EDGES[i] ?? 0))).toBeLessThan(1e-3);
  });

  // 正面（辺 1）の歩行帯を 0 にすると 175.5 + 44 + 角（凸 3 − 凹 1）= 221.5
  await fillNumber(page, '建物の歩行帯（正面）', '0');
  await expect(page.getByTestId('buildable-area')).toHaveText('1,278.50 ㎡');
  expect(errors).toEqual([]);
});

test('建物の入口は、辺の選択と位置の入力、地図上のドラッグで動かせる', async ({ page }) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await createRectSite(page);
  await placeL(page);

  // 辺 6（西の 13m）を選び、始点（北西の角）から 3m の位置にする
  await page.getByLabel('建物の入口の辺').selectOption('5');
  await expect(page.getByLabel('建物の入口の位置')).toHaveValue('6.50');
  await fillNumber(page, '建物の入口の位置', '3');
  await expect(page.getByLabel('建物の入口の位置')).toHaveValue('3.00');
  // 辺の長さを超える位置は受け付けない
  await fillNumber(page, '建物の入口の位置', '20');
  await expect(page.getByLabel('建物の入口の位置')).toHaveValue('3.00');

  // 入口の印を、建物の南へドラッグすると、南の辺（辺 1）に移る
  const h = await page.getByTestId('building-entrance-handle').boundingBox();
  const label = await page.locator('.map-label.building').boundingBox();
  if (!h || !label) throw new Error('handle not found');
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2, { steps: 4 });
  await page.mouse.down();
  await page.mouse.move(label.x + label.width / 2, label.y + 160, { steps: 12 });
  await page.mouse.up();
  await expect(page.getByLabel('建物の入口の辺')).toHaveValue('0');
  expect(errors).toEqual([]);
});

test('多角形の入力が正しくなければ理由を出し、建物は置かない', async ({ page }) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await createRectSite(page);
  await page.getByText('多角形の建物を数値で入力する').click();
  const area = page.getByLabel('多角形の建物の頂点');
  await area.fill('0, 0\n10, 0');
  await page.getByRole('button', { name: 'この形で置く' }).click();
  await expect(page.getByTestId('building-panel').getByRole('alert')).toHaveText(
    '頂点を 3 つ以上入力してください。',
  );
  await area.fill('0, 0\n10, 10\n10, 0\n0, 10');
  await page.getByRole('button', { name: 'この形で置く' }).click();
  await expect(page.getByTestId('building-panel').getByRole('alert')).toHaveText(
    '辺どうしが交わらない形にしてください。',
  );
  await area.fill('0, 0\nx, 1\n1, 1');
  await page.getByRole('button', { name: 'この形で置く' }).click();
  await expect(page.getByTestId('building-panel').getByRole('alert')).toHaveText(
    '読めない行があります。',
  );
  await expect(page.getByTestId('building-table')).toHaveCount(0);
  expect(errors).toEqual([]);
});
