import { ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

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

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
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
      {open && (
        <div className="popover panel" style={{ width, [align]: 0 }}>
          {typeof children === 'function' ? children(close) : children}
        </div>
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
