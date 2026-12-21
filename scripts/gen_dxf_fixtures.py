"""テスト用の DXF（合成）を作る開発用スクリプト（設計書 M7 §7.1、DECISIONS M7-J）。

実物の図面はまだないので、DXF の形式の説明に沿って次の 5 つを作る。正解の値（面積・辺の長さ・
読み込めなかった要素の件数）は tests/fixtures/dxf/expected.json に書き出す。

    plane_m.dxf          R2000・$INSUNITS=6（m）・平面直角座標（系 9）。敷地は閉じた LWPOLYLINE（時計回り）、
                         L 字形の建物、植栽（膨らみの円弧を含む）、道路の線（閉じない）、文字
    local_mm.dxf         $INSUNITS=4（mm）・独自の座標。敷地は LINE の連なり（順と向きはばらばら）、
                         L 字形の建物は POLYLINE（旧形式）、除外エリアは INSERT（回転・尺度・裏返し・入れ子）と CIRCLE
    jw_sjis.dxf          Jw_cad 風。R12・$INSUNITS なし（mm と判断）・$DWGCODEPAGE=ANSI_932・Shift_JIS・CRLF。
                         レイヤー名「0-1 敷地境界」「0-2 建物」「1-0 植栽」「0-0 文字」、LINE・ARC・TEXT だけ
    broken.dxf           閉じていない線（隙間 5mm）、自己交差（蝶ネクタイ形）、分岐（T 字）、面積 0、SPLINE、
                         3D ポリライン、重なった線
    units_unknown_m.dxf  $INSUNITS なし・m の値（m と判断）

使い方:
    python3 scripts/gen_dxf_fixtures.py
"""

import json
import math
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "tests" / "fixtures" / "dxf"


class Dxf:
    def __init__(self, acadver, insunits=None, codepage=None):
        self.lines = []
        self.handle = 0x100
        self.acadver = acadver
        self.insunits = insunits
        self.codepage = codepage
        self.layers = []
        self.blocks = []
        self.entities = []

    def next_handle(self):
        self.handle += 1
        return format(self.handle, "X")

    def layer(self, name, color=7):
        self.layers.append((name, color))

    @staticmethod
    def pairs(*kv):
        return list(kv)

    def ent(self, kind, layer, *codes, target=None):
        body = [(0, kind), (5, self.next_handle()), (8, layer)] + list(codes)
        (self.entities if target is None else target).append(body)

    def line(self, layer, a, b, target=None):
        self.ent("LINE", layer, (10, a[0]), (20, a[1]), (30, 0), (11, b[0]), (21, b[1]), (31, 0), target=target)

    def arc(self, layer, c, r, a0, a1, target=None, extrusion=None):
        codes = [(10, c[0]), (20, c[1]), (30, 0), (40, r), (50, a0), (51, a1)]
        if extrusion:
            codes += [(210, extrusion[0]), (220, extrusion[1]), (230, extrusion[2])]
        self.ent("ARC", layer, *codes, target=target)

    def circle(self, layer, c, r, target=None):
        self.ent("CIRCLE", layer, (10, c[0]), (20, c[1]), (30, 0), (40, r), target=target)

    def lwpolyline(self, layer, pts, closed, bulges=None, target=None):
        codes = [(100, "AcDbEntity"), (100, "AcDbPolyline"), (90, len(pts)), (70, 1 if closed else 0), (43, 0)]
        for i, p in enumerate(pts):
            codes += [(10, p[0]), (20, p[1])]
            if bulges and bulges[i]:
                codes.append((42, bulges[i]))
        self.ent("LWPOLYLINE", layer, *codes, target=target)

    def polyline(self, layer, pts, closed, flags_extra=0, z=None, target=None):
        t = self.entities if target is None else target
        t.append([(0, "POLYLINE"), (5, self.next_handle()), (8, layer), (66, 1), (10, 0), (20, 0), (30, 0),
                  (70, (1 if closed else 0) | flags_extra)])
        for i, p in enumerate(pts):
            codes = [(0, "VERTEX"), (5, self.next_handle()), (8, layer), (10, p[0]), (20, p[1]),
                     (30, z[i] if z else 0)]
            if flags_extra & 8:
                codes.append((70, 32))
            t.append(codes)
        t.append([(0, "SEQEND"), (5, self.next_handle()), (8, layer)])

    def insert(self, layer, name, at, sx=1, sy=1, rot=0, target=None):
        self.ent("INSERT", layer, (2, name), (10, at[0]), (20, at[1]), (30, 0), (41, sx), (42, sy), (43, 1),
                 (50, rot), target=target)

    def text(self, layer, at, h, s, target=None):
        self.ent("TEXT", layer, (10, at[0]), (20, at[1]), (30, 0), (40, h), (1, s), target=target)

    def spline(self, layer, pts):
        codes = [(70, 8), (71, 3), (72, len(pts) + 4), (73, len(pts))]
        for p in pts:
            codes += [(10, p[0]), (20, p[1]), (30, 0)]
        self.ent("SPLINE", layer, *codes)

    def block(self, name, base=(0, 0)):
        ents = []
        self.blocks.append((name, base, ents))
        return ents

    def render(self):
        out = []

        def w(code, value):
            if isinstance(value, float):
                value = repr(round(value, 9))
            out.append(f"{code:>3}")
            out.append(str(value))

        w(0, "SECTION")
        w(2, "HEADER")
        w(9, "$ACADVER")
        w(1, self.acadver)
        if self.codepage:
            w(9, "$DWGCODEPAGE")
            w(3, self.codepage)
        if self.insunits is not None:
            w(9, "$INSUNITS")
            w(70, self.insunits)
        w(0, "ENDSEC")
        w(0, "SECTION")
        w(2, "TABLES")
        w(0, "TABLE")
        w(2, "LAYER")
        w(70, len(self.layers))
        for name, color in self.layers:
            w(0, "LAYER")
            w(2, name)
            w(70, 0)
            w(62, color)
            w(6, "CONTINUOUS")
        w(0, "ENDTAB")
        w(0, "ENDSEC")
        w(0, "SECTION")
        w(2, "BLOCKS")
        for name, base, ents in self.blocks:
            w(0, "BLOCK")
            w(8, "0")
            w(2, name)
            w(70, 0)
            w(10, base[0])
            w(20, base[1])
            w(30, 0)
            w(3, name)
            for e in ents:
                for c, v in e:
                    w(c, v)
            w(0, "ENDBLK")
            w(8, "0")
        w(0, "ENDSEC")
        w(0, "SECTION")
        w(2, "ENTITIES")
        for e in self.entities:
            for c, v in e:
                w(c, v)
        w(0, "ENDSEC")
        w(0, "EOF")
        return out


