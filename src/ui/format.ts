/** 表示用の書式 */

const nf2 = new Intl.NumberFormat('ja-JP', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf3 = new Intl.NumberFormat('ja-JP', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const nf1 = new Intl.NumberFormat('ja-JP', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function formatLength(m: number): string {
  return `${nf2.format(m)} m`;
}

export function formatArea(m2: number): string {
  return `${nf2.format(m2)} ㎡`;
}

export function formatDeg(deg: number): string {
  return `${nf1.format(deg)}°`;
}

export function formatCoord(m: number): string {
  return nf3.format(m);
}
