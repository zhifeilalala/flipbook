import { ArrowRight, Pause, Play, SkipBack, SkipForward } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { mediaUrl } from '../../api/client';
import { useProject, useScenes } from '../../api/hooks';
import type { Scene, Shot } from '../../api/types';
import Dropdown, { Option } from '../../components/Dropdown';
import ClipEditor from './ClipEditor';
import { setCurrentProject } from '../../lib/currentProject';
import { formatDuration } from '../../lib/format';

/** 时间线上每秒多宽 */
const PX_PER_SEC = 18;
/** 跳过的（没选用的）镜头在时间线上只占一小格 */
const SKIP_W = 36;

interface Clip {
  shot: Shot;
  scene: Scene;
  kind: 'video' | 'image' | 'gap';
  url?: string;
  thumb?: string;
  dur: number;        // 实际播放时长 = 出点 - 入点
  full: number;       // 整段时长
  tin: number;        // 入点（秒）
  tout: number;       // 出点（秒）
  start: number;      // 在全片里的起点（秒）；跳过的镜头不占时间，为 -1
}

/**
 * 粗剪预览：按镜头顺序，把每个镜头「选用」的那条接起来连着播。
 * 不合成、不改文件，浏览器直接一段接一段放；下一段提前在另一个播放器里加载好，接得上。
 */
