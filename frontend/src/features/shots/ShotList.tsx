import { ArrowLeft, Play, Plus, Search, Upload } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { posterUrl } from '../../api/client';
import { useCreateShot, useUpdateProject } from '../../api/hooks';
import type { Project, Scene, Shot } from '../../api/types';
import Dialog from '../../components/Dialog';
import { LINK_NAMES, STATUS_NAMES } from '../../lib/format';
import ImportDialog from '../home/ImportDialog';
import ResizeHandle, { LIST_PANEL } from '../../components/ResizeHandle';

function sceneTitle(sc: Scene): string {
  const h = sc.heading.startsWith(sc.code) ? sc.heading.slice(sc.code.length).trim() : sc.heading.trim();
  return h ? ` · ${h}` : '';
}

export function statusDot(status: string): string {
  return status === 'selected' ? 'ok' : status === 'generating' ? 'run' : status === 'queued' ? 'queue' : status === 'review' ? 'review' : status === 'failed' ? 'err' : '';
}

type FilterId = 'all' | 'todo' | 'pending' | 'failed' | 'running' | 'review' | 'noprompt';
const FILTERS: { id: FilterId; label: string; hint: string; test: (s: Shot) => boolean }[] = [
  { id: 'all', label: '全部', hint: '所有镜头', test: () => true },
  { id: 'todo', label: '未选定', hint: '还没选定成片的镜头（包括没生成、生成中、失败、待挑选）', test: (s) => s.status !== 'selected' },
  { id: 'pending', label: '未生成', hint: '还没生成过的镜头（待生成）', test: (s) => s.status === 'pending' },
  { id: 'failed', label: '失败', hint: '生成失败的镜头', test: (s) => s.status === 'failed' },
  { id: 'running', label: '进行中', hint: '排队中或正在生成', test: (s) => s.status === 'queued' || s.status === 'generating' },
  { id: 'review', label: '待挑选', hint: '已经生成好，等你选用一条', test: (s) => s.status === 'review' },
  { id: 'noprompt', label: '缺提示词', hint: '分镜里没有视频提示词的镜头', test: (s) => !s.prompt?.trim() },
];

/** 未生成 / 失败 / 进行中 / 待挑选 都是「未选定」的一部分：数量和未选定一样，说明是同一批镜头，就只留「未选定」，不显示两个一样的标签 */
function duplicatesTodo(id: FilterId, counts: Record<FilterId, number>): boolean {
  return (id === 'pending' || id === 'failed' || id === 'running' || id === 'review') && counts[id] === counts.todo;
}

