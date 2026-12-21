/**
 * ② グループコードと値の列にする（設計書 M7 §3）。ASCII の DXF は「グループコードの行」と「値の行」の繰り返し。
 */

export interface Token {
  code: number;
  value: string;
  /** グループコードの行の番号（1 から数える） */
  line: number;
}

export type TokenizeResult =
  | { ok: true; tokens: Token[] }
  /** グループコードの行が数でない（DXF でないか、正しくない）。tokens はそこまで */
  | { ok: false; tokens: Token[]; line: number };

/** 前の空白を残す値（文字の中身） */
const KEEP_LEADING = new Set([1, 3]);

export function tokenize(text: string): TokenizeResult {
  const lines = text.split(/\r\n|\n|\r/);
  const tokens: Token[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const codeLine = (lines[i] ?? '').trim();
    if (codeLine === '' && i + 2 >= lines.length) break;
    if (!/^-?\d+$/.test(codeLine)) return { ok: false, tokens, line: i + 1 };
    const code = Number(codeLine);
    const raw = lines[i + 1] ?? '';
    const value = KEEP_LEADING.has(code) ? raw.trimEnd() : raw.trim();
    tokens.push({ code, value, line: i + 1 });
    if (code === 0 && value === 'EOF') break;
  }
  return { ok: true, tokens };
}
