import { Camera, Check, ChevronLeft, ChevronRight, Film, RefreshCw, RotateCcw, SkipForward, Trash2, X } from 'lucide-react';
import { mediaUrl } from '../../api/client';
import type { Asset, Provider, Take } from '../../api/types';
import { waited } from '../../lib/format';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

/** 有进度给百分比；模型不给进度（比如 aigate）就显示已经等了多久，每秒刷新 */
function useProgressText(t: Take | undefined): string {
  const [, tick] = useState(0);
  const active = t && (t.status === 'running' || t.status === 'queued');
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [active]);
  if (!t) return '';
  if (t.status === 'queued') return t.error_message || '排队中';
  if (t.status !== 'running') return '';
  if (t.progress && t.progress > 0) return `${Math.round(t.progress * 100)}%`;
  return `${t.error_message && t.error_message !== '生成中' ? `${t.error_message} · ` : ''}${waited(t.created_at)}`;
}

/** 大播放器 + 当前这条 Take 的操作 */
/** 不知道帧率时按 24 帧走一步 */
const FRAME = 1 / 24;

export function Player({ take, shotCode, providerName, currentProvider, onSelect, onRerun, onJob, busy, onCapture, capturing }: {
  take: Take | undefined;
  shotCode: string;
  providerName: (id: string) => string;
  currentProvider: Provider | undefined;
  onSelect: (take: Take) => void;
  onRerun: (take: Take, provider?: string) => void;
  onJob: (take: Take, action: 'cancel' | 'retry') => void;
  busy: boolean;
  /** 截帧：time 是当前播放位置；last 取最后一帧 */
  onCapture?: (take: Take, at: { time?: number; last?: boolean }) => void;
  capturing?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const isVideo = take?.status === 'done' && take.output?.kind === 'video';
  const step = (dir: 1 | -1) => {
    const v = videoRef.current;
    if (!v) return;
    v.pause();
    v.currentTime = Math.min(Math.max(0, v.currentTime + dir * FRAME), v.duration || Infinity);
  };
  const grab = () => {
    const v = videoRef.current;
    if (!v || !take || !onCapture) return;
    v.pause();
    onCapture(take, { time: v.currentTime });
  };
  // 播放器上的快捷键：, . 逐帧，S 截当前帧
  const onKey = (e: KeyboardEvent) => {
    if (!isVideo || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === ',') { e.preventDefault(); step(-1); }
    else if (e.key === '.') { e.preventDefault(); step(1); }
    else if (e.key === 's' || e.key === 'S') { e.preventDefault(); grab(); }
  };
  const url = take?.output?.kind === 'video' || take?.output?.kind === 'image' ? mediaUrl(take.output.url) : undefined;
  const progressText = useProgressText(take);

  return (
    <div className="col player" style={{ gap: 10 }}>
      <div className="player-wrap">
      <div className={`player-stage ${url ? 'has-media' : 'media-empty'}`}>
        {/* 背景：同一画面放大虚化，竖屏 / 方形等比例的两侧空白就不会是死黑 */}
        {url && take?.output?.kind === 'video' && <video key={`bg${url}`} className="player-backdrop" src={url} muted preload="metadata" aria-hidden />}
        {url && take?.output?.kind === 'image' && <img className="player-backdrop" src={url} alt="" aria-hidden />}
        {url && take?.output?.kind === 'video' && (
          <video key={url} ref={videoRef} className="player-media" src={url} controls playsInline onKeyDown={onKey} />
        )}
        {url && take?.output?.kind === 'image' && (
          <img className="player-media" src={url} alt={`${shotCode} T${take.number}`} />
        )}
        {!url && (
          <div className="col" style={{ alignItems: 'center', gap: 8 }}>
            <Film size={28} />
            <div className="small" style={{ padding: '0 12px', textAlign: 'center' }}>
              {!take ? '还没有 Take，在下方输入提示词开始生成' : take.status === 'failed' ? '这条生成失败了' : take.status === 'canceled' ? '已取消' : `生成中 · ${progressText}`}
            </div>
          </div>
        )}
        {take && (
          <div className="row" style={{ position: 'absolute', left: 14, top: 14, gap: 8, pointerEvents: 'none' }}>
            <span className="over-chip" style={{ fontSize: 12, padding: '5px 12px' }}>{shotCode} · T{take.number}{take.selected ? ' · 已选用' : ''}</span>
            <span className="over-chip" style={{ fontSize: 12, padding: '5px 12px', color: '#c4c7c5' }}>
              {providerName(take.provider)}{take.seed != null ? ` · seed ${take.seed}` : ''}
            </span>
          </div>
        )}
      </div>
      </div>

      {take && (
        <div className="row" style={{ flexWrap: 'wrap', gap: 8, flex: 'none' }}>
          {take.status === 'done' && (
            <button className={`btn sm ${take.selected ? '' : 'primary'}`} onClick={() => onSelect(take)} disabled={busy}>
              {take.selected ? <><X size={14} /> 取消选用</> : <><Check size={14} /> 选用这条</>}
            </button>
          )}
          {(take.status === 'queued' || take.status === 'running') && (
            <button className="btn sm" onClick={() => onJob(take, 'cancel')} disabled={busy}><X size={14} /> 取消</button>
          )}
          {(take.status === 'failed' || take.status === 'canceled') && (
            <button className="btn sm" onClick={() => onJob(take, 'retry')} disabled={busy}><RotateCcw size={14} /> 重试</button>
          )}
          <button className="btn sm ghost" onClick={() => onRerun(take)} disabled={busy} title="同样的提示词、seed 和参考图再跑一条">
            <RefreshCw size={14} /> 同参数重跑
          </button>
          {currentProvider && currentProvider.id !== take.provider && (
            <button className="btn sm ghost" onClick={() => onRerun(take, currentProvider.id)} disabled={busy}>
              <RefreshCw size={14} /> 用 {currentProvider.name} 重跑
            </button>
          )}
          <div className="spacer" />
          {isVideo && onCapture && (
            <div className="row frame-tools" role="group" aria-label="截帧">
              <button className="icon-btn" onClick={() => step(-1)} aria-label="上一帧" title="上一帧（,）"><ChevronLeft size={16} /></button>
              <button className="btn sm" onClick={grab} disabled={capturing} title="截取播放器当前停住的这一帧，存进素材库（S）">
                <Camera size={14} /> {capturing ? '截取中…' : '截取当前帧'}
              </button>
              <button className="icon-btn" onClick={() => step(1)} aria-label="下一帧" title="下一帧（.）"><ChevronRight size={16} /></button>
              <button className="btn sm ghost" onClick={() => take && onCapture(take, { last: true })} disabled={capturing}
                title="截最后一帧，最常用来接下一个镜头">
                <SkipForward size={14} /> 截尾帧
              </button>
            </div>
          )}
          {take.error_message && take.status === 'failed' && (
            <span className="small ellipsis" style={{ color: 'var(--err)', maxWidth: 260 }} title={take.error_message}>{take.error_message}</span>
          )}
        </div>
      )}
    </div>
  );
}

/** Take 网格：悬停预览，点击放到大播放器 */
export function TakeGrid({ takes, viewingId, onView, onDelete, providerName }: {
  takes: Take[];
  viewingId: string | undefined;
  onView: (t: Take) => void;
  onDelete: (t: Take) => void;
  providerName: (id: string) => string;
}) {
  if (takes.length === 0) return null;
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(132px, 1fr))', gap: 10 }}>
      {takes.map((t) => (
        <TakeCard key={t.id} t={t} viewing={t.id === viewingId} onClick={() => onView(t)} onDelete={() => onDelete(t)} provider={providerName(t.provider)} />
      ))}
    </div>
  );
}

