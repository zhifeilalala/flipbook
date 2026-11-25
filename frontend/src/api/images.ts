import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './client';
import { useProviders } from './hooks';
import type { ImageJob, ImageTarget, Provider } from './types';

/** 能力里「出图」的步骤名（和后端 domain/imagegen.py 一致） */
export const IMAGE_STEP = 'keyframe';

export const canMakeImages = (p: Provider) => !!p.capabilities?.step_kinds.includes(IMAGE_STEP);
export const canMakeVideo = (p: Provider) => !!p.capabilities?.step_kinds.includes('video');

/** 能用的出图模型 */
export function useImageProviders() {
  const q = useProviders();
  return { ...q, data: (q.data ?? []).filter((p) => p.ok && canMakeImages(p)) };
}

export function targetKey(t: ImageTarget | null | undefined): string {
  if (!t) return 'library';
  return t.type === 'shot' ? `shot:${t.shot_id}:${t.slot}` : `entity:${t.entity_id}`;
}

export const useImageJobs = (key: string, projectId?: string | null) =>
  useQuery({
    queryKey: ['image-jobs', key, projectId ?? null],
    queryFn: () => api<ImageJob[]>(`/images/jobs?target_key=${encodeURIComponent(key)}${projectId ? `&project_id=${projectId}` : ''}&limit=40`),
    // WebSocket 会推进度；有任务在跑时再慢慢兜底刷新
    refetchInterval: (q) => (q.state.data?.some((j) => j.status === 'queued' || j.status === 'running') ? 5000 : false),
  });

export interface ImageGenBody {
  provider: string;
  prompt: string;
  project_id?: string | null;
  refs?: string[];
  target?: ImageTarget | null;
  count?: number;
  negative?: string | null;
  aspect?: string | null;
  seed?: number | null;
}

export function useGenerateImages() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ImageGenBody) => api<ImageJob[]>('/images/generate', { method: 'POST', json: body }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['image-jobs'] });
      qc.invalidateQueries({ queryKey: ['jobs'] });
    },
  });
}
