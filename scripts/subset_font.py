"""PDF の出力に使う日本語フォント（Noto Sans JP）のサブセットを作る開発用スクリプト。

jsPDF の標準フォントは日本語を出せないため、Noto Sans JP（SIL OFL 1.1）を同梱する（設計書 §8 R8）。
全体は約 5.7 MB あるので、次の文字だけに絞る：
    - src/ の .ts・.tsx に書かれている ASCII 以外の文字（画面と PDF の文言・警告の文）
    - ASCII の印字可能な文字、ひらがな・カタカナ、CJK の記号と句読点、全角の英数字と記号
src/ に新しい文字を書いたら、このスクリプトを実行し直す（tests/unit/pdfFont.test.ts が足りない文字を知らせる）。

元のフォント：npm の @expo-google-fonts/noto-sans-jp 0.4.4 の NotoSansJP_400Regular.ttf
（Noto Sans JP 2.004、TrueType のアウトライン）。

使い方:
    python3 -m venv /path/to/venv && /path/to/venv/bin/pip install fonttools
    npm pack @expo-google-fonts/noto-sans-jp@0.4.4 && tar xzf expo-google-fonts-noto-sans-jp-0.4.4.tgz
    /path/to/venv/bin/python scripts/subset_font.py package/400Regular/NotoSansJP_400Regular.ttf
"""

import pathlib
import sys

from fontTools import subset
from fontTools.ttLib import TTFont

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "fonts" / "NotoSansJP-Regular-subset.ttf"

RANGES = (
    (0x0020, 0x007E),  # ASCII
    (0x00A0, 0x00FF),  # Latin-1（°・× など）
    (0x2010, 0x2027),  # 一般句読点（‐ – — ‘ ’ “ ” … など）
    (0x2190, 0x21FF),  # 矢印
    (0x2460, 0x24FF),  # 囲み英数字
    (0x25A0, 0x25FF),  # 幾何学模様（■ □ ▲ など）
    (0x3000, 0x303F),  # CJK の記号と句読点
    (0x3040, 0x309F),  # ひらがな
    (0x30A0, 0x30FF),  # カタカナ
    (0x3300, 0x33FF),  # CJK 互換用文字（㎡ など）
    (0xFF01, 0xFF5E),  # 全角の英数字と記号
)


def source_chars() -> set[str]:
    chars: set[str] = set()
    for path in sorted((ROOT / "src").rglob("*")):
        if path.suffix in (".ts", ".tsx"):
            chars.update(c for c in path.read_text(encoding="utf-8") if ord(c) > 0x7E)
    return chars


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit("usage: subset_font.py NotoSansJP_400Regular.ttf")
    src = pathlib.Path(sys.argv[1])
    cmap = TTFont(src)["cmap"].getBestCmap()
    unicodes = {cp for lo, hi in RANGES for cp in range(lo, hi + 1)}
    unicodes |= {ord(c) for c in source_chars()}
    missing = sorted(chr(cp) for cp in unicodes if cp not in cmap and ord(" ") <= cp)
    unicodes = {cp for cp in unicodes if cp in cmap}

    options = subset.Options()
    options.layout_features = ["kern", "palt", "vert"]
    options.name_IDs = ["*"]
    options.name_languages = ["*"]
    options.notdef_outline = True
    options.hinting = False
    font = TTFont(src)
    sub = subset.Subsetter(options)
    sub.populate(unicodes=unicodes)
    sub.subset(font)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    font.save(OUT)
    print(f"{OUT.relative_to(ROOT)}: {len(unicodes)} chars, {OUT.stat().st_size:,} bytes")
    if missing:
        print("フォントにない文字（範囲の空き番号を除く）:", "".join(c for c in missing if not c.isspace())[:200])


if __name__ == "__main__":
    main()