def area(pts):
    s = 0.0
    for i in range(len(pts)):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % len(pts)]
        s += x1 * y2 - x2 * y1
    return s / 2


def edges(pts):
    return [math.dist(pts[i], pts[(i + 1) % len(pts)]) for i in range(len(pts))]


def ccw(pts):
    return pts if area(pts) > 0 else list(reversed(pts))


def shape(layer, pts, scale=1.0, straight=True, exact_area=None):
    p = ccw([(x * scale, y * scale) for x, y in pts])
    d = {"layer": layer, "areaM2": exact_area if exact_area is not None else area(p)}
    if straight:
        d["edgesM"] = edges(p)
        d["vertices"] = [[x, y] for x, y in p]
    return d


def write(name, dxf, encoding="ascii", newline="\n"):
    text = newline.join(dxf.render()) + newline
    (OUT / name).write_bytes(text.encode(encoding))


def gen_plane_m(expected):
    d = Dxf("AC1015", insunits=6, codepage="ANSI_1252")
    for n, c in (("SITE", 5), ("BLDG", 30), ("PLANT", 3), ("ROAD", 8), ("TEXT", 7)):
        d.layer(n, c)
    e0, n0 = -5843.217, -35512.604
    site_rel = [(0, 0), (64.25, -3.12), (68.9, 41.5), (30.0, 48.33), (-2.4, 44.1), (-4.15, 20.0)]
    site = [(e0 + x, n0 + y) for x, y in site_rel]
    d.lwpolyline("SITE", list(reversed(site)), True)  # 時計回りで書く
    bldg_rel = [(35, 8), (60, 8), (60, 38), (48, 38), (48, 20), (35, 20)]
    bldg = [(e0 + x, n0 + y) for x, y in bldg_rel]
    d.lwpolyline("BLDG", bldg, True)
    theta = math.pi / 2
    bulge = math.tan(theta / 4)
    plant = [(e0 + x, n0 + y) for x, y in ((5, 5), (20, 5), (20, 12), (5, 12))]
    d.lwpolyline("PLANT", plant, True, bulges=[0, 0, bulge, 0])
    r = 15 / (2 * math.sin(theta / 2))
    plant_area = 15 * 7 + r * r / 2 * (theta - math.sin(theta))
    d.line("ROAD", (e0 - 10, n0 - 8), (e0 + 70, n0 - 12))
    d.text("TEXT", (e0 + 10, n0 + 30), 2.5, "SITE A")
    write("plane_m.dxf", d)
    expected["plane_m.dxf"] = {
        "encoding": "utf-8",
        "headerUnit": "m",
        "zone": 9,
        "layers": ["SITE", "BLDG", "PLANT", "ROAD", "TEXT"],
        "shapes": [
            shape("SITE", site),
            shape("BLDG", bldg),
            {"layer": "PLANT", "areaM2": plant_area, "perimeterM": 15 + 7 + 7 + r * theta},
        ],
        "issues": {"open": 1},
        "texts": ["SITE A"],
    }


