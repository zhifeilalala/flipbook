import { Loader2, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useFillEntities, useImageProviders, useProjectImageJobs } from '../../api/images';
import type { NeedsRow } from '../../api/types';
import Dialog from '../../components/Dialog';
import Dropdown, { Option } from '../../components/Dropdown';
import { platform } from '../../platform';

/** 正在生图（排队或生成中）的设定 id */
export function useGeneratingEntities(projectId: string | undefined): Set<string> {
  const jobs = useProjectImageJobs(projectId);
  return new Set((jobs.data ?? [])
    .filter((j) => (j.status === 'queued' || j.status === 'running') && j.target_key.startsWith('entity:'))
    .map((j) => j.target_key.slice('entity:'.length)));
}

/**
 * 待补清单顶部的「一键补图」：缺图、写了提示词的设定各生成 1 张，用它自己的设定图提示词，
 * 生成好直接放进设定当封面，不用一个个打开弹窗。花钱的事，点之前确认一次。
 */
export default function FillMissing({ projectId, rows }: { projectId: string; rows: NeedsRow[] }) {
  const providers = useImageProviders();
  const fill = useFillEntities();
  const generating = useGeneratingEntities(projectId);
  const [providerId, setProviderId] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState('');
  useEffect(() => { platform.store.get('image-provider').then((v) => v && setProviderId(v)); }, []);
  const provider = providers.data.find((p) => p.id === providerId) ?? providers.data[0];

  const missing = rows.filter((r) => r.image_count === 0);
  const ready = missing.filter((r) => r.entity_id && r.has_prompt && !generating.has(r.entity_id));
  const noPrompt = missing.filter((r) => !r.entity_id || !r.has_prompt);

  const start = () => {
    if (!provider) return;
    setNote('');
    fill.mutate({ provider: provider.id, project_id: projectId, entity_ids: ready.map((r) => r.entity_id!) }, {
      onSuccess: (r) => {
        setConfirming(false);
        setNote(`已提交 ${r.queued} 张，生成好会自动放进设定。${r.skipped.length ? `跳过 ${r.skipped.length} 个（${r.skipped.map((x) => `${x.name}：${x.reason}`).join('、')}）` : ''}`);
      },
    });
  };

  if (missing.length === 0) return null;

  return (
    <div className="col" style={{ gap: 8, padding: '12px 14px', borderRadius: 14, background: 'var(--sf)' }}>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <div className="small grow" style={{ lineHeight: 1.6, minWidth: 220 }}>
          缺图 <b>{missing.length}</b> 个
          {ready.length > 0 && <>，其中 <b>{ready.length}</b> 个写了提示词，可以一键生成</>}
          {generating.size > 0 && <span style={{ color: 'var(--acc)' }}> · <Loader2 size={12} className="spin" style={{ verticalAlign: -2 }} /> 正在生成 {generating.size} 个</span>}
          {noPrompt.length > 0 && <span className="dim">（{noPrompt.length} 个没写提示词或还没建，要点开手动补）</span>}
        </div>
        {providers.data.length === 0 ? (
          <span className="small dim">没有出图模型，先到 <Link to="/models" style={{ color: 'var(--acc)' }}>模型与密钥</Link> 添加</span>
        ) : (
          <>
            <Dropdown value={provider?.name ?? '选择模型'} width={280} align="right">
              {(close) => providers.data.map((p) => (
                <Option key={p.id} selected={p.id === provider?.id}
                  onClick={() => { setProviderId(p.id); platform.store.set('image-provider', p.id); close(); }}>{p.name}</Option>
              ))}
            </Dropdown>
            <button className="btn primary" disabled={!ready.length || fill.isPending} onClick={() => setConfirming(true)}>
              <Sparkles size={16} /> 一键补图{ready.length ? ` · ${ready.length}` : ''}
            </button>
          </>
        )}
      </div>
      {note && <div className="tiny dim" style={{ lineHeight: 1.6 }}>{note}</div>}

      {confirming && provider && (
        <Dialog title={`一键补图：${ready.length} 个设定`} onClose={() => setConfirming(false)} width={480}>
          <div className="small" style={{ lineHeight: 1.8 }}>
            用「{provider.name}」给下面这些设定各生成 <b>1 张</b>图，共 {ready.length} 张，按模型计费。
            用的是各自的设定图提示词；生成好直接放进设定当封面，不满意再点开设定重新生成。
          </div>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', maxHeight: 160, overflow: 'auto' }}>
            {ready.map((r) => <span key={r.entity_id} className="chip">{r.name}</span>)}
          </div>
          {fill.error && <div className="error-box">{fill.error.message}</div>}
          <div className="row">
            <div className="spacer" />
            <button className="btn ghost" onClick={() => setConfirming(false)}>取消</button>
            <button className="btn primary" disabled={fill.isPending} onClick={start}>
              <Sparkles size={16} /> {fill.isPending ? '提交中…' : `生成 ${ready.length} 张`}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
