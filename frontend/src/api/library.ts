import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './client';
import type { Asset, AssetDetail, Entity, EntityKind, LibrarySummary, NeedItem, NeedsRow } from './types';

export interface LibraryScope {
  projectId?: string;
  scope: 'project' | 'global' | 'all';
}

const scopeQs = ({ projectId, scope }: LibraryScope) =>
  `scope=${scope}${projectId ? `&project_id=${projectId}` : ''}`;

export const useLibrarySummary = (s: LibraryScope) =>
  useQuery({
    queryKey: ['library-summary', s.projectId, s.scope],
    queryFn: () => api<LibrarySummary>(`/library/summary?${scopeQs(s)}`),
  });

export const useEntities = (s: LibraryScope, kind?: EntityKind, q?: string) =>
  useQuery({
    queryKey: ['entities', s.projectId, s.scope, kind, q],
    queryFn: () => api<Entity[]>(`/entities?${scopeQs(s)}${kind ? `&kind=${kind}` : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
  });

export const useAssets = (s: LibraryScope, opts: { kind?: string; source?: string; unfiled?: boolean; q?: string }) =>
  useQuery({
    queryKey: ['assets', s.projectId, s.scope, opts.kind, opts.source, opts.unfiled, opts.q],
    queryFn: () => api<Asset[]>(`/assets?${scopeQs(s)}${opts.kind ? `&kind=${opts.kind}` : ''}${opts.source ? `&source=${opts.source}` : ''}${opts.unfiled ? '&unfiled=true' : ''}${opts.q ? `&q=${encodeURIComponent(opts.q)}` : ''}`),
  });

export const useAssetDetail = (id: string | undefined) =>
  useQuery({ queryKey: ['asset-detail', id], queryFn: () => api<AssetDetail>(`/assets/${id}/detail`), enabled: !!id });

/** 素材库里任何改动后，相关列表一起刷新 */
function useRefreshLibrary() {
  const qc = useQueryClient();
  return () => {
    for (const k of ['entities', 'assets', 'library-summary', 'asset-detail', 'inputs', 'shot-needs', 'library-needs']) qc.invalidateQueries({ queryKey: [k] });
  };
}

export function useSaveEntity() {
  const refresh = useRefreshLibrary();
  return useMutation({
    mutationFn: ({ id, ...body }: { id?: string; kind?: EntityKind; name?: string; description?: string; image_prompt?: string; project_id?: string | null; move_scope?: boolean }) =>
      id ? api<Entity>(`/entities/${id}`, { method: 'PATCH', json: body }) : api<Entity>('/entities', { method: 'POST', json: body }),
    onSuccess: refresh,
  });
}

export function useSetEntityImages() {
  const refresh = useRefreshLibrary();
  return useMutation({
    mutationFn: ({ id, images }: { id: string; images: { asset_id: string; role: string }[] }) =>
      api<Entity>(`/entities/${id}/images`, { method: 'PUT', json: { images } }),
    onSuccess: refresh,
  });
}

export function useDeleteEntity() {
  const refresh = useRefreshLibrary();
  return useMutation({ mutationFn: (id: string) => api<void>(`/entities/${id}`, { method: 'DELETE' }), onSuccess: refresh });
}

export function useUpdateAsset() {
  const refresh = useRefreshLibrary();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; name?: string; tags?: string[]; project_id?: string | null; move_scope?: boolean }) =>
      api<Asset>(`/assets/${id}`, { method: 'PATCH', json: body }),
    onSuccess: refresh,
  });
}

export function useDeleteAsset() {
  const refresh = useRefreshLibrary();
  return useMutation({ mutationFn: (id: string) => api<void>(`/assets/${id}`, { method: 'DELETE' }), onSuccess: refresh });
}

/** 改镜头的出场角色 / 道具，或这一场的场地。改完刷新「分镜需要」和镜头列表。 */
export function useEditNeeds(projectId: string, shotId: string) {
  const qc = useQueryClient();
  const done = () => {
    qc.invalidateQueries({ queryKey: ['shot-needs'] });
    qc.invalidateQueries({ queryKey: ['library-needs'] });
    qc.invalidateQueries({ queryKey: ['scenes', projectId] });
  };
  const shot = useMutation({
    mutationFn: (body: { characters?: string[]; props?: string[]; styles?: string[] }) => api(`/shots/${shotId}`, { method: 'PATCH', json: body }),
    onSuccess: done,
  });
  const scene = useMutation({
    mutationFn: ({ sceneId, locationId }: { sceneId: string; locationId: string | null }) =>
      api(`/scenes/${sceneId}`, { method: 'PATCH', json: { location_entity_id: locationId } }),
    onSuccess: done,
  });
  return { shot, scene };
}

export const useShotNeeds =(shotId: string) =>
  useQuery({ queryKey: ['shot-needs', shotId], queryFn: () => api<NeedItem[]>(`/shots/${shotId}/needs`) });

export const useLibraryNeeds = (projectId: string | undefined) =>
  useQuery({ queryKey: ['library-needs', projectId], queryFn: () => api<NeedsRow[]>(`/library/needs?project_id=${projectId}`), enabled: !!projectId });

export { useRefreshLibrary };
