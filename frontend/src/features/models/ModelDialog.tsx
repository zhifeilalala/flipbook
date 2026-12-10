import { Download, Plus, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { fetchAigateApp, useAdapters, useCredentials, useSaveConfig, useWorkflows } from '../../api/connections';
import type { AdapterInfo, AigateApp, BailianModel, FieldMapping, ProviderConfig, WorkflowField } from '../../api/types';
import Dialog from '../../components/Dialog';
import { SLOT_NAMES } from '../../lib/format';
import CredentialDialog from './CredentialDialog';

const EDITABLE = new Set(['fixed', 'resolution']);
const SOURCES_BY_TYPE: Record<WorkflowField['type'], string[]> = {
  string: ['prompt', 'negative', 'fixed', 'empty'],
  number: ['duration', 'seed', 'fixed'],
  enum: ['aspect', 'resolution', 'first_enum', 'fixed'],
  image: ['image', 'first_frame', 'last_frame', 'empty'],
  audio: ['audio', 'empty'],
  video: ['motion', 'empty'],
};
export const OUTPUT_NAMES: Record<string, string> = { video: '视频', image: '图片', chat: '对话' };
const TYPE_NAMES: Record<string, string> = { string: '文本', number: '数字', enum: '选项', image: '图片', audio: '音频', video: '视频' };

/** 添加或编辑一个模型连接 */
export default function ModelDialog({ config, onClose }: { config?: ProviderConfig; onClose: () => void }) {
  const catalog = useAdapters();
  const [adapter, setAdapter] = useState<string | undefined>(config?.adapter);
  const info = catalog.data?.adapters.find((a) => a.adapter === adapter);

  return (
    <Dialog title={config ? `编辑「${config.name}」` : info ? `添加：${info.label}` : '添加模型'} onClose={onClose} width={760}>
      {!adapter ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10 }}>
          {catalog.data?.adapters.map((a) => (
            <button key={a.adapter} onClick={() => setAdapter(a.adapter)} className="col"
              style={{ gap: 6, textAlign: 'left', padding: 14, borderRadius: 14, background: 'var(--in)' }}>
              <span className="row" style={{ gap: 6 }}>
                <span style={{ fontWeight: 600 }} className="grow">{a.label}</span>
                {a.outputs.map((o) => <span key={o} className={`chip ${o === 'image' ? 'acc' : ''}`} style={{ height: 20, fontSize: 11 }}>{OUTPUT_NAMES[o] ?? o}</span>)}
              </span>
              <span className="small dim" style={{ lineHeight: 1.6 }}>{a.description}</span>
            </button>
          ))}
        </div>
      ) : info ? (
        <ModelForm info={info} config={config} sources={catalog.data?.aigate_sources ?? {}} bailianModels={catalog.data?.bailian_models ?? []} onClose={onClose}
          onBack={config ? undefined : () => setAdapter(undefined)} />
      ) : (
        <div className="dim">加载中…</div>
      )}
    </Dialog>
  );
}

