/**
 * E2E 用の小さな PMTiles（tests/fixtures/gsi_vector_tokyo.pmtiles）を作る。
 *
 * 国土地理院の最適化ベクトルタイル（PMTiles）から、E2E で作図する敷地（初期表示の東京駅付近）の
 * ズーム 16 のタイル 1 枚だけを取り出し、PMTiles 第 3 版のファイルに書く。E2E では地理院のサーバーに
 * 接続しないので、このファイルを Range の要求に合わせて返す（tests/e2e/helpers.ts の stubGsi）。
 *
 *     node --import ./bench/register.mjs scripts/gen_pmtiles_fixture.ts
 *
 * 出典：国土地理院最適化ベクトルタイル（tests/fixtures/README.md）
 */

import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { PMTiles, zxyToTileId } from 'pmtiles';

const SOURCE = 'https://cyberjapandata.gsi.go.jp/xyz/optimal_bvmap-v1/optimal_bvmap-v1.pmtiles';
const OUT = 'tests/fixtures/gsi_vector_tokyo.pmtiles';
/**
 * 東京駅付近（139.7671, 35.6812）を含むズーム 16 のタイル。タイルの中の位置は (0.82, 0.64) で、
 * ズーム 19 の地図（1,000 × 900 画素ほど）はこの 1 枚に収まる
 */
const TILES: ReadonlyArray<readonly [number, number, number]> = [[16, 58211, 25806]];

const HEADER_BYTES = 127;
const COMPRESSION_NONE = 1;
const COMPRESSION_GZIP = 2;
const TILE_TYPE_MVT = 1;

function varint(n: number, out: number[]): void {
  let v = n;
  while (v >= 0x80) {
    out.push((v % 0x80) | 0x80);
    v = Math.floor(v / 0x80);
  }
  out.push(v);
}

interface Entry {
  tileId: number;
  offset: number;
  length: number;
}

/** ルートのディレクトリ（葉のディレクトリは使わない）。各タイルは 1 回ずつ、続けて置く */
function directory(entries: readonly Entry[]): Uint8Array {
  const out: number[] = [];
  varint(entries.length, out);
  let last = 0;
  for (const e of entries) {
    varint(e.tileId - last, out);
    last = e.tileId;
  }
  for (let i = 0; i < entries.length; i++) varint(1, out);
  for (const e of entries) varint(e.length, out);
  entries.forEach((e, i) => {
    const prev = entries[i - 1];
    varint(prev && prev.offset + prev.length === e.offset ? 0 : e.offset + 1, out);
  });
  return Uint8Array.from(out);
}

function tileBounds(z: number, x: number, y: number): [number, number, number, number] {
  const n = 2 ** z;
  const lon = (tx: number) => (tx / n) * 360 - 180;
  const lat = (ty: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / n))) * 180) / Math.PI;
  return [lon(x), lat(y + 1), lon(x + 1), lat(y)];
}

async function main(): Promise<void> {
  const src = new PMTiles(SOURCE);
  const tiles: Array<{ tileId: number; data: Uint8Array }> = [];
  for (const [z, x, y] of TILES) {
    const res = await src.getZxy(z, x, y);
    if (!res) throw new Error(`タイルがありません：${z}/${x}/${y}`);
    tiles.push({ tileId: zxyToTileId(z, x, y), data: gzipSync(new Uint8Array(res.data)) });
  }
  tiles.sort((a, b) => a.tileId - b.tileId);

  const entries: Entry[] = [];
  let offset = 0;
  for (const t of tiles) {
    entries.push({ tileId: t.tileId, offset, length: t.data.length });
    offset += t.data.length;
  }
  const root = directory(entries);
  const metadata = new TextEncoder().encode('{}');
  const tileData = Buffer.concat(tiles.map((t) => t.data));

  const rootOffset = HEADER_BYTES;
  const metaOffset = rootOffset + root.length;
  const leafOffset = metaOffset + metadata.length;
  const dataOffset = leafOffset;

  const bounds = TILES.map(([z, x, y]) => tileBounds(z, x, y));
  const minLon = Math.min(...bounds.map((b) => b[0]));
  const minLat = Math.min(...bounds.map((b) => b[1]));
  const maxLon = Math.max(...bounds.map((b) => b[2]));
  const maxLat = Math.max(...bounds.map((b) => b[3]));

  const header = Buffer.alloc(HEADER_BYTES);
  header.write('PMTiles', 0, 'ascii');
  header.writeUInt8(3, 7);
  const u64 = [
    rootOffset,
    root.length,
    metaOffset,
    metadata.length,
    leafOffset,
    0,
    dataOffset,
    tileData.length,
    tiles.length,
    tiles.length,
    tiles.length,
  ];
  u64.forEach((v, i) => header.writeBigUInt64LE(BigInt(v), 8 + i * 8));
  header.writeUInt8(1, 96); // clustered
  header.writeUInt8(COMPRESSION_NONE, 97);
  header.writeUInt8(COMPRESSION_GZIP, 98);
  header.writeUInt8(TILE_TYPE_MVT, 99);
  header.writeUInt8(16, 100);
  header.writeUInt8(16, 101);
  const e7 = (deg: number) => Math.round(deg * 1e7);
  header.writeInt32LE(e7(minLon), 102);
  header.writeInt32LE(e7(minLat), 106);
  header.writeInt32LE(e7(maxLon), 110);
  header.writeInt32LE(e7(maxLat), 114);
  header.writeUInt8(16, 118);
  header.writeInt32LE(e7((minLon + maxLon) / 2), 119);
  header.writeInt32LE(e7((minLat + maxLat) / 2), 123);

  const file = Buffer.concat([header, root, metadata, tileData]);
  writeFileSync(OUT, file);
  console.log(`${OUT}：タイル ${tiles.length} 枚、${file.length} バイト`);
}

await main();
