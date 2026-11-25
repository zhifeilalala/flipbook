import { ArrowRight, Lock, Unlock } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { captureFrame, putFrameOnShot, useShotInputs } from '../../api/connections';
import {
  useCleanupTakes, useDeleteTake, useGenerate, useJobAction, useProject, useProviders, useRerun, useScenes, useSelectTake, useTakes, useUpdateShot,
} from '../../api/hooks';
import type { Asset, Provider, Scene, Shot, Take } from '../../api/types';
import Dropdown, { Option } from '../../components/Dropdown';
import { SLOT_NAMES } from '../../lib/format';
import { platform } from '../../platform';
import { imageCount, labelsOf, materialsOf, MODES, modeSupported, refCap, slotsFor, type Mode } from './materials';
import PromptEditor from './PromptEditor';
import RefPanel from './RefPanel';
import ResizeHandle, { PROMPT_H, SIDE_PANEL, useRestorePanels, VResizeHandle } from '../../components/ResizeHandle';
import { setCurrentProject } from '../../lib/currentProject';
import ShotList from './ShotList';
import { FrameTray, Player, TakeGrid } from './TakeViewer';

export default function ShotWorkspace() {
  const { projectId = '' } = useParams();
  const [search, setSearch] = useSearchParams();
  const project = useProject(projectId);
  const scenes = useScenes(projectId);
  const providers = useProviders();
  useRestorePanels();
  useEffect(() => { if (projectId) setCurrentProject(projectId); }, [projectId]);

  const allShots = useMemo(() => (scenes.data ?? []).flatMap((sc) => sc.shots), [scenes.data]);
  const shotId = search.get('shot') ?? allShots[0]?.id;
  const shot = allShots.find((s) => s.id === shotId);
  const scene = scenes.data?.find((sc) => sc.id === shot?.scene_id);
  const pick = (s: Shot) => setSearch({ shot: s.id }, { replace: true });
  const nextShot = shot ? allShots[allShots.findIndex((s) => s.id === shot.id) + 1] : undefined;

  // 模型和生成方式按项目记住，换镜头时保留
  const usable = (providers.data ?? []).filter((p) => p.ok && p.capabilities);
  const [providerId, setProviderId] = useState<string>();
  const [mode, setMode] = useState<Mode>('reference');
  useEffect(() => {
    platform.store.get(`provider:${projectId}`).then((v) => v && setProviderId(v));
    platform.store.get(`mode:${projectId}`).then((v) => v && setMode(v as Mode));
  }, [projectId]);
  const provider = usable.find((p) => p.id === providerId) ?? usable[0];
  const chooseProvider = (id: string) => {
    setProviderId(id);
    platform.store.set(`provider:${projectId}`, id);
  };
  const chooseMode = (m: Mode) => {
    setMode(m);
    platform.store.set(`mode:${projectId}`, m);
  };

  return (
    <>
      <ShotList project={project.data} scenes={scenes.data ?? []} currentId={shot?.id} onPick={pick} />
      {shot ? (
        <ShotMain key={shot.id} projectId={projectId} shot={shot} scene={scene}
          aspect={project.data?.aspect ?? '16:9'} providers={providers.data ?? []} provider={provider}
          usable={usable} onProvider={chooseProvider} mode={mode} onMode={chooseMode}
          nextShot={nextShot} onGoto={pick} />
      ) : (
        <main className="ws-main col" style={{ alignItems: 'center', justifyContent: 'center' }}>
          <div className="dim">{scenes.isLoading ? '加载中…' : '这个项目还没有镜头'}</div>
        </main>
      )}
    </>
  );
}

