/**
 * PNG：地図のスクリーンショット（仕様 9）。
 *
 * 地図（WebGL の canvas。preserveDrawingBuffer: true）の上に、HTML で描いている文字
 * （辺の長さ・内角・面積・区画の番号・出入口の番号・縮尺）を描き足し、出典を右下に入れる。
 * 地図が idle になる（タイルを読み終える）のを待ってから写す（M0 設計レビュー 5.11）。
 */

import type { Map as MapLibreMap } from 'maplibre-gl';

/** 写す HTML の要素（地図のコンテナの中） */
export const PNG_OVERLAY_SELECTOR = '.map-label, .entrance-handle, .maplibregl-ctrl-scale';

/** タイルを待つ時間の上限 [ms]（つながらないときも写せるように） */
export const PNG_IDLE_TIMEOUT_MS = 5000;

/** 出典の文字の大きさ [CSS px]・余白 [CSS px] */
const ATTRIBUTION_FONT_PX = 11;
const ATTRIBUTION_PAD_PX = 4;

export interface OverlayBox {
  /** 地図のコンテナの左上からの位置と大きさ [CSS px] */
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  /** CSS px の大きさ */
  fontPx: number;
  fontFamily: string;
  fontWeight: string;
  color: string;
  background: string;
  /** 枠の太さ [CSS px]（上・右・下・左）と色 */
  border: readonly [number, number, number, number];
  borderColor: string;
  radiusPx: number;
  paddingLeftPx: number;
  /** 文字を中央に置く（円の印）。false なら左の余白から */
  center: boolean;
  opacity: number;
  /** 文字のふち取り（text-shadow がある：内角のラベル） */
  halo: boolean;
}

function px(v: string): number {
  const n = Number.parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

/** border-radius（"4px"・"50%"）を px に */
export function radiusToPx(v: string, w: number, h: number): number {
  const t = v.trim().split(/\s+/)[0] ?? '';
  if (t.endsWith('%')) return (Math.min(w, h) * px(t)) / 100;
  return px(t);
}

function transparent(color: string): boolean {
  return color === 'transparent' || /rgba?\(.*,\s*0\)$/.test(color) || /\/\s*0\)$/.test(color);
}

/** コンテナの中の、見えている文字の要素 */
export function overlayBoxes(container: HTMLElement): OverlayBox[] {
  const base = container.getBoundingClientRect();
  const out: OverlayBox[] = [];
  for (const el of Array.from(container.querySelectorAll<HTMLElement>(PNG_OVERLAY_SELECTOR))) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const x = r.left - base.left;
    const y = r.top - base.top;
    if (x + r.width < 0 || y + r.height < 0 || x > base.width || y > base.height) continue;
    let opacity = px(cs.opacity) || 0;
    const parent = el.parentElement;
    if (parent && parent !== container) opacity *= px(getComputedStyle(parent).opacity) || 0;
    if (opacity <= 0) continue;
    out.push({
      x,
      y,
      w: r.width,
      h: r.height,
      text: el.textContent ?? '',
      fontPx: px(cs.fontSize),
      fontFamily: cs.fontFamily,
      fontWeight: cs.fontWeight,
      color: cs.color,
      background: cs.backgroundColor,
      border: [
        px(cs.borderTopWidth),
        px(cs.borderRightWidth),
        px(cs.borderBottomWidth),
        px(cs.borderLeftWidth),
      ],
      borderColor: cs.borderLeftColor,
      radiusPx: radiusToPx(cs.borderTopLeftRadius, r.width, r.height),
      paddingLeftPx: px(cs.paddingLeft),
      center: cs.textAlign === 'center' || cs.justifyContent === 'center',
      opacity,
      halo: cs.textShadow !== '' && cs.textShadow !== 'none',
    });
  }
  return out;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** 文字の要素を描く（s：CSS px → canvas の px） */
