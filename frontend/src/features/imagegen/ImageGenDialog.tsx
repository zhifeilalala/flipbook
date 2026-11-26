import { useQueryClient } from '@tanstack/react-query';
import { Check, FolderOpen, ImagePlus, Loader2, Plus, RotateCcw, Sparkles, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import { uploadAsset } from '../../api/connections';
import { useDeleteAsset } from '../../api/library';
import { targetKey, useGenerateImages, useImageJobs, useImageProviders } from '../../api/images';
import type { Asset, ImageJob, ImageTarget } from '../../api/types';
import Dialog from '../../components/Dialog';
import Dropdown, { Option } from '../../components/Dropdown';
import MediaThumb from '../../components/MediaThumb';
import { openViewer, viewItem } from '../../components/Viewer';
import { platform } from '../../platform';
import LibraryPicker, { type Picked } from '../library/LibraryPicker';
import { assetItem, fit, refCap, refKey, weight, type Ref } from '../shots/materials';

const COMMON_ASPECTS = ['16:9', '9:16', '1:1', '4:3', '3:4'];

export interface PromptSource {
  label: string;
  text: string;
}

/**
 * 生图弹窗。所有要「生成一张图」的地方都打开它，只是带的上下文不同：
 * - target：图是给谁的（镜头首帧 / 尾帧 / 参考、某个设定、或只进素材库），右边按它列出历史结果
 * - onUse：点「用这张」时怎么放（设为首帧、加进设定…）；不传就只是存在素材库里
 * 生成的图不管用没用都在素材库里（来源「生成」），关掉弹窗也不会丢，下次打开还在右边。
 */
export default function ImageGenDialog({
  projectId, title, target, initialPrompt = '', promptSources = [], initialRefs = [], aspect, useLabel = '用这张',
  usedIds = [], onUse, altLabel, onAlt, onClose,
}: {
  projectId: string | null;
  title: string;
  target: ImageTarget | null;
  initialPrompt?: string;
  promptSources?: PromptSource[];
  initialRefs?: Ref[];
  aspect?: string;
  useLabel?: string;
  usedIds?: string[];
  onUse?: (asset: Asset) => unknown | Promise<unknown>;
  /** 第二种用法（比如「再加一张」），按钮小一点 */
  altLabel?: string;
  onAlt?: (asset: Asset) => unknown | Promise<unknown>;
  onClose: () => void;
}) {
  const providers = useImageProviders();
  const generate = useGenerateImages();
  const key = targetKey(target);
  const jobs = useImageJobs(key, projectId);

  const [providerId, setProviderId] = useState<string>();
  useEffect(() => { platform.store.get('image-provider').then((v) => v && setProviderId(v)); }, []);
  const provider = providers.data.find((p) => p.id === providerId) ?? providers.data[0];
  const caps = provider?.capabilities;
  const cap = refCap(caps);

  const [prompt, setPrompt] = useState(initialPrompt);
  const [negative, setNegative] = useState('');
  const [refs, setRefs] = useState<Ref[]>(initialRefs);
  const aspects = caps?.aspects.length ? caps.aspects : COMMON_ASPECTS;
  const [chosenAspect, setAspect] = useState(aspect ?? '16:9');
  const effAspect = aspects.includes(chosenAspect) ? chosenAspect : aspects[0];
  const [count, setCount] = useState(1);
  const [seed, setSeed] = useState('');
  const [picking, setPicking] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [used, setUsed] = useState<Set<string>>(new Set(usedIds));
  // 外面的「在用」变了（比如换了主图）就跟着变
  const usedKey = usedIds.join(',');
  useEffect(() => { setUsed(new Set(usedIds)); }, [usedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [using, setUsing] = useState<string | null>(null);

  const { over } = useMemo(() => fit(refs, cap), [refs, cap]);
  const sentRefs = refs.filter((r) => !over.has(refKey(r)));
  // 发送时的叫法：按顺序 图1、图2…，设定占它那几张（和后端 mentions.py 一致）
  const labels = new Map<string, string>();
  sentRefs.reduce((n, r) => {
    const w = weight(r);
    labels.set(refKey(r), w > 1 ? `图${n + 1}-${n + w}` : `图${n + 1}`);
    return n + w;
  }, 0);

  const blocker = !provider ? '没有可用的出图模型'
    : !prompt.trim() ? '先写提示词'
      : caps?.requires?.includes('reference') && sentRefs.length === 0 ? '这个模型至少要 1 张参考图' : '';

  const run = () => {
    if (blocker || !provider) return;
    setError('');
    generate.mutate({
      provider: provider.id, prompt, project_id: projectId, refs: sentRefs.map(refKey), target, count,
      negative: negative.trim() || null, aspect: effAspect, seed: seed ? Number(seed) : null,
    }, { onError: (e) => setError(e.message) });
  };

  const addRefs = (items: Ref[]) => setRefs((xs) => {
    const has = new Set(xs.map(refKey));
    return [...xs, ...items.filter((r) => !has.has(refKey(r)))];
  });

  const upload = async () => {
    const files = await platform.pickFiles({ accept: ['image/*'], multiple: true });
    if (!files.length) return;
    setUploading(true);
    try {
      addRefs((await Promise.all(files.map((f) => uploadAsset(f, projectId)))).map(assetItem));
    } catch (e) {
      setError(e instanceof Error ? e.message : '上传失败');
    } finally {
      setUploading(false);
    }
  };

  const fromPicked = (ps: Picked[]): Ref[] =>
    ps.map((p) => p.type === 'asset' ? assetItem(p.asset) : {
      type: 'entity' as const, id: p.entity.id, name: p.entity.name, kind: p.entity.kind, thumb_url: p.entity.cover_url,
      url: p.entity.images[0]?.asset.url ?? null, images: p.entity.images.filter((i) => i.asset.kind === 'image').map((i) => i.asset),
    });

  const use = async (a: Asset, how: 'use' | 'alt' = 'use') => {
    const fn = how === 'alt' ? onAlt : onUse;
    if (!fn) return;
    setUsing(a.id);
    setError('');
    try {
      await fn(a);
      setUsed((s) => new Set(s).add(a.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : '没放成功');
    } finally {
      setUsing(null);
    }
  };

  const retry = (j: ImageJob) => api(`/jobs/${j.id}/retry`, { method: 'POST' }).then(() => jobs.refetch()).catch((e) => setError(e.message));
  const qc = useQueryClient();
  const delAsset = useDeleteAsset();
  /** 删除一张结果：软删除，从素材库和用到它的设定里拿掉；已经是设定的图，先确认 */
  const remove = (a: Asset) => {
    if (used.has(a.id) && !window.confirm('这张图正在使用，删除后会同时从设定里拿掉。继续？')) return;
    setError('');
    delAsset.mutate(a.id, {
      onSuccess: () => { qc.invalidateQueries({ queryKey: ['image-jobs'] }); setUsed((u) => { const n = new Set(u); n.delete(a.id); return n; }); },
      onError: (e) => setError(e.message),
    });
  };
  // 成功的任务图全删光了就不再占一格（不然会显示「没有生成出图」）
  const list = (jobs.data ?? []).filter((j) => !(j.status === 'done' && j.outputs.length === 0));
  /** 点结果看大图：所有结果连着翻，大图上也能直接「用这张」 */
  const view = (a: Asset) => {
    const all = list.flatMap((j) => (j.status === 'done' ? j.outputs : []));
    openViewer(all.map(viewItem), Math.max(0, all.findIndex((x) => x.id === a.id)), [
      ...(onUse ? [{ label: <><Check size={14} /> {useLabel}</>, primary: true, onClick: (_: unknown, i: number) => use(all[i]).then(() => true) }] : []),
      ...(onAlt && altLabel ? [{ label: altLabel, onClick: (_: unknown, i: number) => use(all[i], 'alt').then(() => true) }] : []),
    ]);
  };

  return (
    <Dialog title={title} onClose={onClose} width={1080}>
      <div className="imggen">
        {/* 左：怎么生成 */}
        <div className="col" style={{ gap: 14, minWidth: 0 }}>
          <div className="col" style={{ gap: 6 }}>
            <div className="label">出图模型</div>
            {providers.isLoading ? <div className="small dim">检查中…</div> : providers.data.length === 0 ? (
              <div className="small" style={{ lineHeight: 1.7, padding: '10px 12px', borderRadius: 12, background: 'var(--in)' }}>
                还没有能出图的模型。到 <Link to="/models" onClick={onClose} style={{ color: 'var(--acc)' }}>模型与密钥</Link> 添加「阿里云百炼 · 生图」，填上百炼 API Key 就能用。
              </div>
            ) : (
              <Dropdown block value={provider?.name ?? '选择模型'} width={320}>
                {(close) => providers.data.map((p) => {
                  const n = refCap(p.capabilities);
                  return (
                    <Option key={p.id} selected={p.id === provider?.id} hint={n ? `参考图×${n}` : '只文生图'}
                      onClick={() => { setProviderId(p.id); platform.store.set('image-provider', p.id); close(); }}>
                      {p.name}
                    </Option>
                  );
                })}
              </Dropdown>
            )}
          </div>

          <div className="col" style={{ gap: 6 }}>
            <div className="row">
              <span className="label grow">提示词</span>
              {promptSources.filter((s) => s.text.trim()).map((s) => (
                <button key={s.label} className="btn ghost" style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                  onClick={() => setPrompt(s.text)} title={s.text}>{s.label}</button>
              ))}
            </div>
            <textarea className="field" rows={7} value={prompt} onChange={(e) => setPrompt(e.target.value)} autoFocus
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) run(); }}
              placeholder="画面里有什么、什么光线和风格。用了参考图就写「图1 里的人…」，按下面的顺序数。"
              style={{ resize: 'vertical', lineHeight: 1.6 }} />
          </div>

          <div className="col" style={{ gap: 6 }}>
            <div className="row">
              <span className="label grow">参考图</span>
              <span className="tiny dim">{cap ? `${sentRefs.reduce((n, r) => n + weight(r), 0)}/${cap}` : ''}</span>
            </div>
            {provider && !cap ? (
              <div className="tiny dim" style={{ lineHeight: 1.6 }}>「{provider.name}」只能文生图{refs.length ? '，下面的参考图不会发送' : ''}。</div>
            ) : null}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(64px, 1fr))', gap: 6 }}>
              {refs.map((r) => {
                const off = over.has(refKey(r)) || !cap;
                return (
                  <div key={refKey(r)} title={`${r.name}${off ? '（超出模型上限，不发送）' : ''}`}
                    style={{ position: 'relative', borderRadius: 10, overflow: 'hidden', opacity: off ? 0.45 : 1,
                      outline: r.type === 'entity' ? '2px solid var(--acc)' : 'none', outlineOffset: -2 }}>
                    <MediaThumb kind="image" url={r.thumb_url} alt={r.name} rounded={0} />
                    {!off && <span className="over-chip" style={{ position: 'absolute', left: 3, top: 3, fontSize: 10, padding: '1px 5px' }}>{labels.get(refKey(r))}</span>}
                    <button className="icon-btn" aria-label={`移除 ${r.name}`} onClick={() => setRefs((xs) => xs.filter((x) => refKey(x) !== refKey(r)))}
                      style={{ position: 'absolute', right: 2, top: 2, width: 20, height: 20, background: 'var(--chip-bg)', color: '#fff' }}>
                      <X size={11} />
                    </button>
                  </div>
                );
              })}
              <button onClick={() => setPicking(true)} className="col imggen-add" title="从素材库选（设定、截帧、之前生成的图）">
                <FolderOpen size={15} /><span className="tiny">素材库</span>
              </button>
              <button onClick={upload} disabled={uploading} className="col imggen-add" title="从电脑选图，同时存进素材库">
                <Plus size={15} /><span className="tiny">{uploading ? '上传中' : '上传'}</span>
              </button>
            </div>
          </div>

          <input className="field" value={negative} onChange={(e) => setNegative(e.target.value)}
            placeholder="不想要的（反向提示词，可选；部分模型才用）" style={{ height: 36 }} />

          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <Dropdown label="画幅" value={effAspect} width={240}>
              {(close) => (
                <div className="option-grid">
                  {aspects.map((a) => <Option key={a} selected={a === effAspect} onClick={() => { setAspect(a); close(); }}>{a}</Option>)}
                </div>
              )}
            </Dropdown>
            <Dropdown label="张数" value={`${count} 张`} width={200}>
              {(close) => (
                <div className="option-grid">
                  {[1, 2, 3, 4].map((n) => <Option key={n} selected={n === count} onClick={() => { setCount(n); close(); }}>{n}</Option>)}
                </div>
              )}
            </Dropdown>
            <Dropdown label="Seed" value={seed || '随机'} width={220} align="right">
              <div className="col" style={{ gap: 8, padding: 6 }}>
                <input className="field" inputMode="numeric" value={seed} placeholder="留空就随机"
                  onChange={(e) => setSeed(e.target.value.replace(/\D/g, ''))} />
                <div className="tiny dim">填了就固定，多张依次 +1。</div>
              </div>
            </Dropdown>
          </div>

          {error && <div className="error-box">{error}</div>}
          <div className="row" style={{ gap: 8 }}>
            {blocker && <span className="small" style={{ color: 'var(--warn)' }}>{blocker}</span>}
            <div className="spacer" />
            <button className="btn primary" style={{ height: 40, borderRadius: 20 }} disabled={!!blocker || generate.isPending}
              onClick={run} title="Ctrl / ⌘ + Enter">
              <Sparkles size={16} /> 生成 {count} 张
            </button>
          </div>
        </div>

        {/* 右：结果 */}
        <div className="col imggen-results" style={{ gap: 10, minWidth: 0 }}>
          <div className="row">
            <span className="label grow">结果 · 都已存进素材库</span>
            {list.length > 0 && <span className="tiny dim">{list.filter((j) => j.status === 'done').length} 张</span>}
          </div>
          {list.length === 0 ? (
            <div className="col dim" style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 280 }}>
              <ImagePlus size={28} />
              <div className="small">生成的图会出现在这里</div>
            </div>
          ) : (
            <div className="imggen-grid">
              {list.map((j) => <JobCard key={j.id} job={j} used={used} using={using} useLabel={onUse ? useLabel : undefined}
                altLabel={onAlt ? altLabel : undefined} onAlt={(a) => use(a, 'alt')}
                onUse={(a) => use(a)} onDelete={remove} onView={view} onRetry={() => retry(j)}
                onAsRef={(a) => addRefs([assetItem(a)])} onPrompt={() => setPrompt(j.prompt)} />)}
            </div>
          )}
        </div>
      </div>

      {picking && (
        <LibraryPicker projectId={projectId ?? undefined} kinds={['image']} title="选参考图" onClose={() => setPicking(false)}
          onPick={(ps) => addRefs(fromPicked(ps))} />
      )}
    </Dialog>
  );
}

