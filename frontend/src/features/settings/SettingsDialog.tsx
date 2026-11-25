import { useState } from 'react';
import { api, getBackendUrl, setBackendUrl } from '../../api/client';
import Dialog from '../../components/Dialog';

export default function SettingsDialog({ onClose }: { onClose: () => void }) {
  const [url, setUrl] = useState(getBackendUrl());
  const [state, setState] = useState<'idle' | 'testing' | 'ok' | 'fail'>('idle');
  const [msg, setMsg] = useState('');

  const save = async () => {
    setState('testing');
    const prev = getBackendUrl();
    await setBackendUrl(url);
    try {
      await api('/health');
      setState('ok');
      setMsg('连接成功，页面会刷新');
      setTimeout(() => location.reload(), 600);
    } catch (e) {
      await setBackendUrl(prev);
      setState('fail');
      setMsg(e instanceof Error ? e.message : '连接失败');
    }
  };

  return (
    <Dialog title="设置" onClose={onClose} width={480}>
      <label className="col" style={{ gap: 6 }}>
        <span className="label">后端地址</span>
        <input className="field" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="留空 = 和页面同一个地址（开发模式默认）" />
        <span className="tiny dim">
          本机开发时留空即可。连家里电脑或云端时填完整地址，例如 http://192.168.1.20:8700（后端 config.toml 的 cors_origins 里要加上这个页面的地址）。
        </span>
      </label>
      {state === 'fail' && <div className="error-box">{msg}</div>}
      {state === 'ok' && <div className="small" style={{ color: 'var(--ok)' }}>{msg}</div>}
      <div className="row">
        <div className="spacer" />
        <button className="btn ghost" onClick={onClose}>取消</button>
        <button className="btn primary" onClick={save} disabled={state === 'testing'}>
          {state === 'testing' ? '测试中…' : '保存并测试'}
        </button>
      </div>
    </Dialog>
  );
}