function TakeCard({ t, viewing, onClick, onDelete, provider }: { t: Take; viewing: boolean; onClick: () => void; onDelete: () => void; provider: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  // 删除点两下：第一下变成「删除？」，3 秒内再点才删
  const [arm, setArm] = useState(false);
  useEffect(() => {
    if (!arm) return;
    const id = window.setTimeout(() => setArm(false), 3000);
    return () => window.clearTimeout(id);
  }, [arm]);
  const active = t.status === 'running' || t.status === 'queued';
  const url = t.output ? mediaUrl(t.output.url) : undefined;
  const progressText = useProgressText(t);
  const status =
    t.status === 'done' ? (t.selected ? '已选用' : '完成')
      : t.status === 'running' ? progressText.replace(/^.* · /, '')
        : t.status === 'queued' ? '排队' : t.status === 'failed' ? '失败' : '已取消';
  const color = t.status === 'failed' ? '#f28b82' : t.status === 'done' ? '#81c995' : '#8ab4f8';

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } }}
      onMouseEnter={() => ref.current?.play().catch(() => {})}
      onMouseLeave={() => { if (ref.current) { ref.current.pause(); ref.current.currentTime = 0; } }}
      className={`take-card col ${t.selected ? 'ring-selected' : viewing ? 'ring-viewing' : 'ring-none'}`}
      style={{ gap: 6, padding: 4, borderRadius: 16, textAlign: 'left', cursor: 'pointer', background: t.selected ? undefined : 'var(--sf)' }}
    >
      <div className="media-empty" style={{ position: 'relative', width: '100%', aspectRatio: '16 / 9', borderRadius: 12, overflow: 'hidden' }}>
        {url && t.output?.kind === 'video' && <video ref={ref} src={url} muted loop playsInline preload="metadata" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
        {url && t.output?.kind === 'image' && <img src={url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
        <span className="over-chip" style={{ position: 'absolute', right: 6, bottom: 6, color }}>{status}</span>
        <button className={`take-del ${arm ? 'armed' : ''}`}
          aria-label={arm ? `确认删除 T${t.number}` : active ? `取消并删除 T${t.number}` : `删除 T${t.number}`}
          title={active ? '取消生成并删除' : '删除这条'}
          onClick={(e) => { e.stopPropagation(); if (arm) { setArm(false); onDelete(); } else setArm(true); }}>
          {arm ? <span style={{ fontSize: 11, padding: '0 2px' }}>{active ? '取消并删除？' : '删除？'}</span> : <Trash2 size={13} />}
        </button>
        {t.status === 'running' && (
          <div className="bar" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 3, borderRadius: 0 }}>
            <div style={{ width: `${(t.progress ?? 0) * 100}%` }} />
          </div>
        )}
      </div>
      <div style={{ padding: '0 4px 2px', minWidth: 0, width: '100%' }}>
        <div style={{ fontSize: 12, fontWeight: 500 }}>T{t.number}</div>
        <div className="tiny dim ellipsis">{provider}</div>
      </div>
    </div>
  );
}

