import { AtSign } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import MediaThumb from '../../components/MediaThumb';
import { previewPrompt, type Label } from './materials';

type Labels = Map<string, Label>;

/**
 * 多行提示词。输入 @ 弹出当前参考素材，选中后插入 @[素材名]；
 * 发送给模型前，后端会换成「图1」这样的叫法，下方预览显示换完的样子。
 */
export default function PromptEditor({ value, onChange, onBlur, onSubmit, labels, placeholder }: {
  value: string;
  onChange: (v: string) => void;
  onBlur?: () => void;
  onSubmit?: () => void;
  labels: Labels;
  placeholder?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [menu, setMenu] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);

  // 跟着内容自动长高（3 到 12 行）
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 72), 280)}px`;
  }, [value]);

  const items = useMemo(() => {
    const all = [...labels.values()];
    const q = menu?.query.toLowerCase() ?? '';
    return q ? all.filter(({ label, mention, ref }) => label.toLowerCase().includes(q) || mention.toLowerCase().includes(q) || ref.name.toLowerCase().includes(q)) : all;
  }, [labels, menu]);

  const detect = (text: string, caret: number) => {
    const m = /@([^\s@[\]]*)$/.exec(text.slice(0, caret));
    if (m) {
      setMenu({ start: caret - m[0].length, query: m[1] });
      setActive(0);
    } else {
      setMenu(null);
    }
  };

  const insert = (it: Label) => {
    const el = ref.current;
    if (!el || !menu) return;
    const caret = el.selectionStart;
    const token = `@[${it.mention}] `;
    const next = value.slice(0, menu.start) + token + value.slice(caret);
    onChange(next);
    setMenu(null);
    requestAnimationFrame(() => {
      el.focus();
      const pos = menu.start + token.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const openMenu = () => {
    const el = ref.current;
    if (!el) return;
    // 没点进输入框时插在末尾，而不是开头
    const caret = document.activeElement === el ? el.selectionStart : value.length;
    const next = value.slice(0, caret) + '@' + value.slice(caret);
    onChange(next);
    setMenu({ start: caret, query: '' });
    setActive(0);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(caret + 1, caret + 1);
    });
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (menu && items.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => (i + 1) % items.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => (i - 1 + items.length) % items.length); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); insert(items[active]); return; }
    }
    if (e.key === 'Escape') setMenu(null);
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); onSubmit?.(); }
  };

  const preview = value.includes('@[') ? previewPrompt(value, labels) : '';

  return (
    <div className="col" style={{ gap: 6, position: 'relative' }}>
      <textarea
        ref={ref}
        className="prompt-input"
        aria-label="提示词"
        value={value}
        placeholder={placeholder}
        onChange={(e) => { onChange(e.target.value); detect(e.target.value, e.target.selectionStart); }}
        onKeyDown={onKey}
        onClick={(e) => detect(value, e.currentTarget.selectionStart)}
        onBlur={() => { setTimeout(() => setMenu(null), 150); onBlur?.(); }}
      />
      {menu && (
        <div className="popover panel" style={{ top: 'auto', bottom: '100%', marginBottom: 6, left: 0, width: 300 }}>
          {items.length === 0 ? (
            <div className="small dim" style={{ padding: 10 }}>
              {labels.size ? '没有匹配的素材' : '还没有参考素材，先在右侧「参考素材」里上传'}
            </div>
          ) : (
            items.map((it, i) => (
              <button key={it.key} className={`option ${i === active ? 'on' : ''}`} style={{ display: 'flex', alignItems: 'center', gap: 10 }}
                onMouseDown={(e) => { e.preventDefault(); insert(it); }} onMouseEnter={() => setActive(i)}>
                <MediaThumb kind={it.ref.type === 'entity' ? 'image' : it.ref.kind} url={it.ref.thumb_url} size={36} rounded={8} />
                <span className="grow ellipsis">{it.mention}{it.ref.type === 'entity' && <span className="tiny dim"> · 设定</span>}</span>
                <span className="tiny dim" style={{ flex: 'none' }}>{it.label}</span>
              </button>
            ))
          )}
        </div>
      )}
      <div className="row tiny dim" style={{ gap: 8 }}>
        <button className="btn sm ghost" style={{ height: 26, padding: '0 8px' }} onMouseDown={(e) => e.preventDefault()} onClick={openMenu}>
          <AtSign size={13} /> 引用素材
        </button>
        {preview ? (
          <span className="ellipsis grow" title={preview}>发送时：{preview}</span>
        ) : (
          <span className="grow">输入 @ 引用参考素材 · Ctrl / ⌘ + Enter 生成</span>
        )}
      </div>
    </div>
  );
}
