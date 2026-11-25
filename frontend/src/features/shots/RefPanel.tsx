import { FolderOpen, Plus, Sparkles, X } from 'lucide-react';
import { useState, type DragEvent } from 'react';
import { uploadAsset, useSetShotInputs } from '../../api/connections';
import { useEntities } from '../../api/library';
import NeedsBar from './NeedsBar';
import type { Capabilities, Shot } from '../../api/types';
import MediaThumb from '../../components/MediaThumb';
import { platform } from '../../platform';
import ImageGenDialog from '../imagegen/ImageGenDialog';
import LibraryPicker, { type Picked } from '../library/LibraryPicker';
import { assetItem, fit, imageCount, kindOfFile, labelsOf, refCap, refKey, toSlots, type Materials, type Mode, type Ref } from './materials';

type ListName = 'refs' | 'audio' | 'motion';

/**
 * 镜头的参考素材。不分类：图片按顺序叫 图1、图2…，音频 音1…，视频 视1…，在提示词里用 @ 引用。
 * 也可以放素材库里的设定（角色 / 场景…），生成时展开成它的全部图片。拖动调整顺序。
 */
export default function RefPanel({ projectId, shot, mode, caps, materials, aspect }: {
  projectId: string;
  shot: Shot;
  aspect?: string;
  mode: Mode;
  caps: Capabilities | null | undefined;
  materials: Materials;
}) {
  const setInputs = useSetShotInputs(shot.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [picker, setPicker] = useState<null | 'refs' | 'first' | 'last'>(null);
  const [gen, setGen] = useState<null | 'ref' | 'first' | 'last'>(null);
  const entities = useEntities({ projectId, scope: 'all' });

  const save = (m: Materials) => setInputs.mutateAsync(toSlots(m)).catch((e) => setError(e.message));

  const upload = async (accept: string[], multiple: boolean): Promise<Ref[]> => {
    const files = await platform.pickFiles({ accept, multiple });
    if (!files.length) return [];
    setBusy(true);
    setError('');
    try {
      const bad = files.filter((f) => !kindOfFile(f));
      if (bad.length) throw new Error(`不支持的文件：${bad.map((f) => f.name).join('、')}`);
      return (await Promise.all(files.map((f) => uploadAsset(f, projectId)))).map(assetItem);
    } catch (e) {
      setError(e instanceof Error ? e.message : '上传失败');
      return [];
    } finally {
      setBusy(false);
    }
  };

  /** 加进参考列表，按类型分到图 / 音 / 视，已有的不重复加 */
  const addRefs = (items: Ref[]) => {
    const next = { ...materials, refs: [...materials.refs], audio: [...materials.audio], motion: [...materials.motion] };
    const has = new Set([...next.refs, ...next.audio, ...next.motion].map(refKey));
    for (const r of items) {
      if (has.has(refKey(r))) continue;
      (r.kind === 'audio' ? next.audio : r.kind === 'video' ? next.motion : next.refs).push(r);
    }
    return save(next);
  };

  const fromPicked = (ps: Picked[]): Ref[] =>
    ps.map((p) => p.type === 'asset' ? assetItem(p.asset) : {
      type: 'entity' as const, id: p.entity.id, name: p.entity.name, kind: p.entity.kind, thumb_url: p.entity.cover_url,
      url: p.entity.images[0]?.asset.url ?? null, images: p.entity.images.filter((i) => i.asset.kind === 'image').map((i) => i.asset),
    });

  const pickerDialog = picker && (
    <LibraryPicker projectId={projectId} onClose={() => setPicker(null)}
      allowEntities={picker === 'refs'} kinds={picker === 'refs' ? ['image', 'audio', 'video'] : ['image']}
      title={picker === 'refs' ? '从素材库添加参考' : `从素材库选${picker === 'first' ? '首帧' : '尾帧'}`}
      onPick={(ps) => {
        const items = fromPicked(ps);
        if (picker === 'refs') addRefs(items);
        else if (items[0]) save({ ...materials, [picker]: items[0] });
      }} />
  );

  // 生图：首尾帧默认用画面提示词，并把镜头的参考图（角色、场景…）带过去保持一致
  const genDialog = gen && (
    <ImageGenDialog projectId={projectId} aspect={aspect}
      title={`生成${gen === 'ref' ? '参考图' : gen === 'first' ? '首帧' : '尾帧'} · ${shot.code}`}
      target={{ type: 'shot', shot_id: shot.id, slot: gen }}
      initialPrompt={(gen === 'ref' ? '' : shot.image_prompt) || shot.description}
      promptSources={[
        { label: '画面提示词', text: shot.image_prompt ?? '' },
        { label: '镜头描述', text: shot.description },
        { label: '视频提示词', text: shot.prompt },
      ]}
      initialRefs={gen === 'ref' ? [] : materials.refs.filter((r) => r.kind === 'image' || r.type === 'entity')}
      useLabel={gen === 'ref' ? '加进参考' : gen === 'first' ? '设为首帧' : '设为尾帧'}
      usedIds={gen === 'ref' ? materials.refs.map((r) => r.id) : [materials[gen]?.id ?? '']}
      onUse={(a) => gen === 'ref' ? addRefs([assetItem(a)]) : save({ ...materials, [gen]: assetItem(a) })}
      onClose={() => setGen(null)} />
  );

  if (mode === 'text') {
    return <div className="small dim" style={{ lineHeight: 1.6 }}>纯文生只用提示词。镜头里存的参考素材不会发送，切回「参考生成」还在。</div>;
  }

  if (mode === 'first_last') {
    const pick = async (which: 'first' | 'last') => {
      const [a] = await upload(['image/*'], false);
      if (a) await save({ ...materials, [which]: a });
    };
    const firstOk = (caps?.slots.first_frame ?? 0) > 0;
    const lastOk = (caps?.slots.last_frame ?? 0) > 0;
    return (
      <div className="col" style={{ gap: 8 }}>
        {!firstOk && <div className="tiny dim" style={{ lineHeight: 1.6 }}>当前模型还不支持首尾帧，可以先把画面放好，换成支持的模型再生成。</div>}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          {(['first', 'last'] as const).map((which) => {
            const a = materials[which];
            const name = which === 'first' ? '首帧' : '尾帧';
            const off = which === 'last' && firstOk && !lastOk;
            return (
              <div key={which} className="col" style={{ gap: 6, minWidth: 0 }}>
                <div className="small">{name}</div>
                <div className="media-empty" style={{ position: 'relative', aspectRatio: '16 / 10', borderRadius: 12, overflow: 'hidden', opacity: off ? 0.45 : 1 }}>
                  {a ? (
                    <>
                      <MediaThumb kind="image" url={a.thumb_url} alt={a.name} ratio="16 / 10" rounded={0} />
                      <RemoveBtn label={a.name} onClick={() => save({ ...materials, [which]: undefined })} />
                      <button className="icon-btn" aria-label={`重新生成${name}`} title={`AI 重新生成${name}`} onClick={() => setGen(which)}
                        style={{ position: 'absolute', left: 3, top: 3, width: 22, height: 22, background: 'var(--chip-bg)', color: '#fff' }}>
                        <Sparkles size={12} />
                      </button>
                    </>
                  ) : off ? (
                    <div className="col tiny" style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', color: '#c4c7c5' }}>
                      当前模型不用
                    </div>
                  ) : (
                    <div className="col" style={{ position: 'absolute', inset: 0 }}>
                      <button onClick={() => pick(which)} disabled={busy} className="row grow"
                        style={{ justifyContent: 'center', gap: 6, color: '#e3e3e3', fontSize: 13 }}>
                        <Plus size={16} /> 上传
                      </button>
                      <div style={{ height: 1, background: 'rgba(255,255,255,.12)', margin: '0 12px' }} />
                      <button onClick={() => setPicker(which)} disabled={busy} className="row grow"
                        style={{ justifyContent: 'center', gap: 6, color: '#c4c7c5', fontSize: 13 }}>
                        <FolderOpen size={15} /> 素材库
                      </button>
                      <div style={{ height: 1, background: 'rgba(255,255,255,.12)', margin: '0 12px' }} />
                      <button onClick={() => setGen(which)} className="row grow"
                        style={{ justifyContent: 'center', gap: 6, color: '#c4c7c5', fontSize: 13 }}>
                        <Sparkles size={15} /> AI 生成
                      </button>
                    </div>
                  )}
                </div>
                {a && <div className="tiny dim ellipsis" title={a.name}>{a.name}</div>}
              </div>
            );
          })}
        </div>
        {error && <div className="error-box">{error}</div>}
        {pickerDialog}
        {genDialog}
      </div>
    );
  }

  // 参考生成
  const cap = refCap(caps);
  const audioCap = caps?.slots.audio ?? 0;
  const motionCap = caps?.slots.motion ?? 0;
  const labels = labelsOf('reference', materials, caps);
  const overs = new Set([...fit(materials.refs, cap).over, ...fit(materials.audio, audioCap).over, ...fit(materials.motion, motionCap).over]);
  const all: { r: Ref; list: ListName }[] = [
    ...materials.refs.map((r) => ({ r, list: 'refs' as const })),
    ...materials.audio.map((r) => ({ r, list: 'audio' as const })),
    ...materials.motion.map((r) => ({ r, list: 'motion' as const })),
  ];
  const accept = ['image/*', ...(audioCap ? ['audio/*'] : []), ...(motionCap ? ['video/*'] : [])];

  const add = async () => {
    const items = await upload(accept, true);
    if (items.length) await addRefs(items);
  };

  const remove = (list: ListName, key: string) => save({ ...materials, [list]: materials[list].filter((x) => refKey(x) !== key) });

  const drop = (e: DragEvent, list: ListName, target: string) => {
    e.preventDefault();
    if (!dragKey || dragKey === target) return;
    const xs = [...materials[list]];
    const from = xs.findIndex((x) => refKey(x) === dragKey);
    const to = xs.findIndex((x) => refKey(x) === target);
    if (from < 0 || to < 0) return;
    xs.splice(to, 0, xs.splice(from, 1)[0]);
    save({ ...materials, [list]: xs });
    setDragKey(null);
  };

  const counts = [
    `图片 ${imageCount(materials.refs)}/${cap}`,
    audioCap ? `音频 ${materials.audio.length}/${audioCap}` : '',
    motionCap ? `视频 ${materials.motion.length}/${motionCap}` : '',
  ].filter(Boolean).join(' · ');

  return (
    <div className="col" style={{ gap: 8 }}>
      <NeedsBar projectId={projectId} shot={shot}
        onBring={(ids) => addRefs(ids.flatMap((id) => {
          const e = entities.data?.find((x) => x.id === id);
          return e ? fromPicked([{ type: 'entity', entity: e }]) : [];
        }))} />

      <div className="row small" style={{ gap: 8, marginTop: 6, alignItems: 'baseline' }}>
        <span className="grow" style={{ whiteSpace: 'nowrap' }}>发给模型的参考</span>
        <span className="dim tiny" style={{ whiteSpace: 'nowrap' }}>{counts}</span>
      </div>
      <div className="row" style={{ gap: 8 }}>
        <button className="btn ghost grow" style={{ height: 32, justifyContent: 'center', fontSize: 13, padding: '0 6px', whiteSpace: 'nowrap', gap: 4 }} onClick={() => setPicker('refs')}
          title="从素材库里已有的设定和文件里选">
          <FolderOpen size={14} /> 素材库
        </button>
        <button className="btn ghost grow" style={{ height: 32, justifyContent: 'center', fontSize: 13, padding: '0 6px', whiteSpace: 'nowrap', gap: 4 }} onClick={add} disabled={busy}
          title="从电脑选文件，会同时存进本项目的素材库">
          <Plus size={14} /> {busy ? '上传中' : '上传'}
        </button>
        <button className="btn ghost grow" style={{ height: 32, justifyContent: 'center', fontSize: 13, padding: '0 6px', whiteSpace: 'nowrap', gap: 4 }} onClick={() => setGen('ref')}
          title="用出图模型生成一张参考图（比如某个角度的角色、空镜场景）">
          <Sparkles size={14} /> 生成
        </button>
      </div>
      {all.length === 0 && <div className="tiny dim">还没有参考。上面点设定放进来，或从素材库选、上传、AI 生成。</div>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(72px, 1fr))', gap: 6 }}>
        {all.map(({ r, list }) => {
          const key = refKey(r);
          const over = overs.has(key);
          const label = labels.get(key)?.label;
          return (
            <div key={key} draggable onDragStart={() => setDragKey(key)} onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => drop(e, list, key)}
              title={`${r.name}${r.type === 'entity' ? `（设定，${r.images.length} 张图${label ? `：${label}` : ''}）` : ''}${over ? '（超出模型上限，不会发送）' : ''}`}
              style={{ position: 'relative', borderRadius: 10, overflow: 'hidden', background: 'var(--in)',
                outline: over ? '2px solid var(--err)' : r.type === 'entity' ? '2px solid var(--acc)' : 'none', outlineOffset: -2, opacity: over ? 0.6 : 1, cursor: 'grab' }}>
              <MediaThumb kind={r.type === 'entity' ? 'image' : r.kind} url={r.thumb_url} alt={r.name} rounded={0} />
              {label && !label.includes('、') && (
                <span className="over-chip" style={{ position: 'absolute', left: 4, top: 4, fontSize: 10, padding: '1px 6px' }}>{label}</span>
              )}
              {r.type === 'entity' && (
                <span className="over-chip ellipsis" style={{ position: 'absolute', left: 4, right: 4, bottom: 4, fontSize: 10, padding: '1px 6px', textAlign: 'center' }}>
                  {r.name} · {r.images.length}
                </span>
              )}
              {r.type === 'asset' && r.kind !== 'image' && (
                <span className="tiny dim ellipsis" style={{ position: 'absolute', left: 4, right: 4, bottom: 4, textAlign: 'center' }}>{r.name}</span>
              )}
              <RemoveBtn label={r.name} onClick={() => remove(list, key)} />
            </div>
          );
        })}
      </div>
      <div className="tiny dim" style={{ lineHeight: 1.6 }}>
        提示词里输入 @ 引用；发送时按顺序叫 图1、图2…，蓝框的是设定，占它那几张图。拖动调整顺序。
        {caps?.requires?.includes('reference') ? ' 这个模型至少要 1 张图。' : ''}
      </div>
      {error && <div className="error-box">{error}</div>}
      {pickerDialog}
      {genDialog}
    </div>
  );
}

function RemoveBtn({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button className="icon-btn" aria-label={`移除 ${label}`} onClick={onClick}
      style={{ position: 'absolute', right: 3, top: 3, width: 22, height: 22, background: 'var(--chip-bg)', color: '#fff' }}>
      <X size={12} />
    </button>
  );
}
