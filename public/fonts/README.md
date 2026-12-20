# フォント

- `NotoSansJP-Regular-subset.ttf`：PDF の出力に使う日本語フォント。Noto Sans JP 2.004（Regular）の
  サブセット。元のファイルは npm の `@expo-google-fonts/noto-sans-jp` 0.4.4 の
  `400Regular/NotoSansJP_400Regular.ttf`。`scripts/subset_font.py` で、`src/` に書いた文字と、
  ASCII・かな・よく使う記号だけに絞っている（約 5.7 MB → 約 0.5 MB）。PDF を出力するときだけ読み込む。
- ライセンス：SIL Open Font License 1.1（`OFL.txt`）。著作権は Adobe（Reserved Font Name は「Source」）。