def gen_local_mm(expected):
    d = Dxf("AC1015", insunits=4, codepage="ANSI_1252")
    for n, c in (("SITE", 5), ("BLDG", 30), ("EXCL", 8)):
        d.layer(n, c)
    site = [(0, 0), (60000, 0), (60000, 30000), (45000, 45000), (0, 45000)]
    segs = [(site[i], site[(i + 1) % 5]) for i in range(5)]
    order = [3, 0, 4, 1, 2]
    for k, i in enumerate(order):
        a, b = segs[i]
        d.line("SITE", b if k % 2 else a, a if k % 2 else b)
    bldg = [(30000, 5000), (55000, 5000), (55000, 25000), (42000, 25000), (42000, 15000), (30000, 15000)]
    d.polyline("BLDG", bldg, True)

    tree = d.block("TREE")
    d.lwpolyline("0", [(-1000, -1000), (1000, -1000), (1000, 1000), (-1000, 1000)], True, target=tree)
    bed = d.block("BED")
    bed_pts = [(0, 0), (4000, 0), (4000, 1000), (1000, 3000), (0, 3000)]
    d.lwpolyline("0", bed_pts, True, target=bed)
    pair = d.block("PAIR")
    d.insert("0", "TREE", (0, 0), target=pair)
    d.insert("0", "TREE", (5000, 0), target=pair)

    def tree_at(cx, cy, s, rot_deg):
        c, sn = math.cos(math.radians(rot_deg)), math.sin(math.radians(rot_deg))
        out = []
        for x, y in ((-1000, -1000), (1000, -1000), (1000, 1000), (-1000, 1000)):
            x, y = x * s, y * s
            out.append((cx + c * x - sn * y, cy + sn * x + c * y))
        return out

    d.insert("EXCL", "TREE", (8000, 8000), 1.5, 1.5, 30)
    d.insert("EXCL", "BED", (10000, 30000), -1, 1, 0)
    d.insert("EXCL", "PAIR", (15000, 38000), 1, 1, 90)
    d.circle("EXCL", (20000, 10000), 1500)
    write("local_mm.dxf", d)
    k = 0.001
    expected["local_mm.dxf"] = {
        "encoding": "utf-8",
        "headerUnit": "mm",
        "layers": ["SITE", "BLDG", "EXCL"],
        "shapes": [
            shape("SITE", site, k),
            shape("BLDG", bldg, k),
            shape("EXCL", tree_at(8000, 8000, 1.5, 30), k),
            shape("EXCL", [(10000 - x, 30000 + y) for x, y in bed_pts], k),
            shape("EXCL", tree_at(15000, 38000, 1, 90), k),
            shape("EXCL", tree_at(15000, 43000, 1, 90), k),
            {"layer": "EXCL", "areaM2": math.pi * 1.5 * 1.5, "perimeterM": 2 * math.pi * 1.5},
        ],
        "issues": {},
        "texts": [],
    }


