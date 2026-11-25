import { Copy, Globe2, Info, Plus, Sparkles, Star, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { useDeleteEntity, useSaveEntity, useSetEntityImages } from '../../api/library';
import type { Entity, EntityImage, EntityKind } from '../../api/types';
import Dialog from '../../components/Dialog';
import Dropdown, { Option } from '../../components/Dropdown';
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

  return (
    <>
      <div className="row">
        <span className="label grow">{KIND_NAMES[e.kind]}设定 · v{e.version}</span>
        <button className="icon-btn" aria-label="关闭详情" onClick={onClose}><X size={16} /></button>
      </div>

      <input className="field" value={name} onChange={(ev) => setName(ev.target.value)} aria-label="名称"
        onBlur={() => name.trim() && name !== e.name && patch({ name })} style={{ fontSize: 18, fontWeight: 600 }} />
      <div className="tiny dim" style={{ marginTop: -8, lineHeight: 1.6 }}>
        提示词里写 <b>@{e.name}</b>；分镜里写到同名的角色、场景、道具，镜头里会提示带入。
      </div>

      <div className="row" style={{ gap: 8 }}>
        <Dropdown value={KIND_NAMES[e.kind]} width={180}>
          {(close) => (['character', 'location', 'style', 'prop'] as EntityKind[]).map((k) => (
            <Option key={k} selected={k === e.kind} onClick={() => { patch({ kind: k }); close(); }}>{KIND_NAMES[k]}</Option>
          ))}
        </Dropdown>
        {e.project_id ? (
          <button className="btn ghost" onClick={() => patch({ move_scope: true, project_id: null })} title="所有项目都能用">
            <Globe2 size={16} /> 设为全局
          </button>
        ) : (
          <button className="btn ghost" disabled={!projectId} onClick={() => patch({ move_scope: true, project_id: projectId })}>
            移到当前项目
          </button>
        )}
      </div>

      <textarea className="field" rows={3} value={desc} placeholder="说明（可选）：外形、性格、服装要点…" aria-label="说明"
        onChange={(ev) => setDesc(ev.target.value)} onBlur={() => desc !== e.description && patch({ description: desc })}
        style={{ resize: 'vertical', lineHeight: 1.6 }} />

      <div className="row">
        <span className="label grow">{SHEET_LABEL[e.kind]}提示词</span>
        <button className="btn ghost" style={{ height: 28, padding: '0 10px', fontSize: 13 }} disabled={!sheet.trim()}
          onClick={() => copyText(sheet).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); })}>
          <Copy size={13} /> {copied ? '已复制' : '复制'}
        </button>
        <button className="btn ghost" style={{ height: 28, padding: '0 10px', fontSize: 13, color: sheet.trim() ? 'var(--acc)' : undefined }}
          onClick={() => setGenerating(true)} disabled={!sheet.trim()}
          title={sheet.trim() ? '用出图模型按这段提示词生成设定图，挑好的用上' : `先在下面写好${SHEET_LABEL[e.kind]}提示词，再 AI 出图`}>
          <Sparkles size={13} /> AI 生成
        </button>
      </div>
      <textarea className="field" rows={4} value={sheet} aria-label="设定图提示词"
        placeholder="写好后点上面的「AI 生成」出图，或复制到外部工具生成、用下面的「加图」放进来。导入分镜时 AI 会一起写好。"
        onChange={(ev) => setSheet(ev.target.value)} onBlur={() => sheet !== (e.image_prompt ?? '') && patch({ image_prompt: sheet })}
        style={{ resize: 'vertical', lineHeight: 1.6 }} />

      <div className="row">
        <span className="label grow" title="镜头里引用这个设定时，这些图都会作为参考发给模型。第一张是主图，也当封面。">
          设定图 {e.images.length} 张 · 第一张是主图，拖动排序
        </span>
        <button className="btn ghost" style={{ height: 30, padding: '0 10px', fontSize: 13 }} onClick={() => setPicking(true)}>
          <Plus size={14} /> 加图
        </button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8 }}>
        {e.images.map((img, i) => (
          <div key={img.asset.id} className="col" style={{ gap: 4 }} draggable onDragStart={() => setDrag(img.asset.id)}
            onDragOver={(ev) => ev.preventDefault()} onDrop={() => onDrop(img.asset.id)}>
            <div style={{ position: 'relative', cursor: 'grab' }}>
              <button className="zoomable" onClick={() => view(i)} title={`点击看大图
${img.asset.name}`}>
                <MediaThumb kind="image" url={img.asset.thumb_url} alt={img.asset.name} rounded={10} />
              </button>
              {i === 0
                ? <span className="over-chip" style={{ position: 'absolute', left: 6, top: 6 }}><Star size={10} /> 主图</span>
                : <button className="over-chip set-main" style={{ position: 'absolute', left: 6, top: 6 }} onClick={() => makeMain(img.asset.id)}
                    title="挪到第一位当主图">设为主图</button>}
              <button className="icon-btn" aria-label={`从设定里移除 ${img.asset.name}`}
                onClick={() => writeImages(e.images.filter((x) => x.asset.id !== img.asset.id))}
                style={{ position: 'absolute', right: 4, top: 4, width: 22, height: 22, background: 'var(--chip-bg)', color: '#fff' }}>
                <X size={12} />
              </button>
            </div>
            <Dropdown value={ROLE_NAMES[img.role] ?? img.role} width={200}>
              {(close) => (
                <div className="option-grid" style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}>
                  {Object.entries(ROLE_NAMES).map(([k, v]) => (
                    <Option key={k} selected={k === img.role} onClick={() => {
                      writeImages(e.images.map((x) => (x.asset.id === img.asset.id ? { ...x, role: k } : x)));
                      close();
                    }}>{v}</Option>
                  ))}
                </div>
              )}
            </Dropdown>
          </div>
        ))}
        {e.images.length === 0 && (
          <button onClick={() => setPicking(true)} className="col"
            style={{ gridColumn: '1 / -1', padding: 24, borderRadius: 12, border: '1px dashed var(--line)', color: 'var(--dim)', alignItems: 'center', gap: 6 }}>
            <Plus size={18} /><span className="small">加图：三视图、不同角度、表情…</span>
          </button>
        )}
      </div>

      <div className="small dim">{e.shot_count ? `${e.shot_count} 个镜头用到了它` : '还没有镜头用它'}</div>
      {error && <div className="error-box">{error}</div>}

      <button className="btn ghost" style={{ color: 'var(--err)', alignSelf: 'flex-start' }} onClick={() => setConfirmDel(true)}>
        <Trash2 size={16} /> 删除设定
      </button>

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
