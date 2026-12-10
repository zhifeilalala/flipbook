/** 场次、镜头的手动管理：行上的「⋯」菜单、场次信息、镜头信息、删除确认。 */
import { MoreHorizontal } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useCreateScene, useCreateShot, useDeleteShotOrScene, useUpdateScene, useUpdateShot } from '../../api/hooks';
import type { Dialogue, Scene, Shot } from '../../api/types';
import Dialog from '../../components/Dialog';

export type MenuItem = { label: string; icon?: ReactNode; danger?: boolean; disabled?: boolean; onClick: () => void } | 'sep';

/** 行尾的「⋯」按钮。菜单挂到 body 上，不会被滚动列表裁掉 */
export function RowMenu({ items, label }: { items: MenuItem[]; label: string }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!at) return;
    const close = (e: Event) => {
      if (e.type === 'keydown' && (e as KeyboardEvent).key !== 'Escape') return;
      if (e.type === 'mousedown' && (menu.current?.contains(e.target as Node) || btn.current?.contains(e.target as Node))) return;
      setAt(null);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    window.addEventListener('resize', close);
    document.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
      window.removeEventListener('resize', close);
      document.removeEventListener('scroll', close, true);
    };
  }, [at]);

  const open = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (at) { setAt(null); return; }
    const r = btn.current!.getBoundingClientRect();
    const h = items.length * 36 + 12;
    setAt({ x: Math.max(8, r.right - 200), y: r.bottom + h + 8 > window.innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4 });
  };

  return (
    <>
      <button ref={btn} className={`icon-btn row-menu-btn ${at ? 'open' : ''}`} aria-label={label} aria-haspopup="menu"
        aria-expanded={!!at} style={{ width: 26, height: 26, flex: 'none' }} onClick={open}>
        <MoreHorizontal size={15} />
      </button>
      {at && createPortal(
        <div ref={menu} className="popover panel" role="menu" style={{ position: 'fixed', left: at.x, top: at.y, width: 200 }}>
          {items.map((it, i) => it === 'sep'
            ? <div key={i} style={{ height: 1, background: 'var(--sf2)', margin: '3px 6px' }} />
            : (
              <button key={i} role="menuitem" className="option row" disabled={it.disabled}
                style={{ display: 'flex', gap: 8, color: it.danger ? 'var(--err)' : undefined, opacity: it.disabled ? 0.4 : 1 }}
                onClick={() => { setAt(null); it.onClick(); }}>
                {it.icon}{it.label}
              </button>
            ))}
        </div>,
        document.body,
      )}
    </>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="col" style={{ gap: 6 }}>
      <span className="label">{label}{hint && <span className="tiny dim" style={{ fontWeight: 400, marginLeft: 8 }}>{hint}</span>}</span>
      {children}
    </label>
  );
}

function Footer({ error, busy, ok, okText, onClose, onOk }: {
  error?: Error | null; busy: boolean; ok: boolean; okText: string; onClose: () => void; onOk: () => void;
}) {
  return (
    <>
      {error && <div className="error-box">{error.message}</div>}
      <div className="row">
        <div className="spacer" />
        <button className="btn ghost" onClick={onClose}>取消</button>
        <button className="btn primary" disabled={!ok || busy} onClick={onOk}>{okText}</button>
      </div>
    </>
  );
}

