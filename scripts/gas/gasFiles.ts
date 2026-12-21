/**
 * Google Apps Script（GAS）の Web アプリ版の、貼り付け用のファイルを作る（docs/GAS.md）。
 *
 * `vite build --mode gas` の JavaScript（1 本、Worker とフォントを含む）を gzip で圧縮して base64 にし、
 * 決まった大きさの part1.html, part2.html … に分ける（大きすぎるファイルは、Apps Script のエディタや
 * HtmlService で壊れることがあるため）。index.html は CSS と読み込みの処理（ローダー）だけを持ち、
 * 開いたときに google.script.run で part を取り寄せ、つないで展開し、module の script として動かす。
 * part ごとに SHA-256 を持たせ、貼り付けの間違い（途中で切れた・別の版の part）を見つけて知らせる。
 */

import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

export interface GasFile {
  /** Apps Script のファイル名（拡張子つき。エディタでは .html・.gs を除いた名前で作る） */
  name: string;
  content: string;
}

export interface GasBuildInput {
  /** アプリの JavaScript（ES module） */
  js: string;
  css: string;
  /** 版の表示（コミットと日付） */
  version: string;
  title: string;
  /** 1 つの part の base64 の文字数の上限（改行を除く） */
  partChars?: number;
  /** base64 の 1 行の文字数 */
  lineChars?: number;
}

export interface GasBuild {
  files: GasFile[];
  parts: Array<{ name: string; sha256: string; chars: number }>;
}

export const DEFAULT_PART_CHARS = 400_000;
export const DEFAULT_LINE_CHARS = 1_000;

