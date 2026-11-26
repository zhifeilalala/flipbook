import { Camera, Globe2, ImageOff, Loader2, Maximize2, Plus, Search, Sparkles, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { uploadAsset } from '../../api/connections';
import { useProjects } from '../../api/hooks';
import { useAssets, useEntities, useLibraryNeeds, useLibrarySummary, useRefreshLibrary, useSaveEntity, type LibraryScope } from '../../api/library';
import type { EntityKind } from '../../api/types';
import Dropdown, { Option } from '../../components/Dropdown';
import MediaThumb from '../../components/MediaThumb';
import { openViewer, viewItem } from '../../components/Viewer';
import { setCurrentProject, useCurrentProject } from '../../lib/currentProject';
import { platform } from '../../platform';
import AssetDetailPanel from './AssetDetailPanel';
import EntityDetailPanel from './EntityDetailPanel';
import FillMissing, { BareShotRow, useBareShots, useGenerating } from './FillMissing';
import { KIND_NAMES } from './names';
import NewEntityDialog from './NewEntityDialog';

type Cat = { group: 'entity'; kind: EntityKind } | { group: 'asset'; kind: string } | { group: 'all' } | { group: 'generated' } | { group: 'needs' };

const CAT_TITLES: Record<string, string> = { all: '全部文件', generated: 'AI 生成的', needs: '待补清单' };

const ENTITY_KINDS: EntityKind[] = ['character', 'location', 'style', 'prop'];
const FILE_KINDS = ['image', 'video', 'audio', 'doc'];

/**
 * 素材库：左边分类，中间网格，右边详情。
 * 「设定」是有名字的一组图（角色三视图、场景几个角度…），镜头里整组引用；「文件」是上传或生成的单个素材。
 */
export default function LibraryPage() {
  const projects = useProjects();
  const [params, setParams] = useSearchParams();
  const [projectId, setProjectId] = useState<string | undefined>(params.get('project') ?? undefined);
  const [global, setGlobal] = useState(params.get('scope') === 'global');
  const [cat, setCat] = useState<Cat>({ group: 'entity', kind: 'character' });
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<{ type: 'entity' | 'asset'; id: string } | null>(() => {
    const id = params.get('entity');
    return id ? { type: 'entity', id } : null;
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // 没指定项目、或指定的项目已经删除时：跟着「当前项目」，再不行用最近的项目；一个项目都没有就看全局
  const current = useCurrentProject();
  useEffect(() => {
    if (!projects.data) return;
    if (projectId && projects.data.some((p) => p.id === projectId)) return;
    if (!projects.data.length) {
      setProjectId(undefined);
      setGlobal(true);
      return;
    }
    setProjectId(current && projects.data.some((p) => p.id === current) ? current : projects.data[0].id);
    setSelected(null);
  }, [projects.data, projectId, current]);
  useEffect(() => {
    if (!projectId) return;
    setCurrentProject(projectId);
    setParams(global ? { project: projectId, scope: 'global' } : { project: projectId }, { replace: true });
  }, [projectId, global, setParams]);

  const scope: LibraryScope = { projectId, scope: global ? 'global' : 'project' };
  const summary = useLibrarySummary(scope);
  const entities = useEntities(scope, cat.group === 'entity' ? cat.kind : undefined, q || undefined);
  const assets = useAssets(scope, { kind: cat.group === 'asset' ? cat.kind : undefined, source: cat.group === 'generated' ? 'generated' : undefined, q: q || undefined });
  useEffect(() => { if (global && cat.group === 'needs') setCat({ group: 'entity', kind: 'character' }); }, [global, cat.group]);
  const saveEntity = useSaveEntity();
  const needs = useLibraryNeeds(global ? undefined : projectId);
  const bare = useBareShots(global ? undefined : projectId);
  const missingCount = (needs.data?.filter((n) => n.image_count === 0).length ?? 0) + (bare.data?.length ?? 0);
  const generating = useGenerating(cat.group === 'needs' ? projectId : undefined);
  const generatingIds = generating.entities;
  const refresh = useRefreshLibrary();
  const project = projects.data?.find((p) => p.id === projectId);
  const targetProject = global ? null : projectId;

  // 新建设定：先弹表单填好再建，不先冒出一个空的「新角色」
  const [creating, setCreating] = useState<EntityKind | null>(null);
  const newEntity = () => { if (cat.group === 'entity') setCreating(cat.kind); };

  const upload = async () => {
    const files = await platform.pickFiles({ accept: ['image/*', 'video/*', 'audio/*', '.txt', '.md', '.pdf', '.json'], multiple: true });
    if (!files.length) return;
    setBusy(true);
    setError('');
    try {
      const up = await Promise.all(files.map((f) => uploadAsset(f, targetProject)));
      refresh();
      setCat({ group: 'asset', kind: up[0].kind });
      if (up.length === 1) setSelected({ type: 'asset', id: up[0].id });
    } catch (e) {
      setError(e instanceof Error ? e.message : '上传失败');
    } finally {
      setBusy(false);
    }
  };

  // 从别处（比如镜头的「分镜需要」）带着 ?entity= 跳过来：切到它的分类、选中、滚到它的卡片。
  // 地址栏的 entity 参数会被上面的 effect 抹掉，所以挂载时先记下来
  const [focusId, setFocusId] = useState(params.get('entity'));
  const [scrollId, setScrollId] = useState<string | null>(null);
  const focusEntity = useEntities({ projectId, scope: 'all' }).data?.find((e) => e.id === focusId);
  useEffect(() => {
    if (!focusEntity) return;
    setCat({ group: 'entity', kind: focusEntity.kind });
    setGlobal(!focusEntity.project_id);
    setSelected({ type: 'entity', id: focusEntity.id });
    setScrollId(focusEntity.id);
    setFocusId(null);
  }, [focusEntity?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!scrollId) return;
    const el = document.getElementById(`lib-card-${scrollId}`);
    if (!el) return;   // 分类 / 范围切换后列表还没刷出来，等下一次
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setScrollId(null);
  }, [scrollId, entities.data]);

  const isOn = (c: Cat) => JSON.stringify(c) === JSON.stringify(cat);
  const CatBtn = ({ c, label, n }: { c: Cat; label: string; n?: number }) => (
    <button className={`option ${isOn(c) ? 'on' : ''}`} onClick={() => { setCat(c); setSelected(null); }}
      style={{ display: 'flex', alignItems: 'center', borderRadius: 12 }}>
      <span className="grow">{label}</span>
      {n != null && <span className="tiny dim">{n}</span>}
    </button>
  );

  return (
    <main className="lib" style={{ padding: 0 }}>
      <aside className="panel lib-cats col">
        <div className="col" style={{ gap: 6 }}>
          <div className="seg">
            <button className={!global ? 'on' : ''} onClick={() => { setGlobal(false); setSelected(null); }}>本项目</button>
            <button className={global ? 'on' : ''} onClick={() => { setGlobal(true); setSelected(null); }}>全局</button>
          </div>
          {!global ? (
            <Dropdown value={project?.name ?? (projects.data?.length === 0 ? '还没有项目' : '选择项目')} width={240} block title={project?.name}>
              {(close) => (
                <>
                  <div className="label" style={{ padding: '6px 10px 4px' }}>切换项目</div>
                  {projects.data?.map((p) => (
                    <Option key={p.id} selected={p.id === projectId} hint={`${p.shot_count} 镜`}
                      onClick={() => { setProjectId(p.id); setSelected(null); close(); }}>{p.name}</Option>
                  ))}
                </>
              )}
            </Dropdown>
          ) : (
            <div className="tiny dim" style={{ lineHeight: 1.6, padding: '4px 4px 0' }}>全局素材所有项目都能用，适合固定班底的角色、常用风格。</div>
          )}
        </div>

        <div className="label">设定</div>
        {ENTITY_KINDS.map((k) => <CatBtn key={k} c={{ group: 'entity', kind: k }} label={KIND_NAMES[k]} n={summary.data?.entities[k]} />)}
        <div className="label">文件</div>
        <CatBtn c={{ group: 'all' }} label="全部" n={summary.data?.all} />
        {FILE_KINDS.map((k) => <CatBtn key={k} c={{ group: 'asset', kind: k }} label={KIND_NAMES[k]} n={summary.data?.assets[k as 'image']} />)}
        <div className="label">智能分组</div>
        {!global && <CatBtn c={{ group: 'needs' }} label="待补清单" n={missingCount || undefined} />}
        <CatBtn c={{ group: 'generated' }} label="AI 生成的" n={summary.data?.generated} />
      </aside>

      <section className="col lib-main">
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <h1 style={{ fontSize: 22, fontWeight: 600, margin: 0, marginRight: 'auto' }}>
            {'kind' in cat ? KIND_NAMES[cat.kind] : CAT_TITLES[cat.group]}
            {global && <span className="chip" style={{ marginLeft: 10, verticalAlign: 'middle' }}><Globe2 size={12} /> 全局</span>}
          </h1>
          <label className="row" style={{ width: 220, height: 40, padding: '0 12px', borderRadius: 20, background: 'var(--sf)', color: 'var(--dim)' }}>
            <Search size={16} />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索" style={{ flex: 1, minWidth: 0, background: 'none', border: 0, outline: 'none' }} />
          </label>
          <button className="btn" onClick={upload} disabled={busy || (!global && !projectId)}><Upload size={16} /> {busy ? '上传中…' : '上传文件'}</button>
          {cat.group === 'entity' && (
            <button className="btn primary" onClick={newEntity} disabled={!global && !projectId}><Plus size={16} /> 新建{KIND_NAMES[cat.kind]}</button>
          )}
        </div>
        {error && <div className="error-box">{error}</div>}
        {!global && projects.data?.length === 0 && (
          <Empty text="还没有项目。切到「全局」看所有项目都能用的素材，或者先在首页新建 / 导入一个项目。" />
        )}

        {cat.group === 'needs' && (
          <div className="col" style={{ gap: 8 }}>
            <div className="small dim" style={{ lineHeight: 1.7 }}>
              分镜里写到的角色、场景、道具。缺图的排在前面；点一行打开设定，把图加进去就行，文件名随意。
            </div>
            {projectId && needs.data && <FillMissing projectId={projectId} rows={needs.data} shots={bare.data ?? []} />}
            {/* 缺图的设定 → 没参考的镜头 → 已经有图的设定 */}
            {needs.data?.filter((n) => n.image_count === 0).map((n) => (
              <button key={`${n.kind}:${n.name}`} className={`needs-row ${selected?.id === n.entity_id ? 'on' : ''}`}
                onClick={async () => {
                  const id = n.entity_id ?? (await saveEntity.mutateAsync({ kind: n.kind, name: n.name, project_id: projectId })).id;
                  setSelected({ type: 'entity', id });
                }}>
                {n.cover_url ? <MediaThumb kind="image" url={n.cover_url} size={44} rounded={10} />
                  : <span className="need-ph" style={{ width: 44, height: 44, borderRadius: 10 }}><ImageOff size={18} /></span>}
                <div className="col grow" style={{ gap: 4, minWidth: 0 }}>
                  <div className="row" style={{ gap: 8 }}>
                    <span style={{ fontWeight: 500 }}>{n.name}</span>
                    <span className="chip" style={{ height: 22 }}>{KIND_NAMES[n.kind]}</span>
                  </div>
                  <div className="tiny dim ellipsis">{n.shots.length} 个镜头：{n.shots.map((x) => x.code).join('、')}</div>
                </div>
                {n.entity_id && generatingIds.has(n.entity_id) ? (
                  <span className="small row" style={{ flex: 'none', gap: 4, color: 'var(--acc)' }}><Loader2 size={13} className="spin" /> 生成中</span>
                ) : (
                  <span className="small" style={{ flex: 'none', color: n.image_count ? 'var(--ok)' : 'var(--warn)' }}>
                    {n.image_count ? `${n.image_count} 张图` : n.entity_id ? (n.has_prompt ? '缺图' : '缺图 · 没写提示词') : '未建 · 缺图'}
                  </span>
                )}
              </button>
            ))}
            {projectId && bare.data?.map((b) => <BareShotRow key={b.id} projectId={projectId} shot={b} generating={generating.shots.has(b.id)} />)}
            {needs.data?.filter((n) => n.image_count > 0).map((n) => (
              <button key={`${n.kind}:${n.name}`} className={`needs-row ${selected?.id === n.entity_id ? 'on' : ''}`}
                onClick={async () => {
                  const id = n.entity_id ?? (await saveEntity.mutateAsync({ kind: n.kind, name: n.name, project_id: projectId })).id;
                  setSelected({ type: 'entity', id });
                }}>
                {n.cover_url ? <MediaThumb kind="image" url={n.cover_url} size={44} rounded={10} />
                  : <span className="need-ph" style={{ width: 44, height: 44, borderRadius: 10 }}><ImageOff size={18} /></span>}
                <div className="col grow" style={{ gap: 4, minWidth: 0 }}>
                  <div className="row" style={{ gap: 8 }}>
                    <span style={{ fontWeight: 500 }}>{n.name}</span>
                    <span className="chip" style={{ height: 22 }}>{KIND_NAMES[n.kind]}</span>
                  </div>
                  <div className="tiny dim ellipsis">{n.shots.length} 个镜头：{n.shots.map((x) => x.code).join('、')}</div>
                </div>
                {n.entity_id && generatingIds.has(n.entity_id) ? (
                  <span className="small row" style={{ flex: 'none', gap: 4, color: 'var(--acc)' }}><Loader2 size={13} className="spin" /> 生成中</span>
                ) : (
                  <span className="small" style={{ flex: 'none', color: n.image_count ? 'var(--ok)' : 'var(--warn)' }}>
                    {n.image_count ? `${n.image_count} 张图` : n.entity_id ? (n.has_prompt ? '缺图' : '缺图 · 没写提示词') : '未建 · 缺图'}
                  </span>
                )}
              </button>
            ))}
            {needs.data?.length === 0 && !bare.data?.length && <Empty text="分镜里还没写角色、场景或道具。导入分镜时 AI 会列出来。" />}
          </div>
        )}

        <div className="lib-grid">
          {cat.group === 'needs' ? null : cat.group === 'entity'
            ? entities.data?.map((e) => (
                <button key={e.id} id={`lib-card-${e.id}`} className={`lib-card ${selected?.id === e.id ? 'on' : ''}`} onClick={() => setSelected({ type: 'entity', id: e.id })}
                  onDoubleClick={() => openViewer(e.images.map((i) => viewItem(i.asset)))}>
                  <div style={{ position: 'relative' }}>
                    <MediaThumb kind={e.kind} url={e.cover_url} alt={e.name} ratio="4 / 5" rounded={12} />
                    {e.images.length > 0 && (
                      <span role="button" tabIndex={0} className="zoom-btn" title="看大图（双击卡片也行）" aria-label={`看 ${e.name} 的大图`}
                        onClick={(ev) => { ev.stopPropagation(); openViewer(e.images.map((i) => viewItem(i.asset))); }}
                        onKeyDown={(ev) => { if (ev.key === 'Enter') { ev.stopPropagation(); openViewer(e.images.map((i) => viewItem(i.asset))); } }}>
                        <Maximize2 size={14} />
                      </span>
                    )}
                    {e.images.length > 1 && (
                      <div className="row" style={{ position: 'absolute', left: 6, right: 6, bottom: 6, gap: 4 }}>
                        {e.images.slice(1, 4).map((i) => <MediaThumb key={i.asset.id} kind="image" url={i.asset.thumb_url} size={30} rounded={6} />)}
                        {e.images.length > 4 && <span className="over-chip tiny">+{e.images.length - 4}</span>}
                      </div>
                    )}
                  </div>
                  <div className="small ellipsis" style={{ fontWeight: 500 }}>{e.name}</div>
                  <div className="tiny dim">{e.images.length} 张图{e.shot_count ? ` · ${e.shot_count} 个镜头` : ''}{!global && !e.project_id ? ' · 全局' : ''}</div>
                </button>
              ))
            : assets.data?.map((a, idx) => (
                <button key={a.id} className={`lib-card ${selected?.id === a.id ? 'on' : ''}`} onClick={() => setSelected({ type: 'asset', id: a.id })}
                  onDoubleClick={() => openViewer((assets.data ?? []).map(viewItem), idx)}>
                  <div style={{ position: 'relative' }}>
                    <MediaThumb kind={a.kind} url={a.thumb_url} alt={a.name} ratio="16 / 10" rounded={12} />
                    {(a.kind === 'image' || a.kind === 'video') && (
                      <span role="button" tabIndex={0} className="zoom-btn" title="看大图（双击卡片也行），← → 翻看" aria-label={`看 ${a.name} 的大图`}
                        onClick={(ev) => { ev.stopPropagation(); openViewer((assets.data ?? []).map(viewItem), idx); }}
                        onKeyDown={(ev) => { if (ev.key === 'Enter') { ev.stopPropagation(); openViewer((assets.data ?? []).map(viewItem), idx); } }}>
                        <Maximize2 size={14} />
                      </span>
                    )}
                    {a.source === 'frame' && <span className="over-chip" style={{ position: "absolute", left: 6, top: 6, display: "inline-flex", alignItems: "center", gap: 4 }}><Camera size={10} /> 截帧</span>}
                    {a.source === 'generated' && <span className="over-chip" style={{ position: "absolute", left: 6, top: 6, display: "inline-flex", alignItems: "center", gap: 4 }}><Sparkles size={10} /> 生成</span>}
                  </div>
                  <div className="small ellipsis">{a.name}</div>
                </button>
              ))}
        </div>

        {cat.group === 'entity' && entities.data?.length === 0 && (global || projectId) && (
          <Empty text={`还没有${KIND_NAMES[cat.kind]}。新建一个，把三视图、不同角度的图放进去，镜头里就能整组引用，提示词里 @名字。`} />
        )}
        {(cat.group === 'asset' || cat.group === 'all' || cat.group === 'generated') && assets.data?.length === 0 && <Empty text="这里还是空的。上传文件，或者在镜头里生成。" />}
      </section>

      {creating && (
        <NewEntityDialog kind={creating} projectId={targetProject ?? null} onClose={() => setCreating(null)}
          onCreated={(e) => { setCreating(null); setSelected({ type: 'entity', id: e.id }); setScrollId(e.id); }} />
      )}
      {selected && (
        <aside className="panel lib-detail col">
          {selected.type === 'entity'
            ? <EntityDetailPanel id={selected.id} projectId={projectId} onClose={() => setSelected(null)} onOpenAsset={(id) => setSelected({ type: 'asset', id })} />
            : <AssetDetailPanel id={selected.id} projectId={projectId} onClose={() => setSelected(null)} onOpenEntity={(id) => setSelected({ type: 'entity', id })} />}
        </aside>
      )}
    </main>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="small dim" style={{ padding: '40px 0', textAlign: 'center', lineHeight: 1.8, maxWidth: 420, margin: '0 auto' }}>{text}</div>;
}