export default function RoughCutPage() {
  const { projectId = '' } = useParams();
  const navigate = useNavigate();
  const project = useProject(projectId);
  const scenes = useScenes(projectId);
  useEffect(() => { if (projectId) setCurrentProject(projectId); }, [projectId]);

  const [sceneId, setSceneId] = useState<string>('all');
  const [gaps, setGaps] = useState<'skip' | 'hold'>('skip');

  // 所有镜头（时间线显示用）和能播的片段
  const { all, playable, total, picked, count } = useMemo(() => {
    const all: Clip[] = [];
    let t = 0;
    let picked = 0;
    let count = 0;
    for (const sc of scenes.data ?? []) {
      if (sceneId !== 'all' && sc.id !== sceneId) continue;
      for (const sh of sc.shots) {
        count += 1;
        const kind: Clip['kind'] = sh.selected_url ? (sh.selected_kind === 'image' ? 'image' : 'video') : 'gap';
        if (kind !== 'gap') picked += 1;
        const full = kind === 'video' ? sh.selected_duration || sh.duration || 5 : sh.duration || 3;
        const tin = kind === 'video' ? Math.min(sh.selected_trim_in ?? 0, full) : 0;
        const tout = kind === 'video' ? Math.min(sh.selected_trim_out ?? full, full) : full;
        const dur = Math.max(0.1, tout - tin);
        const plays = kind !== 'gap' || gaps === 'hold';
        all.push({
          shot: sh, scene: sc, kind, dur, full, tin, tout,
          url: mediaUrl(sh.selected_url), thumb: mediaUrl(sh.selected_thumb),
          start: plays ? t : -1,
        });
        if (plays) t += dur;
      }
    }
    return { all, playable: all.filter((c) => c.start >= 0), total: t, picked, count };
  }, [scenes.data, sceneId, gaps]);

  // ---------- 播放 ----------
  const [idx, setIdx] = useState(0);
  const [local, setLocal] = useState(0);         // 当前片段里播到第几秒
  const [playing, setPlaying] = useState(false);
  const videos = [useRef<HTMLVideoElement>(null), useRef<HTMLVideoElement>(null)];
  const seekRef = useRef(0);                      // 切到新片段时从哪开始
  const [nonce, setNonce] = useState(0);          // 同一段里跳位置也要重新定位
  const advanced = useRef(-1);                    // 防止出点处重复切下一段
  const clip = playable[idx];
  const slot = idx % 2;

  // 换了场次 / 跳过方式：回到开头
  useEffect(() => { setIdx(0); setLocal(0); seekRef.current = 0; setPlaying(false); }, [sceneId, gaps]);

  const go = useCallback((i: number, at = 0) => {
    if (i < 0 || i >= playable.length) {
      if (i >= playable.length) setPlaying(false);
      return;
    }
    seekRef.current = at;
    advanced.current = -1;
    setLocal(at);
    setIdx(i);
    setNonce((n) => n + 1);
  }, [playable.length]);

  // 当前片段装进它的播放器，下一段提前装进另一个
  useEffect(() => {
    if (!clip) return;
    const v = videos[slot].current;
    if (clip.kind === 'video' && v) {
      if (v.dataset.src !== clip.url) { v.src = clip.url!; v.dataset.src = clip.url; }
      const start = () => {
        v.currentTime = clip.tin + seekRef.current;
        if (playing) v.play().catch(() => setPlaying(false));
      };
      if (v.readyState >= 1) start(); else v.addEventListener('loadedmetadata', start, { once: true });
    }
    const other = videos[1 - slot].current;
    if (other) other.pause();
    const next = playable[idx + 1];
    if (other && next?.kind === 'video' && other.dataset.src !== next.url) {
      other.src = next.url!;
      other.dataset.src = next.url;
      other.preload = 'auto';
    }
    // 下一段有入点的话，提前停在入点上，接的时候不闪
    if (other && next?.kind === 'video' && next.tin > 0) {
      const park = () => { other.currentTime = next.tin; };
      if (other.readyState >= 1) park(); else other.addEventListener('loadedmetadata', park, { once: true });
    }
  }, [idx, clip?.url, nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // 播放 / 暂停
  useEffect(() => {
    const v = videos[slot].current;
    if (clip?.kind !== 'video' || !v) return;
    if (playing) v.play().catch(() => setPlaying(false)); else v.pause();
  }, [playing]); // eslint-disable-line react-hooks/exhaustive-deps

  // 走时间：视频读播放器的时间，图片 / 黑场自己数
  useEffect(() => {
    if (!playing || !clip) return;
    let last = performance.now();
    let raf = 0;
    let held = local;   // 图片 / 黑场已经停了多久
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      if (clip.kind === 'video') {
        const v = videos[slot].current;
        if (v) {
          setLocal(Math.max(0, v.currentTime - clip.tin));
          // 到出点就接下一段（剪到结尾的交给 ended 事件）
          if (clip.tout < clip.full - 0.01 && v.currentTime >= clip.tout - 0.03 && advanced.current !== idx) {
            advanced.current = idx;
            go(idx + 1);
            return;
          }
        }
      } else {
        held += dt;
        if (held >= clip.dur) { go(idx + 1); return; }
        setLocal(held);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, idx, clip, go]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = () => {
    if (!playable.length) return;
    if (!playing && idx === playable.length - 1 && local >= clip.dur - 0.05) go(0);
    setPlaying((p) => !p);
  };
  const globalT = clip ? clip.start + Math.min(local, clip.dur) : 0;
  const seekGlobal = (g: number) => {
    const i = playable.findIndex((c) => g >= c.start && g < c.start + c.dur);
    const j = i < 0 ? playable.length - 1 : i;
    if (j >= 0) go(j, Math.max(0, g - playable[j].start));
  };

  // 键盘：空格播放，← → 上一段 / 下一段
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('input, textarea, select, [contenteditable]')) return;
      if (e.key === ' ') { e.preventDefault(); toggle(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); go(idx + 1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); go(local > 1 ? idx : idx - 1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // 改完入点 / 出点：改入点从新入点放，改出点从结尾前 1.5 秒放，方便听接得顺不顺
  const pendingSeek = useRef<'in' | 'out' | 'reset' | null>(null);
  useEffect(() => {
    const w = pendingSeek.current;
    if (!w || !clip) return;
    pendingSeek.current = null;
    go(idx, w === 'out' ? Math.max(0, clip.dur - 1.5) : 0);
  }, [clip?.tin, clip?.tout]); // eslint-disable-line react-hooks/exhaustive-deps

  // 时间线跟着当前片段滚动
  useEffect(() => {
    if (clip) document.getElementById(`cut-${clip.shot.id}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  }, [clip?.shot.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const openShot = (sh: Shot) => navigate(`/projects/${projectId}?shot=${sh.id}`);
  const sceneOptions = scenes.data ?? [];
  const sceneName = sceneId === 'all' ? '全部场次' : `第 ${sceneOptions.find((s) => s.id === sceneId)?.code} 场`;

  return (
    <main className="cut col">
      <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="small dim ellipsis">{project.data?.name}</div>
          <div style={{ fontSize: 20, fontWeight: 600 }}>粗剪预览</div>
        </div>
        <span className="small dim" title="时间线：点一块跳到那个镜头开始播，双击回到镜头里重新生成。空格播放 / 暂停，← → 上一段 / 下一段，I / O 设入点出点">
          已选用 {picked} / {count} 个镜头 · 全片 {formatDuration(total)}
        </span>
        <Dropdown value={sceneName} width={220} align="right">
          {(close) => (
            <>
              <Option selected={sceneId === 'all'} onClick={() => { setSceneId('all'); close(); }}>全部场次</Option>
              {sceneOptions.map((sc) => (
                <Option key={sc.id} selected={sc.id === sceneId} hint={sc.heading || undefined}
                  onClick={() => { setSceneId(sc.id); close(); }}>第 {sc.code} 场</Option>
              ))}
            </>
          )}
        </Dropdown>
        <div className="seg" title="还没选用成片的镜头怎么处理">
          <button className={gaps === 'skip' ? 'on' : ''} onClick={() => setGaps('skip')}>跳过未选用</button>
          <button className={gaps === 'hold' ? 'on' : ''} onClick={() => setGaps('hold')}>黑场占位</button>
        </div>
      </div>

      {/* 播放器：两个 video 轮流用，下一段提前加载 */}
      <div className="cut-stage">
        {[0, 1].map((i) => (
          <video key={i} ref={videos[i]} className="cut-media" playsInline preload="auto"
            style={{ opacity: clip?.kind === 'video' && slot === i ? 1 : 0 }}
            onEnded={() => { if (slot === i) go(idx + 1); }} />
        ))}
        {clip?.kind === 'image' && <img className="cut-media" src={clip.url} alt={clip.shot.code} />}
        {clip?.kind === 'gap' && (
          <div className="cut-gap col">
            <div style={{ fontSize: 18, fontWeight: 600 }}>{clip.scene.code} / {clip.shot.code} · 还没选用</div>
            <div className="small" style={{ maxWidth: 520, textAlign: 'center', lineHeight: 1.7, color: '#c4c7c5' }}>{clip.shot.description}</div>
            <button className="btn sm" onClick={() => openShot(clip.shot)}>去生成 <ArrowRight size={14} /></button>
          </div>
        )}
        {!clip && (
          <div className="cut-gap col">
            <div className="small" style={{ color: '#c4c7c5', lineHeight: 1.8, textAlign: 'center' }}>
              {scenes.isLoading ? '加载中…' : '这里还没有选用的成片。到镜头里生成，满意的点「选用这条」，就会按顺序出现在这里。'}
            </div>
            {!scenes.isLoading && <Link className="btn sm" to={`/projects/${projectId}`}>去镜头 <ArrowRight size={14} /></Link>}
          </div>
        )}
        {clip && (
          <span className="over-chip" style={{ position: 'absolute', left: 14, top: 14, fontSize: 12, padding: '5px 12px', pointerEvents: 'none' }}>
            {clip.scene.code} / {clip.shot.code}
          </span>
        )}
      </div>

      {/* 播放控制 + 全片进度 */}
      <div className="row" style={{ gap: 8 }}>
        <button className="icon-btn" onClick={() => go(local > 1 ? idx : idx - 1)} aria-label="上一段" title="上一段（←）" disabled={!clip}><SkipBack size={18} /></button>
        <button className="icon-btn cut-play" onClick={toggle} aria-label={playing ? '暂停' : '播放'} title="播放 / 暂停（空格）" disabled={!clip}>
          {playing ? <Pause size={20} /> : <Play size={20} />}
        </button>
        <button className="icon-btn" onClick={() => go(idx + 1)} aria-label="下一段" title="下一段（→）" disabled={!clip}><SkipForward size={18} /></button>
        <span className="small" style={{ fontVariantNumeric: 'tabular-nums', minWidth: 96 }}>{formatDuration(globalT)} / {formatDuration(total)}</span>
        <div className="cut-bar grow" role="slider" aria-label="全片进度" aria-valuemin={0} aria-valuemax={Math.round(total)} aria-valuenow={Math.round(globalT)}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            seekGlobal(((e.clientX - r.left) / r.width) * total);
          }}>
          {playable.map((c, i) => i > 0 && <span key={c.shot.id} className="cut-tick" style={{ left: `${(c.start / total) * 100}%` }} />)}
          <div className="cut-fill" style={{ width: total ? `${(globalT / total) * 100}%` : 0 }} />
        </div>
      </div>

      {clip && (
        <ClipEditor projectId={projectId} clip={clip} video={videos[slot].current} fullTime={clip.tin + local}
          onPreview={(t) => {
            setPlaying(false);
            const v = videos[slot].current;
            if (v && clip.kind === 'video') { v.pause(); v.currentTime = t; }
          }}
          onSaved={(which) => { pendingSeek.current = which; }} />
      )}

      {/* 时间线：一块 = 一个镜头，按场分组 */}
      <div className="cut-timeline">
        {groupByScene(all).map(([sc, clips]) => (
          <div key={sc.id} className="col" style={{ gap: 6, flex: 'none' }}>
            <div className="tiny dim ellipsis" style={{ paddingLeft: 2, maxWidth: Math.max(80, clips.length * 40) }} title={sc.heading}>第 {sc.code} 场</div>
            <div className="row" style={{ gap: 4 }}>
              {clips.map((c) => {
                const skipped = c.start < 0;
                const on = clip?.shot.id === c.shot.id;
                const w = skipped ? SKIP_W : Math.max(48, c.dur * PX_PER_SEC);
                return (
                  <button key={c.shot.id} id={`cut-${c.shot.id}`} className={`cut-block ${c.kind === 'gap' ? 'gap' : ''} ${on ? 'on' : ''}`}
                    style={{ width: w }}
                    title={`${c.scene.code} / ${c.shot.code}${c.kind === 'gap' ? ' · 还没选用（双击去生成）' : ` · ${c.dur.toFixed(1)} 秒${c.dur < c.full - 0.01 ? `（剪自 ${c.full.toFixed(1)} 秒）` : ''}（双击去这个镜头）`}\n${c.shot.description}`}
                    onClick={() => (skipped ? openShot(c.shot) : go(playable.indexOf(c)))}
                    onDoubleClick={() => openShot(c.shot)}>
                    {c.thumb && <img src={c.thumb} alt="" loading="lazy" />}
                    <span className="cut-code">{c.shot.code}{c.dur < c.full - 0.01 ? ' ✂' : ''}</span>
                    {on && <span className="cut-head" style={{ left: `${Math.min(100, (local / c.dur) * 100)}%` }} />}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </main>
  );
}

function groupByScene(clips: Clip[]): [Scene, Clip[]][] {
  const out: [Scene, Clip[]][] = [];
  for (const c of clips) {
    const last = out[out.length - 1];
    if (last && last[0].id === c.scene.id) last[1].push(c);
    else out.push([c.scene, [c]]);
  }
  return out;
}
