import type { Asset, Capabilities, InputItem } from '../../api/types';

export type Mode = 'reference' | 'first_last' | 'text';

export const MODES: { id: Mode; label: string; hint: string }[] = [
  { id: 'reference', label: '参考生成', hint: '用参考图 / 音频 + 提示词' },
  { id: 'first_last', label: '首尾帧', hint: '给定开头和结尾的画面' },
  { id: 'text', label: '纯文生', hint: '只用提示词' },
];

/** 参考图在旧数据里可能分在角色 / 场景 / 风格，这里统一并成一列 */
const POOLED = ['reference', 'character', 'location', 'style'];

/** 镜头参考里的一项：单个素材，或一个设定（生成时展开成它的全部图片） */
export type Ref = InputItem;

export interface Materials {
  refs: Ref[];
  audio: Ref[];
  motion: Ref[];
  first?: Ref;
  last?: Ref;
}

export const refKey = (r: Ref) => `${r.type}:${r.id}`;

export function assetItem(a: Asset): Ref {
  return { type: 'asset', id: a.id, name: a.name, kind: a.kind, thumb_url: a.thumb_url ?? (a.kind === 'image' ? a.url : null), url: a.url, images: [a] };
}

/** 设定占几张图，单个素材占 1 张 */
export const weight = (r: Ref) => (r.type === 'entity' ? r.images.length : 1);

export function materialsOf(inputs: Record<string, Ref[]>): Materials {
  return {
    refs: POOLED.flatMap((s) => inputs[s] ?? []),
    audio: inputs.audio ?? [],
    motion: inputs.motion ?? [],
    first: inputs.first_frame?.[0],
    last: inputs.last_frame?.[0],
  };
}

/** 保存到镜头上的槽位（旧的分类在第一次保存时并进 reference） */
export function toSlots(m: Materials): Record<string, string[]> {
  const ids = (xs: Ref[]) => xs.map(refKey);
  return {
    reference: ids(m.refs),
    audio: ids(m.audio),
    motion: ids(m.motion),
    first_frame: m.first ? [refKey(m.first)] : [],
    last_frame: m.last ? [refKey(m.last)] : [],
  };
}

export const refCap = (caps?: Capabilities | null) => caps?.slots.reference || caps?.slots.character || 0;

export function modeSupported(mode: Mode, caps?: Capabilities | null): boolean {
  if (!caps) return false;
  if (mode === 'reference') return refCap(caps) > 0 || (caps.slots.audio ?? 0) > 0;
  if (mode === 'first_last') return (caps.slots.first_frame ?? 0) > 0;
  return !caps.requires?.length;
}

/** 按顺序装，装不下的整项不发（设定不拆开） */
export function fit(xs: Ref[], cap: number): { sent: Ref[]; over: Set<string> } {
  const sent: Ref[] = [];
  const over = new Set<string>();
  let used = 0;
  for (const r of xs) {
    const w = weight(r);
    if (w > 0 && used + w <= cap) {
      sent.push(r);
      used += w;
    } else {
      over.add(refKey(r));
    }
  }
  return { sent, over };
}

export const imageCount = (xs: Ref[]) => xs.reduce((n, r) => n + weight(r), 0);

/** 生成时实际要传的槽位：按方式挑，按模型上限截断；纯文生传空，免得用上镜头里存的参考 */
export function slotsFor(mode: Mode, m: Materials, caps?: Capabilities | null): Record<string, string[]> {
  const cap = (slot: string) => caps?.slots[slot] ?? 0;
  if (mode === 'reference') {
    return {
      reference: fit(m.refs, refCap(caps)).sent.map(refKey),
      audio: fit(m.audio, cap('audio')).sent.map(refKey),
      motion: fit(m.motion, cap('motion')).sent.map(refKey),
    };
  }
  if (mode === 'first_last') {
    return {
      first_frame: m.first ? [refKey(m.first)] : [],
      last_frame: m.last && cap('last_frame') ? [refKey(m.last)] : [],
    };
  }
  return {};
}

export const stem = (name: string) => name.replace(/\.[^.]+$/, '');

/** @ 菜单里的一项：mention 是插入提示词的名字，label 是发送时的叫法 */
export interface Label {
  key: string;
  label: string;
  mention: string;
  ref: Ref;
}

/** 素材 → 发给模型时的叫法（和后端 mentions.py 一致）：图1、图2…，设定是它那几张图「图1、图2」 */
export function labelsOf(mode: Mode, m: Materials, caps?: Capabilities | null): Map<string, Label> {
  const out = new Map<string, Label>();
  const add = (r: Ref, label: string) =>
    out.set(refKey(r), { key: refKey(r), label, mention: r.type === 'entity' ? r.name : stem(r.name), ref: r });
  const seq = (xs: Ref[], prefix: string, cap: number) => {
    let n = 0;
    for (const r of caps ? fit(xs, cap).sent : xs) {
      const ls = Array.from({ length: weight(r) }, () => `${prefix}${++n}`);
      add(r, ls.join('、'));
    }
  };
  if (mode === 'reference') {
    seq(m.refs, '图', refCap(caps));
    seq(m.audio, '音', caps?.slots.audio ?? 0);
    seq(m.motion, '视', caps?.slots.motion ?? 0);
  } else if (mode === 'first_last') {
    if (m.first) add(m.first, '首帧');
    if (m.last) add(m.last, '尾帧');
  }
  return out;
}

/** 接戏镜头的提示词里用 @[上一镜尾帧] 指上一镜结尾的画面（和后端 mentions.py 一致） */
export const PREV_TAIL = '上一镜尾帧';

/** 参考里的上一镜尾帧：叫「上一镜尾帧」的图优先，其次文件名以「尾帧」结尾的截帧（比如 6-5-S03_T1_尾帧.png） */
export function tailRef(labels: Map<string, Label>): Label | undefined {
  const all = [...labels.values()].filter((l) => l.ref.type === 'asset');
  return all.find((l) => l.mention === PREV_TAIL) ?? all.find((l) => l.mention.endsWith('尾帧'));
}

/** 预览：把 @[名字] 换成发送时的叫法 */
export function previewPrompt(prompt: string, labels: Map<string, Label>): string {
  const byName = new Map<string, string>();
  for (const { label, mention, ref } of labels.values()) {
    byName.set(mention, label);
    byName.set(ref.name, label);
  }
  if (!byName.has(PREV_TAIL)) {
    const tail = tailRef(labels);
    if (tail) byName.set(PREV_TAIL, tail.label);
  }
  return prompt.replace(/@\[([^\]\n]+)\]/g, (_, n: string) => byName.get(n.trim()) ?? n.trim());
}

export function kindOfFile(f: File): 'image' | 'audio' | 'video' | null {
  if (f.type.startsWith('image/')) return 'image';
  if (f.type.startsWith('audio/')) return 'audio';
  if (f.type.startsWith('video/')) return 'video';
  return null;
}
