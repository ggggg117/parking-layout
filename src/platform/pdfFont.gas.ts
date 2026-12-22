/**
 * PDF に入れる日本語フォントの URL（GAS 版）。フォントをアプリの中に入れ、data URL にする。
 */
import fontUrl from '../../public/fonts/NotoSansJP-Regular-subset.ttf?inline';

export function pdfFontUrl(): string {
  return fontUrl;
}