/** 新建或编辑场次。新建时 scene 不传 */
export function SceneDialog({ projectId, scene, onClose, onSaved }: {
  projectId: string;
  scene?: Scene;
  onClose: () => void;
  onSaved?: (sc: Scene) => void;
}) {
  const [code, setCode] = useState(scene?.code ?? '');
  const [heading, setHeading] = useState(scene?.heading ?? '');
  const [time, setTime] = useState(scene?.time ?? '');
  const [interior, setInterior] = useState<boolean | null>(scene?.interior ?? null);
  const create = useCreateScene(projectId);
  const update = useUpdateScene(projectId);
  const m = scene ? update : create;
  const submit = () => {
    const body = { code: code.trim(), heading: heading.trim(), time: time.trim(), interior };
    const done = { onSuccess: (sc: Scene) => { onSaved?.(sc); onClose(); } };
    if (scene) update.mutate({ id: scene.id, ...body }, done);
    else create.mutate(body, done);
  };

  return (
    <Dialog title={scene ? `编辑第 ${scene.code} 场` : '新建场次'} onClose={onClose} width={480}>
      <div className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
        <div style={{ width: 110 }}>
          <Field label="场号">
            <input className="field" value={code} onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !m.isPending && (!scene || code.trim()) && submit()}
              placeholder={scene ? '' : '自动'} maxLength={32} />
          </Field>
        </div>
        <div className="grow">
          <Field label="场景标题" hint="在哪、发生什么">
            <input className="field" value={heading} onChange={(e) => setHeading(e.target.value)} autoFocus
              placeholder="例：汴京街头 煎饼摊" maxLength={300}
              onKeyDown={(e) => e.key === 'Enter' && !m.isPending && (!scene || code.trim()) && submit()} />
          </Field>
        </div>
      </div>
      <div className="row" style={{ gap: 10 }}>
        <div className="grow">
          <Field label="时间">
            <input className="field" value={time} onChange={(e) => setTime(e.target.value)} placeholder="日 / 夜 / 黄昏…" maxLength={32} />
          </Field>
        </div>
        <div className="grow">
          <Field label="内外景">
            <select className="field" value={interior === null ? '' : interior ? 'in' : 'out'}
              onChange={(e) => setInterior(e.target.value === '' ? null : e.target.value === 'in')}>
              <option value="">不标</option>
              <option value="in">内景</option>
              <option value="out">外景</option>
            </select>
          </Field>
        </div>
      </div>
      <Footer error={m.error} busy={m.isPending} ok={!scene || !!code.trim()} okText={scene ? '保存' : '创建'}
        onClose={onClose} onOk={submit} />
    </Dialog>
  );
}

const splitNames = (s: string) => s.split(/[,，、;；\n]/).map((x) => x.trim()).filter(Boolean);
const dialogueText = (d: Dialogue[] | undefined) => (d ?? []).map((x) => (x.character ? `${x.character}：${x.line}` : x.line)).join('\n');
function parseDialogue(text: string): Dialogue[] {
  return text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const m = l.match(/^([^：:]{1,20})[：:]\s*(.+)$/);
    return m ? { character: m[1].trim(), line: m[2].trim() } : { line: l };
  });
}