function JobCard({ job, used, using, useLabel, onUse, altLabel, onAlt, onView, onRetry, onAsRef, onPrompt, onDelete }: {
  job: ImageJob;
  used: Set<string>;
  using: string | null;
  useLabel?: string;
  onUse: (a: Asset) => void;
  altLabel?: string;
  onAlt: (a: Asset) => void;
  onView: (a: Asset) => void;
  onRetry: () => void;
  onAsRef: (a: Asset) => void;
  onPrompt: () => void;
  onDelete: (a: Asset) => void;
}) {
  const ratio = (job.aspect ?? '1:1').replace(':', ' / ');
  if (job.status === 'queued' || job.status === 'running') {
    return (
      <div className="col imggen-ph" style={{ aspectRatio: ratio }}>
        <Loader2 size={20} className="spin" />
        <span className="tiny">{job.status === 'queued' ? '排队中' : job.progress ? `${Math.round(job.progress * 100)}%` : '生成中'}</span>
      </div>
    );
  }
  if (job.status === 'failed' || job.outputs.length === 0) {
    return (
      <div className="col imggen-ph" style={{ aspectRatio: ratio, color: 'var(--err)', padding: 10 }}>
        <span className="tiny" style={{ lineHeight: 1.5, textAlign: 'center', overflow: 'hidden' }}>{job.error ?? '没有生成出图'}</span>
        <button className="btn sm" onClick={onRetry}><RotateCcw size={12} /> 重试</button>
      </div>
    );
  }
  return (
    <>
      {job.outputs.map((a) => {
        const isUsed = used.has(a.id);
        return (
          <div key={a.id} className="col imggen-card" style={{ gap: 6 }}>
            <button className="zoomable" onClick={() => onView(a)} title={`点击看大图\n${a.name}\n${job.prompt}`}>
              <MediaThumb kind="image" url={a.url} alt={a.name} ratio={ratio} rounded={10} />
              {isUsed && <span className="over-chip" style={{ position: 'absolute', left: 6, top: 6, background: 'var(--ok)', color: '#fff' }}><Check size={10} /> 在用</span>}
            </button>
            <div className="imggen-actions">
              {(useLabel || (altLabel && !isUsed)) && (
                <div className="imggen-main">
                  {useLabel && (
                    <button className="btn sm primary" disabled={using === a.id} onClick={() => onUse(a)}>
                      {using === a.id ? '放入中…' : isUsed ? `✓ ${useLabel}` : useLabel}
                    </button>
                  )}
                  {altLabel && !isUsed && (
                    <button className="btn sm" disabled={using === a.id} onClick={() => onAlt(a)}>{altLabel}</button>
                  )}
                </div>
              )}
              <div className="imggen-sub">
                <button className="btn sm ghost" title="把这张加进参考图，再改提示词生成" onClick={() => onAsRef(a)}>参考</button>
                <button className="btn sm ghost" title="把当时的提示词放回左边" onClick={onPrompt}>提示词</button>
                <button className="btn sm ghost danger" title="删除这张图（从素材库里拿掉）" onClick={() => onDelete(a)}><Trash2 size={13} /> 删除</button>
              </div>
            </div>
          </div>
        );
      })}
    </>
  );
}
