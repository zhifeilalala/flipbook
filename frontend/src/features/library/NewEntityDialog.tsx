import { useState } from 'react';
import { useSaveEntity } from '../../api/library';
import type { Entity, EntityKind } from '../../api/types';
import Dialog from '../../components/Dialog';
import { KIND_NAMES } from './names';

const SHEET_LABEL: Record<EntityKind, string> = { character: '角色版', location: '场景图', prop: '道具图', style: '风格图' };
const NAME_HINT: Record<EntityKind, string> = {
  character: '比如：史蒂夫·乔布斯、师母',
  location: '比如：车库、旧木桌',
  prop: '比如：打字机合同、Apple I 主板',
  style: '比如：16mm 胶片',
};

/**
 * 新建设定：先把名字、说明、设定图提示词填好，点「创建」才真的建出来，
 * 建好后再在它的面板里出图。不会先冒出一个空的「新角色」。
 */
export default function NewEntityDialog({ kind, projectId, onClose, onCreated }: {
  kind: EntityKind;
  projectId: string | null;
  onClose: () => void;
  onCreated: (e: Entity) => void;
}) {
  const save = useSaveEntity();
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [prompt, setPrompt] = useState('');
  const [error, setError] = useState('');
  const k = KIND_NAMES[kind];

  const create = async () => {
    if (!name.trim()) return;
    setError('');
    try {
      const e = await save.mutateAsync({
        kind, name: name.trim(), description: desc.trim(), image_prompt: prompt.trim() || undefined, project_id: projectId,
      });
      onCreated(e);
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建失败');
    }
  };

  return (
    <Dialog title={`新建${k}`} onClose={onClose} width={560}>
      <label className="col" style={{ gap: 6 }}>
        <span className="small">名字 <span style={{ color: 'var(--err)' }}>*</span></span>
        <input className="field" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={NAME_HINT[kind]}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) create(); }} />
        <span className="tiny dim">提示词里写 @{name.trim() || '名字'} 引用它；分镜里写到同名的{k}，镜头里会提示带入。</span>
      </label>
      <label className="col" style={{ gap: 6 }}>
        <span className="small">说明 <span className="dim">（可选）</span></span>
        <textarea className="field" rows={2} value={desc} onChange={(e) => setDesc(e.target.value)}
          placeholder={kind === 'character' ? '年代地点、外形、性格、服装要点…' : '年代地点、样子、材质…'} style={{ resize: 'vertical', lineHeight: 1.6 }} />
      </label>
      <label className="col" style={{ gap: 6 }}>
        <span className="small">{SHEET_LABEL[kind]}提示词 <span className="dim">（可选，写了才能 AI 出图）</span></span>
        <textarea className="field" rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)}
          placeholder={`出${SHEET_LABEL[kind]}用的完整描述。也可以先空着，创建后再写。`} style={{ resize: 'vertical', lineHeight: 1.6 }} />
      </label>
      {error && <div className="error-box">{error}</div>}
      <div className="row" style={{ gap: 8 }}>
        <span className="tiny dim grow">创建后在右边的面板里加图或 AI 出图。</span>
        <button className="btn ghost" onClick={onClose}>取消</button>
        <button className="btn primary" onClick={create} disabled={!name.trim() || save.isPending}>
          {save.isPending ? '创建中…' : `创建${k}`}
        </button>
      </div>
    </Dialog>
  );
}
