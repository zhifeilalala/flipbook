import { ArrowRight, Lock, Pencil, Unlock, Upload } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useShotInputs, useUploadTake } from '../../api/connections';
import { canMakeVideo } from '../../api/images';
import {
  useCleanupTakes, useDeleteTake, useGenerate, useJobAction, useProject, useProviders, useRerun, useScenes, useSelectTake, useTakes, useUpdateShot,
} from '../../api/hooks';
import { GENERATION_MODES, type Provider, type Scene, type Shot, type Take } from '../../api/types';
import Dropdown, { Option } from '../../components/Dropdown';
import { isAiShot, LINK_NAMES, SLOT_NAMES, SOURCE_NAMES } from '../../lib/format';
import { platform } from '../../platform';
import { imageCount, labelsOf, materialsOf, MODES, modeSupported, refCap, slotsFor, tailRef, type Mode } from './materials';
import PromptEditor from './PromptEditor';
import RefPanel from './RefPanel';
import ResizeHandle, { PROMPT_H, SIDE_PANEL, useRestorePanels, VResizeHandle } from '../../components/ResizeHandle';
import { setCurrentProject } from '../../lib/currentProject';
import ShotList from './ShotList';
import { ShotDialog } from './ShotManage';
import FrameDialog, { type FrameAt } from './FrameDialog';
import { Player, TakeGrid } from './TakeViewer';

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
  const shot = allShots.find((s) => s.id === shotId) ?? allShots[0];   // 地址里的镜头被删了就回到第一个
  const scene = scenes.data?.find((sc) => sc.id === shot?.scene_id);
  const pick = (s: Shot) => setSearch({ shot: s.id }, { replace: true });

  // 模型和生成方式按项目记住，换镜头时保留
  const usable = (providers.data ?? []).filter((p) => p.ok && canMakeVideo(p));   // 出图模型在生图弹窗里选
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
          scenes={scenes.data ?? []} onGoto={pick} />
      ) : (
        <main className="ws-main col" style={{ alignItems: 'center', justifyContent: 'center' }}>
          <div className="dim">{scenes.isLoading ? '加载中…' : '这个项目还没有镜头，在左边「新建场次」「新建镜头」开始'}</div>
        </main>
      )}
    </>
  );
}

