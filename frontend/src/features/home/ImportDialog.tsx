import { Check, ChevronDown, Copy, FileUp } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError } from '../../api/client';
import { useImportShotlist } from '../../api/hooks';
import Dialog from '../../components/Dialog';
import { platform } from '../../platform';
import { copyText, extractJson, previewShotlist, PROMPT_CONVERT, PROMPT_FROM_SCRIPT, SHOTLIST_EXAMPLE } from './shotlistPrompts';

interface Problem {
  where: string;
  message: string;
}

type Have = 'script' | 'storyboard';

/**
 * 导入分镜。流程：复制提示词 → 连同稿子 / 分镜发给任意 AI → 把回复贴回来。
 * projectId 有值时合并进这个项目，否则新建项目。
 */
export default function ImportDialog({ onClose, initialText = '', projectId }: {
  onClose: () => void;
  initialText?: string;
  projectId?: string;
}) {
  const [text, setText] = useState(initialText);
  const [have, setHave] = useState<Have>('script');
  const [copied, setCopied] = useState<Have | 'example' | null>(null);
  const [showExample, setShowExample] = useState(false);
  const importer = useImportShotlist();
  const navigate = useNavigate();
  const preview = useMemo(() => previewShotlist(text, !!projectId), [text, projectId]);

  const copy = async (what: Have | 'example') => {
    await copyText(what === 'example' ? SHOTLIST_EXAMPLE : what === 'script' ? PROMPT_FROM_SCRIPT : PROMPT_CONVERT);
    setCopied(what);
    window.setTimeout(() => setCopied(null), 2000);
  };

  const pick = async () => {
    const [file] = await platform.pickFiles({ accept: ['.json', '.txt', '.md'], multiple: false });
    if (file) setText(await file.text());
  };

  const submit = () =>
    importer.mutate(
      { text: extractJson(text), projectId },
      { onSuccess: (r) => { onClose(); navigate(`/projects/${r.project_id}`); } },
    );

  const err = importer.error;
  const problems = err instanceof ApiError && Array.isArray(err.detail) ? (err.detail as Problem[]) : [];

  return (
    <Dialog title={projectId ? '合并分镜到这个项目' : '导入分镜'} onClose={onClose} width={680}>
      {projectId && (
        <div className="small dim" style={{ lineHeight: 1.6 }}>
          按场号和镜头号对应：已有镜头只更新文字，不动已生成的 Take 和选定；新镜头会追加。
        </div>
      )}

      {/* 第 1、2 步：拿提示词去问 AI */}
      <div className="import-step">
        <div className="import-num">1</div>
        <div className="col grow" style={{ gap: 10, minWidth: 0 }}>
          <div className="small" style={{ fontWeight: 500 }}>你手上有什么？</div>
          <div className="seg" style={{ maxWidth: 360 }}>
            <button className={have === 'script' ? 'on' : ''} onClick={() => setHave('script')}>只有稿子 / 剧本</button>
            <button className={have === 'storyboard' ? 'on' : ''} onClick={() => setHave('storyboard')}>已经有分镜</button>
          </div>
          <div className="tiny dim" style={{ lineHeight: 1.6 }}>
            {have === 'script'
              ? '让 AI 帮你拆分镜、写视频提示词，忠于原稿，不改内容。'
              : '分镜表、镜头列表、写好的提示词都行，AI 只负责转成格式，内容原样照抄。'}
          </div>
        </div>
      </div>

      <div className="import-step">
        <div className="import-num">2</div>
        <div className="col grow" style={{ gap: 8, minWidth: 0 }}>
          <div className="small" style={{ fontWeight: 500 }}>复制提示词，发给任意 AI</div>
          <div className="tiny dim" style={{ lineHeight: 1.6 }}>
            Claude、Gemini、豆包、DeepSeek 都可以。把{have === 'script' ? '稿子' : '分镜'}贴在提示词最后一起发。
          </div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button className="btn primary sm" onClick={() => copy(have)}>
              {copied === have ? <><Check size={14} /> 已复制</> : <><Copy size={14} /> 复制提示词</>}
            </button>
            <button className="btn ghost sm" onClick={() => setShowExample(!showExample)}>
              格式长什么样 <ChevronDown size={14} style={{ transform: showExample ? 'rotate(180deg)' : undefined }} />
            </button>
          </div>
          {showExample && (
            <div style={{ position: 'relative' }}>
              <pre className="code-box">{SHOTLIST_EXAMPLE}</pre>
              <button className="btn sm" style={{ position: 'absolute', right: 8, top: 8 }} onClick={() => copy('example')}>
                {copied === 'example' ? '已复制' : '复制'}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 第 3 步：贴回来 */}
      <div className="import-step">
        <div className="import-num">3</div>
        <div className="col grow" style={{ gap: 8, minWidth: 0 }}>
          <div className="row">
            <span className="small grow" style={{ fontWeight: 500 }}>把 AI 的回复整段贴到这里</span>
            <button className="btn ghost sm" onClick={pick}><FileUp size={14} /> 选文件</button>
          </div>
          <textarea
            className="field"
            rows={8}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="直接粘贴整段回复，前后有说明文字或 ```json 包裹都没关系"
            style={{ fontFamily: 'ui-monospace, Menlo, Consolas, monospace', fontSize: 12 }}
            aria-label="AI 回复的分镜 JSON"
          />
          {preview && (
            <div className="small" style={{ color: preview.ok ? 'var(--ok)' : 'var(--err)', lineHeight: 1.6 }}>
              {preview.ok ? '✓ ' : ''}{preview.message}
            </div>
          )}
        </div>
      </div>

      {err && (
        <div className="error-box">
          <div>{err.message}</div>
          {problems.length > 0 && (
            <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              {problems.slice(0, 12).map((p, i) => <li key={i}>{p.where}：{p.message}</li>)}
            </ul>
          )}
          <div className="tiny dim" style={{ marginTop: 6 }}>可以把这段错误原样发给 AI，让它改好再贴回来。</div>
        </div>
      )}

      <div className="row">
        <div className="spacer" />
        <button className="btn ghost" onClick={onClose}>取消</button>
        <button className="btn primary" disabled={!preview?.ok || importer.isPending} onClick={submit}>
          {importer.isPending ? '导入中…' : projectId ? '合并' : '导入并打开'}
        </button>
      </div>
    </Dialog>
  );
}