function ModelForm({ info, config, sources, bailianModels, onClose, onBack }: {
  bailianModels: BailianModel[];
  info: AdapterInfo;
  config?: ProviderConfig;
  sources: Record<string, string>;
  onClose: () => void;
  onBack?: () => void;
}) {
  const s = config?.settings ?? {};
  const [name, setName] = useState(config?.name ?? (info.adapter === 'mock' ? 'Mock · 测试视频' : info.adapter === 'bailian_image' ? '千问图像 3.0' : ''));
  const [credentialId, setCredentialId] = useState<string | null>(config?.credential_id ?? null);
  const [addingKey, setAddingKey] = useState(false);
  const creds = useCredentials();
  const workflows = useWorkflows();
  const save = useSaveConfig();

  // 各类型自己的设置
  const [baseUrl, setBaseUrl] = useState<string>(s.base_url ?? (info.adapter === 'comfy_local' ? 'http://127.0.0.1:8188' : 'https://waas.aigate.cc'));
  const [workflow, setWorkflow] = useState<string>(s.workflow ?? '');
  const [appIdText, setAppIdText] = useState<string>(s.app_id ?? '');
  const [instanceId, setInstanceId] = useState<string>(s.instance_id ?? '');
  const [delay, setDelay] = useState<number>(s.delay ?? 6);
  const [maxParallel, setMaxParallel] = useState<number>(s.max_parallel ?? 2);
  const [stepKind, setStepKind] = useState<string>(s.step_kind ?? 'video');
  // 百炼生图
  const [model, setModel] = useState<string>(s.model ?? 'qwen-image-3.0');
  const [promptExtend, setPromptExtend] = useState<boolean>(s.prompt_extend ?? false);
  const [dashBase, setDashBase] = useState<string>(s.base_url ?? 'https://dashscope.aliyuncs.com');
  const [fields, setFields] = useState<WorkflowField[]>(s.fields ?? []);
  const [mapping, setMapping] = useState<Record<string, FieldMapping>>(s.mapping ?? {});
  const [app, setApp] = useState<Pick<AigateApp, 'name' | 'intro' | 'image_url'> | null>(null);
  const [loadingApp, setLoadingApp] = useState(false);
  const [appError, setAppError] = useState('');

  const loadApp = async () => {
    setLoadingApp(true);
    setAppError('');
    try {
      const a = await fetchAigateApp(appIdText);
      setApp(a);
      setAppIdText(a.app_id);
      setFields(a.fields);
      // 重新读取时保留已经手动改过、且参数还在的映射
      setMapping((old) => Object.fromEntries(a.fields.map((f) => [f.key, old[f.key] ?? a.mapping[f.key]])));
      setStepKind(a.step_kind);
      if (!name.trim()) setName(a.name);
    } catch (e) {
      setAppError(e instanceof Error ? e.message : '读取失败');
    } finally {
      setLoadingApp(false);
    }
  };

  const settings = (): Record<string, unknown> => {
    switch (info.adapter) {
      case 'aigate_studio':
        return { app_id: appIdText.trim(), fields, mapping, step_kind: stepKind, max_parallel: maxParallel };
      case 'bailian_image':
        return { model: model.trim(), prompt_extend: promptExtend, base_url: dashBase.trim(), max_parallel: maxParallel };
      case 'comfy_local':
        return { base_url: baseUrl.trim(), workflow };
      case 'comfy_aigate':
        return { base_url: baseUrl.trim(), app_id: appIdText.trim(), instance_id: instanceId.trim(), workflow };
      default:
        return { delay };
    }
  };

  const ready =
    name.trim() &&
    (!info.credential || credentialId) &&
    (info.adapter !== 'aigate_studio' || fields.length > 0) &&
    (info.adapter !== 'bailian_image' || model.trim()) &&
    (info.adapter !== 'comfy_local' || (baseUrl && workflow)) &&
    (info.adapter !== 'comfy_aigate' || (appIdText && workflow));

  const submit = () =>
    save.mutate(
      config
        ? { id: config.id, name: name.trim(), credential_id: credentialId, settings: settings() }
        : { adapter: info.adapter, name: name.trim(), credential_id: credentialId, settings: settings() },
      { onSuccess: onClose },
    );

  const myCreds = (creds.data ?? []).filter((c) => c.kind === info.credential);

  return (
    <div className="col scroll" style={{ gap: 16 }}>
      {info.adapter === 'bailian_image' && (
        <div className="col" style={{ gap: 8 }}>
          <span className="label">型号</span>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 8 }}>
            {bailianModels.map((m) => (
              <button key={m.id} className="col" onClick={() => {
                const prev = bailianModels.find((x) => x.id === model)?.label;
                setModel(m.id);
                if (!name.trim() || name === prev) setName(m.label);
              }}
                style={{ gap: 4, textAlign: 'left', padding: '10px 12px', borderRadius: 12, background: model === m.id ? 'var(--accs)' : 'var(--in)',
                  outline: model === m.id ? '1px solid var(--acc)' : 'none' }}>
                <span className="row" style={{ gap: 6 }}>
                  <span style={{ fontWeight: 600 }} className="grow">{m.label}</span>
                  <span className="tiny dim">{m.refs ? `参考×${m.refs}` : '只文生'}</span>
                </span>
                <span className="tiny dim mono">{m.id}</span>
                <span className="tiny dim" style={{ lineHeight: 1.5 }}>{m.note}</span>
              </button>
            ))}
          </div>
          <label className="row small" style={{ gap: 8 }}>
            <span className="dim" style={{ flex: 'none' }}>其他型号</span>
            <input className="field mono" style={{ height: 34 }} value={model} onChange={(e) => setModel(e.target.value)}
              placeholder="百炼上的模型名，比如 qwen-image-2.0-pro" />
          </label>
          <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
            <label className="row small" style={{ gap: 8, cursor: 'pointer' }} title="百炼会先把提示词扩写一遍。我们的提示词是按镜头写好的，一般关掉更听话">
              <button className={`switch ${promptExtend ? 'on' : ''}`} role="switch" aria-checked={promptExtend}
                onClick={() => setPromptExtend(!promptExtend)} aria-label="让百炼扩写提示词" />
              <span>让百炼扩写提示词</span>
            </label>
            <label className="row small" style={{ gap: 8 }}>
              <span className="dim">同时最多</span>
              <input className="field" type="number" min={1} max={16} value={maxParallel} style={{ width: 70, height: 34 }}
                onChange={(e) => setMaxParallel(Math.max(1, Number(e.target.value) || 1))} />
              <span className="dim">张</span>
            </label>
          </div>
          <details>
            <summary className="small dim" style={{ cursor: 'pointer' }}>接口地址（一般不用改）</summary>
            <input className="field mono" style={{ marginTop: 8 }} value={dashBase} onChange={(e) => setDashBase(e.target.value)} />
            <div className="tiny dim" style={{ marginTop: 6, lineHeight: 1.6 }}>
              默认北京地域。新加坡用 https://dashscope-intl.aliyuncs.com；也可以换成控制台给的业务空间专属域名。Key 要和地域对应。
            </div>
          </details>
        </div>
      )}

      {info.adapter === 'aigate_studio' && (
        <div className="col" style={{ gap: 6 }}>
          <span className="label">工作流链接或 ID</span>
          <div className="row">
            <input className="field" value={appIdText} onChange={(e) => setAppIdText(e.target.value)}
              placeholder="https://studio.aigate.cc/workflow?workflowId=…" onKeyDown={(e) => e.key === 'Enter' && appIdText.trim() && loadApp()} />
            <button className="btn" disabled={!appIdText.trim() || loadingApp} onClick={loadApp} style={{ flex: 'none' }}>
              {fields.length ? <RefreshCw size={16} /> : <Download size={16} />} {loadingApp ? '读取中…' : fields.length ? '重新读取' : '读取参数'}
            </button>
          </div>
          {appError && <div className="error-box">{appError}</div>}
          {app && (
            <div className="row" style={{ gap: 12, alignItems: 'flex-start', padding: 10, borderRadius: 12, background: 'var(--in)' }}>
              {app.image_url && <img src={app.image_url} alt="" style={{ width: 96, height: 64, objectFit: 'cover', borderRadius: 8, flex: 'none' }} />}
              <div className="col" style={{ gap: 4 }}>
                <span style={{ fontWeight: 600 }}>{app.name}</span>
                <span className="small dim">{app.intro}</span>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label className="col grow" style={{ gap: 6, minWidth: 220 }}>
          <span className="label">在工作台里显示的名字</span>
          <input className="field" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {info.credential && (
          <label className="col grow" style={{ gap: 6, minWidth: 220 }}>
            <span className="label">密钥</span>
            <div className="row">
              <select className="field" value={credentialId ?? ''} onChange={(e) => setCredentialId(e.target.value || null)}>
                <option value="">选择一把密钥</option>
                {myCreds.map((c) => <option key={c.id} value={c.id}>{c.name}（••••{c.hint}）</option>)}
              </select>
              <button className="btn" style={{ flex: 'none' }} onClick={() => setAddingKey(true)}><Plus size={16} /> 新建</button>
            </div>
          </label>
        )}
      </div>

      {info.adapter === 'aigate_studio' && fields.length > 0 && (
        <>
          <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
            <label className="col" style={{ gap: 6 }}>
              <span className="label">生成的是</span>
              <div className="seg" style={{ width: 200 }}>
                <button className={stepKind === 'video' ? 'on' : ''} onClick={() => setStepKind('video')}>视频</button>
                <button className={stepKind === 'keyframe' ? 'on' : ''} onClick={() => setStepKind('keyframe')}>图片</button>
              </div>
            </label>
            <label className="col" style={{ gap: 6 }}>
              <span className="label">同时最多提交</span>
              <input className="field" type="number" min={1} max={16} value={maxParallel} style={{ width: 100 }}
                onChange={(e) => setMaxParallel(Math.max(1, Number(e.target.value) || 1))} />
            </label>
          </div>
          <MappingTable fields={fields} mapping={mapping} sources={sources} onChange={setMapping} />
          <div className="small" style={{ padding: '10px 12px', borderRadius: 12, background: 'var(--accs)' }}>
            {mappingSummary(fields, mapping)}
          </div>
        </>
      )}

      {(info.adapter === 'comfy_local' || info.adapter === 'comfy_aigate') && (
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          <label className="col grow" style={{ gap: 6, minWidth: 220 }}>
            <span className="label">{info.adapter === 'comfy_local' ? 'ComfyUI 地址' : 'aigate 接口地址'}</span>
            <input className="field" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
          </label>
          {info.adapter === 'comfy_aigate' && (
            <>
              <label className="col" style={{ gap: 6 }}>
                <span className="label">appId</span>
                <input className="field" value={appIdText} onChange={(e) => setAppIdText(e.target.value)} />
              </label>
              <label className="col" style={{ gap: 6 }}>
                <span className="label">实例 ID（留空自动选）</span>
                <input className="field" value={instanceId} onChange={(e) => setInstanceId(e.target.value)} />
              </label>
            </>
          )}
          <label className="col grow" style={{ gap: 6, minWidth: 220 }}>
            <span className="label">工作流映射（backend/workflows 里的 YAML）</span>
            <select className="field" value={workflow} onChange={(e) => setWorkflow(e.target.value)}>
              <option value="">选择…</option>
              {workflows.data?.map((w) => <option key={w} value={w}>{w}</option>)}
            </select>
          </label>
          <div className="tiny dim" style={{ flexBasis: '100%' }}>
            在 ComfyUI 里「导出 (API)」工作流，连同映射 YAML 放进 backend/workflows，写法见那里的 README。
          </div>
        </div>
      )}

      {info.adapter === 'mock' && (
        <label className="col" style={{ gap: 6 }}>
          <span className="label">模拟耗时（秒）</span>
          <input className="field" type="number" min={1} value={delay} style={{ width: 120 }} onChange={(e) => setDelay(Number(e.target.value) || 1)} />
        </label>
      )}

      {save.error && <div className="error-box">{save.error.message}</div>}
      <div className="row">
        {onBack && <button className="btn ghost" onClick={onBack}>换一种</button>}
        <div className="spacer" />
        <button className="btn ghost" onClick={onClose}>取消</button>
        <button className="btn primary" disabled={!ready || save.isPending} onClick={submit}>{config ? '保存' : '添加'}</button>
      </div>

      {addingKey && info.credential && (
        <CredentialDialog kind={info.credential} onClose={() => setAddingKey(false)} onSaved={(c) => setCredentialId(c.id)} />
      )}
    </div>
  );
}

function MappingTable({ fields, mapping, sources, onChange }: {
  fields: WorkflowField[];
  mapping: Record<string, FieldMapping>;
  sources: Record<string, string>;
  onChange: (m: Record<string, FieldMapping>) => void;
}) {
  const set = (key: string, m: FieldMapping) => onChange({ ...mapping, [key]: m });
  return (
    <div className="col" style={{ gap: 6 }}>
      <div className="label">工作流参数 → 从哪里取值（已自动识别，一般不用改）</div>
      <div className="col" style={{ gap: 4 }}>
        {fields.map((f) => {
          const m = mapping[f.key] ?? { source: 'fixed' };
          return (
            <div key={f.key} className="row" style={{ gap: 10, padding: '6px 10px', borderRadius: 10, background: 'var(--in)', flexWrap: 'wrap' }}>
              <div className="grow" style={{ minWidth: 160 }}>
                <div className="small" style={{ fontWeight: 500 }}>{f.label}{!f.optional && <span style={{ color: 'var(--err)' }}> *</span>}</div>
                <div className="tiny dim">{f.key} · {TYPE_NAMES[f.type]}</div>
              </div>
              <select className="field" style={{ width: 200, height: 34 }} value={m.source}
                onChange={(e) => set(f.key, { source: e.target.value, value: EDITABLE.has(e.target.value) ? f.default : undefined })}>
                {SOURCES_BY_TYPE[f.type].map((src) => <option key={src} value={src}>{sources[src] ?? src}</option>)}
              </select>
              {EDITABLE.has(m.source) && <FixedValue field={f} value={m.value} onChange={(v) => set(f.key, { source: m.source, value: v })} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function FixedValue({ field, value, onChange }: { field: WorkflowField; value: unknown; onChange: (v: unknown) => void }) {
  if (field.type === 'enum') {
    return (
      <select className="field" style={{ width: 180, height: 34 }} value={String(value ?? field.default ?? '')} onChange={(e) => onChange(e.target.value)}>
        {field.enums.map((e) => <option key={String(e.value)} value={String(e.value)}>{e.label}</option>)}
      </select>
    );
  }
  if (field.type === 'number') {
    return <input className="field" type="number" style={{ width: 120, height: 34 }} value={String(value ?? '')} onChange={(e) => onChange(Number(e.target.value))} />;
  }
  return <input className="field" style={{ width: 220, height: 34 }} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} placeholder="固定值" />;
}

/** 用大白话说出这样配置以后，镜头里能放什么 */
function mappingSummary(fields: WorkflowField[], mapping: Record<string, FieldMapping>): string {
  const count = (src: string) => fields.filter((f) => mapping[f.key]?.source === src).length;
  const parts: string[] = [];
  const img = count('image');
  if (img) parts.push(`参考图最多 ${img} 张`);
  for (const s of ['first_frame', 'last_frame', 'audio', 'motion']) {
    const n = count(s);
    if (n) parts.push(`${SLOT_NAMES[s]}${n > 1 ? ` ${n} 个` : ''}`);
  }
  const req = fields.filter((f) => !f.optional && ['image', 'first_frame'].includes(mapping[f.key]?.source ?? '')).length;
  const uses = ['prompt', 'duration', 'aspect'].filter((s) => count(s)).map((s) => ({ prompt: '提示词', duration: '时长', aspect: '画幅' })[s as 'prompt']);
  return `镜头生成时会传：${uses.join('、') || '（没有用到镜头参数）'}${parts.length ? `；可放 ${parts.join('、')}` : ''}${req ? `。至少要放 ${req} 张参考图。` : '。'}`;
}
