/**
 * ③ HEADER・TABLES（LAYER）・BLOCKS・ENTITIES を読む（設計書 M7 §3）。
 *
 * 要素は「0 の行から次の 0 の行の前まで」のグループコードの列のまま持ち、形にするのは flatten.ts で行う。
 * POLYLINE の後の VERTEX（SEQEND まで）は POLYLINE の children にまとめる。INSERT の後の ATTRIB は読まない。
 */

import { decodeDxfString } from './decode';
import type { Token } from './tokens';

export interface DxfHeader {
  acadver?: string;
  codepage?: string;
  /** $INSUNITS（0 = 単位なし、4 = mm、5 = cm、6 = m など） */
  insunits?: number;
}

export interface DxfLayer {
  name: string;
  /** 色の番号（ACI）。負ならレイヤーはオフ */
  color: number;
  off: boolean;
  frozen: boolean;
}

export interface RawEntity {
  type: string;
  /** 「0」の行の番号 */
  line: number;
  /** 0 の行を除くグループコードの列 */
  codes: Token[];
  /** POLYLINE の VERTEX */
  children: RawEntity[];
}

export interface DxfBlock {
  name: string;
  line: number;
  baseX: number;
  baseY: number;
  /** ブロックの種類のフラグ（4 = 外部参照、8 = 外部参照の重ね合わせ） */
  flags: number;
  entities: RawEntity[];
}

export interface DxfDocument {
  header: DxfHeader;
  /** 名前（大文字）→ レイヤー。テーブルの順 */
  layers: Map<string, DxfLayer>;
  /** 名前（大文字）→ ブロック */
  blocks: Map<string, DxfBlock>;
  entities: RawEntity[];
  /** SECTION が 1 つでもあったか（なければ DXF ではない） */
  hasSections: boolean;
}

/** 名前の比べ方（AutoCAD のレイヤー名・ブロック名は大文字と小文字を区別しない） */
export function nameKey(name: string): string {
  return name.toUpperCase();
}

/** 最初に出てくる code の値 */
export function codeValue(codes: readonly Token[], code: number): string | undefined {
  for (const t of codes) if (t.code === code) return t.value;
  return undefined;
}

/** 最初に出てくる code の数値。なければ def、数として読めなければ NaN */
export function codeNumber(codes: readonly Token[], code: number, def: number): number {
  const v = codeValue(codes, code);
  if (v === undefined) return def;
  const n = Number(v);
  return v.trim() === '' ? Number.NaN : n;
}

/** i 番目から、stop の値の「0」の行の前までの要素を読む。戻り値の next は stop の 0 の行の位置 */
function readEntities(
  tokens: readonly Token[],
  start: number,
  stop: ReadonlySet<string>,
): { entities: RawEntity[]; next: number } {
  const flat: RawEntity[] = [];
  let i = start;
  while (i < tokens.length) {
    const t = tokens[i];
    if (!t) break;
    if (t.code !== 0) {
      i++;
      continue;
    }
    if (stop.has(t.value)) break;
    const codes: Token[] = [];
    let j = i + 1;
    for (; j < tokens.length; j++) {
      const u = tokens[j];
      if (!u || u.code === 0) break;
      codes.push(u);
    }
    flat.push({ type: t.value.toUpperCase(), line: t.line, codes, children: [] });
    i = j;
  }
  return { entities: groupSequences(flat), next: i };
}

/** POLYLINE＋VERTEX＋SEQEND と INSERT＋ATTRIB＋SEQEND をまとめる */
function groupSequences(flat: readonly RawEntity[]): RawEntity[] {
  const out: RawEntity[] = [];
  let i = 0;
  while (i < flat.length) {
    const e = flat[i];
    i++;
    if (!e) continue;
    if (e.type === 'VERTEX' || e.type === 'SEQEND' || e.type === 'ATTRIB') continue;
    if (e.type === 'POLYLINE') {
      while (i < flat.length && flat[i]?.type === 'VERTEX') {
        const v = flat[i];
        if (v) e.children.push(v);
        i++;
      }
      if (flat[i]?.type === 'SEQEND') i++;
    } else if (e.type === 'INSERT') {
      while (i < flat.length && flat[i]?.type === 'ATTRIB') i++;
      if (codeValue(e.codes, 66) === '1' && flat[i]?.type === 'SEQEND') i++;
    }
    out.push(e);
  }
  return out;
}

