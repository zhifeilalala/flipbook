import { Clapperboard, ExternalLink, Image as ImageIcon, KeyRound, Pencil, Plug, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ApiError } from '../../api/client';
import {
  useAdapters, useCredentials, useDeleteConfig, useDeleteCredential, useProviderConfigs, useSaveConfig, useTestConfig,
} from '../../api/connections';
import { useProviders } from '../../api/hooks';
import type { Credential, ProviderConfig } from '../../api/types';
import Dialog from '../../components/Dialog';
import CredentialDialog from './CredentialDialog';
import ModelDialog from './ModelDialog';

/**
 * 模型与密钥：一页两张卡片，每一行直接开关、测试、编辑、删除。
 * 模型能做什么、参数怎么填，去平台官网看。
 */
export default function ModelsPage() {
  const configs = useProviderConfigs();
  const creds = useCredentials();
  const catalog = useAdapters();
  const [editing, setEditing] = useState<ProviderConfig | 'new' | null>(null);
  const [editingKey, setEditingKey] = useState<Credential | 'new' | null>(null);

  const models = [...(configs.data ?? [])].sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.order - b.order);
  const isVideo = (c: ProviderConfig) => c.capabilities
    ? c.capabilities.step_kinds.includes('video')
    : (catalog.data?.adapters.find((a) => a.adapter === c.adapter)?.outputs ?? ['video']).includes('video');
  const keys = creds.data ?? [];

  return (
    <main className="models-page">
      <header className="models-head">
        <h1>模型与密钥</h1>
        <div className="small dim">先添加平台的密钥，再添加要用的模型。密钥加密保存在本机。</div>
      </header>

      <section className="panel models-card">
        <div className="models-card-head">
          <span className="title grow">模型</span>
          <button className="btn sm primary" onClick={() => setEditing('new')}><Plus size={14} /> 添加模型</button>
        </div>
        {configs.isLoading && <div className="small dim models-empty">加载中…</div>}
        {configs.error && <div className="error-box">{configs.error.message}</div>}
        {configs.data && models.length === 0 && (
          <div className="models-empty col">
            <Clapperboard size={22} />
            <div>还没有模型</div>
            <div className="tiny">粘贴 aigate 工作流链接，或选阿里云百炼的生图模型</div>
          </div>
        )}
        {models.map((c) => <ModelRow key={c.id} c={c} video={isVideo(c)} onEdit={() => setEditing(c)} />)}
      </section>

      <section className="panel models-card">
        <div className="models-card-head">
          <span className="title grow">密钥</span>
          <button className="btn sm" onClick={() => setEditingKey('new')}><Plus size={14} /> 添加密钥</button>
        </div>
        {creds.data && keys.length === 0 && (
          <div className="models-empty col">
            <KeyRound size={22} />
            <div>还没有密钥</div>
            <div className="tiny">aigate 的 API Token、阿里云百炼的 API Key，在各自官网的控制台里拿</div>
          </div>
        )}
        {keys.map((k) => <KeyRow key={k.id} k={k} models={configs.data ?? []} onEdit={() => setEditingKey(k)} />)}
      </section>

      {editing && <ModelDialog config={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
      {editingKey && <CredentialDialog credential={editingKey === 'new' ? undefined : editingKey} pickKind onClose={() => setEditingKey(null)} />}
    </main>
  );
}

function ModelRow({ c, video, onEdit }: { c: ProviderConfig; video: boolean; onEdit: () => void }) {
  const health = useProviders();
  const save = useSaveConfig();
  const test = useTestConfig();
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [deleting, setDeleting] = useState(false);

  const h = health.data?.find((p) => p.id === c.id);
  const bad = c.enabled && (!!c.error || (h && !h.ok));
  const dot = !c.enabled ? '' : bad ? 'err' : h ? 'ok' : '';
  const appId = c.settings.app_id && /^\d+$/.test(String(c.settings.app_id)) ? String(c.settings.app_id) : null;
  const sub = bad ? (c.error ?? h?.message) : c.adapter_label;

  return (
    <div className={`models-row ${c.enabled ? '' : 'off'}`}>
      <div className="row" style={{ gap: 12 }}>
        <span className="models-icon" title={video ? '视频模型' : '图片模型'}>
          {video ? <Clapperboard size={16} /> : <ImageIcon size={16} />}
          <span className={`dot ${dot}`} />
        </span>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 6 }}>
            <span className="ellipsis" style={{ fontWeight: 500 }}>{c.name}</span>
            {appId && (
              <a className="dim" href={`https://studio.aigate.cc/workflow?workflowId=${appId}`} target="_blank" rel="noreferrer"
                title="在 aigate 官网查看这个工作流" aria-label="在 aigate 官网查看"><ExternalLink size={12} /></a>
            )}
          </div>
          <div className="tiny dim ellipsis" style={{ color: bad ? 'var(--err)' : undefined }}>{sub}</div>
        </div>
        <div className="models-actions">
          <button className="icon-btn" title="测试连接（不提交任务，不花钱）" aria-label={`测试 ${c.name}`}
            disabled={!c.enabled || test.isPending} onClick={() => test.mutate(c.id, { onSuccess: setResult })}>
            <Plug size={15} />
          </button>
          <button className="icon-btn" title="编辑" aria-label={`编辑 ${c.name}`} onClick={onEdit}><Pencil size={15} /></button>
          <button className="icon-btn" title="删除" aria-label={`删除 ${c.name}`} onClick={() => setDeleting(true)}><Trash2 size={15} /></button>
        </div>
        <button className={`switch ${c.enabled ? 'on' : ''}`} role="switch" aria-checked={c.enabled}
          aria-label={`${c.enabled ? '停用' : '启用'} ${c.name}`} title={c.enabled ? '停用' : '启用'}
          onClick={() => save.mutate({ id: c.id, enabled: !c.enabled })} disabled={save.isPending} />
      </div>
      {test.isPending && <div className="tiny dim models-result">测试中…</div>}
      {result && !test.isPending && (
        <div className="tiny models-result" style={{ color: result.ok ? 'var(--ok)' : 'var(--err)' }}>
          {result.ok ? '连接正常' : '连接失败'}：{result.message}
        </div>
      )}
      {deleting && <DeleteModel config={c} onClose={() => setDeleting(false)} />}
    </div>
  );
}