function sha256(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

function wrap(s: string, width: number): string {
  const lines: string[] = [];
  for (let i = 0; i < s.length; i += width) lines.push(s.slice(i, i + width));
  return `${lines.join('\n')}\n`;
}

/** HTML の要素の中に置く文字（CSS・タイトル）で、要素を閉じてしまう並びを崩す */
function escapeStyle(css: string): string {
  return css.replace(/<\/style/gi, '<\\/style');
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** ローダー（index.html の script）。ブラウザでそのまま動く JavaScript（変換しない） */
function loaderScript(parts: GasBuild['parts'], version: string): string {
  const manifest = JSON.stringify(parts.map((p) => ({ name: p.name, sha256: p.sha256 })));
  return `(function () {
  'use strict';
  var PARTS = ${manifest};
  var VERSION = ${JSON.stringify(version)};
  var box = document.getElementById('gas-loading');
  function fail(message) {
    if (!box) return;
    box.className = 'gas-loading gas-error';
    box.textContent = '';
    var h = document.createElement('strong');
    h.textContent = '読み込めませんでした';
    var p = document.createElement('p');
    p.textContent = message;
    var v = document.createElement('p');
    v.textContent = 'index.html の版：' + VERSION + '。docs/GAS.md の手順で、すべてのファイルを同じ版で貼り付け直してください。';
    box.appendChild(h);
    box.appendChild(p);
    box.appendChild(v);
  }
  function getPart(name) {
    return new Promise(function (resolve, reject) {
      google.script.run
        .withSuccessHandler(resolve)
        .withFailureHandler(function (e) {
          reject(new Error(name + ' を取り寄せられませんでした（' + (e && e.message ? e.message : e) + '）'));
        })
        .getPart(name);
    });
  }
  function hex(buf) {
    return Array.prototype.map
      .call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); })
      .join('');
  }
  function check(part, text) {
    var body = String(text).replace(/\\s+/g, '');
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)).then(function (d) {
      if (hex(d) !== part.sha256) {
        throw new Error(part.name + ' の中身が index.html と合いません。貼り付けが途中で切れたか、別の版の ' + part.name + ' です。');
      }
      return body;
    });
  }
  if (typeof google === 'undefined' || !google.script || !google.script.run) {
    fail('Apps Script のウェブアプリとして開いてください（google.script.run がありません）。');
    return;
  }
  if (typeof DecompressionStream === 'undefined') {
    fail('このブラウザは古いため動きません。新しい Chrome・Edge・Safari・Firefox で開いてください。');
    return;
  }
  Promise.all(PARTS.map(function (p) {
    return getPart(p.name).then(function (t) { return check(p, t); });
  }))
    .then(function (bodies) {
      var bin = atob(bodies.join(''));
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      return new Response(stream).text();
    })
    .then(function (code) {
      var s = document.createElement('script');
      s.type = 'module';
      s.textContent = code;
      document.body.appendChild(s);
      if (box) box.remove();
      console.info('駐車場レイアウト自動設計（GAS 版）', VERSION);
    })
    .catch(function (e) {
      fail(e && e.message ? e.message : String(e));
    });
})();
`;
}

function indexHtml(input: GasBuildInput, parts: GasBuild['parts']): string {
  // <title> と viewport は Code.gs の setTitle・addMetaTag で付ける（HtmlService の決まり）
  return `<!doctype html>
<html lang="ja">
  <head>
    <meta charset="UTF-8" />
    <!-- ${escapeHtml(input.title)}（GAS 版）${escapeHtml(input.version)}。scripts/gas/build.ts が作ったファイル。手で直さない -->
    <style>
${escapeStyle(input.css)}
    </style>
    <style>
      .gas-loading { position: fixed; inset: 0; display: flex; flex-direction: column; align-items: center;
        justify-content: center; gap: 8px; font: 15px/1.6 system-ui, sans-serif; color: #495057; padding: 24px;
        text-align: center; background: #fff; }
      .gas-loading.gas-error { color: #c92a2a; }
    </style>
  </head>
  <body>
    <div id="root"></div>
    <div id="gas-loading" class="gas-loading" role="status">読み込み中…</div>
    <script>
${loaderScript(parts, input.version)}    </script>
  </body>
</html>
`;
}

function codeGs(input: GasBuildInput, parts: GasBuild['parts']): string {
  const names = parts.map((p) => `'${p.name}'`).join(', ');
  return `/**
 * ${input.title}（GAS 版）${input.version}
 * scripts/gas/build.ts が作ったファイル。手で直さず、docs/GAS.md の手順で貼り付けてください。
 *
 * doGet：ウェブアプリを開いたときに index.html（画面の CSS と読み込みの処理）を返す。
 * getPart：アプリの本体（圧縮して base64 にしたもの）の一部を返す。index.html が google.script.run で呼ぶ。
 */

const PARTS = [${names}];

function doGet() {
  return HtmlService.createHtmlOutputFromFile('index')
    .setTitle(${JSON.stringify(input.title)})
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function getPart(name) {
  if (PARTS.indexOf(name) < 0) throw new Error('part の名前が違います：' + name);
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}
`;
}

/** 貼り付け用のファイルを作る。順番は貼り付ける順（Code.gs → index.html → part1 …） */
export function makeGasFiles(input: GasBuildInput): GasBuild {
  const partChars = input.partChars ?? DEFAULT_PART_CHARS;
  const lineChars = input.lineChars ?? DEFAULT_LINE_CHARS;
  const b64 = gzipSync(Buffer.from(input.js, 'utf8'), { level: 9 }).toString('base64');
  const bodies: string[] = [];
  for (let i = 0; i < b64.length; i += partChars) bodies.push(b64.slice(i, i + partChars));
  const parts = bodies.map((body, i) => ({
    name: `part${String(i + 1)}`,
    sha256: sha256(body),
    chars: body.length,
  }));
  const files: GasFile[] = [
    { name: 'Code.gs', content: codeGs(input, parts) },
    { name: 'index.html', content: indexHtml(input, parts) },
    ...bodies.map((body, i) => ({
      name: `part${String(i + 1)}.html`,
      content: wrap(body, lineChars),
    })),
  ];
  return { files, parts };
}

/** 貼り付け用のファイルを、ボタンでコピーできるページ（GitHub Pages の /gas/）。ファイルは files/*.txt */
export function makeCopyPage(build: GasBuild, version: string, title: string): string {
  const rows = build.files
    .map((f, i) => {
      const base = f.name.replace(/\.(gs|html)$/, '');
      const kind = f.name.endsWith('.gs') ? 'スクリプト' : 'HTML';
      return `        <tr>
          <td>${String(i + 1)}</td>
          <td><code>${escapeHtml(base)}</code></td>
          <td>${kind}</td>
          <td class="num">${Math.ceil(f.content.length / 1000).toLocaleString('ja-JP')} KB</td>
          <td>
            <button type="button" data-file="${escapeHtml(f.name)}">コピー</button>
            <a href="files/${escapeHtml(f.name)}.txt" download="${escapeHtml(f.name)}">保存</a>
            <span class="done" aria-live="polite"></span>
          </td>
        </tr>`;
    })
    .join('\n');
  return `<!doctype html>
<html lang="ja">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)}：GAS 版の貼り付け用ファイル</title>
    <style>
      body { font: 15px/1.7 system-ui, sans-serif; max-width: 880px; margin: 24px auto; padding: 0 16px; color: #212529; }
      table { border-collapse: collapse; width: 100%; }
      th, td { border-bottom: 1px solid #dee2e6; padding: 6px 8px; text-align: left; }
      td.num { text-align: right; }
      button { font: inherit; padding: 4px 14px; border: 1px solid #0b5cad; border-radius: 6px; background: #0b5cad; color: #fff; cursor: pointer; }
      button:disabled { opacity: 0.5; }
      .done { color: #2b8a3e; margin-left: 6px; }
      .note { background: #fff8c5; border-radius: 6px; padding: 8px 12px; }
      code { background: #f1f3f5; padding: 1px 4px; border-radius: 4px; }
    </style>
  </head>
  <body>
    <h1>${escapeHtml(title)}：GAS 版の貼り付け用ファイル</h1>
    <p>版：<strong data-testid="gas-version">${escapeHtml(version)}</strong></p>
    <p class="note">
      Apps Script のプロジェクトに、下の名前でファイルを作り、「コピー」した中身をそれぞれ貼り付けます（元の中身は消してから貼り付けます）。
      手順の詳しい説明は、リポジトリの <code>docs/GAS.md</code> にあります。<strong>すべてのファイルを同じ版で</strong>貼り付けてください。
    </p>
    <table>
      <thead>
        <tr><th>順</th><th>ファイル名</th><th>種類</th><th>大きさ</th><th></th></tr>
      </thead>
      <tbody>
${rows}
      </tbody>
    </table>
    <script>
      document.querySelectorAll('button[data-file]').forEach(function (btn) {
        var name = btn.getAttribute('data-file');
        var done = btn.parentElement.querySelector('.done');
        var text = fetch('files/' + name + '.txt', { cache: 'no-store' }).then(function (r) {
          if (!r.ok) throw new Error(String(r.status));
          return r.text();
        });
        btn.addEventListener('click', function () {
          done.textContent = '';
          var item = new ClipboardItem({ 'text/plain': text.then(function (t) { return new Blob([t], { type: 'text/plain' }); }) });
          navigator.clipboard.write([item]).then(
            function () { done.textContent = 'コピーしました'; },
            function () { done.textContent = 'コピーできませんでした。「保存」を使ってください'; }
          );
        });
      });
    </script>
  </body>
</html>
`;
}
