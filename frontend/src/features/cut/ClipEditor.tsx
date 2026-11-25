import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, mediaUrl } from '../../api/client';
import { keys, useTakes } from '../../api/hooks';
import type { Scene, Shot, Take } from '../../api/types';

export interface EditClip {
  shot: Shot;
  scene: Scene;
  kind: 'video' | 'image' | 'gap';
  full: number;       // 整段时长
  tin: number;        // 入点
  tout: number;       // 出点
}

/**
 * 当前这一段的剪辑：换用哪条 Take，拖两头的把手只保留中间一段。
 * 不改文件，只记下入点 / 出点；拖动时播放器跟着显示把手那一帧。
 */
export default function ClipEditor({ projectId, clip, video, fullTime, onPreview, onSaved }: {
  projectId: string;
  clip: EditClip;
  video: HTMLVideoElement | null;
  /** 播放器当前在整段里的位置（秒） */
  fullTime: number;
  /** 拖把手时让播放器停在这一帧 */
  onPreview: (t: number) => void;
  /** 改完：which 说明改的是入点还是出点，好让播放器从合适的地方接着放 */
  onSaved: (which: 'in' | 'out' | 'reset') => void;
}) {
  const qc = useQueryClient();
  const takes = useTakes(clip.shot.id);
  const done = (takes.data ?? []).filter((t) => t.status === 'done' && t.output);
  const selected = done.find((t) => t.selected);
  const [draft, setDraft] = useState<{ tin: number; tout: number } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);
  const tin = draft?.tin ?? clip.tin;
  const tout = draft?.tout ?? clip.tout;
  const canTrim = clip.kind === 'video' && !!selected && clip.full > 0;

  useEffect(() => { setDraft(null); setError(''); }, [clip.shot.id, selected?.id]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: keys.scenes(projectId) });
    qc.invalidateQueries({ queryKey: keys.takes(clip.shot.id) });
  };

  /** 先改本地缓存，播放器马上按新范围放；再存到后端 */
  const save = async (a: number | null, b: number | null, which: 'in' | 'out' | 'reset') => {
    if (!selected) return;
    setError('');
    qc.setQueryData<Scene[]>(keys.scenes(projectId), (old) => old?.map((sc) => ({
      ...sc,
      shots: sc.shots.map((s) => (s.id === clip.shot.id ? { ...s, selected_trim_in: a, selected_trim_out: b } : s)),
    })));
    onSaved(which);
    try {
      await api<Take>(`/takes/${selected.id}/trim`, { method: 'PATCH', json: { trim_in: a, trim_out: b } });
    } catch (e) {
      setError(e instanceof Error ? e.message : '没保存上');
    } finally {
      setDraft(null);
      refresh();
    }
  };

  const setIn = (t: number) => save(Math.min(t, tout - 0.1), tout >= clip.full - 0.01 ? null : tout, 'in');
  const setOut = (t: number) => save(tin <= 0.01 ? null : tin, Math.max(t, tin + 0.1), 'out');

  // 拖把手
  const drag = (which: 'in' | 'out') => (e: RPointerEvent) => {
    if (!canTrim || !barRef.current) return;
    e.preventDefault();
    const r = barRef.current.getBoundingClientRect();
    const at = (x: number) => Math.max(0, Math.min(clip.full, ((x - r.left) / r.width) * clip.full));
    let cur = { tin, tout };
    const move = (ev: PointerEvent) => {
      const t = at(ev.clientX);
      cur = which === 'in' ? { tin: Math.min(t, cur.tout - 0.1), tout: cur.tout } : { tin: cur.tin, tout: Math.max(t, cur.tin + 0.1) };
      setDraft(cur);
      onPreview(which === 'in' ? cur.tin : cur.tout);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      save(cur.tin <= 0.01 ? null : cur.tin, cur.tout >= clip.full - 0.01 ? null : cur.tout, which);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // I / O 键：入点 / 出点设在播放器当前位置
  useEffect(() => {
    if (!canTrim) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable]') || e.ctrlKey || e.metaKey) return;
      const t = video?.currentTime ?? fullTime;
      if (e.key === 'i' || e.key === 'I') { e.preventDefault(); setIn(t); }
      else if (e.key === 'o' || e.key === 'O') { e.preventDefault(); setOut(t); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const pickTake = async (t: Take) => {
    if (t.selected) return;
    setBusy(true);
    setError('');
    try {
      await api(`/shots/${clip.shot.id}/select`, { method: 'POST', json: { take_id: t.id } });
      refresh();
      qc.invalidateQueries({ queryKey: keys.projects });
    } catch (e) {
      setError(e instanceof Error ? e.message : '没换成');
    } finally {
      setBusy(false);
    }
  };

  const pct = (t: number) => `${(t / (clip.full || 1)) * 100}%`;
  const trimmed = tin > 0.01 || tout < clip.full - 0.01;

  return (
    <div className="panel cut-edit col">
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <span style={{ fontWeight: 600 }}>{clip.scene.code} / {clip.shot.code}</span>
        <span className="small dim ellipsis grow" style={{ minWidth: 120 }} title={clip.shot.description}>{clip.shot.description}</span>
        <Link className="btn sm ghost" to={`/projects/${projectId}?shot=${clip.shot.id}`}>去这个镜头 <ArrowRight size={14} /></Link>
      </div>

      <div className="cut-edit-row">
        <span className="small dim">用哪条</span>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {done.map((t) => (
            <button key={t.id} className={`cut-take ${t.selected ? 'on' : ''}`} onClick={() => pickTake(t)} disabled={busy}
              title={t.selected ? `T${t.number}（正在用）` : `换用 T${t.number}`}>
              {t.output?.thumb_url && <img src={mediaUrl(t.output.thumb_url)} alt="" />}
              <span>T{t.number}{t.trim_in != null || t.trim_out != null ? ' ✂' : ''}</span>
            </button>
          ))}
          {takes.isSuccess && done.length === 0 && <span className="small dim">这个镜头还没有生成好的 Take，先去镜头里生成。</span>}
        </div>
      </div>

      {clip.kind === 'video' && selected && (
        <div className="cut-edit-row">
          <span className="small dim">保留范围</span>
          <div className="col" style={{ gap: 8, minWidth: 0 }}>
            <div ref={barRef} className="trim-bar">
              <div className="trim-out" style={{ left: 0, width: pct(tin) }} />
              <div className="trim-out" style={{ left: pct(tout), right: 0 }} />
              <div className="trim-keep" style={{ left: pct(tin), width: `calc(${pct(tout)} - ${pct(tin)})` }} />
              <span className="trim-now" style={{ left: pct(Math.min(clip.full, fullTime)) }} />
              <button className="trim-handle in" style={{ left: pct(tin) }} onPointerDown={drag('in')} aria-label="拖动入点" title="拖动设入点" />
              <button className="trim-handle out" style={{ left: pct(tout) }} onPointerDown={drag('out')} aria-label="拖动出点" title="拖动设出点" />
            </div>
            <div className="row small" style={{ gap: 8, flexWrap: 'wrap' }}>
              <span className="dim" style={{ fontVariantNumeric: 'tabular-nums' }}>
                {tin.toFixed(2)}s → {tout.toFixed(2)}s · 保留 {(tout - tin).toFixed(1)} 秒 / 整段 {clip.full.toFixed(1)} 秒
              </span>
              <span className="grow" />
              <button className="btn sm ghost" onClick={() => setIn(video?.currentTime ?? fullTime)} title="入点设在播放器当前位置（I）">[ 入点设在这里</button>
              <button className="btn sm ghost" onClick={() => setOut(video?.currentTime ?? fullTime)} title="出点设在播放器当前位置（O）">出点设在这里 ]</button>
              {trimmed && <button className="btn sm ghost" onClick={() => save(null, null, 'reset')}><RotateCcw size={13} /> 还原整段</button>}
            </div>
          </div>
        </div>
      )}
      {error && <div className="error-box">{error}</div>}
    </div>
  );
}