function ShotMain({ projectId, shot, scene, aspect, providers, provider, usable, onProvider, mode, onMode, nextShot, onGoto }: {
  projectId: string;
  shot: Shot;
  scene: Scene | undefined;
  aspect: string;
  providers: Provider[];
  provider: Provider | undefined;
  usable: Provider[];
  onProvider: (id: string) => void;
  mode: Mode;
  onMode: (m: Mode) => void;
  nextShot: Shot | undefined;
  onGoto: (s: Shot) => void;
}) {
  const takes = useTakes(shot.id);
  const generate = useGenerate(projectId, shot.id);
  const select = useSelectTake(projectId, shot.id);
  const rerun = useRerun(shot.id);
  const delTake = useDeleteTake(projectId, shot.id);
  const cleanup = useCleanupTakes(projectId, shot.id);
  const jobAction = useJobAction();
  const updateShot = useUpdateShot(projectId);
  const inputs = useShotInputs(shot.id);
  const materials = materialsOf(inputs.data ?? {});
  const labels = labelsOf(mode, materials, provider?.capabilities);

  const list = takes.data ?? [];
  const [viewingId, setViewingId] = useState<string>();
  const viewing =
    list.find((t) => t.id === viewingId) ?? list.find((t) => t.selected) ?? [...list].reverse().find((t) => t.status === 'done') ?? list.at(-1);

  const [prompt, setPrompt] = useState(shot.prompt || shot.description);
  // 批量写完提示词合并回来后，没改过的输入框跟着更新
  const [lastSynced, setLastSynced] = useState(shot.prompt);
  useEffect(() => {
    if (shot.prompt !== lastSynced) {
      if (prompt === (lastSynced || shot.description)) setPrompt(shot.prompt || shot.description);
      setLastSynced(shot.prompt);
    }
  }, [shot.prompt]); // eslint-disable-line react-hooks/exhaustive-deps
  const [count, setCount] = useState(1);
  const caps = provider?.capabilities;
  const durations = caps?.durations.length ? caps.durations : [4, 5, 6, 8, 10];
  const [duration, setDuration] = useState<number>(shot.duration ?? durations[0]);
  const aspects = caps?.aspects.length ? caps.aspects : [aspect];
  const [chosenAspect, setAspect] = useState(aspect);
  const [seed, setSeed] = useState<string>('');
  const [seedLocked, setSeedLocked] = useState(false);

  // 换模型后，时长 / 画幅不在支持范围内就取最接近的可选值
  const effDuration = durations.includes(duration) ? duration : durations.reduce((a, b) => (Math.abs(b - duration) < Math.abs(a - duration) ? b : a));
  const effAspect = aspects.includes(chosenAspect) ? chosenAspect : aspects[0];

  const providerName = (id: string) => providers.find((p) => p.id === id)?.name ?? id;

  const savePrompt = () => {
    if (prompt !== shot.prompt && prompt.trim()) updateShot.mutate({ id: shot.id, prompt });
  };

  // 不能生成的原因，按钮旁边直接说
  const blocker = !provider ? '没有可用的模型'
    : !modeSupported(mode, caps) ? `「${provider.name}」不支持${MODES.find((m) => m.id === mode)?.label}`
      : !prompt.trim() ? '先写提示词'
        : mode === 'reference' && caps?.requires?.includes('reference') && imageCount(materials.refs) === 0 ? '这个模型至少要 1 张参考图'
          : mode === 'first_last' && !materials.first ? '先放首帧'
            : '';

  const run = () => {
    if (blocker || !provider) return;
    savePrompt();
    generate.mutate({
      provider: provider.id,
      count,
      prompt,
      duration: effDuration,
      aspect: effAspect,
      seed: seedLocked && seed !== '' ? Number(seed) : null,
      slots: slotsFor(mode, materials, caps),
      mode,
    });
  };

  const onSelect = (t: Take) => select.mutate(t.selected ? null : t.id);
  const onRerun = (t: Take, p?: string) => rerun.mutate({ takeId: t.id, provider: p }, { onSuccess: (r) => r[0] && setViewingId(r[0].id) });
  const onJob = (t: Take, action: 'cancel' | 'retry') => t.job_id && jobAction.mutate({ jobId: t.job_id, action });
  const onDelete = (t: Take) => delTake.mutate(t.id, { onSuccess: () => { if (t.id === viewing?.id) setViewingId(undefined); } });
  const junk = list.filter((t) => t.status === 'failed' || t.status === 'canceled').length;

  // 截帧：截下来的图已经在素材库里，这里只是摆出来方便马上用
  const qc = useQueryClient();
  const [frames, setFrames] = useState<Asset[]>([]);
  const [capturing, setCapturing] = useState(false);
  const [frameBusy, setFrameBusy] = useState(false);
  const [frameNote, setFrameNote] = useState('');
  const [frameError, setFrameError] = useState('');
  const refreshLibrary = () => { for (const k of ['assets', 'library-summary']) qc.invalidateQueries({ queryKey: [k] }); };
  const onCapture = async (t: Take, at: { time?: number; last?: boolean }) => {
    setCapturing(true);
    setFrameError('');
    try {
      const a = await captureFrame(t.id, at);
      setFrames((xs) => [a, ...xs.filter((x) => x.id !== a.id)]);
      setFrameNote('已存进素材库');
      refreshLibrary();
    } catch (e) {
      setFrameError(e instanceof Error ? e.message : '截帧失败');
    } finally {
      setCapturing(false);
    }
  };
  const applyFrame = async (a: Asset, where: 'first' | 'last' | 'ref' | 'next') => {
    const target = where === 'next' ? nextShot : shot;
    if (!target) return;
    setFrameBusy(true);
    setFrameError('');
    try {
      const slots = await putFrameOnShot(target.id, a, where === 'next' ? 'first' : where);
      qc.setQueryData(['inputs', target.id], slots);
      qc.invalidateQueries({ queryKey: ['shot-needs', target.id] });
      if (where === 'first' || where === 'last') {
        onMode('first_last');
        setFrameNote(`已设为本镜头的${where === 'first' ? '首帧' : '尾帧'}，已切到「首尾帧」`);
      } else if (where === 'ref') {
        if (mode !== 'reference') onMode('reference');
        setFrameNote('已加进本镜头的参考');
      } else {
        setFrameNote(`已设为 ${target.code} 的首帧`);
      }
    } catch (e) {
      setFrameError(e instanceof Error ? e.message : '没放上去');
    } finally {
      setFrameBusy(false);
    }
  };

  const error = generate.error ?? select.error ?? rerun.error ?? jobAction.error ?? delTake.error ?? cleanup.error;

  return (
    <>
      <main className="ws-main col" style={{ gap: 12 }}>
        <div className="row" style={{ flexWrap: 'wrap', minHeight: 44 }}>
          <div className="grow">
            <div className="small dim">第 {scene?.code} 场 / {shot.code}{shot.camera ? ` · ${shot.camera}` : ''}</div>
            <div style={{ fontSize: 18, fontWeight: 600 }}>{shot.description || '（没有描述）'}</div>
          </div>
        </div>

        <Player take={viewing} shotCode={shot.code} providerName={providerName} currentProvider={provider}
          onSelect={onSelect} onRerun={onRerun} onJob={onJob}
          busy={select.isPending || rerun.isPending || jobAction.isPending || delTake.isPending}
          onCapture={onCapture} capturing={capturing} />

        {frameError && <div className="error-box">{frameError}</div>}
        <FrameTray frames={frames} nextShotCode={nextShot?.code} busy={frameBusy} note={frameNote}
          onUse={applyFrame} onDismiss={(a) => setFrames((xs) => xs.filter((x) => x.id !== a.id))}
          onClear={() => { setFrames([]); setFrameNote(''); }} />
        {nextShot && frameNote.startsWith(`已设为 ${nextShot.code}`) && (
          <div className="row small" style={{ gap: 8 }}>
            <span className="dim">下一个镜头的首帧放好了。</span>
            <button className="btn sm primary" onClick={() => { onMode('first_last'); onGoto(nextShot); }}>去 {nextShot.code}，用首尾帧生成 <ArrowRight size={14} /></button>
          </div>
        )}

        {list.length > 0 && (
          <div className="takes-box col" style={{ gap: 10 }}>
            <div className="row small" style={{ gap: 12 }}>
              <span className="dim grow">Takes · {list.length} 条　点一条放到上方播放器，满意就「选用这条」</span>
              {junk > 0 && (
                <button className="dim" onClick={() => cleanup.mutate(undefined)} disabled={cleanup.isPending} style={{ textDecoration: 'underline', textUnderlineOffset: 3 }}>
                  清理失败 / 已取消的 {junk} 条
                </button>
              )}
            </div>
            <TakeGrid takes={list} viewingId={viewing?.id} onView={(t) => setViewingId(t.id)} onDelete={onDelete} providerName={providerName} />
          </div>
        )}

        {error && <div className="error-box">{error.message}</div>}

        <VResizeHandle panel={PROMPT_H} label="调整提示词框高度" />
        {/* 提示词 + 生成 */}
        <div className="panel col" style={{ padding: '12px 12px 10px 16px', borderRadius: 22, gap: 8 }}>
          {!shot.prompt?.trim() && (
            <div className="tiny" style={{ color: 'var(--warn)', lineHeight: 1.6 }}>
              这个镜头的分镜里没有视频提示词，下面先用的是画面描述。
            </div>
          )}
          <PromptEditor value={prompt} onChange={setPrompt} onBlur={savePrompt} onSubmit={run} labels={labels}
            placeholder={mode === 'first_last' ? '描述从首帧到尾帧之间发生了什么' : '写这个镜头的提示词，输入 @ 引用参考素材'} />
          <div className="row" style={{ gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
            {blocker && <span className="small" style={{ color: 'var(--warn)', marginRight: 'auto' }}>{blocker}</span>}
            <Dropdown value={`生成 ${count} 条`} width={160} align="right">
              {(close) => (
                <div className="option-grid">
                  {[1, 2, 3, 4].map((n) => <Option key={n} selected={n === count} onClick={() => { setCount(n); close(); }}>{n}</Option>)}
                </div>
              )}
            </Dropdown>
            <button className="btn primary" style={{ height: 40, borderRadius: 20 }} onClick={run}
              disabled={!!blocker || generate.isPending} title="Ctrl / ⌘ + Enter">
              生成 <ArrowRight size={16} />
            </button>
          </div>
        </div>
      </main>

      {/* 生成设置：平时只显示当前值，点开再选 */}
      <aside className="panel col ws-side" aria-label="生成设置">
        <ResizeHandle panel={SIDE_PANEL} edge="left" label="调整生成设置宽度" />
        <div className="title">生成设置</div>

        <div className="col" style={{ gap: 6 }}>
          <div className="label">模型</div>
          {usable.length === 0 ? (
            <div className="small dim">没有可用的模型。到左侧「模型与密钥」里添加或启用一个。</div>
          ) : (
            <Dropdown block value={provider?.name ?? '选择模型'} width={300}>
              {(close) => usable.map((p) => (
                <Option key={p.id} selected={p.id === provider?.id} onClick={() => { onProvider(p.id); close(); }}
                  hint={`${slotSummary(p)}${modeSupported(mode, p.capabilities) ? '' : ` · 不支持${MODES.find((m) => m.id === mode)?.label}`}`}>
                  {p.name}
                </Option>
              ))}
            </Dropdown>
          )}
        </div>

        <div className="col" style={{ gap: 6 }}>
          <div className="label">生成方式</div>
          <div className="seg">
            {MODES.map((m) => {
              const ok = modeSupported(m.id, caps);
              return (
                <button key={m.id} className={m.id === mode ? 'on' : ''} onClick={() => onMode(m.id)}
                  title={ok ? m.hint : `${m.hint}（当前模型不支持）`} style={ok ? undefined : { textDecoration: 'line-through', opacity: 0.6 }}>
                  {m.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <Dropdown label="时长" value={`${effDuration} 秒`} width={280}>
            {(close) => (
              <div className="option-grid">
                {durations.map((d) => <Option key={d} selected={d === effDuration} onClick={() => { setDuration(d); close(); }}>{d} 秒</Option>)}
              </div>
            )}
          </Dropdown>
          <Dropdown label="画幅" value={effAspect} width={260}>
            {(close) => (
              <div className="option-grid">
                {aspects.map((a) => <Option key={a} selected={a === effAspect} onClick={() => { setAspect(a); close(); }}>{a}</Option>)}
              </div>
            )}
          </Dropdown>
          <Dropdown label="Seed" value={seedLocked && seed ? seed : '随机'} width={240} align="right">
            <div className="col" style={{ gap: 8, padding: 6 }}>
              <div className="row">
                <input className="field" inputMode="numeric" value={seed} placeholder={seedLocked ? '填一个数字' : '随机'}
                  disabled={!seedLocked} onChange={(e) => setSeed(e.target.value.replace(/\D/g, ''))} />
                <button className="icon-btn" style={{ background: seedLocked ? 'var(--accs)' : 'var(--in)', color: seedLocked ? 'var(--acc)' : undefined }}
                  aria-label={seedLocked ? '解锁 Seed' : '锁定 Seed'}
                  onClick={() => { setSeedLocked(!seedLocked); if (!seed && viewing?.seed != null) setSeed(String(viewing.seed)); }}>
                  {seedLocked ? <Lock size={16} /> : <Unlock size={16} />}
                </button>
              </div>
              <div className="tiny dim">锁定后用固定 Seed，多条依次 +1；解锁就每次随机。</div>
            </div>
          </Dropdown>
        </div>

        <div className="col" style={{ gap: 8 }}>
          {mode !== 'first_last' && <div className="label">参考素材</div>}
          <RefPanel projectId={projectId} shot={shot} mode={mode} caps={caps} materials={materials} />
        </div>

        <ShotInfo shot={shot} />
      </aside>
    </>
  );
}

function slotSummary(p: Provider): string {
  const c = p.capabilities;
  if (!c) return '';
  const parts: string[] = [];
  const refs = refCap(c);
  if (refs) parts.push(`参考图×${refs}`);
  for (const k of ['first_frame', 'last_frame', 'audio', 'motion']) {
    const n = c.slots[k] ?? 0;
    if (n) parts.push(`${SLOT_NAMES[k] ?? k}${n > 1 ? `×${n}` : ''}`);
  }
  return parts.length ? parts.join(' · ') : '只用提示词';
}

/** 分镜里带来的信息，生成时参考 */
function ShotInfo({ shot }: { shot: Shot }) {
  const rows: [string, string][] = [];
  if (shot.characters?.length) rows.push(['出场', shot.characters.join('、')]);
  if (shot.dialogue?.length) rows.push(['台词', shot.dialogue.map((d) => (d.character ? `${d.character}：${d.line}` : d.line)).join('\n')]);
  if (shot.sfx) rows.push(['音效', shot.sfx]);
  if (shot.duration) rows.push(['分镜时长', `${shot.duration} 秒`]);
  if (shot.image_prompt) rows.push(['画面提示词', shot.image_prompt]);
  if (rows.length === 0) return null;
  return (
    <div className="col" style={{ gap: 8, paddingTop: 14, borderTop: '1px solid var(--sf2)' }}>
      <div className="label">分镜信息</div>
      {rows.map(([k, v]) => (
        <div key={k} className="row" style={{ alignItems: 'flex-start', gap: 10 }}>
          <span className="small dim" style={{ flex: '0 0 64px' }}>{k}</span>
          <span className="small" style={{ whiteSpace: 'pre-line', lineHeight: 1.6 }}>{v}</span>
        </div>
      ))}
    </div>
  );
}
