/**
 * DXF の色の番号（ACI）を画面の色にする（取り込みのダイアログのレイヤーの色の見本だけに使う。おおよその色）。
 *   1〜9：基本の色。10〜249：24 の色相 × 10 段（偶数は濃い、奇数は薄い）。250〜255：灰色
 */

const BASIC: Readonly<Record<number, string>> = {
  1: '#ff0000',
  2: '#ffff00',
  3: '#00ff00',
  4: '#00ffff',
  5: '#0000ff',
  6: '#ff00ff',
  7: '#000000',
  8: '#808080',
  9: '#c0c0c0',
};

const GRAYS = [0.2, 0.31, 0.41, 0.51, 0.75, 1];
const VALUES = [1, 1, 0.8, 0.8, 0.6, 0.6, 0.5, 0.5, 0.3, 0.3];

function hex(v: number): string {
  return Math.round(Math.min(1, Math.max(0, v)) * 255)
    .toString(16)
    .padStart(2, '0');
}

function hsv(h: number, s: number, v: number): string {
  const f = (n: number): number => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return `#${hex(f(5))}${hex(f(3))}${hex(f(1))}`;
}

export function aciColor(aci: number): string {
  const n = Math.abs(Math.round(aci));
  const basic = BASIC[n];
  if (basic) return basic;
  if (n >= 250 && n <= 255) {
    const g = GRAYS[n - 250] ?? 0.5;
    return `#${hex(g)}${hex(g)}${hex(g)}`;
  }
  if (n >= 10 && n <= 249) {
    const hue = (Math.floor(n / 10) - 1) * 15;
    const sub = n % 10;
    return hsv(hue, sub % 2 === 0 ? 1 : 0.5, VALUES[sub] ?? 1);
  }
  return '#000000';
}
