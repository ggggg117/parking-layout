/**
 * 数値の入力欄。入力中だけ文字列の下書きを持ち、Enter またはフォーカスが外れたときに確定する。
 * 確定に失敗したら（onCommit が false を返したら）元の値の表示に戻る。Esc で取り消し。
 */

import { useRef, useState } from 'react';

interface Props {
  value: number;
  digits: number;
  /** 確定した値を受け取る。受け付けなかった場合は false を返す */
  onCommit: (v: number) => boolean;
  ariaLabel: string;
  min?: number;
  className?: string;
}

export function NumberField({ value, digits, onCommit, ariaLabel, min, className }: Props) {
  // null のときは入力中ではない（value から表示する）
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);

  const commit = () => {
    const text = draft;
    setDraft(null);
    if (cancelled.current || text === null) {
      cancelled.current = false;
      return;
    }
    const v = Number(text);
    if (text.trim() === '' || !Number.isFinite(v) || (min !== undefined && v < min)) return;
    onCommit(v);
  };

  return (
    <input
      className={`num ${className ?? ''}`}
      type="text"
      inputMode="decimal"
      aria-label={ariaLabel}
      value={draft ?? value.toFixed(digits)}
      onFocus={() => setDraft(value.toFixed(digits))}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          cancelled.current = true;
          e.currentTarget.blur();
        }
      }}
    />
  );
}
