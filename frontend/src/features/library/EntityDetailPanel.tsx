import { Check, Copy, Globe2, ImageOff, Info, Maximize2, MoreHorizontal, Plus, Sparkles, Star, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, mediaUrl } from '../../api/client';
import { useDeleteEntity, useSaveEntity, useSetEntityImages } from '../../api/library';
import type { Entity, EntityImage, EntityKind } from '../../api/types';
import Dialog from '../../components/Dialog';
import { Option } from '../../components/Dropdown';
import MediaThumb from '../../components/MediaThumb';
import { openViewer, viewItem } from '../../components/Viewer';
import { copyText } from '../home/shotlistPrompts';
import ImageGenDialog from '../imagegen/ImageGenDialog';
import { assetItem } from '../shots/materials';
import LibraryPicker from './LibraryPicker';
import { KIND_NAMES, ROLE_NAMES } from './names';

const SHEET_LABEL: Record<EntityKind, string> = { character: '角色版', location: '场景图', prop: '道具图', style: '风格图' };

/** 设定详情：名字、说明、一组设定图（每张标上正面 / 侧面…），第一张是主图（也当封面）。镜头引用这个设定时这些图都会发给模型。 */
export default function EntityDetailPanel({ id, projectId, onClose, onOpenAsset }: {
  id: string;
  projectId?: string;
  onClose: () => void;
  onOpenAsset: (assetId: string) => void;
}) {
  const q = useQuery({ queryKey: ['entities', 'one', id], queryFn: () => api<Entity>(`/entities/${id}`) });
  const shots = useQuery({
    queryKey: ['entity-shots', id],
    queryFn: () => api<{ shot_id: string; project_id: string; code: string; description: string; in_refs: boolean; named: boolean }[]>(`/entities/${id}/shots`),
  });
  const navigate = useNavigate();
  const save = useSaveEntity();
  const setImages = useSetEntityImages();
  const del = useDeleteEntity();
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [sheet, setSheet] = useState('');
  const [copied, setCopied] = useState(false);
  const [picking, setPicking] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [drag, setDrag] = useState<string | null>(null);
  const [error, setError] = useState('');

  const e = q.data;
  useEffect(() => {
    if (e) {
      setName(e.name);
      setDesc(e.description);
      setSheet(e.image_prompt ?? '');
    }
  }, [e?.id, e?.name, e?.description, e?.image_prompt]); // eslint-disable-line react-hooks/exhaustive-deps

  if (q.isLoading) return <div className="dim small">加载中…</div>;
  if (!e) return <div className="error-box">{q.error?.message ?? '找不到这个设定'}</div>;

  const patch = (body: Parameters<typeof save.mutate>[0]) =>
    save.mutateAsync({ id: e.id, ...body }).then(() => q.refetch()).catch((err) => setError(err.message));

  const writeImages = (imgs: EntityImage[]) =>
    setImages.mutateAsync({ id: e.id, images: imgs.map((i) => ({ asset_id: i.asset.id, role: i.role })) })
      .then(() => q.refetch()).catch((err) => setError(err.message));

  /** 把某张图挪到第一位，当主图 */
  const makeMain = (assetId: string) => {
    const img = e.images.find((x) => x.asset.id === assetId);
    if (!img) return;
    const rest = e.images.filter((x) => x.asset.id !== assetId).map((x) => (x.role === 'main' ? { ...x, role: 'other' } : x));
    return writeImages([{ ...img, role: 'main' }, ...rest]);
  };
  /** 看大图：所有设定图连着翻，大图上也能设为主图、打开文件详情 */
  const view = (i: number) => openViewer(e.images.map((x) => viewItem(x.asset)), i, [
    { label: <><Star size={14} /> 设为主图</>, onClick: (_, k) => (k === 0 ? true : Promise.resolve(makeMain(e.images[k].asset.id)).then(() => true)) },
    { label: <><Info size={14} /> 文件详情</>, onClick: (_, k) => { onOpenAsset(e.images[k].asset.id); return true; } },
  ]);

  const onDrop = (target: string) => {
    if (!drag || drag === target) return;
    const xs = [...e.images];
    const from = xs.findIndex((i) => i.asset.id === drag);
    const to = xs.findIndex((i) => i.asset.id === target);
    xs.splice(to, 0, xs.splice(from, 1)[0]);
    setDrag(null);
    writeImages(xs);
  };

  const main = e.images[0];
  const others = e.images.slice(1);
  const canGen = !!sheet.trim();

  return (
    <>
      {/* 名字 + 不常用的放进 ⋯ */}
      <div className="row" style={{ gap: 4 }}>
        <input className="ent-name grow" value={name} onChange={(ev) => setName(ev.target.value)} aria-label="名称"
          title={`提示词里写 @${e.name} 引用它`}
          onBlur={() => name.trim() && name !== e.name && patch({ name })}
          onKeyDown={(ev) => { if (ev.key === 'Enter') (ev.target as HTMLInputElement).blur(); }} />
        <MoreMenu>
          {(close) => (
            <>
              <div className="label" style={{ padding: '6px 10px 4px' }}>类型</div>
              <div className="option-grid" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}>
                {(['character', 'location', 'prop', 'style'] as EntityKind[]).map((k) => (
                  <Option key={k} selected={k === e.kind} onClick={() => { patch({ kind: k }); close(); }}>{KIND_NAMES[k]}</Option>
                ))}
              </div>
              {e.project_id ? (
                <Option onClick={() => { patch({ move_scope: true, project_id: null }); close(); }} hint="所有项目都能用">
                  <Globe2 size={14} style={{ verticalAlign: -2 }} /> 设为全局
                </Option>
              ) : (
                <Option disabled={!projectId} onClick={() => { patch({ move_scope: true, project_id: projectId }); close(); }}>移到当前项目</Option>
              )}
              <Option onClick={() => { setConfirmDel(true); close(); }}>
                <span style={{ color: 'var(--err)' }}><Trash2 size={14} style={{ verticalAlign: -2 }} /> 删除设定</span>
              </Option>
            </>
          )}
        </MoreMenu>
        <button className="icon-btn" aria-label="关闭详情" onClick={onClose}><X size={16} /></button>
      </div>
      <div className="tiny dim" style={{ marginTop: -10 }}>
        {KIND_NAMES[e.kind]}{e.project_id ? '' : ' · 全局'} · 提示词里写 <b>@{e.name}</b> 引用
      </div>

      {/* 主图：整宽，点开看大图 */}
      {main ? (
        <button className="zoomable ent-main" onClick={() => view(0)} title={`点击看大图\n${main.asset.name}`}>
          <img src={mediaUrl(main.asset.url)} alt={main.asset.name} />
          <span className="over-chip" style={{ position: 'absolute', left: 8, top: 8 }}><Star size={10} /> 主图</span>
          <span className="zoom-btn"><Maximize2 size={14} /></span>
        </button>
      ) : (
        <div className="ent-main empty col">
          <ImageOff size={22} />
          <span className="small">还没有设定图</span>
        </div>
      )}

      {/* 其它角度图 + 加图 */}
      <div className="ent-strip">
        {others.map((img, k) => (
          <div key={img.asset.id} className="ent-thumb" draggable onDragStart={() => setDrag(img.asset.id)}
            onDragOver={(ev) => ev.preventDefault()} onDrop={() => onDrop(img.asset.id)}>
            <button className="zoomable" onClick={() => view(k + 1)} title={`${ROLE_NAMES[img.role] ?? img.role} · 点击看大图`}>
              <MediaThumb kind="image" url={img.asset.thumb_url} alt={img.asset.name} ratio="1" rounded={8} />
            </button>
            <MoreMenu small>
              {(close) => (
                <>
                  <Option onClick={() => { makeMain(img.asset.id); close(); }}><Star size={13} style={{ verticalAlign: -2 }} /> 设为主图</Option>
                  <div className="label" style={{ padding: '6px 10px 4px' }}>标签</div>
                  <div className="option-grid" style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}>
                    {Object.entries(ROLE_NAMES).filter(([k2]) => k2 !== 'main').map(([k2, v]) => (
                      <Option key={k2} selected={k2 === img.role} onClick={() => {
                        writeImages(e.images.map((x) => (x.asset.id === img.asset.id ? { ...x, role: k2 } : x)));
                        close();
                      }}>{v}</Option>
                    ))}
                  </div>
                  <Option onClick={() => { writeImages(e.images.filter((x) => x.asset.id !== img.asset.id)); close(); }}>
                    <span style={{ color: 'var(--err)' }}>从设定里移除</span>
                  </Option>
                </>
              )}
            </MoreMenu>
          </div>
        ))}
        <button className="ent-thumb add" onClick={() => setPicking(true)} title="从素材库加图：三视图、不同角度、表情…">
          <Plus size={16} /><span className="tiny">加图</span>
        </button>
      </div>
      <button className="btn primary" style={{ justifyContent: 'center' }} onClick={() => setGenerating(true)} disabled={!canGen}
        title={canGen ? '按下面的提示词出图，挑一张用上' : `先在下面写好${SHEET_LABEL[e.kind]}提示词`}>
        <Sparkles size={16} /> AI 出图{canGen ? '' : `（先写${SHEET_LABEL[e.kind]}提示词）`}
      </button>

      {/* 提示词：随内容变高 */}
      <div className="col" style={{ gap: 6 }}>
        <div className="row">
          <span className="label grow">{SHEET_LABEL[e.kind]}提示词</span>
          <button className="icon-btn" style={{ width: 28, height: 28 }} disabled={!sheet.trim()} aria-label="复制提示词"
            title={copied ? '已复制' : '复制，拿去外部工具出图'}
            onClick={() => copyText(sheet).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); })}>
            {copied ? <Check size={14} /> : <Copy size={14} />}
          </button>
        </div>
        <textarea className="field ent-prompt" value={sheet} aria-label="设定图提示词"
          placeholder="出设定图用的完整描述。导入分镜时 AI 会一起写好；也可以自己写。"
          onChange={(ev) => setSheet(ev.target.value)} onBlur={() => sheet !== (e.image_prompt ?? '') && patch({ image_prompt: sheet })} />
      </div>

      {/* 说明：平时收起 */}
      <details className="ent-desc">
        <summary className="label">说明{e.description ? '' : '（空）'}</summary>
        <textarea className="field ent-prompt" value={desc} placeholder="外形、性格、服装要点…" aria-label="说明"
          onChange={(ev) => setDesc(ev.target.value)} onBlur={() => desc !== e.description && patch({ description: desc })} />
      </details>

      {/* 用到它的镜头 */}
      <div className="col" style={{ gap: 6 }}>
        <span className="label">用到它的镜头{shots.data ? ` · ${shots.data.length}` : ''}</span>
        {shots.data?.length ? (
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {shots.data.map((u) => (
              <button key={u.shot_id} className="chip ent-shot" onClick={() => navigate(`/projects/${u.project_id}?shot=${u.shot_id}`)}
                title={`${u.description}\n${u.in_refs ? '参考里放了它' : '分镜里写到了它'} · 点击去这个镜头`}>
                {u.code}
              </button>
            ))}
          </div>
        ) : (
          <span className="small dim">{shots.isLoading ? '…' : '还没有镜头用它'}</span>
        )}
      </div>
      {error && <div className="error-box">{error}</div>}

      {generating && (
        <ImageGenDialog projectId={e.project_id ?? projectId ?? null} title={`生成${SHEET_LABEL[e.kind]} · ${e.name}`}
          target={{ type: 'entity', entity_id: e.id }} aspect={e.kind === 'character' ? '16:9' : e.kind === 'prop' ? '1:1' : '16:9'}
          initialPrompt={sheet || e.description}
          promptSources={[{ label: `${SHEET_LABEL[e.kind]}提示词`, text: sheet }, { label: '说明', text: e.description }]}
          initialRefs={e.images.slice(0, 1).map((i) => assetItem(i.asset))}
          useLabel="用这张" usedIds={e.images.map((i) => i.asset.id)}
          onUse={(a) => {
            // 用这张 = 换成这张当主图；原来的主图从设定里拿掉（还在素材库里），其它角度图保留
            if (e.images[0]?.asset.id === a.id) return;
            const rest = e.images.slice(1).filter((i) => i.asset.id !== a.id);
            return writeImages([{ asset: a, role: 'main', order: 0 }, ...rest]);
          }}
          altLabel="再加一张" onAlt={(a) => {
            // 再加一张 = 主图不动，这张作为另一个角度 / 细节加在后面
            if (e.images.some((i) => i.asset.id === a.id)) return;
            return writeImages([...e.images, { asset: a, role: e.images.length === 0 ? 'main' : 'other', order: 0 }]);
          }}
          onClose={() => setGenerating(false)} />
      )}
      {picking && (
        <LibraryPicker projectId={e.project_id ?? projectId} allowEntities={false} kinds={['image']} title={`给「${e.name}」加图`}
          onClose={() => setPicking(false)}
          onPick={(ps) => {
            const have = new Set(e.images.map((i) => i.asset.id));
            const add = ps.flatMap((p) => (p.type === 'asset' && !have.has(p.asset.id) ? [p.asset] : []));
            writeImages([...e.images, ...add.map((a, i) => ({ asset: a, role: e.images.length + i === 0 ? 'main' : 'other', order: 0 }))]);
          }} />
      )}
      {confirmDel && (
        <Dialog title={`删除「${e.name}」？`} onClose={() => setConfirmDel(false)} width={420}>
          <div className="small" style={{ lineHeight: 1.7 }}>
            只删除这个设定。它的图片还留在素材库「图片」里；镜头参考里引用它的地方会一起移除。已经生成的 Take 不受影响。
          </div>
          <div className="row">
            <div className="spacer" />
            <button className="btn ghost" onClick={() => setConfirmDel(false)}>取消</button>
            <button className="btn primary" style={{ background: 'var(--err)' }}
              onClick={() => del.mutateAsync(e.id).then(onClose).catch((err) => setError(err.message))}>删除</button>
          </div>
        </Dialog>
      )}
    </>
  );
}

