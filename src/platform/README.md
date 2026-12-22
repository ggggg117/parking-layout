# 配信先ごとに替える部分（GitHub Pages 版 / GAS 版）

GitHub Pages 版は、ファイルを分けて配信する（`*.ts`）。Google Apps Script（GAS）の Web アプリ版は、
別のファイルを配信できないので、Worker とフォントをアプリの JavaScript の中に入れる（`*.gas.ts`）。

`vite build --mode gas`（`npm run build:gas`）のときだけ、`vite.config.ts` の別名（alias）で
`platform/searchWorker`・`platform/mapWorker`・`platform/pdfFont` の import を `xxx.gas` に替える。
2 つのファイルは同じ名前のものを export すること（ファイルを足したら、`vite.config.ts` の一覧にも足す）。
`target.ts` は替えない（`import.meta.env.MODE` で見分ける）。
