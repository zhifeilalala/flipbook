import { Check, FolderOpen, ImageOff, X } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { uploadAsset } from '../../api/connections';
import { useEditNeeds, useSaveEntity, useSetEntityImages, useShotNeeds } from '../../api/library';
import { platform } from '../../platform';
import type { NeedItem, Shot } from '../../api/types';
import MediaThumb from '../../components/MediaThumb';
import LibraryPicker from '../library/LibraryPicker';
import { KIND_NAMES } from '../library/names';

/**
 * 分镜里写了这个镜头要用的角色 / 场景 / 道具。只提示，不自动放：
 * 有图的点一下带入参考，缺图的点一下去素材库补。
 * 可以去掉不要的（×），也可以从素材库加（＋）。角色、道具是这个镜头自己的；场景是整场共用的。
 */
export default function NeedsBar({ projectId, shot, onBring }: {
  projectId: string;
  shot: Shot;
  onBring: (entityIds: string[]) => void;
}) {
  const shotId = shot.id;
  const needs = useShotNeeds(shotId);
  const save = useSaveEntity();
  const edit = useEditNeeds(projectId, shotId);
  const navigate = useNavigate();
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState<string | null>(null);
  const setImages = useSetEntityImages();
  const items = needs.data ?? [];
  const busy = save.isPending || edit.shot.isPending || edit.scene.isPending || uploading !== null;

  const bringable = items.filter((n) => n.entity_id && n.image_count > 0 && !n.in_refs);

  const fail = (e: unknown) => setError(e instanceof Error ? e.message : '修改失败');

  /** 没有设定就先建一个（本项目的）。返回设定 id */
  const ensureEntity = async (n: NeedItem) =>
    n.entity_id ?? (await save.mutateAsync({ kind: n.kind, name: n.name, project_id: projectId })).id;

  /** 缺图：直接选图片上传，存进素材库并绑定到这个设定上，别的镜头用到它也有图 */
  const uploadFor = async (n: NeedItem) => {
    setError('');
    const files = await platform.pickFiles({ accept: ['image/*'], multiple: true });
    if (!files.length) return;
    setUploading(n.name);
    try {
      const bad = files.filter((f) => !f.type.startsWith('image/'));
      if (bad.length) throw new Error(`只能传图片：${bad.map((f) => f.name).join('、')}`);
      const assets = await Promise.all(files.map((f) => uploadAsset(f, projectId)));
      const id = await ensureEntity(n);
      await setImages.mutateAsync({ id, images: assets.map((a, i) => ({ asset_id: a.id, role: i === 0 ? 'main' : 'other' })) });
    } catch (e) {
      fail(e);
    } finally {
      setUploading(null);
    }
  };

  const click = (n: NeedItem) => {
    if (n.in_refs) return;
    if (n.entity_id && n.image_count > 0) return onBring([n.entity_id]);
    return uploadFor(n);
  };

  const openInLibrary = async (n: NeedItem) => {
    const id = await ensureEntity(n);
    navigate(`/assets?project=${projectId}&entity=${id}`);
  };

  const remove = (n: NeedItem) => {
    setError('');
    if (n.kind === 'character') {
      edit.shot.mutate({ characters: (shot.characters ?? []).filter((x) => x !== n.name) }, { onError: fail });
    } else if (n.kind === 'prop') {
      edit.shot.mutate({ props: (shot.props ?? []).filter((x) => x !== n.name) }, { onError: fail });
    } else if (n.kind === 'style') {
      edit.shot.mutate({ styles: (shot.styles ?? []).filter((x) => x !== n.name) }, { onError: fail });
    } else if (n.kind === 'location') {
      if (!window.confirm(`场景是整场共用的，去掉后这一场的所有镜头都不再需要「${n.name}」。继续？`)) return;
      edit.scene.mutate({ sceneId: shot.scene_id, locationId: null }, { onError: fail });
    }
  };

  const add = (kind: string, id: string, name: string) => {
    setError('');
    if (kind === 'character') {
      edit.shot.mutate({ characters: [...new Set([...(shot.characters ?? []), name])] }, { onError: fail });
    } else if (kind === 'prop') {
      edit.shot.mutate({ props: [...new Set([...(shot.props ?? []), name])] }, { onError: fail });
    } else if (kind === 'style') {
      edit.shot.mutate({ styles: [...new Set([...(shot.styles ?? []), name])] }, { onError: fail });
    } else if (kind === 'location') {
      const cur = items.find((n) => n.kind === 'location');
      if (cur && cur.name !== name && !window.confirm(`这一场现在的场景是「${cur.name}」，换成「${name}」会影响这一场的所有镜头。继续？`)) return;
      edit.scene.mutate({ sceneId: shot.scene_id, locationId: id }, { onError: fail });
    }
  };

  return (
    <div className="col" style={{ gap: 6 }}>
      <div className="row" style={{ gap: 10 }}>
        <span className="small grow">本镜头用到的设定</span>
        {bringable.length > 1 && (
          <button className="link-btn" disabled={busy} onClick={() => onBring(bringable.map((n) => n.entity_id!))}>
            全部放进参考（{bringable.length}）
          </button>
        )}
        <button className="link-btn" disabled={busy} onClick={() => setPicking(true)}>＋ 选设定</button>
      </div>
      {items.length === 0 && <div className="tiny dim">还没有。点「选设定」，从素材库挑角色、场景、道具、风格。</div>}
      <div className="need-list">
        {items.map((n) => {
          const state = n.in_refs ? 'in' : n.entity_id && n.image_count > 0 ? 'ready' : 'missing';
          const title = state === 'in' ? `${n.name} 已在参考里`
            : state === 'ready' ? `点击把「${n.name}」（${n.image_count} 张图）放进参考`
              : `「${n.name}」还没有图，点击上传图片，会存进素材库并绑定到这个设定`;
          return (
            <div key={`${n.kind}:${n.name}`} className="need-row">
              <button className="need-main" onClick={() => click(n)} title={title} disabled={state === 'in' || busy}>
                {n.cover_url ? <MediaThumb kind="image" url={n.cover_url} size={26} rounded={7} />
                  : <span className="need-ph"><ImageOff size={13} /></span>}
                <span className="ellipsis">{n.name}</span>
                <span className="need-kind">{KIND_NAMES[n.kind]}</span>
                <span className={`need-state ${state}`}>
                  {state === 'in' ? <><Check size={11} /> 已在参考</> : state === 'ready' ? '放进参考' : uploading === n.name ? '上传中…' : '缺图 · 上传'}
                </span>
              </button>
              {state === 'missing' && (
                <button className="need-x" aria-label={`在素材库打开 ${n.name}`} title="去素材库管理这个设定" onClick={() => openInLibrary(n)} disabled={busy}>
                  <FolderOpen size={13} />
                </button>
              )}
              <button className="need-x" aria-label={`去掉 ${n.name}`} title="这个镜头不需要它（不会删除素材库里的设定）"
                onClick={() => remove(n)} disabled={busy}>
                <X size={13} />
              </button>
            </div>
          );
        })}
      </div>
      {error && <div className="error-box">{error}</div>}
      {picking && (
        <LibraryPicker projectId={projectId} title="选择本镜头用到的设定" onClose={() => setPicking(false)}
          kinds={[]} entityKinds={['character', 'location', 'prop', 'style']} allowEmpty single
          onPick={(ps) => ps.forEach((p) => { if (p.type === 'entity') add(p.entity.kind, p.entity.id, p.entity.name); })} />
      )}
    </div>
  );
}
