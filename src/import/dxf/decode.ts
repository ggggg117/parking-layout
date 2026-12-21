/**
 * ① 形式の判定と文字コードの決定（設計書 M7 §3.1）。純粋関数（ブラウザ標準の TextDecoder だけを使う）。
 *
 *   1. 先頭が「AutoCAD Binary DXF」ならバイナリ DXF（対応していない）
 *   2. $ACADVER が AC1021（R2007）以降なら UTF-8
 *   3. $DWGCODEPAGE が ANSI_932 なら Shift_JIS
 *   4. どちらもなければ UTF-8（誤りを許さない読み方）で試し、だめなら Shift_JIS
 */

import { tokenize } from './tokens';

export type DxfEncoding = 'utf-8' | 'shift_jis';

/** 文字コードを決めた理由 */
export type EncodingReason = 'acadver' | 'codepage' | 'bom' | 'utf8-valid' | 'fallback';

export type DecodeResult =
  | { ok: true; text: string; encoding: DxfEncoding; reason: EncodingReason; acadver?: string }
  | { ok: false; error: 'binary' | 'empty' };

const BINARY_SENTINEL = 'AutoCAD Binary DXF';
/** UTF-8 で読む最初の版（R2007） */
const UTF8_MIN_ACADVER = 1021;
/** HEADER を探す範囲 [byte]（HEADER はファイルの先頭にある。見つからなければ全体を探す） */
const HEADER_SCAN_BYTES = 512 * 1024;

function hasUtf8Bom(b: Uint8Array): boolean {
  return b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf;
}

/** HEADER の $ACADVER・$DWGCODEPAGE を読む（ASCII の部分だけを見るので latin1 で読む） */
export function scanHeaderVars(bytes: Uint8Array): { acadver?: string; codepage?: string } {
  const latin1 = new TextDecoder('latin1');
  const scan = (b: Uint8Array): { acadver?: string; codepage?: string; done: boolean } => {
    const t = tokenize(latin1.decode(b));
    const out: { acadver?: string; codepage?: string; done: boolean } = { done: false };
    let i = 0;
    for (; i < t.tokens.length; i++) {
      const tok = t.tokens[i];
      if (!tok) break;
      if (tok.code === 0 && tok.value === 'ENDSEC') {
        out.done = true;
        break;
      }
      if (tok.code !== 9) continue;
      const next = t.tokens[i + 1];
      if (tok.value === '$ACADVER' && next?.code === 1) out.acadver = next.value;
      if (tok.value === '$DWGCODEPAGE' && next?.code === 3) out.codepage = next.value;
    }
    return out;
  };
  const head = scan(bytes.subarray(0, Math.min(bytes.length, HEADER_SCAN_BYTES)));
  if (head.done || bytes.length <= HEADER_SCAN_BYTES) return head;
  return scan(bytes);
}

/** AC1021 などの版の番号（読めなければ null） */
export function acadVersionNumber(acadver: string | undefined): number | null {
  if (!acadver) return null;
  const m = /^AC(\d{4})$/i.exec(acadver.trim());
  return m?.[1] ? Number(m[1]) : null;
}

export function decodeDxf(bytes: Uint8Array): DecodeResult {
  if (bytes.length === 0) return { ok: false, error: 'empty' };
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, BINARY_SENTINEL.length));
  if (head === BINARY_SENTINEL) return { ok: false, error: 'binary' };

  if (hasUtf8Bom(bytes)) {
    const text = new TextDecoder('utf-8').decode(bytes.subarray(3));
    return { ok: true, text, encoding: 'utf-8', reason: 'bom' };
  }
  const { acadver, codepage } = scanHeaderVars(bytes);
  const ver = acadVersionNumber(acadver);
  const withVer = acadver !== undefined ? { acadver } : {};
  if (ver !== null && ver >= UTF8_MIN_ACADVER) {
    return {
      ok: true,
      text: new TextDecoder('utf-8').decode(bytes),
      encoding: 'utf-8',
      reason: 'acadver',
      ...withVer,
    };
  }
  if (codepage?.trim().toUpperCase() === 'ANSI_932') {
    return {
      ok: true,
      text: new TextDecoder('shift_jis').decode(bytes),
      encoding: 'shift_jis',
      reason: 'codepage',
      ...withVer,
    };
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { ok: true, text, encoding: 'utf-8', reason: 'utf8-valid', ...withVer };
  } catch {
    return {
      ok: true,
      text: new TextDecoder('shift_jis').decode(bytes),
      encoding: 'shift_jis',
      reason: 'fallback',
      ...withVer,
    };
  }
}

/**
 * 文字列の中の DXF の書き方を読む：\U+XXXX（Unicode）、\M+1XXXX（Shift_JIS の 2 バイト）、
 * %%d（度）・%%p（プラスマイナス）・%%c（直径）・%%%（%）
 */
export function decodeDxfString(s: string): string {
  if (!s.includes('\\') && !s.includes('%%')) return s;
  const sjis = new TextDecoder('shift_jis');
  return s
    .replace(/\\U\+([0-9A-Fa-f]{4,5})/g, (_, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16)),
    )
    .replace(/\\M\+1([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})/g, (_, hi: string, lo: string) =>
      sjis.decode(new Uint8Array([parseInt(hi, 16), parseInt(lo, 16)])),
    )
    .replace(/%%[dD]/g, '°')
    .replace(/%%[pP]/g, '±')
    .replace(/%%[cC]/g, 'Ø')
    .replace(/%%%/g, '%');
}
