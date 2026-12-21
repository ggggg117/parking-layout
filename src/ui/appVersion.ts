/**
 * 公開中の版と、いま動いている版の比べ方（DECISIONS U-1）。純粋関数。
 *
 * ビルドした index.html は、本体のスクリプトを中身のハッシュ付きの名前（assets/index-XXXX.js）で読み込む。
 * 公開中の index.html を取り寄せ、その名前が、いま読み込んでいるものと違えば新しい版が公開されている。
 */

/** HTML の中の、最初の type="module" の script の src（base を基準にしたパス）。なければ null */
export function entryScriptPath(html: string, base: string): string | null {
  const tags = html.match(/<script\b[^>]*>/gi) ?? [];
  for (const tag of tags) {
    if (!/\btype\s*=\s*["']module["']/i.test(tag)) continue;
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (!src) continue;
    try {
      return new URL(src, base).pathname;
    } catch {
      return null;
    }
  }
  return null;
}

/** 公開中の版が、いま動いている版と違うか（どちらかが分からなければ false） */
export function isNewVersion(current: string | null, published: string | null): boolean {
  return current !== null && published !== null && current !== published;
}
