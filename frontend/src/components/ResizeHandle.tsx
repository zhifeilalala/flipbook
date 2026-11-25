import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { platform } from '../platform';

/**
 * 面板边缘的拖动条（像剪辑软件那样调宽窄）。宽度写在 :root 的 CSS 变量里，并记住。
 * 有最小 / 最大宽度，且保证中间区域至少留 MAIN_MIN；双击恢复默认。
 */
const MAIN_MIN = 440;
const CHROME = 56 + 12 * 4 + 24;    // 图标栏 + 间距 + 外边距

export interface PanelSpec {
  cssVar: string;      // --ws-list-w
  storeKey: string;
  def: number;
  min: number;
  max: number;
}

export const LIST_PANEL: PanelSpec = { cssVar: '--ws-list-w', storeKey: 'panel:list', def: 280, min: 220, max: 480 };
export const SIDE_PANEL: PanelSpec = { cssVar: '--ws-side-w', storeKey: 'panel:side', def: 340, min: 290, max: 520 };
const ALL = [LIST_PANEL, SIDE_PANEL];

const read = (v: string) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(v)) || 0;
const write = (p: PanelSpec, w: number) => document.documentElement.style.setProperty(p.cssVar, `${Math.round(w)}px`);

function clamp(p: PanelSpec, w: number): number {
  const others = ALL.filter((x) => x !== p).reduce((n, x) => n + (read(x.cssVar) || x.def), 0);
  const room = window.innerWidth - CHROME - others - MAIN_MIN;
  return Math.max(p.min, Math.min(p.max, room, w));
}

/** 进入工作台时把记住的宽度设上 */
export function useRestorePanels() {
  useEffect(() => {
    for (const p of ALL) {
      write(p, p.def);
      platform.store.get(p.storeKey).then((v) => v && write(p, clamp(p, Number(v))));
    }
  }, []);
}

export default function ResizeHandle({ panel, edge, label }: { panel: PanelSpec; edge: 'left' | 'right'; label: string }) {
  const drag = useRef<{ x: number; w: number } | null>(null);

  const set = (w: number) => {
    const v = clamp(panel, w);
    write(panel, v);
    return v;
  };
  const save = () => platform.store.set(panel.storeKey, String(read(panel.cssVar)));

  const down = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, w: read(panel.cssVar) || panel.def };
    document.body.classList.add('resizing');
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const dx = e.clientX - drag.current.x;
    set(drag.current.w + (edge === 'right' ? dx : -dx));
  };
  const up = () => {
    if (!drag.current) return;
    drag.current = null;
    document.body.classList.remove('resizing');
    save();
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 16;
    const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    set((read(panel.cssVar) || panel.def) + (edge === 'right' ? dir : -dir) * step);
    save();
  };

  return (
    <div className={`resize-handle ${edge}`} role="separator" aria-orientation="vertical" aria-label={label} tabIndex={0}
      title="拖动调整宽度，双击恢复默认"
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key}
      onDoubleClick={() => { set(panel.def); save(); }} />
  );
}
