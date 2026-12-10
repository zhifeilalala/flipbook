import { ArrowDown, ArrowLeft, ArrowUp, CornerDownRight, FolderInput, ListPlus, Pencil, Play, Plus, Search, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { posterUrl } from '../../api/client';
import { useMove, useUpdateProject } from '../../api/hooks';
import type { Project, Scene, Shot } from '../../api/types';
import { isAiShot, LINK_NAMES, shotStatusText, SOURCE_NAMES } from '../../lib/format';
import { DeleteConfirm, RowMenu, SceneDialog, ShotDialog, type MenuItem } from './ShotManage';
import ResizeHandle, { LIST_PANEL } from '../../components/ResizeHandle';

function sceneTitle(sc: Scene): string {
  const h = sc.heading.startsWith(sc.code) ? sc.heading.slice(sc.code.length).trim() : sc.heading.trim();
  return h ? ` · ${h}` : '';
}

export function statusDot(status: string): string {
  return status === 'selected' ? 'ok' : status === 'generating' ? 'run' : status === 'queued' ? 'queue' : status === 'review' ? 'review' : status === 'failed' ? 'err' : '';
}

type FilterId = 'all' | 'todo' | 'pending' | 'failed' | 'running' | 'review' | 'noprompt' | 'manual';
/** 镜头已经有画面了：自己选定了一条，或者是复用镜头、借到了原镜头的成片 */
const done = (s: Shot) => s.status === 'selected' || !!s.borrowed;
const FILTERS: { id: FilterId; label: string; hint: string; test: (s: Shot) => boolean }[] = [
  { id: 'all', label: '全部', hint: '所有镜头', test: () => true },
  { id: 'todo', label: '未选定', hint: '还没选定成片的镜头（包括没生成、生成中、失败、待挑选，和还没上传的界面 / 包装镜头）', test: (s) => !done(s) },
  { id: 'pending', label: '未生成', hint: '要 AI 生成、还没生成过的镜头', test: (s) => isAiShot(s) && s.status === 'pending' },
  { id: 'failed', label: '失败', hint: '生成失败的镜头', test: (s) => s.status === 'failed' },
  { id: 'running', label: '进行中', hint: '排队中或正在生成', test: (s) => s.status === 'queued' || s.status === 'generating' },
  { id: 'review', label: '待挑选', hint: '已经生成好，等你选用一条', test: (s) => s.status === 'review' },
  { id: 'noprompt', label: '缺提示词', hint: '要 AI 生成、分镜里却没有视频提示词的镜头', test: (s) => isAiShot(s) && !s.prompt?.trim() },
  { id: 'manual', label: '非 AI', hint: '界面动画、后期包装、复用的镜头：在别处做好上传，或直接用别的镜头的成片', test: (s) => !isAiShot(s) },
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
  // 弹窗：新建 / 编辑场次，新建 / 插入镜头，删除确认
  const [sceneDlg, setSceneDlg] = useState<{ scene?: Scene } | null>(null);
  const [shotDlg, setShotDlg] = useState<{ sceneId?: string; afterId?: string } | null>(null);
  const [deleting, setDeleting] = useState<{ kind: 'shot'; shot: Shot } | { kind: 'scene'; scene: Scene } | null>(null);
  const move = useMove(project?.id ?? '');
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
      // 没在搜索、没在筛选时，空的场次也显示，好往里加镜头
      .filter((sc) => sc.shots.length > 0 || (!k && filter === 'all'));
  }, [scenes, q, filter]);

  const allShots = useMemo(() => scenes.flatMap((sc) => sc.shots), [scenes]);
  /** 删掉当前镜头后，跳到它后面一个（没有就前面一个） */
  const afterDelete = (gone: Shot[]) => {
    if (!currentId || !gone.some((s) => s.id === currentId)) return;
    const ids = new Set(gone.map((s) => s.id));
    const i = allShots.findIndex((s) => s.id === currentId);
    const next = allShots.slice(i + 1).find((s) => !ids.has(s.id)) ?? allShots.slice(0, i).reverse().find((s) => !ids.has(s.id));
    if (next) onPick(next);
  };

  const sceneMenu = (sc: Scene, i: number): MenuItem[] => [
    { label: '编辑场次信息', icon: <Pencil size={14} />, onClick: () => setSceneDlg({ scene: sc }) },
    { label: '在这场加镜头', icon: <Plus size={14} />, onClick: () => setShotDlg({ sceneId: sc.id }) },
    'sep',
    { label: '上移这一场', icon: <ArrowUp size={14} />, disabled: i === 0, onClick: () => move.mutate({ kind: 'scene', id: sc.id, index: i - 1 }) },
    { label: '下移这一场', icon: <ArrowDown size={14} />, disabled: i === scenes.length - 1, onClick: () => move.mutate({ kind: 'scene', id: sc.id, index: i + 1 }) },
    'sep',
    { label: '删除这一场', icon: <Trash2 size={14} />, danger: true, onClick: () => setDeleting({ kind: 'scene', scene: sc }) },
  ];

  const shotMenu = (sc: Scene, s: Shot): MenuItem[] => {
    const si = scenes.findIndex((x) => x.id === sc.id);
    const i = sc.shots.findIndex((x) => x.id === s.id);
    const prevScene = scenes[si - 1];
    const nextScene = scenes[si + 1];
    // 在场内上下移；到了场的头 / 尾就移进相邻的那场
    const up = i > 0 ? { index: i - 1 } : prevScene ? { scene_id: prevScene.id, index: prevScene.shots.length } : null;
    const down = i < sc.shots.length - 1 ? { index: i + 1 } : nextScene ? { scene_id: nextScene.id, index: 0 } : null;
    return [
      { label: '在后面插入镜头', icon: <CornerDownRight size={14} />, onClick: () => setShotDlg({ afterId: s.id }) },
      'sep',
      { label: i > 0 || !prevScene ? '上移' : `上移到第 ${prevScene.code} 场`, icon: <ArrowUp size={14} />, disabled: !up,
        onClick: () => up && move.mutate({ kind: 'shot', id: s.id, ...up }) },
      { label: i < sc.shots.length - 1 || !nextScene ? '下移' : `下移到第 ${nextScene.code} 场`, icon: <ArrowDown size={14} />, disabled: !down,
        onClick: () => down && move.mutate({ kind: 'shot', id: s.id, ...down }) },
      ...scenes.filter((x) => x.id !== sc.id).slice(0, 6).map((x): MenuItem => ({
        label: `移到第 ${x.code} 场末尾`, icon: <FolderInput size={14} />,
        onClick: () => move.mutate({ kind: 'shot', id: s.id, scene_id: x.id, index: x.shots.length }),
      })),
      'sep',
      { label: '删除镜头', icon: <Trash2 size={14} />, danger: true, onClick: () => setDeleting({ kind: 'shot', shot: s }) },
    ];
  };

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
            <div className="row hover-row" style={{ padding: '10px 2px 4px 8px', gap: 4 }}>
              <div className="small dim ellipsis grow" title={[sc.heading, sc.time, sc.interior == null ? '' : sc.interior ? '内景' : '外景'].filter(Boolean).join(' · ')}>
                第 {sc.code} 场{sceneTitle(sc)}
              </div>
              {project && <RowMenu label={`第 ${sc.code} 场的操作`} items={sceneMenu(sc, scenes.findIndex((x) => x.id === sc.id))} />}
            </div>
            {sc.shots.length === 0 && (
              <button className="small dim row" style={{ padding: '6px 10px', gap: 6 }} onClick={() => setShotDlg({ sceneId: sc.id })}>
                <Plus size={13} /> 这场还没有镜头，加一个
              </button>
            )}
            {sc.shots.map((s) => (
              <div key={s.id} className="row hover-row" style={{ borderRadius: 14, gap: 0, paddingRight: 4, background: s.id === currentId ? 'var(--sf2)' : undefined }}>
              <button id={`shot-item-${s.id}`} onClick={() => onPick(s)} className="row grow"
                style={{ padding: 8, borderRadius: 14, textAlign: 'left', gap: 10, minWidth: 0 }}>
                <div className="media-empty" style={{ width: 56, height: 32, borderRadius: 8, flex: 'none', overflow: 'hidden' }}>
                  {s.selected_url && <video src={posterUrl(s.selected_url)} muted preload="metadata" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
                </div>
                <div className="grow">
                  <div className="row" style={{ gap: 6, fontSize: 13, fontWeight: 500 }}>
                    {s.code}
                    <span className={`dot ${s.borrowed ? 'ok' : statusDot(s.status)}`} style={{ width: 6, height: 6 }} />
                    <span className="tiny dim" style={{ fontWeight: 400, color: s.status === 'failed' ? 'var(--err)' : undefined }}>{shotStatusText(s)}</span>
                    {!isAiShot(s) && <span className="source-tag tiny" title={SOURCE_NAMES[s.source!]?.hint}>{SOURCE_NAMES[s.source!]?.label ?? s.source}</span>}
                    {isAiShot(s) && !s.prompt?.trim() && <span className="tiny" style={{ fontWeight: 400, color: 'var(--warn)' }}>· 缺提示词</span>}
                    {s.link && LINK_NAMES[s.link]?.needsTail && (
                      <span className="tiny dim" style={{ fontWeight: 400 }} title={`和上一镜：${LINK_NAMES[s.link].label}`}>· 接上一镜</span>
                    )}
                  </div>
                  <div className="small dim ellipsis">{s.description || '（没有描述）'}</div>
                </div>
              </button>
              {project && <RowMenu label={`镜头 ${s.code} 的操作`} items={shotMenu(sc, s)} />}
              </div>
            ))}
          </div>
        ))}
        {scenes.length === 0 && <div className="small dim" style={{ padding: 8 }}>还没有场次。先「新建场次」，再往里加镜头。</div>}
        {scenes.length > 0 && filtered.length === 0 && <div className="small dim" style={{ padding: 8 }}>没有符合的镜头。</div>}
      </div>

      <div className="row">
        <button className="btn sm ghost grow" onClick={() => setSceneDlg({})}><ListPlus size={14} /> 新建场次</button>
        <button className="btn sm ghost grow" onClick={() => setShotDlg({})}><Plus size={14} /> 新建镜头</button>
      </div>
      {move.error && <div className="error-box small">{move.error.message}</div>}

      {sceneDlg && project && <SceneDialog projectId={project.id} scene={sceneDlg.scene} onClose={() => setSceneDlg(null)} />}
      {shotDlg && project && (
        <ShotDialog projectId={project.id} scenes={scenes} sceneId={shotDlg.sceneId} afterId={shotDlg.afterId}
          onClose={() => setShotDlg(null)} onSaved={onPick} />
      )}
      {deleting && project && (
        <DeleteConfirm projectId={project.id} target={deleting} onClose={() => setDeleting(null)}
          onDeleted={() => afterDelete(deleting.kind === 'shot' ? [deleting.shot] : deleting.scene.shots)} />
      )}
    </aside>
  );
}
