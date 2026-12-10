import { Download, FolderOpen, Loader2, Package, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, mediaUrl } from '../../api/client';
import type { Job } from '../../api/types';
import Dialog from '../../components/Dialog';

interface PackageStats { clips: number; missing: number; alternates: number; width: number; height: number; fps: number; duration: number; subtitles: boolean }
interface PackageState { job: Job; folder: string | null; download_url: string | null; stats: PackageStats | null }

/**
 * 导出剪辑素材：给剪映 / Premiere / 达芬奇 / Final Cut 接着剪。
 * 选用的原始成片按顺序拷出来，入点出点写进时间线文件（XML / FCPXML），另附台词字幕和镜头清单。
 * 后台跑；弹窗关掉也继续，进度显示在按钮上。
 */
export default function PackageExport({ projectId, sceneId, sceneName, disabled }: {
  projectId: string;
  sceneId: string | null;
  sceneName: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<PackageState>();
  const [error, setError] = useState('');
  const [gaps, setGaps] = useState<'skip' | 'hold'>('skip');
  const [alternates, setAlternates] = useState(false);
  const [zip, setZip] = useState(true);
  const [dest, setDest] = useState('');
  const [defaultDest, setDefaultDest] = useState('');
  const job = state?.job;
  const running = job?.status === 'running';

  useEffect(() => {
    if (!open || defaultDest) return;
    api<{ dest: string }>('/export-package/defaults').then((d) => setDefaultDest(d.dest)).catch(() => {});
  }, [open, defaultDest]);

  // 导出中：每秒问一次进度
  useEffect(() => {
    if (!running || !job) return;
    const id = window.setInterval(async () => {
      try {
        const s = await api<PackageState>(`/exports/${job.id}`);
        setState(s);
        if (s.job.status === 'failed') setError(s.job.error?.message ?? '导出失败');
        if (s.job.status === 'done') setOpen(true);
      } catch {
        /* 后端一时连不上，下一秒再问 */
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [running, job?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async () => {
    setError('');
    try {
      setState(await api<PackageState>(`/projects/${projectId}/export/package`, {
        method: 'POST',
        json: { scene_id: sceneId, gaps, alternates, zip, dest: dest.trim() || null },
      }));
    } catch (e) {
      setError(e instanceof Error ? e.message : '导出失败');
    }
  };
  const cancel = async () => {
    if (!job) return;
    await api(`/jobs/${job.id}/cancel`, { method: 'POST' }).catch(() => {});
    setState(undefined);
  };
  const reveal = async () => {
    if (!job) return;
    try {
      await api(`/exports/${job.id}/reveal`, { method: 'POST' });
    } catch (e) {
      setError(e instanceof Error ? e.message : '打不开文件夹');
    }
  };
  const reset = () => { setState(undefined); setError(''); };

  const pct = Math.round((job?.progress ?? 0) * 100);
  const done = job?.status === 'done' ? state : undefined;

  return (
    <>
      {running ? (
        <div className="row export-pill" role="status">
          <Loader2 size={14} className="spin" />
          <button className="small" onClick={() => setOpen(true)} style={{ fontVariantNumeric: 'tabular-nums' }}>导出素材 {pct}%</button>
          <div className="export-bar"><div style={{ width: `${pct}%` }} /></div>
          <button className="icon-btn" style={{ width: 26, height: 26 }} onClick={cancel} aria-label="取消导出" title="取消导出"><X size={14} /></button>
        </div>
      ) : (
        <button className="btn sm" onClick={() => setOpen(true)} disabled={disabled && !done}
          title="把选用的原始成片、时间线（XML / FCPXML）、台词字幕和镜头清单导出到一个文件夹，拿到剪映、Premiere、达芬奇、Final Cut 里接着剪">
          <Package size={14} /> 导出剪辑素材
        </button>
      )}

      {open && (
        <Dialog title="导出剪辑素材" onClose={() => setOpen(false)} width={560}>
          {done ? (
            <div className="col" style={{ gap: 12 }}>
              <div className="small" style={{ lineHeight: 1.7 }}>
                已导出 {done.stats?.clips} 段{done.stats?.missing ? `，${done.stats.missing} 个镜头没选用（见镜头清单）` : ''}
                {done.stats ? ` · ${done.stats.width}×${done.stats.height} ${done.stats.fps}fps · 约 ${Math.round(done.stats.duration)} 秒` : ''}
              </div>
              <div className="col" style={{ gap: 4 }}>
                <span className="label">文件夹（在运行后端的这台电脑上）</span>
                <input className="field" readOnly value={done.folder ?? ''} onFocus={(e) => e.currentTarget.select()} />
              </div>
              <div className="tiny dim" style={{ lineHeight: 1.7 }}>
                Premiere / 剪映：导入「时间线_Premiere_达芬奇_剪映.xml」；Final Cut：导入「时间线_FinalCut_达芬奇.fcpxml」；
                达芬奇两个都行。字幕导入「字幕_台词.srt」。文件夹里的「说明.txt」有详细步骤。
                {done.download_url && ' 下载 zip 解压到别处后，素材会显示离线，在剪辑软件里「重新链接」到 素材 文件夹即可。'}
              </div>
              {error && <div className="small" style={{ color: 'var(--err)' }}>{error}</div>}
              <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
                <button className="btn sm ghost" onClick={reset}>再导出一次</button>
                {done.download_url && (
                  <a className="btn sm" href={mediaUrl(done.download_url)} download><Download size={14} /> 下载 zip</a>
                )}
                <button className="btn sm primary" onClick={reveal}><FolderOpen size={14} /> 打开文件夹</button>
              </div>
            </div>
          ) : (
            <div className="col" style={{ gap: 14 }}>
              <div className="small dim" style={{ lineHeight: 1.7 }}>
                导出 <b style={{ color: 'var(--tx)' }}>{sceneName}</b> 选用的原始成片，不剪不转码；粗剪的入点出点写在时间线里，
                剪辑时还能往外拖。图片镜头转成静帧视频。另附台词字幕（SRT）和镜头清单（CSV）。
              </div>

              <div className="col" style={{ gap: 6 }}>
                <span className="label">没选用的镜头</span>
                <div className="seg" style={{ maxWidth: 380 }}>
                  <button className={gaps === 'skip' ? 'on' : ''} onClick={() => setGaps('skip')}>跳过，镜头首尾相接</button>
                  <button className={gaps === 'hold' ? 'on' : ''} onClick={() => setGaps('hold')}>按分镜时长留空</button>
                </div>
                <span className="tiny dim">都会在镜头清单里标出来；留空方便之后补镜头，字幕也会排在空档里。</span>
              </div>

              <label className="row small" style={{ gap: 8, cursor: 'pointer' }}>
                <input type="checkbox" checked={alternates} onChange={(e) => setAlternates(e.target.checked)} />
                其他没选用的 Take 也带上（放在 素材/备选）
              </label>
              <label className="row small" style={{ gap: 8, cursor: 'pointer' }}>
                <input type="checkbox" checked={zip} onChange={(e) => setZip(e.target.checked)} />
                另外打包成 zip，可以下载（要传给别人或换电脑剪时用）
              </label>

              <div className="col" style={{ gap: 4 }}>
                <span className="label">导出到（运行后端的这台电脑上的文件夹）</span>
                <input className="field" value={dest} onChange={(e) => setDest(e.target.value)} placeholder={defaultDest || '默认位置'} />
                <span className="tiny dim">会在里面新建一个「项目名_剪辑素材_日期」文件夹。时间线记的是这里的完整路径，在这台电脑上打开就能连上素材。</span>
              </div>

              {error && <div className="small" style={{ color: 'var(--err)' }}>{error}</div>}
              <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
                {running ? (
                  <>
                    <span className="small grow" style={{ fontVariantNumeric: 'tabular-nums' }}>导出中 {pct}%，可以关掉弹窗，导出会继续</span>
                    <button className="btn sm ghost" onClick={cancel}>取消导出</button>
                  </>
                ) : (
                  <>
                    <button className="btn sm ghost" onClick={() => setOpen(false)}>取消</button>
                    <button className="btn sm primary" onClick={start} disabled={disabled}><Package size={14} /> 开始导出</button>
                  </>
                )}
              </div>
            </div>
          )}
        </Dialog>
      )}
    </>
  );
}
