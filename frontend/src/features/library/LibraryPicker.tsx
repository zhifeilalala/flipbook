import { Check, Search, Upload } from 'lucide-react';
import { useState } from 'react';
import { uploadAsset } from '../../api/connections';
import { useAssets, useEntities, useRefreshLibrary } from '../../api/library';
import type { Asset, Entity } from '../../api/types';
import Dialog from '../../components/Dialog';
import MediaThumb from '../../components/MediaThumb';
import { platform } from '../../platform';
import { KIND_NAMES } from './names';

export type Picked = { type: 'entity'; entity: Entity } | { type: 'asset'; asset: Asset };

/**
 * 从素材库挑东西：设定（角色 / 场景 / 风格 / 道具）或单个文件。范围是本项目 + 全局。
 * allowEntities=false 时只挑文件（比如给设定加图）。
 */
export default function LibraryPicker({ projectId, onClose, onPick, allowEntities = true, kinds = ['image', 'audio', 'video'], title = '从素材库添加', entityKinds, allowEmpty = false, single = false }: {
  projectId?: string;
  onClose: () => void;
  onPick: (items: Picked[]) => void;
  allowEntities?: boolean;
  kinds?: string[];
  title?: string;
  entityKinds?: string[];   // 只列这些类型的设定
  allowEmpty?: boolean;     // 没图的设定也能选（比如给镜头加需求，不是放进参考）
  single?: boolean;         // 只能选一个
}) {
  const tabs = [...(allowEntities ? [{ id: 'entity', label: '设定' }] : []), ...kinds.map((k) => ({ id: k, label: KIND_NAMES[k] ?? k }))];
  const [tab, setTab] = useState(tabs[0].id);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Map<string, Picked>>(new Map());
  const [busy, setBusy] = useState(false);
  const scope = { projectId, scope: 'all' as const };
  const entities = useEntities(scope, undefined, q || undefined);
  const assets = useAssets(scope, { kind: tab === 'entity' ? undefined : tab, q: q || undefined });
  const refresh = useRefreshLibrary();

  const toggle = (key: string, p: Picked) =>
    setPicked((m) => {
      const n = new Map(m);
      if (n.has(key)) n.delete(key);
      else {
        if (single) n.clear();
        n.set(key, p);
      }
      return n;
    });

  const upload = async () => {
    const files = await platform.pickFiles({ accept: kinds.map((k) => `${k}/*`), multiple: true });
    if (!files.length) return;
    setBusy(true);
    try {
      const up = await Promise.all(files.map((f) => uploadAsset(f, projectId)));
      refresh();
      setPicked((m) => {
        const n = new Map(m);
        for (const a of up) n.set(`a:${a.id}`, { type: 'asset', asset: a });
        return n;
      });
      if (tab === 'entity' || !kinds.includes(tab) || up[0].kind !== tab) setTab(kinds.includes(up[0].kind) ? up[0].kind : tab);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title={title} onClose={onClose} width={760}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <div className="seg" style={{ flex: '1 1 260px' }}>
          {tabs.map((t) => <button key={t.id} className={t.id === tab ? 'on' : ''} onClick={() => setTab(t.id)}>{t.label}</button>)}
        </div>
        <label className="row" style={{ flex: '1 1 200px', height: 40, padding: '0 12px', borderRadius: 20, background: 'var(--in)', color: 'var(--dim)' }}>
          <Search size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索名称" style={{ flex: 1, minWidth: 0, background: 'none', border: 0, outline: 'none' }} />
        </label>
        {kinds.length > 0 && <button className="btn" onClick={upload} disabled={busy}><Upload size={16} /> {busy ? '上传中…' : '上传新文件'}</button>}
      </div>

      <div className="scroll" style={{ maxHeight: '55vh', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))', gap: 10, alignContent: 'start' }}>
        {tab === 'entity'
          ? entities.data?.filter((e) => !entityKinds || entityKinds.includes(e.kind)).map((e) => {
              const key = `e:${e.id}`;
              return (
                <Tile key={key} on={picked.has(key)} onClick={() => toggle(key, { type: 'entity', entity: e })}
                  kind={e.kind} url={e.cover_url} name={e.name}
                  sub={`${KIND_NAMES[e.kind]} · ${e.images.length} 张${e.project_id ? '' : ' · 全局'}`} disabled={!allowEmpty && e.images.length === 0} />
              );
            })
          : assets.data?.map((a) => {
              const key = `a:${a.id}`;
              return <Tile key={key} on={picked.has(key)} onClick={() => toggle(key, { type: 'asset', asset: a })}
                kind={a.kind} url={a.thumb_url} name={a.name} sub={a.project_id ? '' : '全局'} />;
            })}
        {tab === 'entity' && entities.data?.length === 0 && <div className="small dim">还没有设定，去素材库里新建。</div>}
        {tab !== 'entity' && assets.data?.length === 0 && <div className="small dim">没有文件，点「上传新文件」。</div>}
      </div>
      {tab === 'entity' && !allowEmpty && <div className="tiny dim">没有图的设定不能选，先在素材库里给它加图。</div>}

      <div className="row">
        <span className="small dim">已选 {picked.size} 项</span>
        <div className="spacer" />
        <button className="btn ghost" onClick={onClose}>取消</button>
        <button className="btn primary" disabled={picked.size === 0} onClick={() => { onPick([...picked.values()]); onClose(); }}>添加</button>
      </div>
    </Dialog>
  );
}

function Tile({ on, onClick, kind, url, name, sub, disabled }: {
  on: boolean; onClick: () => void; kind: string; url: string | null; name: string; sub?: string; disabled?: boolean;
}) {
  return (
    <button onClick={onClick} disabled={disabled} className="col" title={name}
      style={{ gap: 6, padding: 4, borderRadius: 14, textAlign: 'left', background: on ? 'var(--accs)' : 'var(--in)', outline: on ? '2px solid var(--acc)' : 'none', outlineOffset: -2, position: 'relative', opacity: disabled ? 0.45 : 1 }}>
      <MediaThumb kind={kind} url={url} alt={name} />
      {on && <span style={{ position: 'absolute', right: 8, top: 8, width: 22, height: 22, borderRadius: 11, background: 'var(--acc)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Check size={14} /></span>}
      <span className="small ellipsis" style={{ padding: '0 4px', width: '100%' }}>{name}</span>
      {sub && <span className="tiny dim" style={{ padding: '0 4px 2px' }}>{sub}</span>}
    </button>
  );
}
