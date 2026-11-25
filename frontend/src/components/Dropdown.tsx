import { ChevronDown } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * 收起时只显示当前值的小胶囊，点开出选项面板。点外面或按 Esc 关闭。
 * children 可以是函数，拿到 close() 在选完后关闭。
 */
export default function Dropdown({ label, value, children, width = 240, align = 'left', block, title, disabled }: {
  label?: string;
  value: ReactNode;
  children: ReactNode | ((close: () => void) => ReactNode);
  width?: number;
  align?: 'left' | 'right';
  block?: boolean;
  title?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<CSSProperties>();
  const [maxH, setMaxH] = useState(360);

  // 面板渲染到 body 并用 fixed 定位：放在带滚动/裁剪的侧栏里也不会被截断；下方放不下就翻到上方
  useLayoutEffect(() => {
    if (!open || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const h = popRef.current?.offsetHeight ?? 0;
    const below = window.innerHeight - r.bottom - 12;
    const up = h > below && r.top > below;
    const room = Math.max(120, (up ? r.top - 8 : below) - 6);
    const left = align === 'right' ? Math.max(8, r.right - width) : Math.min(Math.max(8, r.left), window.innerWidth - width - 8);
    setMaxH(Math.min(360, room));
    setPos({ position: 'fixed', zIndex: 1000, left, width, overflow: 'hidden', padding: 0, borderRadius: 14, ...(up ? { top: 'auto', bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }) });
  }, [open, width, align, children]);

  const close0 = () => setOpen(false);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current && !ref.current.contains(t) && !popRef.current?.contains(t)) setOpen(false);
    };
    const onScroll = (e: Event) => { if (!popRef.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close0);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close0);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const close = () => setOpen(false);

  return (
    <div ref={ref} style={{ position: 'relative', flex: block ? 1 : 'none', minWidth: 0 }}>
      <button className="pill" onClick={() => setOpen(!open)} aria-expanded={open} title={title} disabled={disabled}
        style={block ? { width: '100%' } : undefined}>
        {label && <span className="dim">{label}</span>}
        <span className="ellipsis" style={{ flex: block ? 1 : 'none', textAlign: 'left' }}>{value}</span>
        <ChevronDown size={14} className="dim" />
      </button>
      {open && createPortal(
        <div ref={popRef} className="popover panel" style={pos ?? { position: 'fixed', visibility: 'hidden', width }}>
          <div style={{ maxHeight: maxH, overflowY: 'auto', padding: 6, display: 'flex', flexDirection: 'column', gap: 2 }}>
            {typeof children === 'function' ? children(close) : children}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

/** 下拉面板里的一行选项 */
export function Option({ selected, disabled, onClick, children, hint }: {
  selected?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <button className={`option ${selected ? 'on' : ''}`} disabled={disabled} onClick={onClick}>
      <span style={{ display: 'block' }}>{children}</span>
      {hint && <span className="tiny dim" style={{ display: 'block', marginTop: 2 }}>{hint}</span>}
    </button>
  );
}
