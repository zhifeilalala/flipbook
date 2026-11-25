import { useEffect, useSyncExternalStore } from 'react';
import { platform } from '../platform';

/**
 * 「当前项目」：最近打开的项目。左边导航的「分镜」「素材库」都跟着它走，
 * 在首页或模型页点它们也能直接回到正在做的项目。
 */
let current: string | null = null;
const subs = new Set<() => void>();
const KEY = 'current-project';

let loaded = false;
function load() {
  if (loaded) return;
  loaded = true;
  platform.store.get(KEY).then((v) => {
    if (v && !current) set(v);
  });
}

function set(id: string | null) {
  if (id === current) return;
  current = id;
  platform.store.set(KEY, id ?? '');
  subs.forEach((f) => f());
}

export const setCurrentProject = set;

export function useCurrentProject(): string | null {
  useEffect(load, []);
  return useSyncExternalStore(
    (f) => { subs.add(f); return () => subs.delete(f); },
    () => current,
  );
}
