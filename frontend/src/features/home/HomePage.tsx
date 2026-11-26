import { MoreHorizontal, Pencil, Plus, RotateCcw, Trash2, Upload } from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { posterUrl } from '../../api/client';
import {
  useActiveJobs, useCreateProject, useDeleteProject, useJobAction, useProjects, useProviders, usePurgeProject, useRestoreProject, useTrash, useUpdateProject,
} from '../../api/hooks';
import type { Project } from '../../api/types';
import Dialog from '../../components/Dialog';
import { formatDuration, timeAgo, waited } from '../../lib/format';
import ImportDialog from './ImportDialog';

export default function HomePage() {
  const projects = useProjects();
  const [importText, setImportText] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const trash = useTrash();

  // 把 JSON 文件直接拖到首页也能导入
  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) setImportText(await file.text());
  };

  return (
    <>
      <main
        className="grow col"
        style={{ gap: 24, padding: '28px 20px 20px', outline: dragging ? '2px dashed var(--acc)' : 'none', borderRadius: 20 }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <div className="row" style={{ flexWrap: 'wrap', gap: 10 }}>
          <h1 style={{ fontSize: 24, fontWeight: 600, margin: 0, marginRight: 'auto' }}>项目</h1>
          <button className="btn" onClick={() => setImportText('')}>
            <Upload size={16} /> 导入分镜
          </button>
          <button className="btn primary" onClick={() => setCreating(true)}>
            <Plus size={16} /> 新建项目
          </button>
        </div>

        {projects.isLoading && <div className="dim">加载中…</div>}
        {projects.error && <div className="error-box">{projects.error.message}</div>}
        {projects.data?.length === 0 && (
          <div className="panel col" style={{ padding: 32, alignItems: 'center', gap: 10 }}>
            <div className="title">还没有项目</div>
            <div className="dim small">新建一个空项目，或把外部 AI 生成的分镜 JSON 拖到这里。</div>
          </div>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 14 }}>
          {projects.data?.map((p) => <ProjectCard key={p.id} p={p} />)}
        </div>
        {(trash.data?.length ?? 0) > 0 && (
          <button className="small dim row" style={{ gap: 6, alignSelf: 'flex-start' }} onClick={() => setTrashOpen(true)}>
            <Trash2 size={14} /> 最近删除（{trash.data!.length}）
          </button>
        )}
      </main>

      <aside className="col" style={{ flex: '0 1 320px', gap: 12, minWidth: 260 }}>
        <QueuePanel />
        <ProvidersPanel />
      </aside>

      {importText !== null && <ImportDialog initialText={importText} onClose={() => setImportText(null)} />}
      {creating && <NewProjectDialog onClose={() => setCreating(false)} />}
      {trashOpen && <TrashDialog onClose={() => setTrashOpen(false)} />}
    </>
  );
}

function ProjectCard({ p }: { p: Project }) {
  const pct = p.shot_count ? Math.round((p.selected_count / p.shot_count) * 100) : 0;
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setMenu(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menu]);

  return (
    <div className="project-card" style={{ position: 'relative' }}>
      <Link to={`/projects/${p.id}`} className="panel col" style={{ padding: '8px 8px 14px', gap: 12, color: 'var(--tx)', height: '100%' }}>
        <div className="media-empty" style={{ position: 'relative', aspectRatio: '16 / 9', borderRadius: 14, overflow: 'hidden' }}>
          {p.cover_url && (
            <video src={posterUrl(p.cover_url)} muted preload="metadata" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          )}
          <span className="over-chip" style={{ position: 'absolute', left: 8, top: 8 }}>{p.aspect}</span>
          {p.total_duration > 0 && (
            <span className="over-chip" style={{ position: 'absolute', right: 8, bottom: 8 }}>
              {formatDuration(p.total_duration)}
            </span>
          )}
        </div>
        <div className="col" style={{ padding: '0 6px', gap: 8 }}>
          <div className="ellipsis" style={{ fontSize: 15, fontWeight: 600 }}>{p.name}</div>
          <div className="bar"><div style={{ width: `${pct}%` }} /></div>
          <div className="row small dim">
            <span className="grow">{p.shot_count ? `${p.selected_count} / ${p.shot_count} 镜头已选定` : '还没有镜头'}</span>
            <span>{timeAgo(p.updated_at)}</span>
          </div>
        </div>
      </Link>

      <div ref={ref} className={`project-menu ${menu ? 'open' : ''}`}>
        <button className="icon-btn" aria-label={`${p.name} 的更多操作`} aria-haspopup="menu" aria-expanded={menu}
          style={{ width: 30, height: 30, background: 'var(--chip-bg)', color: '#fff' }} onClick={() => setMenu(!menu)}>
          <MoreHorizontal size={16} />
        </button>
        {menu && (
          <div className="popover panel" role="menu" style={{ right: 0, width: 160 }}>
            <button role="menuitem" className="option row" style={{ display: 'flex', gap: 8 }} onClick={() => { setMenu(false); setRenaming(true); }}>
              <Pencil size={14} /> 重命名
            </button>
            <button role="menuitem" className="option row" style={{ display: 'flex', gap: 8, color: 'var(--err)' }} onClick={() => { setMenu(false); setDeleting(true); }}>
              <Trash2 size={14} /> 删除
            </button>
          </div>
        )}
      </div>

      {renaming && <RenameDialog p={p} onClose={() => setRenaming(false)} />}
      {deleting && <DeleteDialog p={p} onClose={() => setDeleting(false)} />}
    </div>
  );
}