function DeleteModel({ config, onClose }: { config: ProviderConfig; onClose: () => void }) {
  const del = useDeleteConfig();
  return (
    <Dialog title={`删除「${config.name}」？`} onClose={onClose} width={440}>
      <div className="small" style={{ lineHeight: 1.7 }}>
        用它生成过的视频会保留，只是以后不能再用这个模型生成或重跑。只想暂时不用的话，关掉开关就行。
      </div>
      {del.error && <div className="error-box">{del.error.message}</div>}
      <div className="row">
        <div className="spacer" />
        <button className="btn ghost" onClick={onClose}>取消</button>
        <button className="btn primary" style={{ background: 'var(--err)', color: '#fff' }} disabled={del.isPending}
          onClick={() => del.mutate(config.id, { onSuccess: onClose })}>删除</button>
      </div>
    </Dialog>
  );
}

function KeyRow({ k, models, onEdit }: { k: Credential; models: ProviderConfig[]; onEdit: () => void }) {
  const del = useDeleteCredential();
  const catalog = useAdapters();
  const [deleting, setDeleting] = useState(false);
  const using = models.filter((m) => m.credential_id === k.id);

  return (
    <div className="models-row">
      <div className="row" style={{ gap: 12 }}>
        <span className="models-icon"><KeyRound size={16} /></span>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="ellipsis" style={{ fontWeight: 500 }}>{k.name}</div>
          <div className="tiny dim ellipsis">
            {catalog.data?.credential_kinds[k.kind] ?? k.kind} · {using.length ? `${using.length} 个模型在用` : '没有模型在用'}
          </div>
        </div>
        <span className="tiny dim mono">••••{k.hint}</span>
        <div className="models-actions">
          <button className="icon-btn" title="改名 / 换新密钥" aria-label={`编辑 ${k.name}`} onClick={onEdit}><Pencil size={15} /></button>
          <button className="icon-btn" title={using.length ? '有模型在用，先删掉或换掉那些模型' : '删除'} aria-label={`删除 ${k.name}`}
            disabled={using.length > 0} onClick={() => setDeleting(true)}><Trash2 size={15} /></button>
        </div>
      </div>
      {deleting && (
        <Dialog title={`删除密钥「${k.name}」？`} onClose={() => setDeleting(false)} width={420}>
          {del.error && <div className="error-box">{del.error instanceof ApiError ? del.error.message : '删除失败'}</div>}
          <div className="row">
            <div className="spacer" />
            <button className="btn ghost" onClick={() => setDeleting(false)}>取消</button>
            <button className="btn primary" style={{ background: 'var(--err)', color: '#fff' }} disabled={del.isPending}
              onClick={() => del.mutate(k.id, { onSuccess: () => setDeleting(false) })}>删除</button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
