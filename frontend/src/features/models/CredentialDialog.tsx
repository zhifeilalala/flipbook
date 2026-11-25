import { useState } from 'react';
import { useAdapters, useSaveCredential } from '../../api/connections';
import type { Credential } from '../../api/types';
import Dialog from '../../components/Dialog';

/** 新建或修改一把密钥。修改时密钥框留空 = 不换。 */
export default function CredentialDialog({ credential, kind = 'aigate', pickKind = false, onClose, onSaved }: {
  credential?: Credential;
  kind?: string;
  /** 从「密钥」列表直接新建时让用户选平台；从某个模型里新建时平台已经定了 */
  pickKind?: boolean;
  onClose: () => void;
  onSaved?: (c: Credential) => void;
}) {
  const adapters = useAdapters();
  const [name, setName] = useState(credential?.name ?? '');
  const [secret, setSecret] = useState('');
  const [chosenKind, setKind] = useState(kind);
  const k = credential?.kind ?? chosenKind;
  const save = useSaveCredential();
  const kindLabel = adapters.data?.credential_kinds[k] ?? k;

  const submit = () =>
    save.mutate(
      credential
        ? { id: credential.id, name: name.trim(), ...(secret.trim() ? { secret: secret.trim() } : {}) }
        : { kind: k, name: name.trim(), secret: secret.trim() },
      { onSuccess: (c) => { onSaved?.(c); onClose(); } },
    );

  const valid = name.trim() && (credential || secret.trim().length >= 4);

  return (
    <Dialog title={credential ? '修改密钥' : `添加${kindLabel}`} onClose={onClose} width={480}>
      {!credential && pickKind && (
        <div className="col" style={{ gap: 6 }}>
          <span className="label">哪个平台的</span>
          <div className="seg">
            {Object.entries(adapters.data?.credential_kinds ?? {}).map(([id, label]) => (
              <button key={id} className={id === k ? 'on' : ''} onClick={() => setKind(id)}>{label}</button>
            ))}
          </div>
        </div>
      )}
      <label className="col" style={{ gap: 6 }}>
        <span className="label">名字（自己认得出就行）</span>
        <input className="field" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={k === 'dashscope' ? '例如：百炼主账号' : '例如：aigate 主账号'} />
      </label>
      <label className="col" style={{ gap: 6 }}>
        <span className="label">{credential ? `新的密钥（不换就留空，现在是 ••••${credential.hint}）` : '密钥'}</span>
        <input className="field" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)}
          placeholder={adapters.data?.credential_help?.[k] ?? ''} />
        <span className="tiny dim">加密保存在本机，界面上只显示末尾 4 位。连 "Bearer " 一起粘贴也没关系。</span>
      </label>
      {save.error && <div className="error-box">{save.error.message}</div>}
      <div className="row">
        <div className="spacer" />
        <button className="btn ghost" onClick={onClose}>取消</button>
        <button className="btn primary" disabled={!valid || save.isPending} onClick={submit}>保存</button>
      </div>
    </Dialog>
  );
}
