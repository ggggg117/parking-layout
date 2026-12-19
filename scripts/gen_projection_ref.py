"""座標変換テスト用の参照値を pyproj（PROJ）で生成する開発用スクリプト。

proj4js とは独立した実装（PROJ と EPSG データベース）で参照値を作り、
tests/fixtures/projection_ref.json に保存して単体テストの期待値にする。

使い方:
    python3 -m venv /path/to/venv && /path/to/venv/bin/pip install pyproj
    /path/to/venv/bin/python scripts/gen_projection_ref.py > tests/fixtures/projection_ref.json

座標の規約（アプリと同じ）:
    x = 東方向（測量の Y）、y = 北方向（測量の X）。単位は m。
    経緯度は JGD2011 の地理座標（EPSG:6668）。アプリでは WGS84 と同一とみなす。
"""

import json
import sys

import pyproj
from pyproj import CRS, Geod, Transformer

GEOGRAPHIC_JGD2011 = 6668
ZONES = range(1, 20)

# 各系で参照点を置く平面座標（原点からのずれ）[m]
PLANE_OFFSETS_E = (-130_000.0, 0.0, 130_000.0)
PLANE_OFFSETS_N = (-100_000.0, 0.0, 100_000.0)

# 100m × 100m の正方形を置く位置（左下の頂点）[m]
SQUARE_ORIGINS = ((0.0, 0.0), (130_000.0, 50_000.0))
SQUARE_SIDE_M = 100.0


def parse_proj4(proj4: str) -> dict:
    params = {}
    for token in proj4.split():
        if token.startswith("+") and "=" in token:
            key, value = token[1:].split("=", 1)
            params[key] = value
    return params


def main() -> None:
    geod = Geod(ellps="GRS80")
    out = {
        "generator": "scripts/gen_projection_ref.py",
        "pyproj": pyproj.__version__,
        "proj": pyproj.proj_version_str,
        "axis": "x = east, y = north [m]; lon/lat = JGD2011 (EPSG:6668) [deg]",
        "zones": [],
    }

    for zone in ZONES:
        epsg = 6668 + zone
        crs = CRS.from_epsg(epsg)
        params = parse_proj4(crs.to_proj4())
        fwd = Transformer.from_crs(GEOGRAPHIC_JGD2011, epsg, always_xy=True)
        inv = Transformer.from_crs(epsg, GEOGRAPHIC_JGD2011, always_xy=True)

        points = []
        for e in PLANE_OFFSETS_E:
            for n in PLANE_OFFSETS_N:
                lon, lat = inv.transform(e, n)
                x, y = fwd.transform(lon, lat)  # 往復が閉じていることを生成時にも確認する
                if abs(x - e) > 1e-6 or abs(y - n) > 1e-6:
                    raise SystemExit(f"PROJ の往復誤差が大きい: zone={zone} ({e},{n})")
                points.append({"lon": lon, "lat": lat, "x": e, "y": n})

        squares = []
        for (e0, n0) in SQUARE_ORIGINS:
            corners = [
                (e0, n0),
                (e0 + SQUARE_SIDE_M, n0),
                (e0 + SQUARE_SIDE_M, n0 + SQUARE_SIDE_M),
                (e0, n0 + SQUARE_SIDE_M),
            ]
            lonlats = [inv.transform(e, n) for (e, n) in corners]
            lons = [p[0] for p in lonlats]
            lats = [p[1] for p in lonlats]
            area, _perimeter = geod.polygon_area_perimeter(lons, lats)
            squares.append(
                {
                    "planeCorners": [{"x": e, "y": n} for (e, n) in corners],
                    "lonLatCorners": [{"lon": lo, "lat": la} for (lo, la) in lonlats],
                    "planeAreaM2": SQUARE_SIDE_M * SQUARE_SIDE_M,
                    "ellipsoidAreaM2": abs(area),
                }
            )

        out["zones"].append(
            {
                "zone": zone,
                "epsg": epsg,
                "name": crs.name,
                "lat0": float(params["lat_0"]),
                "lon0": float(params["lon_0"]),
                "k": float(params["k"]),
                "x0": float(params["x_0"]),
                "y0": float(params["y_0"]),
                "ellps": params.get("ellps"),
                "points": points,
                "squares": squares,
            }
        )

    json.dump(out, sys.stdout, ensure_ascii=False, indent=1)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