function RenameDialog({ p, onClose }: { p: Project; onClose: () => void }) {
  const [name, setName] = useState(p.name);
  const update = useUpdateProject();
  const submit = () => name.trim() && update.mutate({ id: p.id, name: name.trim() }, { onSuccess: onClose });
  return (
    <Dialog title="重命名项目" onClose={onClose} width={440}>
      <input className="field" autoFocus value={name} onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && submit()} aria-label="项目名称" />
      {update.error && <div className="error-box">{update.error.message}</div>}
      <div className="row">
        <div className="spacer" />
        <button className="btn ghost" onClick={onClose}>取消</button>
        <button className="btn primary" disabled={!name.trim() || update.isPending} onClick={submit}>保存</button>
      </div>
    </Dialog>
  );
}

function DeleteDialog({ p, onClose }: { p: Project; onClose: () => void }) {
  const del = useDeleteProject();
  return (
    <Dialog title={`删除「${p.name}」？`} onClose={onClose} width={460}>
      <div className="small" style={{ lineHeight: 1.7 }}>
        项目会移到首页下方的「最近删除」，{p.shot_count} 个镜头和已经生成的视频都还在，随时可以恢复。
        这个项目里还在排队或生成中的任务会被取消。
      </div>
      {del.error && <div className="error-box">{del.error.message}</div>}
      <div className="row">
        <div className="spacer" />
        <button className="btn ghost" onClick={onClose}>取消</button>
        <button className="btn primary" style={{ background: 'var(--err)', color: '#fff' }} disabled={del.isPending}
          onClick={() => del.mutate(p.id, { onSuccess: onClose })}>删除</button>
      </div>
    </Dialog>
  );
}

function TrashDialog({ onClose }: { onClose: () => void }) {
  const trash = useTrash();
  const restore = useRestoreProject();
  const purge = usePurgeProject();
  const [arm, setArm] = useState<string | null>(null);
  const [done, setDone] = useState('');
  return (
    <Dialog title="最近删除" onClose={onClose} width={560}>
      <div className="small dim" style={{ lineHeight: 1.7 }}>
        「恢复」回到首页，镜头和视频都还在。「彻底删除」会删掉项目里的镜头、Take、设定和素材，
        视频图片文件如果别的项目没在用，也会从硬盘删掉，<b style={{ color: 'var(--err)' }}>不能恢复</b>。
      </div>
      <div className="col" style={{ gap: 6 }}>
        {trash.data?.map((p) => (
          <div key={p.id} className="row" style={{ gap: 8, padding: '10px 12px', borderRadius: 12, background: 'var(--in)' }}>
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="ellipsis" style={{ fontWeight: 500 }}>{p.name}</div>
              <div className="tiny dim">{p.shot_count} 个镜头 · 更新于 {timeAgo(p.updated_at)}</div>
            </div>
            <button className="btn sm" disabled={restore.isPending || purge.isPending} onClick={() => restore.mutate(p.id)}>
              <RotateCcw size={14} /> 恢复
            </button>
            <button className="btn sm ghost" disabled={purge.isPending}
              style={arm === p.id ? { background: 'var(--err)', color: '#fff' } : { color: 'var(--err)' }}
              onClick={() => {
                if (arm !== p.id) { setArm(p.id); window.setTimeout(() => setArm((a) => (a === p.id ? null : a)), 4000); return; }
                setArm(null);
                purge.mutate(p.id, { onSuccess: (r) => setDone(`已彻底删除「${p.name}」：${r.shots} 个镜头、${r.takes} 条 Take、${r.entities} 个设定、${r.assets} 个素材，清掉 ${r.files_removed} 个文件。`) });
              }}>
              <Trash2 size={14} /> {arm === p.id ? '确认彻底删除？' : '彻底删除'}
            </button>
          </div>
        ))}
        {trash.data?.length === 0 && <div className="small dim">空的</div>}
      </div>
      {done && <div className="small" style={{ color: 'var(--ok)' }}>{done}</div>}
      {purge.error && <div className="error-box">{purge.error.message}</div>}
    </Dialog>
  );
}