export function drawOverlayBoxes(
  ctx: CanvasRenderingContext2D,
  boxes: readonly OverlayBox[],
  s: number,
): void {
  for (const b of boxes) {
    ctx.save();
    ctx.globalAlpha = b.opacity;
    const x = b.x * s;
    const y = b.y * s;
    const w = b.w * s;
    const h = b.h * s;
    const [bt, br, bb, bl] = b.border;
    const uniform = bt === br && br === bb && bb === bl;
    if (!transparent(b.background)) {
      ctx.fillStyle = b.background;
      roundRect(ctx, x, y, w, h, b.radiusPx * s);
      ctx.fill();
    }
    if (!transparent(b.borderColor)) {
      if (uniform && bt > 0) {
        // 枠の線は内側に描く（CSS の border と同じ大きさ）
        const lw = bt * s;
        ctx.strokeStyle = b.borderColor;
        ctx.lineWidth = lw;
        roundRect(
          ctx,
          x + lw / 2,
          y + lw / 2,
          w - lw,
          h - lw,
          Math.max(0, b.radiusPx * s - lw / 2),
        );
        ctx.stroke();
      } else if (!uniform) {
        // 縮尺の表示など、辺ごとに太さの違う枠（角の丸めはない）
        ctx.fillStyle = b.borderColor;
        if (bt > 0) ctx.fillRect(x, y, w, bt * s);
        if (bb > 0) ctx.fillRect(x, y + h - bb * s, w, bb * s);
        if (bl > 0) ctx.fillRect(x, y, bl * s, h);
        if (br > 0) ctx.fillRect(x + w - br * s, y, br * s, h);
      }
    }
    if (b.text !== '') {
      ctx.font = `${b.fontWeight} ${b.fontPx * s}px ${b.fontFamily}`;
      ctx.textBaseline = 'middle';
      const cy = y + (bt * s + h - bb * s) / 2;
      const inner = w - (bl + br) * s;
      const tx = b.center
        ? x + bl * s + (inner - ctx.measureText(b.text).width) / 2
        : x + bl * s + b.paddingLeftPx * s;
      ctx.textAlign = 'left';
      if (b.halo) {
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 3 * s;
        ctx.lineJoin = 'round';
        ctx.strokeText(b.text, tx, cy);
      }
      ctx.fillStyle = b.color;
      ctx.fillText(b.text, tx, cy);
    }
    ctx.restore();
  }
}

/** 出典を右下に描く */
export function drawAttribution(
  ctx: CanvasRenderingContext2D,
  text: string,
  width: number,
  height: number,
  s: number,
  fontFamily: string,
): void {
  ctx.save();
  ctx.font = `${ATTRIBUTION_FONT_PX * s}px ${fontFamily}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const pad = ATTRIBUTION_PAD_PX * s;
  const tw = ctx.measureText(text).width;
  const bw = tw + pad * 2;
  const bh = ATTRIBUTION_FONT_PX * s + pad * 2;
  ctx.fillStyle = 'rgb(255 255 255 / 85%)';
  ctx.fillRect(width - bw, height - bh, bw, bh);
  ctx.fillStyle = '#212529';
  ctx.fillText(text, width - bw + pad, height - bh / 2);
  ctx.restore();
}

/** 地図が idle になるのを待つ（上限 timeoutMs） */
function waitIdle(map: MapLibreMap, timeoutMs: number): Promise<void> {
  if (map.loaded() && map.areTilesLoaded()) return Promise.resolve();
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      map.off('idle', done);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    map.on('idle', done);
  });
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error('PNG を作れませんでした'));
    }, 'image/png');
  });
}

/** 地図を PNG にする（大きさは画面の地図の大きさ × 端末の画素の比） */
export async function captureMapPng(
  map: MapLibreMap,
  opts: { attribution: string; timeoutMs?: number },
): Promise<Blob> {
  await waitIdle(map, opts.timeoutMs ?? PNG_IDLE_TIMEOUT_MS);
  const src = map.getCanvas();
  const container = map.getContainer();
  const out = document.createElement('canvas');
  out.width = src.width;
  out.height = src.height;
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('PNG を作れませんでした（canvas が使えません）');
  const cssWidth = container.clientWidth || src.width;
  const s = src.width / cssWidth;
  ctx.drawImage(src, 0, 0);
  drawOverlayBoxes(ctx, overlayBoxes(container), s);
  drawAttribution(
    ctx,
    opts.attribution,
    out.width,
    out.height,
    s,
    getComputedStyle(container).fontFamily || 'sans-serif',
  );
  return canvasToBlob(out);
}
