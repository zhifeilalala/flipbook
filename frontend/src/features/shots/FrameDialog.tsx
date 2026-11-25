import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { api, mediaUrl } from '../../api/client';
import { captureFrame, putFrameOnShot } from '../../api/connections';
import { useEntities } from '../../api/library';
import type { EntityKind, Scene, Shot, Take } from '../../api/types';
import Dialog from '../../components/Dialog';
import { KIND_NAMES } from '../library/names';

export interface FrameAt { time?: number; last?: boolean }
type Where = 'first' | 'last' | 'ref';

const USES: { id: Where; label: string; hint: string }[] = [
  { id: 'first', label: '首帧', hint: '新视频从这个画面开始，最适合接着上一段往下拍' },
  { id: 'last', label: '尾帧', hint: '新视频最后停在这个画面' },
  { id: 'ref', label: '参考图', hint: '让模型参考这个画面里的人物、场景、风格' },
];
const ENTITY_KINDS: EntityKind[] = ['character', 'location', 'prop', 'style'];
const NONE = '';
const NEW = '__new__';

/**
 * 截帧弹窗：先看截到的画面，再决定怎么用。
 * 点「保存」才会存进素材库；关掉、按 Esc 或点「不要了」什么都不留。
 */
export default function FrameDialog({ projectId, take, shot, scenes, at, onClose, onDone }: {
  projectId: string;
  take: Take;
  shot: Shot;
  scenes: Scene[];
  at: FrameAt;
  onClose: () => void;
  /** 保存成功：说一句做了什么；放到别的镜头时带上那个镜头，方便跳过去 */
  onDone: (note: string, target: Shot | undefined, where: Where | undefined) => void;
}) {
  const qc = useQueryClient();
  const all = useMemo(() => scenes.flatMap((sc) => sc.shots), [scenes]);
  const next = all[all.findIndex((s) => s.id === shot.id) + 1];
  const [target, setTarget] = useState<string>(next?.id ?? NEW);
  const [where, setWhere] = useState<Where>('first');
  const [entityId, setEntityId] = useState<string>(NONE);
  const [loaded, setLoaded] = useState(false);
  const [previewError, setPreviewError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const entities = useEntities({ projectId, scope: 'all' });

  const when = at.last ? '最后一帧' : `${(at.time ?? 0).toFixed(2)} 秒`;
  const qs = at.last ? 'last=true' : `time=${(at.time ?? 0).toFixed(3)}`;
  const preview = mediaUrl(`/api/v1/takes/${take.id}/frame?${qs}`);

  const targetShot = all.find((s) => s.id === target);
  const targetName = target === NEW ? '新镜头' : targetShot ? (targetShot.id === shot.id ? `${targetShot.code}（本镜头）` : targetShot.code) : '';
  const useLabel = USES.find((u) => u.id === where)!.label;
  const entityName = entities.data?.find((e) => e.id === entityId)?.name;

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const asset = await captureFrame(take.id, { ...at, entity_id: entityId || undefined });
      let placed: Shot | undefined;
      if (target !== NONE) {
        placed = target === NEW
          ? await api<Shot>(`/projects/${projectId}/shots`, {
              method: 'POST',
              json: { after_id: shot.id, description: `接 ${shot.code} 的画面`, duration: shot.duration },
            })
          : targetShot;
        if (placed) {
          const slots = await putFrameOnShot(placed.id, asset, where);
          qc.setQueryData(['inputs', placed.id], slots);
          qc.invalidateQueries({ queryKey: ['shot-needs', placed.id] });
        }
      }
      for (const k of ['assets', 'library-summary', 'entities', 'asset-detail']) qc.invalidateQueries({ queryKey: [k] });
      qc.invalidateQueries({ queryKey: ['scenes', projectId] });
      const filed = entityName ? `，归到「${entityName}」` : '，在素材库「图片」里';
      onDone(placed ? `已放进 ${placed.code} 的${useLabel}${filed}` : `已存进素材库${filed}`, placed, placed ? where : undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
      setSaving(false);
    }
  };

  return (
    <Dialog title={`截取的画面 · ${shot.code} T${take.number} · ${when}`} onClose={onClose} width={720}>
      <div className="media-empty" style={{ position: 'relative', width: '100%', aspectRatio: '16 / 9', maxHeight: '44vh', flex: 'none', borderRadius: 14, overflow: 'hidden', background: '#0d1011' }}>
        {!previewError && (
          <img src={preview} alt="截到的画面" onLoad={() => setLoaded(true)} onError={() => setPreviewError(true)}
            style={{ width: '100%', height: '100%', objectFit: 'contain', opacity: loaded ? 1 : 0, transition: 'opacity .15s' }} />
        )}
        {(!loaded || previewError) && (
          <div className="small dim" style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            {previewError ? '没截出来（可能是后端还没重启，或者没装 ffmpeg）' : '正在截取…'}
          </div>
        )}
      </div>

      <div className="frame-form">
        <label className="small" htmlFor="frame-target">1. 用在哪个镜头</label>
        <select id="frame-target" className="field" value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value={NONE}>不用在镜头上，只存进素材库</option>
          <option value={NEW}>＋ 新建一个镜头（插在 {shot.code} 后面）</option>
          {scenes.map((sc) => (
            <optgroup key={sc.id} label={`第 ${sc.code} 场`}>
              {sc.shots.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code}{s.id === shot.id ? '（本镜头）' : s.id === next?.id ? '（下一个）' : ''} · {s.description.slice(0, 24) || '没有描述'}
                </option>
              ))}
            </optgroup>
          ))}
        </select>

        {target !== NONE && (
          <>
            <span className="small">2. 当作</span>
            <div className="col" style={{ gap: 6 }}>
              <div className="seg">
                {USES.map((u) => (
                  <button key={u.id} className={u.id === where ? 'on' : ''} onClick={() => setWhere(u.id)}>{u.label}</button>
                ))}
              </div>
              <div className="tiny dim">{USES.find((u) => u.id === where)!.hint}</div>
            </div>
          </>
        )}

        <label className="small" htmlFor="frame-entity">{target !== NONE ? '3' : '2'}. 素材库里归到</label>
        <div className="col" style={{ gap: 6 }}>
          <select id="frame-entity" className="field" value={entityId} onChange={(e) => setEntityId(e.target.value)}>
            <option value={NONE}>不归到设定</option>
            {ENTITY_KINDS.map((k) => {
              const xs = entities.data?.filter((e) => e.kind === k) ?? [];
              return xs.length ? (
                <optgroup key={k} label={KIND_NAMES[k]}>
                  {xs.map((e) => <option key={e.id} value={e.id}>{e.name}{e.project_id ? '' : '（全局）'}</option>)}
                </optgroup>
              ) : null;
            })}
          </select>
          <div className="tiny dim">放进某个角色 / 场景，以后在镜头里引用它就会带上这张图。</div>
        </div>
      </div>

      {error && <div className="error-box">{error}</div>}

      <div className="row" style={{ gap: 8 }}>
        <span className="tiny dim grow">不想要直接关掉，什么都不会保存。</span>
        <button className="btn ghost" onClick={onClose} disabled={saving}>不要了</button>
        <button className="btn primary" onClick={save} disabled={saving || previewError}>
          {saving ? '保存中…' : target === NONE ? '存进素材库' : `放进 ${targetName} 的${useLabel}`}
        </button>
      </div>
    </Dialog>
  );
}