export default function ShotList({ project, scenes, currentId, onPick }: {
  project: Project | undefined;
  scenes: Scene[];
  currentId: string | undefined;
  onPick: (shot: Shot) => void;
}) {
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [merging, setMerging] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState('');
  const updateProject = useUpdateProject();

  // 从胶片条、链接等别处切到某个镜头时，左边列表把它滚进视野（已经看得见就不动）
  const total = scenes.reduce((n, sc) => n + sc.shots.length, 0);
  useEffect(() => {
    if (currentId) document.getElementById(`shot-item-${currentId}`)?.scrollIntoView({ block: 'nearest' });
  }, [currentId, total]);

  /** 回车或点别处就保存；空名字或没改就不动 */
  const commitName = () => {
    setRenaming(false);
    const name = draft.trim();
    if (project && name && name !== project.name) updateProject.mutate({ id: project.id, name });
  };

  const [filter, setFilter] = useState<FilterId>('all');
  const counts = useMemo(() => {
    const all = scenes.flatMap((sc) => sc.shots);
    return Object.fromEntries(FILTERS.map((f) => [f.id, all.filter(f.test).length])) as Record<FilterId, number>;
  }, [scenes]);
  // 当前筛选下一个都没有了（比如失败的都重试成功了）就自动回到「全部」，别让人对着空列表发愣
  useEffect(() => { if (filter !== 'all' && counts[filter] === 0) setFilter('all'); }, [filter, counts]);

  const filtered = useMemo(() => {
    const k = q.trim().toLowerCase();
    const test = FILTERS.find((f) => f.id === filter)?.test ?? (() => true);
    return scenes
      .map((sc) => ({
        ...sc,
        shots: sc.shots.filter((s) => test(s) && (!k || `${s.code} ${s.description} ${s.prompt}`.toLowerCase().includes(k))),
      }))
      .filter((sc) => sc.shots.length > 0);
  }, [scenes, q, filter]);

  return (
    <aside className="panel col ws-list" aria-label="场景与镜头">
      <ResizeHandle panel={LIST_PANEL} edge="right" label="调整镜头列表宽度" />
      <div className="row" style={{ padding: '0 2px' }}>
        <Link to="/" className="icon-btn" aria-label="返回首页"><ArrowLeft size={18} /></Link>
        <div className="grow">
          {renaming && project ? (
            <input className="field" autoFocus value={draft} aria-label="项目名称" maxLength={120}
              style={{ height: 30, padding: '0 8px', fontWeight: 600, width: '100%' }}
              onChange={(e) => setDraft(e.target.value)} onFocus={(e) => e.currentTarget.select()}
              onBlur={commitName}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                if (e.key === 'Escape') { setDraft(project.name); setRenaming(false); }
              }} />
          ) : (
            <button className="ellipsis" style={{ fontWeight: 600, display: 'block', maxWidth: '100%', textAlign: 'left', cursor: 'text' }}
              title={project ? `${project.name}（点击改名）` : undefined} disabled={!project}
              onClick={() => { if (project) { setDraft(project.name); setRenaming(true); } }}>
              {project?.name ?? '…'}
            </button>
          )}
        </div>
      </div>
      {project && (
        <Link to={`/projects/${project.id}/cut`} className="btn ghost" style={{ height: 36, justifyContent: 'center', fontSize: 13, flex: 'none' }}
          title="按镜头顺序把选用的成片连起来播">
          <Play size={14} /> 预览全片
        </Link>
      )}
      <label className="row" style={{ height: 40, padding: '0 14px', borderRadius: 20, background: 'var(--in)', color: 'var(--dim)' }}>
        <Search size={16} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索镜头"
          style={{ flex: 1, minWidth: 0, background: 'none', border: 0, outline: 'none' }} />
      </label>

      {/* 按状态筛：没有的类别不显示，当前选着的一直显示 */}
      <div className="row" style={{ gap: 6, flexWrap: 'wrap', padding: '0 2px', flex: 'none' }} role="group" aria-label="按状态筛选镜头">
        {FILTERS.filter((f) => f.id === 'all' || f.id === filter || (counts[f.id] > 0 && !duplicatesTodo(f.id, counts))).map((f) => (
          <button key={f.id} className={`filter-chip ${f.id === filter ? 'on' : ''} ${f.id === 'failed' ? 'bad' : ''}`}
            title={f.hint} aria-pressed={f.id === filter} onClick={() => setFilter(f.id)}>
            {f.label} <span className="tiny" style={{ opacity: 0.7 }}>{counts[f.id]}</span>
          </button>
        ))}
      </div>

      <div className="scroll col" style={{ gap: 2, flex: 1 }}>
        {filtered.map((sc) => (
          <div key={sc.id} className="col" style={{ gap: 2 }}>
            <div className="small dim ellipsis" style={{ padding: '10px 8px 4px' }} title={sc.heading}>
              第 {sc.code} 场{sceneTitle(sc)}
            </div>
            {sc.shots.map((s) => (
              <button key={s.id} id={`shot-item-${s.id}`} onClick={() => onPick(s)} className="row"
                style={{ padding: 8, borderRadius: 14, textAlign: 'left', gap: 10, background: s.id === currentId ? 'var(--sf2)' : undefined }}>
                <div className="media-empty" style={{ width: 56, height: 32, borderRadius: 8, flex: 'none', overflow: 'hidden' }}>
                  {s.selected_url && <video src={posterUrl(s.selected_url)} muted preload="metadata" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
                </div>
                <div className="grow">
                  <div className="row" style={{ gap: 6, fontSize: 13, fontWeight: 500 }}>
                    {s.code}
                    <span className={`dot ${statusDot(s.status)}`} style={{ width: 6, height: 6 }} />
                    <span className="tiny dim" style={{ fontWeight: 400, color: s.status === 'failed' ? 'var(--err)' : undefined }}>{STATUS_NAMES[s.status] ?? s.status}</span>
                    {!s.prompt?.trim() && <span className="tiny" style={{ fontWeight: 400, color: 'var(--warn)' }}>· 缺提示词</span>}
                    {s.link && LINK_NAMES[s.link]?.needsTail && (
                      <span className="tiny dim" style={{ fontWeight: 400 }} title={`和上一镜：${LINK_NAMES[s.link].label}`}>· 接上一镜</span>
                    )}
                  </div>
                  <div className="small dim ellipsis">{s.description || '（没有描述）'}</div>
                </div>
              </button>
            ))}
          </div>
        ))}
        {scenes.length === 0 && <div className="small dim" style={{ padding: 8 }}>还没有镜头。新建一个，或合并一份分镜 JSON。</div>}
        {scenes.length > 0 && filtered.length === 0 && <div className="small dim" style={{ padding: 8 }}>没有符合的镜头。</div>}
      </div>

      <div className="row">
        <button className="btn sm ghost grow" onClick={() => setAdding(true)}><Plus size={14} /> 新建镜头</button>
        <button className="btn sm ghost grow" onClick={() => setMerging(true)}><Upload size={14} /> 合并分镜</button>
      </div>

      {adding && project && <NewShotDialog projectId={project.id} scenes={scenes} onClose={() => setAdding(false)} onCreated={onPick} />}
      {merging && project && <ImportDialog projectId={project.id} onClose={() => setMerging(false)} />}
    </aside>
  );
}

function NewShotDialog({ projectId, scenes, onClose, onCreated }: {
  projectId: string;
  scenes: Scene[];
  onClose: () => void;
  onCreated: (s: Shot) => void;
}) {
  const [description, setDescription] = useState('');
  const [sceneId, setSceneId] = useState(scenes.at(-1)?.id ?? '');
  const create = useCreateShot(projectId);
  const submit = () =>
    create.mutate(
      { description: description.trim(), scene_id: sceneId || undefined },
      { onSuccess: (s) => { onCreated(s); onClose(); } },
    );

  return (
    <Dialog title="新建镜头" onClose={onClose} width={480}>
      {scenes.length > 0 && (
        <label className="col" style={{ gap: 6 }}>
          <span className="label">放在哪一场</span>
          <select className="field" value={sceneId} onChange={(e) => setSceneId(e.target.value)}>
            {scenes.map((sc) => <option key={sc.id} value={sc.id}>第 {sc.code} 场 {sc.heading}</option>)}
          </select>
        </label>
      )}
      <label className="col" style={{ gap: 6 }}>
        <span className="label">画面描述</span>
        <textarea className="field" rows={3} autoFocus value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      {create.error && <div className="error-box">{create.error.message}</div>}
      <div className="row">
        <div className="spacer" />
        <button className="btn ghost" onClick={onClose}>取消</button>
        <button className="btn primary" disabled={!description.trim() || create.isPending} onClick={submit}>创建</button>
      </div>
    </Dialog>
  );
}