/** 新建或编辑镜头的分镜信息。新建时 shot 不传，用 sceneId / afterId 指定放在哪 */
export function ShotDialog({ projectId, shot, scenes, sceneId, afterId, onClose, onSaved }: {
  projectId: string;
  shot?: Shot;
  scenes: Scene[];
  sceneId?: string;
  afterId?: string;
  onClose: () => void;
  onSaved?: (s: Shot) => void;
}) {
  const [scene, setScene] = useState(sceneId ?? scenes.at(-1)?.id ?? '');
  const [code, setCode] = useState(shot?.code ?? '');
  const [description, setDescription] = useState(shot?.description ?? '');
  const [camera, setCamera] = useState(shot?.camera ?? '');
  const [duration, setDuration] = useState(shot?.duration != null ? String(shot.duration) : '');
  const [characters, setCharacters] = useState((shot?.characters ?? []).join('、'));
  const [props, setProps] = useState((shot?.props ?? []).join('、'));
  const [dialogue, setDialogue] = useState(dialogueText(shot?.dialogue));
  const [sfx, setSfx] = useState(shot?.sfx ?? '');
  const [startState, setStartState] = useState(shot?.start_state ?? '');
  const [endState, setEndState] = useState(shot?.end_state ?? '');
  const create = useCreateShot(projectId);
  const update = useUpdateShot(projectId);
  const m = shot ? update : create;
  const dur = duration.trim() === '' ? null : Number(duration);
  const durOk = dur === null || (Number.isFinite(dur) && dur > 0 && dur <= 600);

  const submit = () => {
    const body = {
      description: description.trim(), camera: camera.trim(), duration: dur,
      characters: splitNames(characters), props: splitNames(props), dialogue: parseDialogue(dialogue),
      sfx: sfx.trim(), start_state: startState.trim(), end_state: endState.trim(),
    };
    const done = { onSuccess: (s: Shot) => { onSaved?.(s); onClose(); } };
    if (shot) update.mutate({ id: shot.id, code: code.trim() || shot.code, ...body }, done);
    else create.mutate({ ...body, code: code.trim(), ...(afterId ? { after_id: afterId } : { scene_id: scene || undefined }) }, done);
  };

  const title = shot ? `编辑镜头 ${shot.code}` : afterId ? '在后面插入镜头' : '新建镜头';
  return (
    <Dialog title={title} onClose={onClose} width={620}>
      <div className="col" style={{ gap: 12, maxHeight: 'min(68vh, 640px)', overflow: 'auto', paddingRight: 4 }}>
        <div className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
          {!shot && !afterId && scenes.length > 0 && (
            <div className="grow">
              <Field label="放在哪一场">
                <select className="field" value={scene} onChange={(e) => setScene(e.target.value)}>
                  {scenes.map((sc) => <option key={sc.id} value={sc.id}>第 {sc.code} 场 {sc.heading}</option>)}
                </select>
              </Field>
            </div>
          )}
          <div style={{ width: 120 }}>
            <Field label="镜头号">
              <input className="field" value={code} onChange={(e) => setCode(e.target.value)} placeholder={shot ? '' : '自动'} maxLength={32} />
            </Field>
          </div>
          <div style={{ width: 110 }}>
            <Field label="时长（秒）">
              <input className="field" value={duration} inputMode="decimal" onChange={(e) => setDuration(e.target.value)}
                style={durOk ? undefined : { outline: '1px solid var(--err)' }} placeholder="如 4" />
            </Field>
          </div>
          {(shot || afterId || scenes.length === 0) && <div className="grow" />}
        </div>
        <Field label="画面描述" hint="这个镜头里看到什么、发生什么">
          <textarea className="field" rows={3} autoFocus value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label="景别 · 运镜 · 机位" hint="例：中近景，缓慢推镜，平视">
          <input className="field" value={camera} onChange={(e) => setCamera(e.target.value)} maxLength={200} />
        </Field>
        <div className="row" style={{ gap: 10 }}>
          <div className="grow">
            <Field label="出场角色" hint="用顿号或逗号隔开">
              <input className="field" value={characters} onChange={(e) => setCharacters(e.target.value)} />
            </Field>
          </div>
          <div className="grow">
            <Field label="道具">
              <input className="field" value={props} onChange={(e) => setProps(e.target.value)} />
            </Field>
          </div>
        </div>
        <Field label="台词" hint="一行一句，「角色：台词」；没写角色的当旁白">
          <textarea className="field" rows={2} value={dialogue} onChange={(e) => setDialogue(e.target.value)} />
        </Field>
        <Field label="音效">
          <input className="field" value={sfx} onChange={(e) => setSfx(e.target.value)} />
        </Field>
        <div className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
          <div className="grow">
            <Field label="开始状态" hint="谁在哪、朝向、手里拿什么">
              <textarea className="field" rows={2} value={startState} onChange={(e) => setStartState(e.target.value)} />
            </Field>
          </div>
          <div className="grow">
            <Field label="结束状态" hint="下一镜从这里接">
              <textarea className="field" rows={2} value={endState} onChange={(e) => setEndState(e.target.value)} />
            </Field>
          </div>
        </div>
      </div>
      <Footer error={m.error} busy={m.isPending} ok={!!description.trim() && durOk} okText={shot ? '保存' : '创建'}
        onClose={onClose} onOk={submit} />
    </Dialog>
  );
}

/** 删除镜头或整场前确认。删掉不能恢复，生成过的文件还留在素材库 */
export function DeleteConfirm({ projectId, target, onClose, onDeleted }: {
  projectId: string;
  target: { kind: 'shot'; shot: Shot } | { kind: 'scene'; scene: Scene };
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const del = useDeleteShotOrScene(projectId);
  const shots = target.kind === 'shot' ? [target.shot] : target.scene.shots;
  const takes = shots.reduce((n, s) => n + (s.take_count ?? 0), 0);
  const title = target.kind === 'shot' ? `删除镜头 ${target.shot.code}？` : `删除第 ${target.scene.code} 场？`;
  return (
    <Dialog title={title} onClose={onClose} width={460}>
      <div className="small" style={{ lineHeight: 1.7 }}>
        {target.kind === 'scene' && (shots.length ? <>这一场的 <b>{shots.length}</b> 个镜头会一起删掉。</> : '这一场还没有镜头。')}
        {takes > 0 && <>共 <b>{takes}</b> 条 Take 的记录也会删掉，生成过的视频和图片还留在素材库里。</>}
        <br />删掉后不能恢复。
      </div>
      {del.error && <div className="error-box">{del.error.message}</div>}
      <div className="row">
        <div className="spacer" />
        <button className="btn ghost" onClick={onClose}>取消</button>
        <button className="btn primary" style={{ background: 'var(--err)', color: '#fff' }} disabled={del.isPending}
          onClick={() => del.mutate({ kind: target.kind, id: target.kind === 'shot' ? target.shot.id : target.scene.id },
            { onSuccess: () => { onDeleted?.(); onClose(); } })}>
          删除
        </button>
      </div>
    </Dialog>
  );
}
