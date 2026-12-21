/**
 * GAS 版の貼り付け用ファイルを作る（npm run build:gas の最後に動く。docs/GAS.md）。
 *
 *   入力：dist-gas/vite（vite build --mode gas の結果。JavaScript 1 本と CSS 1 本）
 *   出力：dist-gas/files（Code.gs・index.html・part1.html …。Apps Script に貼り付けるもの）
 *         dist-gas/site（コピー用のページと files/*.txt。GitHub Pages の /gas/ に置く）
 */

import { execSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { makeCopyPage, makeGasFiles } from './gasFiles';

const ROOT = resolve(import.meta.dirname, '../..');
const VITE_OUT = join(ROOT, 'dist-gas/vite/assets');
const FILES_OUT = join(ROOT, 'dist-gas/files');
const SITE_OUT = join(ROOT, 'dist-gas/site');
const TITLE = '駐車場レイアウト自動設計';

function onlyFile(ext: string): string {
  const names = readdirSync(VITE_OUT).filter((n) => n.endsWith(ext));
  if (names.length !== 1) {
    throw new Error(
      `${VITE_OUT} の ${ext} は 1 つのはずですが、${String(names.length)} つあります`,
    );
  }
  return readFileSync(join(VITE_OUT, names[0] ?? ''), 'utf8');
}

function version(): string {
  let commit = process.env['GITHUB_SHA']?.slice(0, 7) ?? '';
  if (!commit) {
    try {
      commit = execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim();
    } catch {
      commit = 'local';
    }
  }
  const date = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
  return `${commit}（${date}）`;
}

const v = version();
const build = makeGasFiles({
  js: onlyFile('.js'),
  css: onlyFile('.css'),
  version: v,
  title: TITLE,
});

for (const dir of [FILES_OUT, SITE_OUT]) rmSync(dir, { recursive: true, force: true });
mkdirSync(FILES_OUT, { recursive: true });
mkdirSync(join(SITE_OUT, 'files'), { recursive: true });
for (const f of build.files) {
  writeFileSync(join(FILES_OUT, f.name), f.content);
  writeFileSync(join(SITE_OUT, 'files', `${f.name}.txt`), f.content);
}
writeFileSync(join(SITE_OUT, 'index.html'), makeCopyPage(build, v, TITLE));

const total = build.files.reduce((n, f) => n + f.content.length, 0);
console.log(
  `GAS 版 ${v}：${String(build.files.length)} ファイル、合計 ${(total / 1e6).toFixed(2)} MB`,
);
for (const f of build.files)
  console.log(`  ${f.name.padEnd(12)} ${String(f.content.length).padStart(9)} 文字`);
