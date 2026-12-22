/**
 * MapLibre GL の準備。地図を作る前に必ず読み込むこと（MapView.tsx の先頭で import している）。
 *
 * - ワーカーの読み込み先を明示する（src/platform/mapWorker）
 * - pmtiles:// を登録する（国土地理院の最適化ベクトルタイルは PMTiles の 1 つのファイル。mapStyle.ts）
 */
import { addProtocol, setWorkerUrl } from 'maplibre-gl';
import { Protocol } from 'pmtiles';
import { mapWorkerUrl } from '../platform/mapWorker';

setWorkerUrl(mapWorkerUrl());

const pmtiles = new Protocol();
addProtocol('pmtiles', pmtiles.tile);