function readHeader(tokens: readonly Token[], start: number, end: number): DxfHeader {
  const h: DxfHeader = {};
  for (let i = start; i < end; i++) {
    const t = tokens[i];
    if (!t || t.code !== 9) continue;
    const next = tokens[i + 1];
    if (!next) continue;
    if (t.value === '$ACADVER' && next.code === 1) h.acadver = next.value;
    else if (t.value === '$DWGCODEPAGE' && next.code === 3) h.codepage = next.value;
    else if (t.value === '$INSUNITS' && next.code === 70) {
      const n = Number(next.value);
      if (Number.isFinite(n)) h.insunits = n;
    }
  }
  return h;
}

function readLayers(tokens: readonly Token[], start: number, end: number): Map<string, DxfLayer> {
  const layers = new Map<string, DxfLayer>();
  let i = start;
  while (i < end) {
    const t = tokens[i];
    if (t?.code === 0 && t.value === 'LAYER') {
      const codes: Token[] = [];
      let j = i + 1;
      for (; j < end; j++) {
        const u = tokens[j];
        if (!u || u.code === 0) break;
        codes.push(u);
      }
      const name = decodeDxfString(codeValue(codes, 2) ?? '');
      if (name !== '') {
        const color = codeNumber(codes, 62, 7);
        const flags = codeNumber(codes, 70, 0);
        layers.set(nameKey(name), {
          name,
          color: Number.isFinite(color) ? color : 7,
          off: color < 0,
          frozen: Number.isFinite(flags) && (flags & 1) === 1,
        });
      }
      i = j;
    } else i++;
  }
  return layers;
}

function readBlocks(tokens: readonly Token[], start: number, end: number): Map<string, DxfBlock> {
  const blocks = new Map<string, DxfBlock>();
  let i = start;
  while (i < end) {
    const t = tokens[i];
    if (!(t?.code === 0 && t.value === 'BLOCK')) {
      i++;
      continue;
    }
    const codes: Token[] = [];
    let j = i + 1;
    for (; j < end; j++) {
      const u = tokens[j];
      if (!u || u.code === 0) break;
      codes.push(u);
    }
    const r = readEntities(tokens, j, new Set(['ENDBLK', 'ENDSEC']));
    const name = decodeDxfString(codeValue(codes, 2) ?? codeValue(codes, 3) ?? '');
    const baseX = codeNumber(codes, 10, 0);
    const baseY = codeNumber(codes, 20, 0);
    if (name !== '') {
      blocks.set(nameKey(name), {
        name,
        line: t.line,
        baseX: Number.isFinite(baseX) ? baseX : 0,
        baseY: Number.isFinite(baseY) ? baseY : 0,
        flags: codeNumber(codes, 70, 0) || 0,
        entities: r.entities,
      });
    }
    i = r.next + 1;
  }
  return blocks;
}

/** グループコードの列を、DXF の文書にする */
export function parseDxfTokens(tokens: readonly Token[]): DxfDocument {
  const doc: DxfDocument = {
    header: {},
    layers: new Map(),
    blocks: new Map(),
    entities: [],
    hasSections: false,
  };
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    if (!(t?.code === 0 && t.value === 'SECTION')) {
      i++;
      continue;
    }
    doc.hasSections = true;
    const nameTok = tokens[i + 1];
    const name = nameTok?.code === 2 ? nameTok.value.toUpperCase() : '';
    const start = i + 2;
    let end = start;
    while (end < tokens.length) {
      const u = tokens[end];
      if (u?.code === 0 && (u.value === 'ENDSEC' || u.value === 'EOF')) break;
      end++;
    }
    if (name === 'HEADER') doc.header = readHeader(tokens, start, end);
    else if (name === 'TABLES') doc.layers = readLayers(tokens, start, end);
    else if (name === 'BLOCKS') doc.blocks = readBlocks(tokens, start, end);
    else if (name === 'ENTITIES')
      doc.entities = readEntities(tokens, start, new Set(['ENDSEC', 'EOF'])).entities;
    i = end + 1;
  }
  return doc;
}
