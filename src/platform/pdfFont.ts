/**
 * PDF に入れる日本語フォント（public/fonts）の URL（GitHub Pages 版）。PDF を出力するときに読み込む。
 * GAS 版は pdfFont.gas.ts（README.md）。
 */
import { PDF_FONT_FILE } from '../export/pdfFontFile';

export function pdfFontUrl(): string {
  return `${import.meta.env.BASE_URL}fonts/${PDF_FONT_FILE}`;
}
