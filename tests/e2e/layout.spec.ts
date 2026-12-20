/**
 * M4 の E2E：探索（Worker）・案の比較・集計・地図の区画の番号・一方通行の向き（M4-Q1）・
 * 案が 0 件のときの除外の内訳（P6）・細片の主車路を描かない（M5-Q1-2）。
 * 敷地は数値で作図した 30m（東西）× 50m（南北）の長方形（1,500㎡）で、南の辺が道路、
 * 出入口は南の辺の中央。固定ケース rect_30x50（tests/fixtures/README.md の M4 の節）と同じ条件で、
 * 手計算の最良は 53 台。
 */

import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import {
  SEARCH_TIMEOUT,
  addSouthEntrance,
  createRectSite,
  edgeLabelCenters,
  fillNumber,
  status,
  stubGsi,
  waitForSearch,
  watchErrors,
} from './helpers';

const cards = (page: Page) => page.getByTestId('plan-card');

interface Pt {
  x: number;
  y: number;
}

/** DXF の LWPOLYLINE（レイヤーと頂点） */
function dxfPolylines(text: string): Array<{ layer: string; pts: Pt[] }> {
  const lines = text.split(/\r?\n/);
  const out: Array<{ layer: string; pts: Pt[] }> = [];
  let cur: { layer: string; pts: Pt[] } | null = null;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = (lines[i] ?? '').trim();
    const value = (lines[i + 1] ?? '').trim();
    if (code === '0') {
      cur = value === 'LWPOLYLINE' ? { layer: '', pts: [] } : null;
      if (cur) out.push(cur);
    } else if (cur && code === '8') {
      cur.layer = value;
    } else if (cur && code === '10') {
      cur.pts.push({ x: Number(value), y: Number.NaN });
    } else if (cur && code === '20') {
      const last = cur.pts[cur.pts.length - 1];
      if (last) last.y = Number(value);
    }
  }
  return out;
}
const total = (page: Page) => page.getByTestId('layout-total');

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

  // 建物の左右の帯の矢印は、帯に沿った向き（南北）だけ。成立の判定から外した細片の主車路
  // （帯の中ほどで横断車路から 0.5m 突き出る部分）に、東西向きの矢印を描かない（DECISIONS M5-Q1-2）
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('export-dxf').click(),
  ]);
  const polys = dxfPolylines(readFileSync(await dl.path(), 'utf8'));
  const building = polys.find((q) => q.layer === 'BUILDING');
  if (!building) throw new Error('BUILDING');
  const bx0 = Math.min(...building.pts.map((q) => q.x));
  const bx1 = Math.max(...building.pts.map((q) => q.x));
  const by0 = Math.min(...building.pts.map((q) => q.y));
  const by1 = Math.max(...building.pts.map((q) => q.y));
  // 帯の南北の範囲は、建物より南の車路の北端から、建物より北の車路の南端まで
  const aisles = polys
    .filter((q) => q.layer === 'AISLE')
    .map((q) => ({
      y0: Math.min(...q.pts.map((r) => r.y)),
      y1: Math.max(...q.pts.map((r) => r.y)),
    }));
  const bandY0 = Math.max(...aisles.filter((r) => r.y1 <= by0).map((r) => r.y1));
  const bandY1 = Math.min(...aisles.filter((r) => r.y0 >= by1).map((r) => r.y0));
  expect(bandY0).toBeLessThan(by0);
  expect(bandY1).toBeGreaterThan(by1);
  const beside = polys
    .filter((q) => q.layer === 'ARROW')
    .map((q) => {
      const [tip, b1, b2] = q.pts as [Pt, Pt, Pt];
      const back = { x: (b1.x + b2.x) / 2, y: (b1.y + b2.y) / 2 };
      const len = Math.hypot(tip.x - back.x, tip.y - back.y);
      return {
        c: { x: (tip.x + back.x) / 2, y: (tip.y + back.y) / 2 },
        u: { x: (tip.x - back.x) / len, y: (tip.y - back.y) / len },
      };
    })
    .filter((a) => a.c.y > bandY0 && a.c.y < bandY1 && (a.c.x < bx0 || a.c.x > bx1));
  // 西の帯・東の帯の両方に矢印がある
  expect(beside.filter((a) => a.c.x < bx0).length).toBeGreaterThan(0);
  expect(beside.filter((a) => a.c.x > bx1).length).toBeGreaterThan(0);
  for (const a of beside) expect(Math.abs(a.u.y)).toBeGreaterThan(0.99);

  expect(errors).toEqual([]);
});

