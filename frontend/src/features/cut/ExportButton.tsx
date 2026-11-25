import { useQueryClient } from '@tanstack/react-query';
import { Download, FolderOpen, Loader2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, mediaUrl } from '../../api/client';
import type { Asset, Job } from '../../api/types';

interface ExportState { job: Job; asset: Asset | null }

/**
 * 导出 mp4：按当前的场次筛选，把粗剪拼成一个文件，存进本项目素材库。
 * 在后台转码，这里显示进度；导出好了给下载和素材库入口。
 */
export default function ExportButton({ projectId, sceneId, disabled }: {
  projectId: string;
  sceneId: string | null;
  disabled?: boolean;
}) {
  const qc = useQueryClient();
  const [state, setState] = useState<ExportState>();
  const [error, setError] = useState('');
  const job = state?.job;
  const running = job?.status === 'running';

  // 导出中：每秒问一次进度
  useEffect(() => {
    if (!running || !job) return;
    const id = window.setInterval(async () => {
      try {
        const s = await api<ExportState>(`/exports/${job.id}`);
        setState(s);
        if (s.job.status === 'done') for (const k of ['assets', 'library-summary']) qc.invalidateQueries({ queryKey: [k] });
        if (s.job.status === 'failed') setError((s.job.error as { message?: string } | null)?.message ?? '导出失败');
      } catch {
        /* 后端一时连不上，下一秒再问 */
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [running, job?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async () => {
    setError('');
    try {
      setState(await api<ExportState>(`/projects/${projectId}/export`, { method: 'POST', json: { scene_id: sceneId } }));
    } catch (e) {
      setError(e instanceof Error ? e.message : '导出失败');
    }
  };
  const cancel = async () => {
    if (!job) return;
    await api(`/jobs/${job.id}/cancel`, { method: 'POST' }).catch(() => {});
    setState(undefined);
  };

  if (running) {
    const pct = Math.round((job.progress ?? 0) * 100);
    return (
      <div className="row export-pill" role="status">
        <Loader2 size={14} className="spin" />
        <span className="small" style={{ fontVariantNumeric: 'tabular-nums' }}>导出中 {pct}%</span>
        <div className="export-bar"><div style={{ width: `${pct}%` }} /></div>
        <button className="icon-btn" style={{ width: 26, height: 26 }} onClick={cancel} aria-label="取消导出" title="取消导出"><X size={14} /></button>
      </div>
    );
  }

  if (job?.status === 'done' && state?.asset) {
    const a = state.asset;
    return (
      <div className="row export-pill done" role="status" title={a.name}>
        <span className="small">已导出</span>
        <a className="btn sm primary" href={mediaUrl(a.url)} download={a.name}><Download size={14} /> 下载</a>
        <Link className="btn sm ghost" to={`/assets?project=${projectId}`} title="导出的文件也存进了本项目素材库"><FolderOpen size={14} /> 素材库</Link>
        <button className="icon-btn" style={{ width: 26, height: 26 }} onClick={() => setState(undefined)} aria-label="关闭" title="关闭"><X size={14} /></button>
      </div>
    );
  }

  return (
    <div className="row" style={{ gap: 8 }}>
      {error && <span className="small" style={{ color: 'var(--err)', maxWidth: 280 }} title={error}>{error}</span>}
      <button className="btn sm primary" onClick={start} disabled={disabled}
        title={`把${sceneId ? '这一场' : '全片'}拼成一个 mp4，按入点出点剪好；没选用的镜头跳过。导出后存进本项目素材库`}>
        <Download size={14} /> 导出 mp4
      </button>
    </div>
  );
}
