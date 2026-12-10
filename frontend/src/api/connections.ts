import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './client';
import { keys } from './hooks';
import { assetItem, materialsOf, refKey, toSlots } from '../features/shots/materials';
import type { AdapterCatalog, AigateApp, Asset, Credential, InputItem, ProviderConfig } from './types';

const ck = {
  configs: ['provider-configs'] as const,
  creds: ['credentials'] as const,
  adapters: ['adapters'] as const,
  workflows: ['workflows'] as const,
  inputs: (shotId: string) => ['inputs', shotId] as const,
};

export const useAdapters = () =>
  useQuery({ queryKey: ck.adapters, queryFn: () => api<AdapterCatalog>('/adapters'), staleTime: Infinity });
export const useProviderConfigs = () =>
  useQuery({ queryKey: ck.configs, queryFn: () => api<ProviderConfig[]>('/provider-configs') });
export const useCredentials = () =>
  useQuery({ queryKey: ck.creds, queryFn: () => api<Credential[]>('/credentials') });
export const useWorkflows = () =>
  useQuery({ queryKey: ck.workflows, queryFn: () => api<string[]>('/workflows') });

export const fetchAigateApp = (ref: string) => api<AigateApp>(`/aigate/apps?ref=${encodeURIComponent(ref)}`);

/** 改动模型或密钥后，所有用到模型列表的地方一起刷新 */
function useRefreshAll() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ck.configs });
    qc.invalidateQueries({ queryKey: ck.creds });
    qc.invalidateQueries({ queryKey: keys.providers });
  };
}

export function useSaveConfig() {
  const refresh = useRefreshAll();
  return useMutation({
    mutationFn: ({ id, ...body }: { id?: string; adapter?: string; name?: string; enabled?: boolean; credential_id?: string | null; settings?: Record<string, unknown> }) =>
      id
        ? api<ProviderConfig>(`/provider-configs/${id}`, { method: 'PATCH', json: body })
        : api<ProviderConfig>('/provider-configs', { method: 'POST', json: body }),
    onSuccess: refresh,
  });
}

export function useDeleteConfig() {
  const refresh = useRefreshAll();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/provider-configs/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });
}

export function useTestConfig() {
  return useMutation({
    mutationFn: (id: string) => api<{ ok: boolean; message: string }>(`/provider-configs/${id}/test`, { method: 'POST' }),
  });
}

export function useSaveCredential() {
  const refresh = useRefreshAll();
  return useMutation({
    mutationFn: ({ id, ...body }: { id?: string; kind?: string; name?: string; secret?: string }) =>
      id
        ? api<Credential>(`/credentials/${id}`, { method: 'PATCH', json: body })
        : api<Credential>('/credentials', { method: 'POST', json: body }),
    onSuccess: refresh,
  });
}

export function useDeleteCredential() {
  const refresh = useRefreshAll();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/credentials/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });
}

// ---- 镜头参考图 ----

export const useShotInputs = (shotId: string) =>
  useQuery({ queryKey: ck.inputs(shotId), queryFn: () => api<Record<string, InputItem[]>>(`/shots/${shotId}/inputs`) });

export function useSetShotInputs(shotId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (slots: Record<string, string[]>) =>
      api<Record<string, InputItem[]>>(`/shots/${shotId}/inputs`, { method: 'PUT', json: { step_kind: 'video', slots } }),
    onSuccess: (data) => {
      qc.setQueryData(ck.inputs(shotId), data);
      qc.invalidateQueries({ queryKey: ['shot-needs', shotId] });
    },
  });
}

export async function uploadAsset(file: File, projectId?: string | null): Promise<Asset> {
  const form = new FormData();
  form.append('file', file);
  if (projectId) form.append('project_id', projectId);
  return api<Asset>('/assets', { method: 'POST', body: form });
}

/** 把外面做好的视频 / 图片（界面动画、字幕卡…）当成镜头的一条 Take，默认直接选用 */
export function useUploadTake(projectId: string, shotId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append('file', file);
      return api<unknown>(`/shots/${shotId}/takes/upload`, { method: 'POST', body: form });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.takes(shotId) });
      qc.invalidateQueries({ queryKey: keys.scenes(projectId) });
      qc.invalidateQueries({ queryKey: keys.projects });
    },
  });
}

// ---- 截帧 ----

/** 把成片里的一帧截成图片，后端直接存进本项目素材库 */
export const captureFrame = (takeId: string, at: { time?: number; last?: boolean; entity_id?: string }) =>
  api<Asset>(`/takes/${takeId}/frame`, { method: 'POST', json: at });

/** 把一张图放到某个镜头的首帧 / 尾帧 / 参考里（读出现有素材，改一处再整体写回） */
export async function putFrameOnShot(shotId: string, asset: Asset, where: 'first' | 'last' | 'ref') {
  const m = materialsOf(await api<Record<string, InputItem[]>>(`/shots/${shotId}/inputs`));
  const item = assetItem(asset);
  if (where === 'ref') {
    if (!m.refs.some((r) => refKey(r) === refKey(item))) m.refs.push(item);
  } else {
    m[where] = item;
  }
  return api<Record<string, InputItem[]>>(`/shots/${shotId}/inputs`, { method: 'PUT', json: { step_kind: 'video', slots: toSlots(m) } });
}
