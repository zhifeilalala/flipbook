import { ArrowUpRight, Globe2, Maximize2, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { mediaUrl } from '../../api/client';
import { useAssetDetail, useDeleteAsset, useEntities, useSaveEntity, useSetEntityImages, useUpdateAsset } from '../../api/library';
import type { Entity, EntityKind, UsageItem } from '../../api/types';
import Dialog from '../../components/Dialog';
import Dropdown, { Option } from '../../components/Dropdown';
import MediaThumb from '../../components/MediaThumb';
import { openViewer, viewItem } from '../../components/Viewer';
import { formatDuration } from '../../lib/format';
import { KIND_NAMES, ROLE_NAMES } from './names';

const size = (b: number) => (b > 1 << 20 ? `${(b / (1 << 20)).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

/** 单个文件：预览、改名、加入设定、来历（谁生成的、用了哪些参考、被哪些镜头用了）。 */
export default function AssetDetailPanel({ id, projectId, onClose, onOpenEntity }: {
  id: string;
  projectId?: string;
  onClose: () => void;
  onOpenEntity: (entityId: string) => void;
}) {
  const d = useAssetDetail(id);
  const update = useUpdateAsset();
  const del = useDeleteAsset();
  const saveEntity = useSaveEntity();
  const setImages = useSetEntityImages();
  const entities = useEntities({ projectId, scope: 'all' });
  const [name, setName] = useState('');
  const [confirmDel, setConfirmDel] = useState(false);
  const [error, setError] = useState('');

  const a = d.data?.asset;
  useEffect(() => { if (a) setName(a.name); }, [a?.id, a?.name]); // eslint-disable-line react-hooks/exhaustive-deps

  if (d.isLoading) return <div className="dim small">加载中…</div>;
  if (!d.data || !a) return <div className="error-box">{d.error?.message ?? '找不到这个文件'}</div>;
  const detail = d.data;

  const fail = (err: Error) => setError(err.message);
  const addTo = async (e: Entity) => {
    setError('');
    const imgs = e.images.map((i) => ({ asset_id: i.asset.id, role: i.role }));
    if (imgs.some((i) => i.asset_id === a.id)) return;
    await setImages.mutateAsync({ id: e.id, images: [...imgs, { asset_id: a.id, role: imgs.length ? 'other' : 'main' }] }).catch(fail);
  };
  const newEntityWith = async (kind: EntityKind) => {
    setError('');
    try {
      const e = await saveEntity.mutateAsync({ kind, name: a.name.replace(/\.[^.]+$/, ''), project_id: a.project_id });
      await setImages.mutateAsync({ id: e.id, images: [{ asset_id: a.id, role: 'main' }] });
      onOpenEntity(e.id);
    } catch (err) {
      fail(err as Error);
    }
  };

  const meta = [
    KIND_NAMES[a.kind],
    a.width && a.height ? `${a.width}×${a.height}` : '',
    a.duration ? formatDuration(a.duration) : '',
    size(a.size),
    a.source === 'generated' ? '生成' : a.source === 'frame' ? '截帧' : '上传',
    a.project_id ? '' : '全局',
  ].filter(Boolean).join(' · ');

  return (
    <>
      <div className="row">
        <span className="label grow">文件</span>
        <button className="icon-btn" aria-label="关闭详情" onClick={onClose}><X size={16} /></button>
      </div>

      <div style={{ borderRadius: 12, overflow: 'hidden', background: 'var(--in)' }}>
        {a.kind === 'image' && (
          <button className="zoomable" onClick={() => openViewer([viewItem(a)])} title="看大图">
            <img src={mediaUrl(a.url)} alt={a.name} style={{ width: '100%', display: 'block' }} />
            <span className="zoom-btn"><Maximize2 size={14} /></span>
          </button>
        )}
        {a.kind === 'video' && (
          <div className="zoomable" style={{ cursor: 'default' }}>
            <video src={mediaUrl(a.url)} poster={mediaUrl(a.thumb_url)} controls style={{ width: '100%', display: 'block' }} />
            <button className="zoom-btn" onClick={() => openViewer([viewItem(a)])} title="放大播放" aria-label="放大播放"><Maximize2 size={14} /></button>
          </div>
        )}
        {a.kind === 'audio' && <audio src={mediaUrl(a.url)} controls style={{ width: '100%', display: 'block', padding: 8 }} />}
        {a.kind === 'doc' && <a href={mediaUrl(a.url)} target="_blank" rel="noreferrer" className="row small" style={{ padding: 14, gap: 6 }}>打开文档 <ArrowUpRight size={14} /></a>}
      </div>

      <input className="field" value={name} aria-label="文件名" onChange={(e) => setName(e.target.value)}
        onBlur={() => name.trim() && name !== a.name && update.mutateAsync({ id: a.id, name }).catch(fail)} style={{ fontWeight: 500 }} />
      <div className="tiny dim" style={{ marginTop: -8 }}>{meta}</div>

      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {a.kind === 'image' && (
          <Dropdown value="加入设定" width={260}>
            {(close) => (
              <>
                {(['character', 'location', 'style', 'prop'] as EntityKind[]).map((k) => (
                  <Option key={k} onClick={() => { newEntityWith(k); close(); }}><Plus size={12} /> 新建{KIND_NAMES[k]}</Option>
                ))}
                {entities.data?.filter((e) => !detail.entities.some((x) => x.id === e.id)).map((e) => (
                  <Option key={e.id} onClick={() => { addTo(e); close(); }} hint={KIND_NAMES[e.kind]}>{e.name}</Option>
                ))}
              </>
            )}
          </Dropdown>
        )}
        {a.project_id ? (
          <button className="btn ghost" onClick={() => update.mutateAsync({ id: a.id, move_scope: true, project_id: null }).catch(fail)}>
            <Globe2 size={16} /> 设为全局
          </button>
        ) : projectId && (
          <button className="btn ghost" onClick={() => update.mutateAsync({ id: a.id, move_scope: true, project_id: projectId }).catch(fail)}>移到当前项目</button>
        )}
      </div>

      {detail.entities.length > 0 && (
        <Section title="属于设定">
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {detail.entities.map((e) => (
              <button key={e.id} className="chip" onClick={() => onOpenEntity(e.id)}>
                {e.name} · {ROLE_NAMES[e.role] ?? e.role}
              </button>
            ))}
          </div>
        </Section>
      )}

      {detail.generated_by && (
        <Section title="来历">
          <ShotLink u={detail.generated_by} text={`${detail.generated_by.shot_code} 的 T${detail.generated_by.take_number} 生成`} />
          {detail.inputs.length > 0 && (
            <>
              <div className="tiny dim">用到的参考</div>
              <Thumbs items={detail.inputs} />
            </>
          )}
        </Section>
      )}

      {detail.used_by.length > 0 && (
        <Section title={`当参考生成了 ${detail.used_by.length} 条`}>
          {detail.used_by.map((u) => <ShotLink key={u.take_id} u={u} text={`${u.shot_code} · T${u.take_number}`} />)}
        </Section>
      )}

      {detail.referenced_in.length > 0 && (
        <Section title="放在这些镜头的参考里">
          {detail.referenced_in.map((u) => <ShotLink key={u.shot_id + u.role} u={u} text={u.shot_code} />)}
        </Section>
      )}

      {error && <div className="error-box">{error}</div>}

      {!detail.generated_by && (
        <button className="btn ghost" style={{ color: 'var(--err)', alignSelf: 'flex-start' }} onClick={() => setConfirmDel(true)}>
          <Trash2 size={16} /> 删除文件
        </button>
      )}

      {confirmDel && (
        <Dialog title={`删除「${a.name}」？`} onClose={() => setConfirmDel(false)} width={420}>
          <div className="small" style={{ lineHeight: 1.7 }}>
            从素材库、设定和镜头参考里移除。已经生成的 Take 里记着用过它，不受影响。
          </div>
          <div className="row">
            <div className="spacer" />
            <button className="btn ghost" onClick={() => setConfirmDel(false)}>取消</button>
            <button className="btn primary" style={{ background: 'var(--err)' }}
              onClick={() => del.mutateAsync(a.id).then(onClose).catch(fail)}>删除</button>
          </div>
        </Dialog>
      )}
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="col" style={{ gap: 6, paddingTop: 12, borderTop: '1px solid var(--sf2)' }}>
      <div className="label">{title}</div>
      {children}
    </div>
  );
}

function ShotLink({ u, text }: { u: UsageItem; text: string }) {
  return (
    <Link to={`/projects/${u.project_id}?shot=${u.shot_id}`} className="row small" style={{ gap: 8, padding: '6px 8px', borderRadius: 10, background: 'var(--in)' }}>
      {u.asset && <MediaThumb kind={u.asset.kind} url={u.asset.thumb_url} size={32} rounded={6} />}
      <span className="grow ellipsis">{text}</span>
      <span className="tiny dim ellipsis" style={{ maxWidth: 110 }}>{u.project_name}</span>
      <ArrowUpRight size={14} />
    </Link>
  );
}

function Thumbs({ items }: { items: UsageItem[] }) {
  return (
    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
      {items.map((u, i) => u.asset && (
        <span key={i} title={`${u.asset.name}（${u.role}）`}><MediaThumb kind={u.asset.kind} url={u.asset.thumb_url} size={48} rounded={8} /></span>
      ))}
    </div>
  );
}
