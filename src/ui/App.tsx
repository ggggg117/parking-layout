/**
 * 画面全体：左に地図、右にパネル（入力 → 案の比較 → 集計 → 出力）、下に免責表示。
 * M2 までに「1. 敷地」と「2. 建物・出入口・除外エリア」を実装している。
 */

import { MapView } from './MapView';
import { SitePanel } from './SitePanel';
import { InputPanels } from './InputPanels';
import { Disclaimer } from './Disclaimer';

export function App() {
  return (
    <div className="app">
      <main className="main">
        <MapView />
        <aside className="panel" aria-label="入力パネル">
          <header className="panel-header">
            <h1>駐車場レイアウト自動設計</h1>
          </header>
          <SitePanel />
          <InputPanels />
          <section className="panel-section placeholder" aria-label="今後のマイルストーン">
            <h2>3. 案の比較・集計</h2>
            <p className="muted small">M3〜M4 で実装します。</p>
            <h2>4. 出力</h2>
            <p className="muted small">M5 で実装します。</p>
          </section>
        </aside>
      </main>
      <Disclaimer />
    </div>
  );
}
