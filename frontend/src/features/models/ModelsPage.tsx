import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Blocks, Clapperboard, ExternalLink, KeyRound, Pencil, Plug, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError, mediaUrl } from '../../api/client';
import {
  useAdapters, useCredentials, useDeleteConfig, useDeleteCredential, useProviderConfigs, useSaveConfig, useTestConfig,
} from '../../api/connections';
import { useProviders } from '../../api/hooks';
import type { Asset, Credential, ImageJob, ProviderConfig } from '../../api/types';
import Dialog from '../../components/Dialog';
import MediaThumb from '../../components/MediaThumb';
import { SLOT_NAMES, timeAgo } from '../../lib/format';
import CredentialDialog from './CredentialDialog';
import ModelDialog from './ModelDialog';

const SETTING_NAMES: Record<string, string> = { model: '型号', base_url: '地址', workflow: '工作流', instance_id: '实例' };

type Sel = { type: 'model' | 'key'; id: string } | null;

/**
 * 模型与密钥：左边是所有模型和密钥，右边是选中那一项的详情
 * （能力、接入参数、最近生成的成片 / 密钥在被谁用）。
 */
export default function ModelsPage() {
  const configs = useProviderConfigs();
  const creds = useCredentials();
  const catalog = useAdapters();
  const health = useProviders();
  const save = useSaveConfig();
  const [sel, setSel] = useState<Sel>(null);
  const [editing, setEditing] = useState<ProviderConfig | 'new' | null>(null);
  const [editingKey, setEditingKey] = useState<Credential | 'new' | null>(null);

  // 默认选中第一个启用的模型
  useEffect(() => {
    if (sel || !configs.data?.length) return;
    const first = configs.data.find((c) => c.enabled) ?? configs.data[0];
    setSel({ type: 'model', id: first.id });
  }, [configs.data, sel]);

  const models = [...(configs.data ?? [])].sort((a, b) => Number(b.enabled) - Number(a.enabled));
  // 按「出什么」分组：能力里有 video 的算视频模型，只出图的算图片模型（以后的对话模型再加一组）
  const outputsOf = (c: ProviderConfig): string[] =>
    c.capabilities ? [...(c.capabilities.step_kinds.includes('video') ? ['video'] : []), ...(c.capabilities.step_kinds.includes('keyframe') ? ['image'] : [])]
      : catalog.data?.adapters.find((a) => a.adapter === c.adapter)?.outputs.slice(0, 1) ?? ['video'];
  const groups = [
    { id: 'video', label: '视频模型', items: models.filter((m) => outputsOf(m).includes('video')) },
    { id: 'image', label: '图片模型', items: models.filter((m) => !outputsOf(m).includes('video') && outputsOf(m).includes('image')) },
  ];
  const model = sel?.type === 'model' ? configs.data?.find((c) => c.id === sel.id) : undefined;
  const key = sel?.type === 'key' ? creds.data?.find((k) => k.id === sel.id) : undefined;

  const dotOf = (c: ProviderConfig) => {
    if (!c.enabled) return '';
    if (c.error) return 'err';
    const h = health.data?.find((p) => p.id === c.id);
    return h ? (h.ok ? 'ok' : 'err') : '';
  };

  return (
    <main className="models">
      <aside className="panel models-list col">
        <div className="row">
          <h1 style={{ fontSize: 20, fontWeight: 600, margin: 0 }} className="grow">模型与密钥</h1>
        </div>

        <div className="row" style={{ marginTop: 10 }}>
          <span className="label grow">模型 · {models.filter((m) => m.enabled).length}/{models.length} 启用</span>
          <button className="btn sm ghost" onClick={() => setEditing('new')}><Plus size={14} /> 添加</button>
        </div>
        {configs.isLoading && <div className="small dim">加载中…</div>}
        {configs.error && <div className="error-box">{configs.error.message}</div>}
        {groups.filter((g) => g.items.length).map((g) => (
          <div key={g.id} className="col" style={{ gap: 4 }}>
            <div className="tiny dim" style={{ padding: '8px 4px 2px' }}>{g.label} · {g.items.length}</div>
            {g.items.map((c) => (
          <div key={c.id} role="button" tabIndex={0} className={`models-item ${sel?.id === c.id ? 'on' : ''}`}
            onClick={() => setSel({ type: 'model', id: c.id })}
            onKeyDown={(e) => e.key === 'Enter' && setSel({ type: 'model', id: c.id })}
            style={{ opacity: c.enabled ? 1 : 0.6 }}>
            <span className={`dot ${dotOf(c)}`} />
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="ellipsis" style={{ fontWeight: 500 }}>{c.name}</div>
              <div className="tiny dim ellipsis">{c.adapter_label}{c.take_count ? ` · ${c.take_count} 条` : ''}</div>
            </div>
            <button className={`switch ${c.enabled ? 'on' : ''}`} role="switch" aria-checked={c.enabled}
              aria-label={`${c.enabled ? '停用' : '启用'} ${c.name}`} title={c.enabled ? '停用' : '启用'}
              onClick={(e) => { e.stopPropagation(); save.mutate({ id: c.id, enabled: !c.enabled }); }} disabled={save.isPending} />
          </div>
            ))}
          </div>
        ))}
        {configs.data?.length === 0 && <div className="small dim" style={{ padding: 8 }}>还没有模型。</div>}

        <div className="row" style={{ marginTop: 18 }}>
          <span className="label grow">密钥 · {creds.data?.length ?? 0}</span>
          <button className="btn sm ghost" onClick={() => setEditingKey('new')}><Plus size={14} /> 添加</button>
        </div>
        {creds.data?.map((k) => (
          <div key={k.id} role="button" tabIndex={0} className={`models-item ${sel?.id === k.id ? 'on' : ''}`}
            onClick={() => setSel({ type: 'key', id: k.id })} onKeyDown={(e) => e.key === 'Enter' && setSel({ type: 'key', id: k.id })}>
            <KeyRound size={16} className="dim" style={{ flex: 'none' }} />
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="ellipsis" style={{ fontWeight: 500 }}>{k.name}</div>
              <div className="tiny dim ellipsis">{k.kind} · {k.used_by.length ? `${k.used_by.length} 个模型在用` : '没在用'}</div>
            </div>
            <span className="tiny dim mono">••{k.hint}</span>
          </div>
        ))}
        {creds.data?.length === 0 && <div className="small dim" style={{ padding: 8 }}>还没有密钥。</div>}

        <div className="spacer" />
        <div className="tiny dim" style={{ lineHeight: 1.7, paddingTop: 16 }}>
          密钥加密保存在本机，界面上只显示末尾 4 位。迁移数据时连 data/secret.key 一起拷走。
        </div>
      </aside>

      <section className="panel models-detail col">
        {model && <ModelDetail c={model} dot={dotOf(model)} onEdit={() => setEditing(model)} onDeleted={() => setSel(null)}
          onOpenKey={(id) => setSel({ type: 'key', id })} />}
        {key && <KeyDetail k={key} models={configs.data ?? []} onEdit={() => setEditingKey(key)} onDeleted={() => setSel(null)}
          onOpenModel={(id) => setSel({ type: 'model', id })} />}
        {!model && !key && (
          <div className="col" style={{ alignItems: 'center', justifyContent: 'center', flex: 1, gap: 10, color: 'var(--dim)' }}>
            <Blocks size={28} />
            <div className="small">在左边选一个模型或密钥</div>
          </div>
        )}
      </section>

      {editing && <ModelDialog config={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
      {editingKey && <CredentialDialog credential={editingKey === 'new' ? undefined : editingKey} pickKind onClose={() => setEditingKey(null)} />}
    </main>
  );
}

// ---------------- 模型详情 ----------------

interface Recent {
  take_id: string;
  number: number;
  shot_id: string;
  shot_code: string;
  project_id: string;
  project_name: string;
  created_at: string;
  duration: number | null;
  asset: Asset;
}

function ModelDetail({ c, dot, onEdit, onDeleted, onOpenKey }: {
  c: ProviderConfig; dot: string; onEdit: () => void; onDeleted: () => void; onOpenKey: (id: string) => void;
}) {
  const health = useProviders();
  const catalog = useAdapters();
  const save = useSaveConfig();
  const test = useTestConfig();
  const isImage = !!c.capabilities && !c.capabilities.step_kinds.includes('video');
  const recent = useQuery({ queryKey: ['provider-recent', c.id], queryFn: () => api<Recent[]>(`/provider-configs/${c.id}/recent?limit=12`), enabled: !isImage });
  const recentImages = useQuery({
    queryKey: ['image-jobs', 'provider', c.id],
    queryFn: () => api<ImageJob[]>(`/images/jobs?provider=${c.id}&limit=24`),
    enabled: isImage,
  });
  const images = (recentImages.data ?? []).flatMap((j) => j.outputs.map((a) => ({ a, j }))).slice(0, 12);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  useEffect(() => setResult(null), [c.id]);

  const h = health.data?.find((p) => p.id === c.id);
  const status = !c.enabled ? '已停用，镜头里不会出现这个模型' : c.error ?? (h ? h.message : '检查中…');
  const caps = c.capabilities;
  const info = catalog.data?.adapters.find((a) => a.adapter === c.adapter);
  const slots = caps ? Object.entries(caps.slots).filter(([, n]) => n > 0) : [];
  const appId = c.settings.app_id && /^\d+$/.test(String(c.settings.app_id)) ? String(c.settings.app_id) : null;
  const fields: { key: string; label: string; type: string; optional: boolean }[] = Array.isArray(c.settings.fields) ? c.settings.fields : [];
  const mapping: Record<string, { source: string; value?: unknown }> = c.settings.mapping ?? {};
  const sources = catalog.data?.aigate_sources ?? {};
  const plain = Object.entries(c.settings).filter(([k, v]) => SETTING_NAMES[k] && v !== '' && v != null && typeof v !== 'object');

  return (
    <>
      <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div className="grow" style={{ minWidth: 240 }}>
          <div className="row" style={{ gap: 10 }}>
            <span className={`dot ${dot}`} />
            <h2 style={{ fontSize: 22, fontWeight: 600, margin: 0 }}>{c.name}</h2>
          </div>
          <div className="small dim" style={{ marginTop: 6, color: dot === 'err' ? 'var(--err)' : undefined }}>{status}</div>
        </div>
        <label className="row small" style={{ gap: 8, cursor: 'pointer', height: 36 }}>
          <span className="dim">{c.enabled ? '启用' : '停用'}</span>
          <button className={`switch ${c.enabled ? 'on' : ''}`} role="switch" aria-checked={c.enabled} aria-label={`启用 ${c.name}`}
            onClick={() => save.mutate({ id: c.id, enabled: !c.enabled })} disabled={save.isPending} />
        </label>
        <button className="btn sm" disabled={!c.enabled || test.isPending} title="只检查连接和配置，不提交任务，不花积分"
          onClick={() => test.mutate(c.id, { onSuccess: setResult })}>
          <Plug size={14} /> {test.isPending ? '测试中…' : '测试连接'}
        </button>
        <button className="btn sm" onClick={onEdit}><Pencil size={14} /> 编辑</button>
        <button className="icon-btn" aria-label="删除模型" title="删除模型" onClick={() => setDeleting(true)}><Trash2 size={16} /></button>
      </div>
      {result && (
        <div className="small" style={{ padding: '10px 14px', borderRadius: 12, background: 'var(--in)', color: result.ok ? 'var(--ok)' : 'var(--err)' }}>
          测试{result.ok ? '通过' : '没通过'}：{result.message}
        </div>
      )}

      <div className="stat-row">
        <Stat label="已生成" value={isImage ? `${images.length}${images.length >= 12 ? '+' : ''} 张` : `${c.take_count} 条`} />
        <Stat label="出什么" value={caps ? caps.step_kinds.map((k) => (k === 'video' ? '视频' : k === 'keyframe' ? '图片' : k)).join(' / ') : '—'} />
        <Stat label="参考图上限" value={caps ? String(caps.slots.reference || caps.slots.character || 0) : '—'} />
        <Stat label="同时跑" value={caps ? `${caps.max_parallel} 条` : '—'} />
      </div>

      <div className="detail-grid">
        <Block title="能做什么">
          {!caps ? <div className="small dim">{c.enabled ? '配置有问题，读不到能力。点「编辑」检查。' : '启用后显示'}</div> : (
            <div className="col" style={{ gap: 12 }}>
              <Row k="参考">
                {slots.length ? slots.map(([k, n]) => <span key={k} className="chip">{SLOT_NAMES[k] ?? k}{n > 1 ? ` ×${n}` : ''}</span>)
                  : <span className="small dim">只用提示词</span>}
              </Row>
              {caps.requires?.length ? <Row k="必填">{caps.requires.map((k) => <span key={k} className="chip">{SLOT_NAMES[k] ?? k}</span>)}</Row> : null}
              <Row k="时长">{caps.durations.length ? caps.durations.map((d) => <span key={d} className="chip">{d}s</span>) : <span className="small dim">不限</span>}</Row>
              <Row k="画幅">{caps.aspects.length ? caps.aspects.map((a) => <span key={a} className="chip">{a}</span>) : <span className="small dim">不限</span>}</Row>
            </div>
          )}
        </Block>

        <Block title="怎么接的">
          <div className="col" style={{ gap: 12 }}>
            <Row k="方式"><span className="small">{c.adapter_label}</span></Row>
            {info?.description && <div className="tiny dim" style={{ lineHeight: 1.6, marginTop: -6, paddingLeft: 64 }}>{info.description}</div>}
            {appId && (
              <Row k="工作流">
                <a className="small row" style={{ gap: 4, color: 'var(--acc)' }} href={`https://studio.aigate.cc/workflow?workflowId=${appId}`} target="_blank" rel="noreferrer">
                  {appId} <ExternalLink size={12} />
                </a>
              </Row>
            )}
            {plain.map(([k, v]) => <Row key={k} k={SETTING_NAMES[k]}><span className="small mono ellipsis" title={String(v)}>{String(v)}</span></Row>)}
            <Row k="密钥">
              {c.credential_id
                ? <button className="chip" onClick={() => onOpenKey(c.credential_id!)}><KeyRound size={12} /> {c.credential_name}</button>
                : <span className="small dim">{info?.credential ? '还没选密钥' : '不需要'}</span>}
            </Row>
          </div>
        </Block>
      </div>

      {fields.length > 0 && (
        <Block title={`参数映射 · ${fields.length} 个`}>
          <div className="map-grid">
            {fields.map((f) => {
              const m = mapping[f.key];
              const src = m?.source ?? 'fixed';
              return (
                <div key={f.key} className="row" style={{ gap: 8, minWidth: 0 }}>
                  <span className="small ellipsis grow" title={f.key}>{f.label || f.key}{f.optional ? '' : ' *'}</span>
                  <span className="tiny dim">←</span>
                  <span className={`chip ${src === 'fixed' || src === 'empty' ? '' : 'acc'}`} style={{ flex: 'none' }}>
                    {src === 'fixed' ? `固定 ${m?.value ?? ''}`.trim() : (sources[src] ?? src).replace(/（.*）/, '')}
                  </span>
                </div>
              );
            })}
          </div>
        </Block>
      )}

      {isImage ? (
        <Block title="最近生成">
          {images.length ? (
            <div className="recent-grid">
              {images.map(({ a, j }) => (
                <a key={a.id} href={mediaUrl(a.url)} target="_blank" rel="noreferrer" className="col recent-item" title={j.prompt}>
                  <MediaThumb kind="image" url={a.url} ratio="1" rounded={10} />
                  <div className="tiny dim row" style={{ gap: 4 }}>
                    <span className="grow ellipsis">{a.name}</span>
                    <span>{timeAgo(j.created_at)}</span>
                  </div>
                </a>
              ))}
            </div>
          ) : (
            <div className="row small dim" style={{ gap: 8, padding: '8px 0' }}>
              <Clapperboard size={16} /> 还没用它出过图。镜头首尾帧、参考图、设定图旁边都有「AI 生成」。
            </div>
          )}
        </Block>
      ) : (
      <Block title="最近生成" extra={recent.data?.length ? <span className="tiny dim">点击跳到镜头</span> : null}>
        {recent.data?.length ? (
          <div className="recent-grid">
            {recent.data.map((r) => (
              <Link key={r.take_id} to={`/projects/${r.project_id}?shot=${r.shot_id}`} className="col recent-item" title={`${r.project_name} · ${r.shot_code} · T${r.number}`}>
                <div style={{ position: 'relative' }}>
                  <MediaThumb kind={r.asset.kind} url={r.asset.thumb_url} ratio="16 / 9" rounded={10} />
                  <span className="over-chip" style={{ position: 'absolute', left: 6, bottom: 6 }}>{r.shot_code} · T{r.number}</span>
                </div>
                <div className="tiny dim row" style={{ gap: 4 }}>
                  <span className="grow ellipsis">{r.project_name}</span>
                  <span>{timeAgo(r.created_at)}</span>
                </div>
              </Link>
            ))}
          </div>
        ) : (
          <div className="row small dim" style={{ gap: 8, padding: '8px 0' }}>
            <Clapperboard size={16} /> 还没用它生成过。在镜头里选这个模型，生成的片子会出现在这里。
          </div>
        )}
      </Block>
      )}

      {deleting && <DeleteModel config={c} onClose={() => setDeleting(false)} onDeleted={onDeleted} />}
    </>
  );
}

function DeleteModel({ config, onClose, onDeleted }: { config: ProviderConfig; onClose: () => void; onDeleted: () => void }) {
  const del = useDeleteConfig();
  return (
    <Dialog title={`删除「${config.name}」？`} onClose={onClose} width={440}>
      <div className="small" style={{ lineHeight: 1.7 }}>
        已经生成的 {config.take_count} 条 Take 和视频都会保留，只是以后不能再用这个模型生成或重跑。只想暂时不用的话，关掉「启用」就行。
      </div>
      {del.error && <div className="error-box">{del.error.message}</div>}
      <div className="row">
        <div className="spacer" />
        <button className="btn ghost" onClick={onClose}>取消</button>
        <button className="btn primary" style={{ background: 'var(--err)', color: '#fff' }} disabled={del.isPending}
          onClick={() => del.mutate(config.id, { onSuccess: () => { onClose(); onDeleted(); } })}>删除</button>
      </div>
    </Dialog>
  );
}

// ---------------- 密钥详情 ----------------

function KeyDetail({ k, models, onEdit, onDeleted, onOpenModel }: {
  k: Credential; models: ProviderConfig[]; onEdit: () => void; onDeleted: () => void; onOpenModel: (id: string) => void;
}) {
  const del = useDeleteCredential();
  const catalog = useAdapters();
  const [deleting, setDeleting] = useState(false);
  const using = models.filter((m) => m.credential_id === k.id);

  return (
    <>
      <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div className="grow" style={{ minWidth: 240 }}>
          <div className="row" style={{ gap: 10 }}>
            <KeyRound size={20} className="dim" />
            <h2 style={{ fontSize: 22, fontWeight: 600, margin: 0 }}>{k.name}</h2>
          </div>
          <div className="small dim" style={{ marginTop: 6 }}>{catalog.data?.credential_kinds[k.kind] ?? k.kind}</div>
        </div>
        <button className="btn sm" onClick={onEdit}><Pencil size={14} /> 改名 / 更换</button>
        <button className="icon-btn" aria-label="删除密钥" title={using.length ? '有模型在用，不能删' : '删除密钥'}
          disabled={using.length > 0} onClick={() => setDeleting(true)}><Trash2 size={16} /></button>
      </div>

      <div className="stat-row">
        <Stat label="末尾 4 位" value={`••••${k.hint}`} mono />
        <Stat label="在用的模型" value={`${using.length} 个`} />
        <Stat label="最近使用" value={k.last_used_at ? timeAgo(k.last_used_at) : '没用过'} />
        <Stat label="更新于" value={timeAgo(k.updated_at)} />
      </div>

      <Block title="哪些模型在用">
        {using.length ? (
          <div className="col" style={{ gap: 6 }}>
            {using.map((m) => (
              <button key={m.id} className="models-item" onClick={() => onOpenModel(m.id)}>
                <span className={`dot ${m.enabled ? 'ok' : ''}`} />
                <span className="grow ellipsis" style={{ textAlign: 'left' }}>{m.name}</span>
                <span className="tiny dim">{m.adapter_label}</span>
                <ArrowUpRight size={14} className="dim" />
              </button>
            ))}
          </div>
        ) : <div className="small dim">没有模型在用，可以删掉。</div>}
      </Block>

      <Block title="说明">
        <div className="small dim" style={{ lineHeight: 1.8 }}>
          密钥只在这台电脑的后端里解密使用，不会出现在网页里。换了新密钥点「改名 / 更换」，所有用它的模型自动用新的；
          怀疑泄露就去对应平台作废旧密钥，再在这里更换。
        </div>
      </Block>

      {deleting && (
        <Dialog title={`删除密钥「${k.name}」？`} onClose={() => setDeleting(false)} width={420}>
          {del.error && <div className="error-box">{del.error instanceof ApiError ? del.error.message : '删除失败'}</div>}
          <div className="row">
            <div className="spacer" />
            <button className="btn ghost" onClick={() => setDeleting(false)}>取消</button>
            <button className="btn primary" style={{ background: 'var(--err)', color: '#fff' }}
              onClick={() => del.mutate(k.id, { onSuccess: () => { setDeleting(false); onDeleted(); } })}>删除</button>
          </div>
        </Dialog>
      )}
    </>
  );
}

// ---------------- 小部件 ----------------

function Stat({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="stat">
      <div className="tiny dim">{label}</div>
      <div className={mono ? 'mono' : ''} style={{ fontSize: 18, fontWeight: 600, marginTop: 4 }}>{value}</div>
    </div>
  );
}

function Block({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <div className="block col" style={{ gap: 12 }}>
      <div className="row"><span className="label grow">{title}</span>{extra}</div>
      {children}
    </div>
  );
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="row" style={{ gap: 10, alignItems: 'flex-start', minWidth: 0 }}>
      <span className="small dim" style={{ flex: '0 0 54px', lineHeight: '26px' }}>{k}</span>
      <div className="row grow" style={{ gap: 6, flexWrap: 'wrap', minWidth: 0, minHeight: 26 }}>{children}</div>
    </div>
  );
}
