import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './client';
import type { GenerateBody, ImportResult, Job, Project, Provider, Scene, Shot, Take } from './types';

export const keys = {
  projects: ['projects'] as const,
  project: (id: string) => ['project', id] as const,
  scenes: (projectId: string) => ['scenes', projectId] as const,
  takes: (shotId: string) => ['takes', shotId] as const,
  jobs: ['jobs'] as const,
  providers: ['providers'] as const,
};

export const useProjects = () => useQuery({ queryKey: keys.projects, queryFn: () => api<Project[]>('/projects') });

export const useProject = (id: string) =>
  useQuery({ queryKey: keys.project(id), queryFn: () => api<Project>(`/projects/${id}`) });

export const useScenes = (projectId: string) =>
  useQuery({ queryKey: keys.scenes(projectId), queryFn: () => api<Scene[]>(`/projects/${projectId}/scenes`) });

export const useTakes = (shotId: string | undefined) =>
  useQuery({
    queryKey: keys.takes(shotId ?? ''),
    queryFn: () => api<Take[]>(`/shots/${shotId}/takes`),
    enabled: !!shotId,
  });

export const useActiveJobs = () =>
  useQuery({
    queryKey: keys.jobs,
    queryFn: () => api<Job[]>('/jobs?status=queued,running,failed&limit=30'),
    refetchInterval: 15000, // WebSocket 断了也能慢慢刷新
  });

export const useProviders = () =>
  useQuery({ queryKey: keys.providers, queryFn: () => api<Provider[]>('/providers'), staleTime: 30000 });

export function useCreateProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { name: string; aspect: string }) => api<Project>('/projects', { method: 'POST', json: body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.projects }),
  });
}

export function useImportShotlist() {
  const qc = useQueryClient();
  return useMutation({
    /** text 是文件内容或粘贴的文本；能解析成 JSON 就发对象，否则原样当字符串发（后端会去掉 ```json 包裹） */
    mutationFn: ({ text, projectId }: { text: string; projectId?: string }) => {
      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {
        /* 交给后端处理 */
      }
      const path = projectId ? `/projects/${projectId}/import` : '/projects/import';
      return api<ImportResult>(path, { method: 'POST', json: body });
    },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: keys.projects });
      qc.invalidateQueries({ queryKey: keys.scenes(r.project_id) });
    },
  });
}

export function useCreateShot(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { description: string; scene_id?: string }) =>
      api<Shot>(`/projects/${projectId}/shots`, { method: 'POST', json: body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.scenes(projectId) }),
  });
}

export function useUpdateShot(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: Partial<Shot> & { id: string }) =>
      api<Shot>(`/shots/${id}`, { method: 'PATCH', json: body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.scenes(projectId) }),
  });
}

export function useGenerate(projectId: string, shotId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: GenerateBody) => api<Take[]>(`/shots/${shotId}/generate`, { method: 'POST', json: body }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.takes(shotId) });
      qc.invalidateQueries({ queryKey: keys.scenes(projectId) });
      qc.invalidateQueries({ queryKey: keys.jobs });
    },
  });
}

export function useSelectTake(projectId: string, shotId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (takeId: string | null) =>
      api<Shot>(`/shots/${shotId}/select`, { method: 'POST', json: { take_id: takeId } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.takes(shotId) });
      qc.invalidateQueries({ queryKey: keys.scenes(projectId) });
      qc.invalidateQueries({ queryKey: keys.projects });
    },
  });
}

export function useRerun(shotId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ takeId, provider }: { takeId: string; provider?: string }) =>
      api<Take[]>(`/takes/${takeId}/rerun${provider ? `?provider=${encodeURIComponent(provider)}` : ''}`, {
        method: 'POST',
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.takes(shotId) }),
  });
}

export function useJobAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ jobId, action }: { jobId: string; action: 'cancel' | 'retry' }) =>
      api<Job>(`/jobs/${jobId}/${action}`, { method: 'POST' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.jobs });
      qc.invalidateQueries({ queryKey: ['takes'] });
      qc.invalidateQueries({ queryKey: ['scenes'] });   // 镜头列表里的状态点（失败 / 排队中 / 生成中）
    },
  });
}

/** 删除一条 Take（还在生成的会先取消） */
export function useDeleteTake(projectId: string, shotId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (takeId: string) => api<void>(`/takes/${takeId}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.takes(shotId) });
      qc.invalidateQueries({ queryKey: keys.scenes(projectId) });
      qc.invalidateQueries({ queryKey: keys.jobs });
      qc.invalidateQueries({ queryKey: keys.projects });
    },
  });
}

/** 清掉这个镜头里失败和已取消的 Take */
export function useCleanupTakes(projectId: string, shotId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<{ deleted: number }>(`/shots/${shotId}/takes/cleanup`, { method: 'POST' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.takes(shotId) });
      qc.invalidateQueries({ queryKey: keys.scenes(projectId) });
      qc.invalidateQueries({ queryKey: keys.jobs });
    },
  });
}

// ---- 项目：改名、删除（移到最近删除）、恢复 ----

export function useUpdateProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; name?: string }) => api<Project>(`/projects/${id}`, { method: 'PATCH', json: body }),
    onSuccess: (_, v) => {
      qc.invalidateQueries({ queryKey: keys.projects });
      qc.invalidateQueries({ queryKey: keys.project(v.id) });
    },
  });
}

export const useTrash = () => useQuery({ queryKey: ['projects-trash'], queryFn: () => api<Project[]>('/projects/trash/list') });

export function useDeleteProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/projects/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.projects });
      qc.invalidateQueries({ queryKey: ['projects-trash'] });
      qc.invalidateQueries({ queryKey: keys.jobs });
    },
  });
}

export function useRestoreProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<Project>(`/projects/${id}/restore`, { method: 'POST' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.projects });
      qc.invalidateQueries({ queryKey: ['projects-trash'] });
    },
  });
}

/** 彻底删除（只能删最近删除里的项目），不能恢复 */
export function usePurgeProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<{ shots: number; takes: number; entities: number; assets: number; files_removed: number }>(`/projects/${id}/purge`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['projects-trash'] });
      for (const k of ['entities', 'assets', 'library-summary', 'library-needs']) qc.invalidateQueries({ queryKey: [k] });
    },
  });
}