/** 小「⋯」菜单：点开一列选项，点外面关掉 */
function MoreMenu({ children, small }: { children: (close: () => void) => ReactNode; small?: boolean }) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const W = 220;
  const close = () => setPos(null);
  const toggle = () => {
    if (pos) return close();
    const r = btn.current!.getBoundingClientRect();
    // 浮在页面最上层，按按钮位置摆，靠右对齐；贴边时往里收，不会被面板裁掉
    setPos({ top: r.bottom + 4, left: Math.min(Math.max(8, r.right - W), window.innerWidth - W - 8) });
  };
  useEffect(() => {
    if (!pos) return;
    const down = (ev: MouseEvent) => {
      const t = ev.target as Node;
      if (!menu.current?.contains(t) && !btn.current?.contains(t)) close();
    };
    const key = (ev: KeyboardEvent) => { if (ev.key === 'Escape') close(); };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);   // 面板滚动时菜单会错位，直接收起
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [pos]);
  // 菜单比下面的空间高时，改成往上展开
  useEffect(() => {
    if (!pos || !menu.current) return;
    const h = menu.current.offsetHeight;
    if (pos.top + h > window.innerHeight - 8) {
      const r = btn.current!.getBoundingClientRect();
      setPos({ ...pos, top: Math.max(8, r.top - h - 4) });
    }
  }, [pos?.left]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className={small ? 'ent-more small' : 'ent-more'}>
      <button ref={btn} className="icon-btn" aria-label="更多" aria-expanded={!!pos} onClick={toggle}
        style={small ? { width: 24, height: 24, background: 'var(--chip-bg)', color: '#fff' } : undefined}>
        <MoreHorizontal size={small ? 14 : 18} />
      </button>
      {pos && createPortal(
        <div ref={menu} className="popover panel ent-menu" style={{ position: 'fixed', top: pos.top, left: pos.left, width: W }}>
          {children(close)}
        </div>,
        document.body,
      )}
    </div>
  );
}
