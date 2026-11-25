import { Blocks, Check, Clapperboard, Film, FolderOpen, Home, Moon, Plus, Settings2, Sun } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useProjects } from '../api/hooks';
import { setCurrentProject, useCurrentProject } from '../lib/currentProject';
import { useTheme } from '../theme/theme';

export default function Rail({ connected, onSettings }: { connected: boolean; onSettings: () => void }) {
  const { theme, toggle } = useTheme();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const inCut = /^\/projects\/[^/]+\/cut$/.test(pathname);
  const inProject = pathname.startsWith('/projects/') && !inCut;
  const current = useCurrentProject();
  const projects = useProjects();
  const currentProject = projects.data?.find((p) => p.id === current);
  useEffect(() => {
    if (projects.data && current && !currentProject) setCurrentProject(null);
  }, [projects.data, current, currentProject]);
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menu]);

  // 在别的页面：直接回到当前项目；已经在项目里、或者还没打开过项目：弹出项目列表切换
  const onShots = () => {
    if (!inProject && currentProject) navigate(`/projects/${currentProject.id}`);
    else setMenu((m) => !m);
  };
  const open = (id: string) => {
    setCurrentProject(id);
    setMenu(false);
    navigate(pathname === '/assets' ? `/assets?project=${id}` : inCut ? `/projects/${id}/cut` : `/projects/${id}`);
  };

  const shotsTitle = currentProject ? `分镜 · ${currentProject.name}${inProject ? '（点击切换项目）' : ''}` : '分镜：选择项目';

  return (
    <nav className="rail panel" aria-label="主导航">
      <Link to="/" className="logo" aria-label="首页">
        F
      </Link>
      <Link to="/" className={`rail-btn ${pathname === '/' ? 'active' : ''}`} aria-label="首页" title="首页">
        <Home size={20} />
      </Link>

      <div ref={menuRef} style={{ position: 'relative' }}>
        <button className={`rail-btn ${inProject ? 'active' : ''}`} onClick={onShots} aria-label={shotsTitle} title={shotsTitle}
          aria-haspopup="menu" aria-expanded={menu}>
          <Clapperboard size={20} />
        </button>
        {menu && (
          <div className="popover panel" role="menu" style={{ top: 0, left: 'calc(100% + 12px)', width: 260 }}>
            <div className="label" style={{ padding: '6px 10px 4px' }}>打开项目</div>
            {projects.data?.map((p) => (
              <button key={p.id} role="menuitem" className={`option ${p.id === current ? 'on' : ''}`} onClick={() => open(p.id)}
                style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className="grow ellipsis">{p.name}</span>
                <span className="tiny dim" style={{ flex: 'none' }}>{p.shot_count} 镜</span>
                {p.id === current && <Check size={14} style={{ flex: 'none' }} />}
              </button>
            ))}
            {projects.data?.length === 0 && <div className="small dim" style={{ padding: 10 }}>还没有项目</div>}
            <Link to="/" className="option" onClick={() => setMenu(false)} style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--dim)' }}>
              <Plus size={14} /> 新建 / 导入项目
            </Link>
          </div>
        )}
      </div>

      {currentProject && (
        <Link to={`/projects/${currentProject.id}/cut`} className={`rail-btn ${inCut ? 'active' : ''}`}
          aria-label="粗剪预览" title={`粗剪预览 · ${currentProject.name}：把选用的成片连起来看`}>
          <Film size={20} />
        </Link>
      )}

      <Link to={currentProject ? `/assets?project=${currentProject.id}` : '/assets'}
        className={`rail-btn ${pathname === '/assets' ? 'active' : ''}`} aria-label="素材库" title="素材库">
        <FolderOpen size={20} />
      </Link>
      <div className="spacer" />
      <Link to="/models" className={`rail-btn ${pathname === '/models' ? 'active' : ''}`} aria-label="模型与密钥" title="模型与密钥">
        <Blocks size={20} />
      </Link>
      <button className="rail-btn" onClick={toggle} aria-label="切换深色 / 浅色" title="切换深色 / 浅色">
        {theme === 'dark' ? <Sun size={20} /> : <Moon size={20} />}
      </button>
      {/* 后端连接状态：小圆点挂在设置图标右上角，不单独占一格 */}
      <button className="rail-btn" onClick={onSettings} aria-label="设置" style={{ position: 'relative' }}
        title={`设置 · ${connected ? '已连上后端' : '后端没连上，正在重试'}`}>
        <Settings2 size={20} />
        <span className={`dot ${connected ? 'ok' : 'err'}`}
          style={{ position: 'absolute', right: 8, top: 8, width: 8, height: 8, boxShadow: '0 0 0 2px var(--sf)' }} />
      </button>
    </nav>
  );
}
