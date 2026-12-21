/**
 * MapLibre GL のワーカーの読み込み先を明示する（src/platform/mapWorker）。
 *
 * 地図を作る前に必ず読み込むこと（MapView.tsx の先頭で import している）。
 */
import { setWorkerUrl } from 'maplibre-gl';
import { mapWorkerUrl } from '../platform/mapWorker';

setWorkerUrl(mapWorkerUrl());