def gen_jw_sjis(expected):
    d = Dxf("AC1009", insunits=None, codepage="ANSI_932")
    for n, c in (("0-1 敷地境界", 5), ("0-2 建物", 2), ("1-0 植栽", 3), ("0-0 文字", 7)):
        d.layer(n, c)
    s = "0-1 敷地境界"
    d.line(s, (0, 0), (50000, 0))
    d.line(s, (50000, 34000), (50000, 0))  # 向きは逆
    d.arc(s, (44000, 34000), 6000, 0, 90)
    d.line(s, (44000, 40000), (0, 40000))
    d.line(s, (0, 40000), (0, 0))
    site_area = 50000 * 40000 - (6000 ** 2 - math.pi * 6000 ** 2 / 4)
    site_perimeter = 50000 + 34000 + math.pi * 6000 / 2 + 44000 + 40000
    b = "0-2 建物"
    bldg = [(5000, 5000), (25000, 5000), (25000, 30000), (15000, 30000), (15000, 15000), (5000, 15000)]
    for i in range(len(bldg)):
        d.line(b, bldg[i], bldg[(i + 1) % len(bldg)])
    p = "1-0 植栽"
    d.arc(p, (38000, 10000), 2500, 0, 180)
    d.arc(p, (38000, 10000), 2500, 180, 360)
    hedge = [(30000, 20000), (45000, 20000), (45000, 22000), (30000, 22000)]
    for i in range(4):
        d.line(p, hedge[i], hedge[(i + 1) % 4])
    t = "0-0 文字"
    d.text(t, (20000, 20000), 2500, "敷地")
    d.text(t, (10000, 10000), 1500, "建物")
    write("jw_sjis.dxf", d, encoding="shift_jis", newline="\r\n")
    k = 0.001
    expected["jw_sjis.dxf"] = {
        "encoding": "shift_jis",
        "headerUnit": None,
        "estimatedUnit": "mm",
        "layers": ["0-1 敷地境界", "0-2 建物", "1-0 植栽", "0-0 文字"],
        "shapes": [
            {"layer": s, "areaM2": site_area * k * k, "perimeterM": site_perimeter * k,
             "straightEdgesM": [50.0, 34.0, 44.0, 40.0]},
            shape(b, bldg, k),
            {"layer": p, "areaM2": math.pi * 2.5 * 2.5, "perimeterM": 2 * math.pi * 2.5},
            shape(p, hedge, k),
        ],
        "issues": {},
        "texts": ["敷地", "建物"],
    }


def gen_broken(expected):
    d = Dxf("AC1015", insunits=6)
    for n in ("SITE", "OPEN", "BOWTIE", "TEE", "FLAT", "CURVE", "3D", "DUP"):
        d.layer(n)
    site = [(0, 0), (40, 0), (40, 30), (0, 30)]
    d.lwpolyline("SITE", site, True)
    d.lwpolyline("OPEN", [(50, 0), (60, 0), (60, 10), (50, 10), (50, 0.005)], False)
    d.lwpolyline("BOWTIE", [(70, 0), (80, 10), (80, 0), (70, 10)], True)
    d.line("TEE", (10, 40), (0, 40))
    d.line("TEE", (10, 40), (20, 40))
    d.line("TEE", (10, 40), (10, 50))
    d.lwpolyline("FLAT", [(0, 60), (10, 60), (20, 60)], True)
    d.spline("CURVE", [(30, 60), (35, 65), (40, 60), (45, 65)])
    d.polyline("3D", [(50, 40), (60, 40), (60, 50)], False, flags_extra=8, z=[0, 1, 2])
    sq = [(50, 60), (55, 60), (55, 65), (50, 65)]
    for i in range(4):
        d.line("DUP", sq[i], sq[(i + 1) % 4])
    d.line("DUP", sq[1], sq[0])  # 重なり（向きは逆）
    write("broken.dxf", d)
    expected["broken.dxf"] = {
        "encoding": "utf-8",
        "headerUnit": "m",
        "layers": ["SITE", "OPEN", "BOWTIE", "TEE", "FLAT", "CURVE", "3D", "DUP"],
        "shapes": [shape("SITE", site), shape("DUP", sq)],
        "issues": {"open": 1, "self-intersect": 1, "branch": 1, "zero-area": 1, "unsupported": 1,
                   "polyline3d": 1, "overlap": 1},
        "openGapM": 0.005,
        "texts": [],
    }


def gen_units_unknown_m(expected):
    d = Dxf("AC1015", insunits=None)
    d.layer("SITE")
    d.layer("BLDG")
    site = [(100, 200), (145, 200), (145, 230), (100, 230)]
    bldg = [(125, 205), (140, 205), (140, 217), (125, 217)]
    d.lwpolyline("SITE", site, True)
    d.lwpolyline("BLDG", bldg, True)
    write("units_unknown_m.dxf", d)
    expected["units_unknown_m.dxf"] = {
        "encoding": "utf-8",
        "headerUnit": None,
        "estimatedUnit": "m",
        "layers": ["SITE", "BLDG"],
        "shapes": [shape("SITE", site), shape("BLDG", bldg)],
        "issues": {},
        "texts": [],
    }


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    expected = {}
    gen_plane_m(expected)
    gen_local_mm(expected)
    gen_jw_sjis(expected)
    gen_broken(expected)
    gen_units_unknown_m(expected)
    (OUT / "expected.json").write_text(json.dumps(expected, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