test('角度を 1 つに絞って案が 0 件のときは、除外の原因の内訳を出す（DECISIONS P6）', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await page.goto('/');
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  await page.waitForTimeout(500);
  // 20m × 20m の敷地：主車路が 1 本しか入らず、60° の一方通行では回れない（行き止まり）
  await page.getByText('数値で作図する').click();
  for (const i of [1, 2, 3]) await fillNumber(page, `数値作図 辺 ${i} の長さ`, '20');
  await page.getByRole('button', { name: '閉じて敷地にする' }).click();
  await expect(page.getByTestId('site-area')).toHaveText('400.00 ㎡');
  await page.waitForTimeout(800);
  await page.getByLabel('辺 1 は道路に接する').check();
  await page.getByRole('button', { name: '地図上で出入口を置く' }).click();
  const { south } = await edgeLabelCenters(page);
  await page.mouse.click(south.x, south.y + 6);
  await expect(page.getByTestId('entrance-table').locator('tbody tr')).toHaveCount(1);
  await fillNumber(page, '出入口 1 の位置（辺の始点から中心まで）', '10');

  const group = page.getByRole('group', { name: '探索する駐車角度' });
  await group.getByLabel('90°').uncheck();
  await group.getByLabel('45°').uncheck();
  await waitForSearch(page);
  await expect(cards(page)).toHaveCount(0);
  const none = page.getByTestId('no-plans');
  await expect(none).toContainText('条件を満たす案が見つかりませんでした（60°）');
  await expect(none).toContainText('除外の原因の内訳');
  await expect(
    page.getByTestId('no-plans-causes').locator('[data-cause="oneWayDeadEnd"]'),
  ).toContainText('一方通行の行き止まり');
  await expect(none).toContainText('90° も探索に含める');

  // 90° も含めると案が出る
  await group.getByLabel('90°').check();
  await waitForSearch(page);
  await expect(cards(page).first()).toBeVisible();
  await expect(page.getByTestId('no-plans')).toHaveCount(0);

  expect(errors).toEqual([]);
});

/** 2 つの長方形が重なるか（接するだけなら重ならない） */
function overlaps(
  p: { x: number; y: number; width: number; height: number },
  q: { x: number; y: number; width: number; height: number },
): boolean {
  return p.x < q.x + q.width && q.x < p.x + p.width && p.y < q.y + q.height && q.y < p.y + p.height;
}

test('画面の重なり：出入口の番号の印と辺の長さのラベル、案を表示中の回転のハンドル', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await stubGsi(page);
  await createRectSite(page);
  // 出入口は南の辺の中央（辺の長さのラベルの位置）
  await addSouthEntrance(page);
  const southLabel = async () => {
    const boxes = await page.locator('.map-label.edge').evaluateAll((els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      }),
    );
    return boxes.reduce((p, q) => (q.y > p.y ? q : p));
  };
  const marker = async () => {
    const b = await page.getByTestId('entrance-handle').boundingBox();
    if (!b) throw new Error('entrance handle not found');
    return b;
  };
  await expect.poll(async () => overlaps(await southLabel(), await marker())).toBe(false);
  // ラベルは南の辺の上に残る（辺に沿ってずらす）
  const lb = await southLabel();
  const mk = await marker();
  expect(Math.abs(lb.y + lb.height / 2 - (mk.y + mk.height / 2))).toBeLessThan(4);
  // 拡大しても重ならない
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await page.waitForTimeout(600);
  await expect.poll(async () => overlaps(await southLabel(), await marker())).toBe(false);
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await page.waitForTimeout(600);

  // 建物を置いて案を表示すると、回転のハンドルは建物を選んだときだけ出す
  await page.getByRole('button', { name: /コンビニ/ }).click();
  await waitForSearch(page);
  await expect(cards(page).first()).toBeVisible();
  const handle = page.getByTestId('rotate-handle');
  await expect(handle).toHaveCount(0);
  const lab = await page.locator('.map-label.building').boundingBox();
  if (!lab) throw new Error('building label not found');
  await page.mouse.click(lab.x + lab.width / 2, lab.y + lab.height / 2 + 20);
  await expect(handle).toBeVisible();
  // Esc で選択を外すと消える
  await page.keyboard.press('Escape');
  await expect(handle).toHaveCount(0);
  // もう一度選んで、ほかの場所（敷地の外）をクリックしても消える
  await page.mouse.click(lab.x + lab.width / 2, lab.y + lab.height / 2 + 20);
  await expect(handle).toBeVisible();
  const map = await page.getByTestId('map').boundingBox();
  if (!map) throw new Error('map not found');
  await page.mouse.click(map.x + 40, map.y + map.height / 2);
  await expect(handle).toHaveCount(0);
  // 案を地図に表示しなければ、選ばなくても出す
  await page.getByLabel('選んだ案を地図に表示する').uncheck();
  await expect(handle).toBeVisible();

  expect(errors).toEqual([]);
});