/** 截下来的帧（已经在素材库里）：一键放到首帧 / 尾帧 / 参考，或下一个镜头的首帧 */
export function FrameTray({ frames, nextShotCode, busy, note, onUse, onDismiss, onClear }: {
  frames: Asset[];
  nextShotCode: string | undefined;
  busy: boolean;
  note: string;
  onUse: (a: Asset, where: 'first' | 'last' | 'ref' | 'next') => void;
  onDismiss: (a: Asset) => void;
  onClear: () => void;
}) {
  if (frames.length === 0) return null;
  return (
    <div className="takes-box col" style={{ gap: 10 }}>
      <div className="row small" style={{ gap: 12 }}>
        <span className="dim grow">截取的帧 · {frames.length}　已存进本项目素材库，点下面的按钮直接用上</span>
        {note && <span className="small" style={{ color: 'var(--ok, #81c995)' }}>{note}</span>}
        <button className="dim" onClick={onClear} style={{ textDecoration: 'underline', textUnderlineOffset: 3 }}>收起</button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(168px, 1fr))', gap: 10 }}>
        {frames.map((a) => (
          <div key={a.id} className="col frame-card" style={{ gap: 6, padding: 4, borderRadius: 16, background: 'var(--sf)' }}>
            <div className="media-empty" style={{ position: 'relative', width: '100%', aspectRatio: '16 / 9', borderRadius: 12, overflow: 'hidden' }}>
              <img src={mediaUrl(a.url)} alt={a.name} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
              <button className="take-del" aria-label={`从这里移走 ${a.name}`} title="从这里移走（素材库里还在）" onClick={() => onDismiss(a)}>
                <X size={13} />
              </button>
            </div>
            <div className="tiny dim ellipsis" style={{ padding: '0 4px' }} title={a.name}>{a.name}</div>
            <div className="row" style={{ gap: 4, flexWrap: 'wrap', padding: '0 2px 2px' }}>
              <button className="btn sm ghost frame-use" disabled={busy} onClick={() => onUse(a, 'first')} title="放到这个镜头的首帧">首帧</button>
              <button className="btn sm ghost frame-use" disabled={busy} onClick={() => onUse(a, 'last')} title="放到这个镜头的尾帧">尾帧</button>
              <button className="btn sm ghost frame-use" disabled={busy} onClick={() => onUse(a, 'ref')} title="加进这个镜头的参考图">参考</button>
              {nextShotCode && (
                <button className="btn sm ghost frame-use" disabled={busy} onClick={() => onUse(a, 'next')} title={`放到下一个镜头 ${nextShotCode} 的首帧，接着生成`}>
                  → {nextShotCode} 首帧
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
