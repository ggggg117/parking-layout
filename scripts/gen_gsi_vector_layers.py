#!/usr/bin/env python3
"""
地図の標準地図（ズーム 18 以上）に使う、国土地理院 最適化ベクトルタイルの層を作る。

国土地理院の「標準地図風スタイル」から、線（line）と面（fill）の層だけを取り出して
src/ui/gsiVectorLayers.json に書く。文字・記号（symbol）の層は使わない
（フォントと記号の画像を外のサイトから読むことになるため。DECISIONS V-3）。
指定したズームより下でしか表示されない層も省く。

    python3 scripts/gen_gsi_vector_layers.py            # ズーム 18（src/config/ui.ts の vectorBasemapMinZoom）
    python3 scripts/gen_gsi_vector_layers.py --min-zoom 17

ズームを変えたら src/config/ui.ts の vectorBasemapMinZoom も同じ値にする（単体テストで確かめる）。
"""

import argparse
import datetime
import json
import pathlib
import urllib.request

STYLE_URL = 'https://gsi-cyberjapan.github.io/optimal_bvmap/style/std.json'
OUT = pathlib.Path(__file__).resolve().parent.parent / 'src' / 'ui' / 'gsiVectorLayers.json'
KEEP_KEYS = ('type', 'source-layer', 'minzoom', 'maxzoom', 'filter', 'layout', 'paint')


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--min-zoom', type=int, default=18)
    args = ap.parse_args()

    with urllib.request.urlopen(STYLE_URL, timeout=60) as res:
        style = json.load(res)

    layers = []
    for layer in style['layers']:
        if layer['type'] not in ('fill', 'line'):
            continue
        max_zoom = layer.get('maxzoom')
        if max_zoom is not None and max_zoom <= args.min_zoom:
            continue
        paint = layer.get('paint', {})
        if any(k.endswith('-pattern') for k in paint):
            raise SystemExit(f'模様（sprite）を使う層があります：{layer["id"]}')
        out = {'id': f'gsi-vector-{len(layers):02d}'}
        out.update({k: layer[k] for k in KEEP_KEYS if k in layer})
        layers.append(out)

    doc = {
        'note': 'scripts/gen_gsi_vector_layers.py で作ったもの。手で直さない',
        'style': STYLE_URL,
        'fetched': datetime.date.today().isoformat(),
        'minZoom': args.min_zoom,
        'layers': layers,
    }
    # 1 層を 1 行に書く（差分を見やすくするため。.prettierignore で整形の対象から外している）
    head = json.dumps({k: v for k, v in doc.items() if k != 'layers'}, ensure_ascii=False, indent=1)
    body = ',\n'.join(
        '  ' + json.dumps(layer, ensure_ascii=False, separators=(',', ':')) for layer in layers
    )
    OUT.write_text(f'{head[:-2]},\n "layers": [\n{body}\n ]\n}}\n', encoding='utf-8')
    print(f'{OUT.relative_to(OUT.parent.parent.parent)}：{len(layers)} 層')


if __name__ == '__main__':
    main()
