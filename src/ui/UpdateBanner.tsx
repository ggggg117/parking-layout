/** 新しい版が公開されたときの知らせ（画面の上。DECISIONS U-1） */

import { useUpdateStore } from './useUpdateCheck';

export function UpdateBanner() {
  const available = useUpdateStore((s) => s.available);
  const dismissed = useUpdateStore((s) => s.dismissed);
  const dismiss = useUpdateStore((s) => s.dismiss);
  if (available === null || available === dismissed) return null;
  return (
    <div className="update-banner" role="alert" data-testid="update-banner">
      <span>
        新しい版があります。再読み込みしてください。
        <span className="update-banner-note">
          再読み込みすると、保存していない入力は消えます（必要なら先に「6.
          出力・保存」でプロジェクトを保存してください）。
        </span>
      </span>
      <span className="row gap">
        <button
          type="button"
          className="small-btn primary"
          onClick={() => window.location.reload()}
        >
          再読み込み
        </button>
        <button type="button" className="small-btn" onClick={dismiss}>
          あとで
        </button>
      </span>
    </div>
  );
}
