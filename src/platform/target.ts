/**
 * 配信先。GAS（Google Apps Script）の Web アプリ版は `vite build --mode gas` で作る。
 * GAS 版では、公開し直しを知らせる仕組み（DECISIONS U-1）を使わない（公開中の index.html を取り寄せられないため）。
 */
export const IS_GAS = import.meta.env.MODE === 'gas';
