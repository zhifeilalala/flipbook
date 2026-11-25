import { ChevronLeft, ChevronRight, Download, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { mediaUrl } from '../api/client';

/** 看大图 / 大视频。任何地方调 openViewer(...)，App 里挂一个 <ViewerHost /> 负责显示。 */
export interface ViewItem {
  url: string;
  kind: string;          // image / video
  name?: string;
  width?: number | null;
  height?: number | null;
}

export interface ViewAction {
  label: ReactNode;
  primary?: boolean;
  /** 返回 true 表示做完关掉查看器 */
  onClick: (item: ViewItem, index: number) => unknown;
}

interface ViewerState { items: ViewItem[]; index: number; actions?: ViewAction[] }

let listener: ((s: ViewerState | null) => void) | null = null;

export function openViewer(items: ViewItem[], index = 0, actions?: ViewAction[]) {
  const xs = items.filter((i) => i.url && (i.kind === 'image' || i.kind === 'video'));
  if (!xs.length) return;
  const at = Math.max(0, xs.indexOf(items[index]));
  listener?.({ items: xs, index: at, actions });
}

/** 资产 → 查看项 */
export const viewItem = (a: { url: string; kind: string; name?: string; width?: number | null; height?: number | null }): ViewItem =>
  ({ url: a.url, kind: a.kind, name: a.name, width: a.width, height: a.height });

export function ViewerHost() {
  const [state, setState] = useState<ViewerState | null>(null);
  useEffect(() => {
    listener = setState;
    return () => { listener = null; };
  }, []);

  const n = state?.items.length ?? 0;
  const go = (d: number) => setState((s) => (s ? { ...s, index: (s.index + d + s.items.length) % s.items.length } : s));

  useEffect(() => {
    if (!state) return;
    // 捕获阶段拦下，免得 Esc 把下面的弹窗也关了
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); setState(null); }
      else if (e.key === 'ArrowRight' && n > 1) { e.stopPropagation(); e.preventDefault(); go(1); }
      else if (e.key === 'ArrowLeft' && n > 1) { e.stopPropagation(); e.preventDefault(); go(-1); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [state, n]);

  if (!state) return null;
  const it = state.items[state.index];
  const src = mediaUrl(it.url);

  return createPortal(
    <div className="viewer" role="dialog" aria-label="查看大图" onMouseDown={(e) => e.target === e.currentTarget && setState(null)}>
      <div className="viewer-top row">
        <span className="small ellipsis grow" title={it.name}>
          {it.name}{it.width && it.height ? ` · ${it.width}×${it.height}` : ''}{n > 1 ? ` · ${state.index + 1} / ${n}` : ''}
        </span>
        {state.actions?.map((a, i) => (
          <button key={i} className={`btn sm ${a.primary ? 'primary' : ''}`}
            onClick={async () => { if ((await a.onClick(it, state.index)) === true) setState(null); }}>{a.label}</button>
        ))}
        <a className="btn sm" href={src} download={it.name} title="下载原文件"><Download size={14} /> 下载</a>
        <button className="icon-btn viewer-close" onClick={() => setState(null)} aria-label="关闭（Esc）" title="关闭（Esc）"><X size={18} /></button>
      </div>
      <div className="viewer-stage" onMouseDown={(e) => e.target === e.currentTarget && setState(null)}>
        {it.kind === 'video'
          ? <video key={src} src={src} controls autoPlay playsInline className="viewer-media" />
          : <img key={src} src={src} alt={it.name ?? ''} className="viewer-media" />}
      </div>
      {n > 1 && (
        <>
          <button className="viewer-nav left" onClick={() => go(-1)} aria-label="上一张（←）" title="上一张（←）"><ChevronLeft size={28} /></button>
          <button className="viewer-nav right" onClick={() => go(1)} aria-label="下一张（→）" title="下一张（→）"><ChevronRight size={28} /></button>
        </>
      )}
    </div>,
    document.body,
  );
}
