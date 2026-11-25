import { Check, ImageOff, Plus } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useSaveEntity, useShotNeeds } from '../../api/library';
import type { NeedItem } from '../../api/types';
import MediaThumb from '../../components/MediaThumb';
import { KIND_NAMES } from '../library/names';

/**
 * 分镜里写了这个镜头要用的角色 / 场景 / 道具。只提示，不自动放：
 * 有图的点一下带入参考，缺图的点一下去素材库补。
 */
export default function NeedsBar({ projectId, shotId, onBring }: {
  projectId: string;
  shotId: string;
  onBring: (entityIds: string[]) => void;
}) {
  const needs = useShotNeeds(shotId);
  const save = useSaveEntity();
  const navigate = useNavigate();
  const items = needs.data ?? [];
  if (items.length === 0) return null;

  const bringable = items.filter((n) => n.entity_id && n.image_count > 0 && !n.in_refs);

  const click = async (n: NeedItem) => {
    if (n.in_refs) return;
    if (n.entity_id && n.image_count > 0) return onBring([n.entity_id]);
    let id = n.entity_id;
    if (!id) id = (await save.mutateAsync({ kind: n.kind, name: n.name, project_id: projectId })).id;
    navigate(`/assets?project=${projectId}&entity=${id}`);
  };

  return (
    <div className="col" style={{ gap: 6 }}>
      <div className="row tiny dim">
        <span className="grow">分镜需要</span>
        {bringable.length > 1 && (
          <button className="tiny" style={{ color: 'var(--acc)' }} onClick={() => onBring(bringable.map((n) => n.entity_id!))}>
            全部带入（{bringable.length}）
          </button>
        )}
      </div>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        {items.map((n) => {
          const state = n.in_refs ? 'in' : n.entity_id && n.image_count > 0 ? 'ready' : 'missing';
          const title = state === 'in' ? `${n.name} 已在参考里`
            : state === 'ready' ? `点击把「${n.name}」（${n.image_count} 张图）放进参考`
              : `「${n.name}」还没有图，点击去素材库补`;
          return (
            <button key={`${n.kind}:${n.name}`} className={`need-chip ${state}`} onClick={() => click(n)} title={title}
              disabled={state === 'in' || save.isPending}>
              {n.cover_url ? <MediaThumb kind="image" url={n.cover_url} size={22} rounded={6} />
                : <span className="need-ph"><ImageOff size={12} /></span>}
              <span className="ellipsis" style={{ maxWidth: 96 }}>{n.name}</span>
              <span className="tiny" style={{ opacity: 0.7 }}>{KIND_NAMES[n.kind]}</span>
              {state === 'in' ? <Check size={12} /> : state === 'ready' ? <Plus size={12} /> : <span className="tiny">缺图</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