function QueuePanel() {
  const jobs = useActiveJobs();
  const action = useJobAction();
  const list = jobs.data ?? [];
  const running = list.filter((j) => j.status === 'running').length;
  const queued = list.filter((j) => j.status === 'queued').length;
  // 有「已等多久」在显示时，每秒刷新一次
  const [, tick] = useState(0);
  const waiting = list.some((j) => j.status === 'running' && !((j.progress ?? 0) > 0));
  useEffect(() => {
    if (!waiting) return;
    const id = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [waiting]);

  return (
    <section className="panel col" style={{ padding: '18px 16px', gap: 12 }}>
      <div className="row">
        <div className="title grow" style={{ fontSize: 15 }}>生成队列</div>
        <span className="small dim">{running} 进行中 · {queued} 排队</span>
      </div>
      {list.length === 0 && <div className="small dim">队列是空的</div>}
      {list.slice(0, 8).map((j) => {
        const color = j.status === 'failed' ? 'var(--err)' : j.status === 'queued' ? 'var(--dim)' : 'var(--acc)';
        // 很多模型（比如 aigate）拿不到进度，一直是 0：这时不写百分比，显示已经等了多久，进度条用来回滑动的「进行中」样式
        const hasProgress = (j.progress ?? 0) > 0;
        const state =
          j.status === 'failed' ? '失败' : j.status === 'queued' ? '排队'
            : hasProgress ? `生成中 ${Math.round((j.progress ?? 0) * 100)}%` : `生成中 · ${waited(j.created_at)}`;
        const indeterminate = j.status === 'running' && !hasProgress;
        const body = (
          <div className="col" style={{ gap: 5 }}>
            <div className="row small">
              <span className="grow ellipsis">{j.label ?? j.provider}</span>
              <span style={{ color, flex: 'none' }}>{state}</span>
            </div>
            <div className={`bar ${indeterminate ? 'indet' : ''}`} style={{ height: 3 }}>
              <div style={{ width: j.status === 'failed' ? '100%' : indeterminate ? undefined : `${(j.progress ?? 0) * 100}%`, background: color }} />
            </div>
            {j.status === 'failed' && (
              <div className="row tiny dim">
                <span className="grow ellipsis" title={j.error?.message}>{j.error?.message}</span>
                <button className="btn sm ghost" onClick={(e) => { e.preventDefault(); action.mutate({ jobId: j.id, action: 'retry' }); }}>
                  重试
                </button>
              </div>
            )}
          </div>
        );
        return j.project_id ? (
          <Link key={j.id} to={`/projects/${j.project_id}?shot=${j.shot_id}`} style={{ color: 'var(--tx)' }}>{body}</Link>
        ) : (
          <div key={j.id}>{body}</div>
        );
      })}
    </section>
  );
}

function ProvidersPanel() {
  const providers = useProviders();
  return (
    <section className="panel col" style={{ padding: '18px 16px', gap: 4 }}>
      <div className="row" style={{ marginBottom: 8 }}>
        <div className="title grow" style={{ fontSize: 15 }}>模型连接</div>
        <button className="btn sm ghost" onClick={() => providers.refetch()}>刷新</button>
      </div>
      {providers.isLoading && <div className="small dim">检查中…</div>}
      {providers.data?.map((m) => (
        <div key={m.id} className="row" style={{ padding: '8px 4px', gap: 10 }}>
          <span className={`dot ${m.ok ? 'ok' : 'err'}`} />
          <div className="grow">
            <div style={{ fontSize: 13, fontWeight: 500 }}>{m.name}</div>
            <div className="tiny dim ellipsis" title={m.message}>{m.message}</div>
          </div>
        </div>
      ))}
      <Link to="/models" className="btn sm ghost" style={{ marginTop: 6, alignSelf: 'flex-start' }}>管理模型与密钥</Link>
    </section>
  );
}

function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [aspect, setAspect] = useState('16:9');
  const create = useCreateProject();
  const navigate = useNavigate();
  const submit = () =>
    create.mutate({ name: name.trim(), aspect }, { onSuccess: (p) => { onClose(); navigate(`/projects/${p.id}`); } });

  return (
    <Dialog title="新建项目" onClose={onClose} width={440}>
      <label className="col" style={{ gap: 6 }}>
        <span className="label">项目名</span>
        <input className="field" autoFocus value={name} onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && name.trim() && submit()} />
      </label>
      <div className="col" style={{ gap: 6 }}>
        <span className="label">画幅</span>
        <div className="seg">
          {['16:9', '9:16', '1:1'].map((a) => (
            <button key={a} className={a === aspect ? 'on' : ''} onClick={() => setAspect(a)}>{a}</button>
          ))}
        </div>
      </div>
      {create.error && <div className="error-box">{create.error.message}</div>}
      <div className="row">
        <div className="spacer" />
        <button className="btn ghost" onClick={onClose}>取消</button>
        <button className="btn primary" disabled={!name.trim() || create.isPending} onClick={submit}>创建</button>
      </div>
    </Dialog>
  );
}