function ShotMain({ projectId, shot, scene, aspect, providers, provider, usable, onProvider, mode, onMode, scenes, onGoto }: {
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
  scenes: Scene[];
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
  const [editing, setEditing] = useState(false);
  const inputs = useShotInputs(shot.id);
  const materials = materialsOf(inputs.data ?? {});
  const labels = labelsOf(mode, materials, provider?.capabilities);
  const ordered = scenes.flatMap((sc) => sc.shots);
  const prev = ordered[ordered.findIndex((s) => s.id === shot.id) - 1];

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

  // 截帧：先弹窗看画面，选了怎么用才保存
  const [frameAt, setFrameAt] = useState<{ take: Take; at: FrameAt }>();
  const [frameNote, setFrameNote] = useState<{ text: string; target?: Shot }>();
  useEffect(() => {
    if (!frameNote) return;
    const id = window.setTimeout(() => setFrameNote(undefined), 12000);
    return () => window.clearTimeout(id);
  }, [frameNote]);

  const upload = useUploadTake(projectId, shot.id);
  const onUpload = async () => {
    const [file] = await platform.pickFiles({ accept: ['video/*', 'image/*'], multiple: false });
    if (file) upload.mutate(file, { onSuccess: () => setViewingId(undefined) });
  };
  const ai = isAiShot(shot);

  const error = generate.error ?? select.error ?? rerun.error ?? jobAction.error ?? delTake.error ?? cleanup.error ?? upload.error ?? updateShot.error;

  return (
    <>
      <main className="ws-main col" style={{ gap: 12 }}>
        <div className="row" style={{ flexWrap: 'wrap', minHeight: 44 }}>
          <div className="grow">
            <div className="small dim">第 {scene?.code} 场 / {shot.code}{shot.camera ? ` · ${shot.camera}` : ''}</div>
            <div style={{ fontSize: 18, fontWeight: 600 }}>{shot.description || '（没有描述）'}</div>
            {(shot.characters?.length || shot.dialogue?.length) ? (
              <div className="small dim" style={{ marginTop: 4, lineHeight: 1.6 }}>
                {shot.characters?.length ? <span>角色：{shot.characters.join('、')}　</span> : null}
                {shot.dialogue?.map((d, i) => <div key={i}>{d.character ? `${d.character}：` : '旁白：'}{d.line}</div>)}
              </div>
            ) : null}
          </div>
          <button className="btn sm ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setEditing(true)} title="改镜头号、画面描述、景别、时长、角色、台词、开始 / 结束状态">
            <Pencil size={14} /> 编辑分镜
          </button>
        </div>
        {editing && <ShotDialog projectId={projectId} shot={shot} scenes={scenes} onClose={() => setEditing(false)} />}

        <SourceBar shot={shot} shots={ordered} onChange={(body) => updateShot.mutate({ id: shot.id, ...body })} onGoto={onGoto} />

        {ai && <LinkBar shot={shot} prev={prev} hasTail={!!tailRef(labels)} mode={mode}
          onChange={(link) => updateShot.mutate({ id: shot.id, link: (link as Shot['link']) ?? null })}
          onGoto={onGoto} />}

        {!ai && list.length === 0 ? (
          <ManualStage shot={shot} shots={ordered} onUpload={onUpload} uploading={upload.isPending} onGoto={onGoto} />
        ) : <Player take={viewing} shotCode={shot.code} providerName={providerName} currentProvider={provider}
          onSelect={onSelect} onRerun={onRerun} onJob={onJob}
          busy={select.isPending || rerun.isPending || jobAction.isPending || delTake.isPending}
          onCapture={(t, at) => setFrameAt({ take: t, at })} />}

        {frameNote && (
          <div className="row small frame-note" role="status">
            <span className="grow">{frameNote.text}</span>
            {frameNote.target && frameNote.target.id !== shot.id && (
              <button className="btn sm primary" onClick={() => onGoto(frameNote.target!)}>去 {frameNote.target.code} <ArrowRight size={14} /></button>
            )}
            <button className="icon-btn" style={{ width: 28, height: 28 }} aria-label="关闭提示" onClick={() => setFrameNote(undefined)}>×</button>
          </div>
        )}
        {frameAt && (
          <FrameDialog projectId={projectId} take={frameAt.take} shot={shot} scenes={scenes} at={frameAt.at}
            onClose={() => setFrameAt(undefined)}
            onDone={(text, target, where) => {
              setFrameAt(undefined);
              setFrameNote({ text, target });
              if (where === 'first' || where === 'last') onMode('first_last');
            }} />
        )}

        {list.length > 0 && (
          <div className="takes-box col" style={{ gap: 10 }}>
            <div className="row small" style={{ gap: 12 }}>
              <span className="dim grow">Takes · {list.length} 条　点一条放到上方播放器，满意就「选用这条」</span>
              {!ai && <button className="btn sm ghost" onClick={onUpload} disabled={upload.isPending}><Upload size={14} /> {upload.isPending ? '上传中…' : '再上传一个'}</button>}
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

        {ai && <>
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
        </>}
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
          <RefPanel projectId={projectId} shot={shot} mode={mode} caps={caps} materials={materials} aspect={effAspect} />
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
  if (shot.start_state) rows.push(['开始状态', shot.start_state]);
  if (shot.end_state) rows.push(['结束状态', shot.end_state]);
  if (shot.characters?.length) rows.push(['出场', shot.characters.join('、')]);
  if (shot.dialogue?.length) rows.push(['台词', shot.dialogue.map((d) => (d.character ? `${d.character}：${d.line}` : d.line)).join('\n')]);
  if (shot.sfx) rows.push(['音效', shot.sfx]);
  if (shot.duration) rows.push(['分镜时长', `${shot.duration} 秒`]);
  const gen = shot.generation;
  if (gen && (gen.mode || gen.assets || gen.seconds)) {
    const head = [gen.mode ? GENERATION_MODES[gen.mode] ?? gen.mode : '', gen.seconds ? `生成 ${gen.seconds} 秒` : '']
      .filter(Boolean).join(' · ');
    rows.push(['生成方式', [head, gen.assets].filter(Boolean).join('\n')]);
  }
  if (shot.image_prompt) rows.push([shot.end_image_prompt ? '首帧提示词' : '画面提示词', shot.image_prompt]);
  if (shot.end_image_prompt) rows.push(['尾帧提示词', shot.end_image_prompt]);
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

/** 和上一镜怎么接。要接戏（动作连续 / 换机位）但参考图里还没有上一镜的尾帧时，提醒去截 */
function LinkBar({ shot, prev, hasTail, mode, onChange, onGoto }: {
  shot: Shot;
  prev: Shot | undefined;
  hasTail: boolean;
  mode: Mode;
  onChange: (link: string | null) => void;
  onGoto: (s: Shot) => void;
}) {
  if (!prev) return null;
  const info = shot.link ? LINK_NAMES[shot.link] : undefined;
  const missing = !!info?.needsTail && mode === 'reference' && !hasTail;
  return (
    <div className="row small" style={{ gap: 8, flexWrap: 'wrap', marginTop: -4 }}>
      <Dropdown label={`接 ${prev.code}`} value={info?.label ?? '没标'} width={300}>
        {(close) => (
          <>
            {Object.entries(LINK_NAMES).map(([id, l]) => (
              <Option key={id} selected={shot.link === id} hint={l.hint} onClick={() => { onChange(id); close(); }}>{l.label}</Option>
            ))}
            <Option selected={!shot.link} onClick={() => { onChange(null); close(); }}>不标</Option>
          </>
        )}
      </Dropdown>
      {missing && (
        <>
          <span style={{ color: 'var(--warn)' }}>
            参考图里还没有上一镜的尾帧。到 {prev.code} 截尾帧放进这一镜的参考图，或者自己传一张；提示词里用 @[上一镜尾帧] 指它。
          </span>
          <button className="btn sm" onClick={() => onGoto(prev)}>去 {prev.code} <ArrowRight size={14} /></button>
        </>
      )}
    </div>
  );
}

/** 画面来源：AI 生成的镜头才走提示词和模型；界面动画、后期包装在别处做好上传；复用直接用别的镜头的成片 */
function SourceBar({ shot, shots, onChange, onGoto }: {
  shot: Shot;
  shots: Shot[];
  onChange: (body: Partial<Shot>) => void;
  onGoto: (s: Shot) => void;
}) {
  const src = shot.source ?? 'ai';
  const ref = shots.find((s) => s.id === shot.reuse_of);
  return (
    <div className="row small" style={{ gap: 8, flexWrap: 'wrap', marginTop: -4 }}>
      <Dropdown label="画面来源" value={SOURCE_NAMES[src]?.label ?? src} width={320}>
        {(close) => Object.entries(SOURCE_NAMES).map(([id, s]) => (
          <Option key={id} selected={src === id} hint={s.hint} onClick={() => { onChange({ source: id as Shot['source'] }); close(); }}>{s.label}</Option>
        ))}
      </Dropdown>
      {src === 'reuse' && (
        <Dropdown label="用哪个镜头" value={ref?.code ?? shot.reuse_label ?? '还没选'} width={340}>
          {(close) => (
            <div className="col" style={{ maxHeight: 360, overflowY: 'auto' }}>
              {shots.filter((s) => s.id !== shot.id && s.source !== 'reuse').map((s) => (
                <Option key={s.id} selected={s.id === shot.reuse_of} hint={s.description}
                  onClick={() => { onChange({ reuse_of: s.id }); close(); }}>
                  {s.code}{s.status === 'selected' ? '' : '（还没选用）'}
                </Option>
              ))}
            </div>
          )}
        </Dropdown>
      )}
      {src === 'reuse' && ref && <button className="btn sm" onClick={() => onGoto(ref)}>去 {ref.code} <ArrowRight size={14} /></button>}
    </div>
  );
}

/** 非 AI 镜头还没有自己的 Take 时，播放器的位置换成这个：说明要做什么、上传做好的文件；复用镜头直接预览借来的成片 */
function ManualStage({ shot, shots, onUpload, uploading, onGoto }: {
  shot: Shot;
  shots: Shot[];
  onUpload: () => void;
  uploading: boolean;
  onGoto: (s: Shot) => void;
}) {
  const ref = shots.find((s) => s.id === shot.reuse_of);
  if (shot.source === 'reuse' && shot.borrowed && shot.selected_url) {
    const tin = shot.selected_trim_in ?? 0;
    const tout = shot.selected_trim_out;
    const range = tout != null ? `，截 ${tin.toFixed(1)}–${tout.toFixed(1)} 秒` : '';
    return (
      <div className="col" style={{ gap: 8 }}>
        <div style={{ background: '#000', borderRadius: 18, overflow: 'hidden' }}>
          {shot.selected_kind === 'image'
            ? <img src={shot.selected_url} alt="" style={{ width: '100%', maxHeight: '52vh', objectFit: 'contain', display: 'block' }} />
            : <video src={`${shot.selected_url}#t=${tin}${tout != null ? `,${tout}` : ''}`} controls muted
                style={{ width: '100%', maxHeight: '52vh', display: 'block' }} />}
        </div>
        <div className="row small dim" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span className="grow">用的是 {shot.reuse_label} 选用的成片{range}。粗剪和导出都直接用它；想换成自己的文件就上传一个。</span>
          {ref && <button className="btn sm" onClick={() => onGoto(ref)}>去 {ref.code}</button>}
          <button className="btn sm ghost" onClick={onUpload} disabled={uploading}><Upload size={14} /> {uploading ? '上传中…' : '上传别的'}</button>
        </div>
      </div>
    );
  }
  const what = shot.source === 'reuse'
    ? (ref ? `要复用 ${ref.code} 的画面，但 ${ref.code} 还没选用成片。去那边选用一条，这里就自动有了。` : '在上面选一下要复用哪个镜头。')
    : shot.source === 'ui'
      ? '这是界面动画镜头（手机屏幕之类），在剪映、AE 里做好或者录屏，导出视频传上来。'
      : '这是后期包装镜头（黑屏字幕、人物卡、分屏、片名），做好的视频或图片传上来；不传也行，导出剪辑素材包时这里会留出空位。';
  return (
    <div className="col media-empty" style={{ gap: 12, alignItems: 'center', justifyContent: 'center', minHeight: 220, borderRadius: 18, padding: 24, textAlign: 'center' }}>
      <div className="small" style={{ maxWidth: 520, lineHeight: 1.7 }}>{what}</div>
      {shot.duration ? <div className="tiny dim">分镜时长 {shot.duration} 秒</div> : null}
      <div className="row" style={{ gap: 8 }}>
        {shot.source === 'reuse' && ref && <button className="btn" onClick={() => onGoto(ref)}>去 {ref.code} <ArrowRight size={14} /></button>}
        <button className={`btn ${shot.source === 'reuse' ? 'ghost' : 'primary'}`} onClick={onUpload} disabled={uploading}>
          <Upload size={16} /> {uploading ? '上传中…' : '上传做好的文件'}
        </button>
      </div>
    </div>
  );
}
