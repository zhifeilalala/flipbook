import { useQuery } from '@tanstack/react-query';
import { ImageOff, Loader2, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import { useFillEntities, useFillShots, useImageProviders, useProjectImageJobs } from '../../api/images';
import type { BareShot, NeedsRow } from '../../api/types';
import Dialog from '../../components/Dialog';
import Dropdown, { Option } from '../../components/Dropdown';
import { platform } from '../../platform';

/** 正在生图（排队或生成中）的设定 id 和镜头 id */
export function useGenerating(projectId: string | undefined): { entities: Set<string>; shots: Set<string> } {
  const jobs = useProjectImageJobs(projectId);
  const active = (jobs.data ?? []).filter((j) => j.status === 'queued' || j.status === 'running').map((j) => j.target_key);
  return {
    entities: new Set(active.filter((k) => k.startsWith('entity:')).map((k) => k.slice(7))),
    shots: new Set(active.filter((k) => k.startsWith('shot:')).map((k) => k.split(':')[1])),
  };
}

/** 兼容旧名字 */
export const useGeneratingEntities = (projectId: string | undefined) => useGenerating(projectId).entities;

/** 没有任何参考、分镜里也没写角色 / 场地 / 道具的镜头（空镜、字幕卡、抽象画面） */
export const useBareShots = (projectId: string | undefined) =>
  useQuery({
    queryKey: ['bare-shots', projectId],
    queryFn: () => api<BareShot[]>(`/library/bare-shots?project_id=${projectId}`),
    enabled: !!projectId,
  });

type What = 'entities' | 'shots';

/**
 * 待补清单顶部的「一键补图」：
 * - 设定：缺图、写了设定图提示词的，各生成 1 张，直接放进设定当封面
 * - 镜头：没有任何参考的（空镜、字幕卡…），按画面提示词各生成 1 张，直接放进镜头参考图
 * 不用一个个打开弹窗。花钱的事，点之前确认一次。
 */
export default function FillMissing({ projectId, rows, shots }: { projectId: string; rows: NeedsRow[]; shots: BareShot[] }) {
  const providers = useImageProviders();
  const fillEntities = useFillEntities();
  const fillShots = useFillShots();
  const generating = useGenerating(projectId);
  const [providerId, setProviderId] = useState<string>();
  const [confirming, setConfirming] = useState<What | null>(null);
  const [note, setNote] = useState('');
  useEffect(() => { platform.store.get('image-provider').then((v) => v && setProviderId(v)); }, []);
  const provider = providers.data.find((p) => p.id === providerId) ?? providers.data[0];

  const missing = rows.filter((r) => r.image_count === 0);
  const readyEntities = missing.filter((r) => r.entity_id && r.has_prompt && !generating.entities.has(r.entity_id));
  const readyShots = shots.filter((s) => s.has_prompt && !generating.shots.has(s.id));
  const busy = generating.entities.size + generating.shots.size;

  const report = (r: { queued: number; skipped: { name: string; reason: string }[] }, where: string) => {
    setConfirming(null);
    setNote(`已提交 ${r.queued} 张，生成好会自动放进${where}。${r.skipped.length ? `跳过 ${r.skipped.length} 个（${r.skipped.map((x) => `${x.name}：${x.reason}`).join('、')}）` : ''}`);
  };

  const start = () => {
    if (!provider || !confirming) return;
    setNote('');
    if (confirming === 'entities') {
      fillEntities.mutate({ provider: provider.id, project_id: projectId, entity_ids: readyEntities.map((r) => r.entity_id!) },
        { onSuccess: (r) => report(r, '设定') });
    } else {
      fillShots.mutate({ provider: provider.id, shot_ids: readyShots.map((s) => s.id) }, { onSuccess: (r) => report(r, '镜头参考图') });
    }
  };

  if (missing.length === 0 && shots.length === 0) return null;
  const pending = fillEntities.isPending || fillShots.isPending;
  const error = fillEntities.error ?? fillShots.error;
  const list = confirming === 'entities' ? readyEntities.map((r) => ({ key: r.entity_id!, label: r.name }))
    : readyShots.map((s) => ({ key: s.id, label: s.code }));

  return (
    <div className="col" style={{ gap: 10, padding: '12px 14px', borderRadius: 14, background: 'var(--sf)' }}>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <span className="label grow">一键补图{busy > 0 && <span style={{ color: 'var(--acc)', marginLeft: 8 }}><Loader2 size={12} className="spin" style={{ verticalAlign: -2 }} /> 正在生成 {busy} 张</span>}</span>
        {providers.data.length === 0 ? (
          <span className="small dim">没有出图模型，先到 <Link to="/models" style={{ color: 'var(--acc)' }}>模型与密钥</Link> 添加</span>
        ) : (
          <Dropdown label="模型" value={provider?.name ?? '选择模型'} width={280} align="right">
            {(close) => providers.data.map((p) => (
              <Option key={p.id} selected={p.id === provider?.id}
                onClick={() => { setProviderId(p.id); platform.store.set('image-provider', p.id); close(); }}>{p.name}</Option>
            ))}
          </Dropdown>
        )}
      </div>

      {missing.length > 0 && (
        <Line text={<>设定缺图 <b>{missing.length}</b> 个{missing.length - readyEntities.length - generating.entities.size > 0
          && <span className="dim">（{missing.length - readyEntities.length - generating.entities.size} 个没写设定图提示词，要点开手动补）</span>}</>}
          button={`补设定图 · ${readyEntities.length}`} disabled={!provider || !readyEntities.length || pending}
          onClick={() => setConfirming('entities')} />
      )}
      {shots.length > 0 && (
        <Line text={<>没有参考的镜头 <b>{shots.length}</b> 个<span className="dim">（空镜、字幕卡这类，分镜里没写角色场景；按画面提示词出一张放进参考）</span></>}
          button={`补镜头参考 · ${readyShots.length}`} disabled={!provider || !readyShots.length || pending}
          onClick={() => setConfirming('shots')} />
      )}
      {note && <div className="tiny dim" style={{ lineHeight: 1.6 }}>{note}</div>}

      {confirming && provider && (
        <Dialog title={confirming === 'entities' ? `补设定图：${list.length} 个` : `补镜头参考：${list.length} 个`} onClose={() => setConfirming(null)} width={480}>
          <div className="small" style={{ lineHeight: 1.8 }}>
            用「{provider.name}」各生成 <b>1 张</b>，共 {list.length} 张，按模型计费。
            {confirming === 'entities'
              ? '用各自的设定图提示词，生成好直接放进设定当封面。'
              : '用各镜头的画面提示词，按项目画幅出图，生成好直接放进镜头的参考图。'}
            不满意再点开重新生成。
          </div>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', maxHeight: 160, overflow: 'auto' }}>
            {list.map((x) => <span key={x.key} className="chip">{x.label}</span>)}
          </div>
          {error && <div className="error-box">{error.message}</div>}
          <div className="row">
            <div className="spacer" />
            <button className="btn ghost" onClick={() => setConfirming(null)}>取消</button>
            <button className="btn primary" disabled={pending} onClick={start}>
              <Sparkles size={16} /> {pending ? '提交中…' : `生成 ${list.length} 张`}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function Line({ text, button, disabled, onClick }: { text: React.ReactNode; button: string; disabled: boolean; onClick: () => void }) {
  return (
    <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
      <div className="small grow" style={{ lineHeight: 1.6, minWidth: 220 }}>{text}</div>
      <button className="btn sm primary" disabled={disabled} onClick={onClick}><Sparkles size={14} /> {button}</button>
    </div>
  );
}

/** 待补清单里的镜头行：点了跳到镜头工作台 */
export function BareShotRow({ projectId, shot, generating }: { projectId: string; shot: BareShot; generating: boolean }) {
  return (
    <Link to={`/projects/${projectId}?shot=${shot.id}`} className="needs-row">
      <span className="need-ph" style={{ width: 44, height: 44, borderRadius: 10 }}><ImageOff size={18} /></span>
      <div className="col grow" style={{ gap: 4, minWidth: 0 }}>
        <div className="row" style={{ gap: 8 }}>
          <span style={{ fontWeight: 500 }}>{shot.code}</span>
          <span className="chip" style={{ height: 22 }}>镜头</span>
        </div>
        <div className="tiny dim ellipsis">{shot.description || '（没有描述）'}</div>
      </div>
      {generating ? (
        <span className="small row" style={{ flex: 'none', gap: 4, color: 'var(--acc)' }}><Loader2 size={13} className="spin" /> 生成中</span>
      ) : (
        <span className="small" style={{ flex: 'none', color: 'var(--warn)' }}>{shot.has_prompt ? '没参考' : '没参考 · 没写画面提示词'}</span>
      )}
    </Link>
  );
}
