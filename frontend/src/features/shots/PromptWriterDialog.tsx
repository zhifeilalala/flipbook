import { Check, Copy } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useImportShotlist } from '../../api/hooks';
import { useEntities } from '../../api/library';
import type { Project, Scene } from '../../api/types';
import Dialog from '../../components/Dialog';
import { buildWritePrompt, copyText, extractJson } from '../home/shotlistPrompts';

const BATCH = 15;

/**
 * 给已有镜头分批写专业提示词（画面 + 视频）：选镜头 → 复制提示词给 AI → 回复贴回来合并。
 * 合并只更新提示词，不动描述、台词、Take。
 */
export default function PromptWriterDialog({ project, scenes, onClose }: {
  project: Project;
  scenes: Scene[];
  onClose: () => void;
}) {
  const all = useMemo(() => scenes.flatMap((sc) => sc.shots.map((sh) => ({ sc, sh }))), [scenes]);
  const missing = all.filter(({ sh }) => !sh.prompt?.trim());
  // 默认选：还没写提示词的前 15 个
  const [picked, setPicked] = useState<Set<string>>(() => new Set(missing.slice(0, BATCH).map(({ sh }) => sh.id)));
  const [copied, setCopied] = useState(false);
  const [text, setText] = useState('');
  const entities = useEntities({ projectId: project.id, scope: 'all' });
  const importer = useImportShotlist();

  const toggleScene = (sc: Scene) => setPicked((p) => {
    const n = new Set(p);
    const allOn = sc.shots.every((s) => n.has(s.id));
    sc.shots.forEach((s) => (allOn ? n.delete(s.id) : n.add(s.id)));
    return n;
  });
  const toggle = (id: string) => setPicked((p) => {
    const n = new Set(p);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });
  const pickNextMissing = () => setPicked(new Set(missing.slice(0, BATCH).map(({ sh }) => sh.id)));

  const copy = async () => {
    const style = typeof project.style_lock?.text === 'string' ? project.style_lock.text : '';
    await copyText(buildWritePrompt({
      style,
      aspect: project.aspect,
      entities: (entities.data ?? []).map((e) => ({ kind: e.kind, name: e.name, description: e.description })),
      scenes: scenes
        .map((sc) => ({
          code: sc.code, heading: sc.heading,
          shots: sc.shots.filter((s) => picked.has(s.id)).map((s) => ({
            scene: sc.code, code: s.code, duration: s.duration, camera: s.camera, description: s.description,
            characters: s.characters ?? [], props: s.props ?? [], dialogue: s.dialogue ?? [],
          })),
        }))
        .filter((sc) => sc.shots.length > 0),
    }));
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  // 粘贴回来的预检
  const check = useMemo(() => {
    if (!text.trim()) return null;
    try {
      const doc = JSON.parse(extractJson(text));
      const shots = (doc.scenes ?? []).flatMap((s: any) => s?.shots ?? []);
      const withVideo = shots.filter((s: any) => s?.prompt).length;
      const withImage = shots.filter((s: any) => s?.image_prompt).length;
      if (!shots.length) return { ok: false, msg: '没找到镜头，确认贴的是 AI 回复的 JSON。' };
      return { ok: true, msg: `识别到 ${shots.length} 个镜头 · 视频提示词 ${withVideo} 条 · 画面提示词 ${withImage} 条` };
    } catch {
      return { ok: false, msg: '不是合法的 JSON，确认粘贴完整。' };
    }
  }, [text]);

  const merge = () => importer.mutate({ text: extractJson(text), projectId: project.id }, {
    onSuccess: () => { setText(''); pickNextMissing(); },
  });

  return (
    <Dialog title="写提示词" onClose={onClose} width={720}>
      <div className="small dim" style={{ lineHeight: 1.7 }}>
        每个镜头写两条：<b>画面提示词</b>（生成首帧图用，构图、主体、光线、色调、焦段）和<b>视频提示词</b>（景别、运镜、动作过程、环境动态、风格、排除项）。
        一次 {BATCH} 个左右质量最好；合并时只更新提示词，不动描述、台词和已生成的 Take。
      </div>

      <div className="import-step">
        <div className="import-num">1</div>
        <div className="col grow" style={{ gap: 8, minWidth: 0 }}>
          <div className="row">
            <span className="small grow" style={{ fontWeight: 500 }}>选镜头 · 已选 {picked.size} 个{picked.size > 20 ? '（偏多，AI 容易写得敷衍）' : ''}</span>
            <button className="btn ghost sm" onClick={pickNextMissing}>选没写的前 {BATCH} 个</button>
            <button className="btn ghost sm" onClick={() => setPicked(new Set())}>清空</button>
          </div>
          <div className="scroll col writer-list">
            {scenes.map((sc) => (
              <div key={sc.id} className="col" style={{ gap: 2 }}>
                <button className="row tiny dim" style={{ gap: 6, padding: '6px 4px' }} onClick={() => toggleScene(sc)}>
                  <span className={`check ${sc.shots.every((s) => picked.has(s.id)) ? 'on' : ''}`} />
                  第 {sc.code} 场 · {sc.shots.length} 个镜头
                </button>
                {sc.shots.map((s) => (
                  <button key={s.id} className="row small" style={{ gap: 8, padding: '4px 4px 4px 18px', textAlign: 'left' }} onClick={() => toggle(s.id)}>
                    <span className={`check ${picked.has(s.id) ? 'on' : ''}`} />
                    <span style={{ flex: 'none', width: 34 }}>{s.code}</span>
                    <span className="grow ellipsis dim">{s.description}</span>
                    <span className="tiny" style={{ flex: 'none', color: s.prompt ? 'var(--ok)' : 'var(--warn)' }}>
                      {s.prompt ? (s.image_prompt ? '已写' : '有视频词') : '没写'}
                    </span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="import-step">
        <div className="import-num">2</div>
        <div className="col grow" style={{ gap: 6 }}>
          <div className="small" style={{ fontWeight: 500 }}>复制提示词，发给任意 AI</div>
          <div className="tiny dim">已经带上选中的镜头、项目风格和角色 / 场景 / 道具设定，直接发送就行。</div>
          <div><button className="btn primary sm" disabled={picked.size === 0} onClick={copy}>
            {copied ? <><Check size={14} /> 已复制</> : <><Copy size={14} /> 复制提示词</>}
          </button></div>
        </div>
      </div>

      <div className="import-step">
        <div className="import-num">3</div>
        <div className="col grow" style={{ gap: 8, minWidth: 0 }}>
          <div className="small" style={{ fontWeight: 500 }}>把 AI 的回复整段贴到这里</div>
          <textarea className="field" rows={5} value={text} onChange={(e) => setText(e.target.value)}
            placeholder="直接粘贴整段回复" style={{ fontFamily: 'ui-monospace, Menlo, Consolas, monospace', fontSize: 12 }} />
          {check && <div className="small" style={{ color: check.ok ? 'var(--ok)' : 'var(--err)' }}>{check.ok ? '✓ ' : ''}{check.msg}</div>}
          {importer.isSuccess && !text && <div className="small" style={{ color: 'var(--ok)' }}>已合并。已自动选好下一批没写的镜头，可以继续。</div>}
          {importer.error && <div className="error-box">{importer.error.message}</div>}
        </div>
      </div>

      <div className="row">
        <span className="tiny dim grow">还没写提示词：{missing.length} / {all.length} 个镜头</span>
        <button className="btn ghost" onClick={onClose}>关闭</button>
        <button className="btn primary" disabled={!check?.ok || importer.isPending} onClick={merge}>
          {importer.isPending ? '合并中…' : '合并提示词'}
        </button>
      </div>
    </Dialog>
  );
}
