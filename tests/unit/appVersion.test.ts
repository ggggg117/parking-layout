/**
 * 新しい版の知らせ（src/ui/appVersion.ts、DECISIONS U-1）：公開中の index.html の本体のスクリプトの名前の取り出し方と比べ方。
 */

import { describe, expect, it } from 'vitest';
import { entryScriptPath, isNewVersion } from '../../src/ui/appVersion';

const BASE = 'https://example.github.io/parking-layout/index.html?v=1';

/** vite build が書き出す index.html（公開版と同じ形） */
const built = (hash: string): string => `<!doctype html>
<html lang="ja">
  <head>
    <meta charset="UTF-8" />
    <title>駐車場レイアウト自動設計</title>
    <script type="module" crossorigin src="/parking-layout/assets/index-${hash}.js"></script>
    <link rel="stylesheet" crossorigin href="/parking-layout/assets/index-CQ7Hz55Y.css">
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>`;

describe('新しい版の知らせ', () => {
  it('index.html から本体のスクリプトのパスを取り出す', () => {
    expect(entryScriptPath(built('3ZE6G_B5'), BASE)).toBe(
      '/parking-layout/assets/index-3ZE6G_B5.js',
    );
  });

  it('属性の順番・引用符・相対パスが違っても同じパスになる', () => {
    const html = `<script src='./assets/index-AB.js' crossorigin type='module'></script>`;
    expect(entryScriptPath(html, BASE)).toBe('/parking-layout/assets/index-AB.js');
  });

  it('module でない script や src のない script は飛ばす。なければ null', () => {
    const html = `<script>var a = 1;</script><script type="module">import "x";</script>
      <script type="module" src="/parking-layout/assets/index-CD.js"></script>`;
    expect(entryScriptPath(html, BASE)).toBe('/parking-layout/assets/index-CD.js');
    expect(entryScriptPath('<html><body>404</body></html>', BASE)).toBeNull();
  });

  it('名前が違えば新しい版。どちらかが分からなければ知らせない', () => {
    const now = entryScriptPath(built('AAAA'), BASE);
    expect(isNewVersion(now, entryScriptPath(built('AAAA'), BASE))).toBe(false);
    expect(isNewVersion(now, entryScriptPath(built('BBBB'), BASE))).toBe(true);
    expect(isNewVersion(null, '/parking-layout/assets/index-BBBB.js')).toBe(false);
    expect(isNewVersion(now, null)).toBe(false);
  });
});
