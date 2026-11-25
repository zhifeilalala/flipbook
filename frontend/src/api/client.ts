import { platform } from '../platform';
import type { ApiErrorBody } from './types';

let baseUrl = '';

/** 启动时调用一次：从平台存储里读后端地址（设置里可改）。 */
export async function initBackend(): Promise<void> {
  const saved = await platform.store.get('backendUrl');
  baseUrl = (saved ?? (await platform.defaultBackendUrl())).replace(/\/+$/, '');
}

export function getBackendUrl(): string {
  return baseUrl;
}

export async function setBackendUrl(url: string): Promise<void> {
  baseUrl = url.trim().replace(/\/+$/, '');
  await platform.store.set('backendUrl', baseUrl);
}

/** 视频缩略图：加 #t=0.1 让浏览器画出第一帧，否则有些浏览器只显示黑块 */
export function posterUrl(path: string | null | undefined): string | undefined {
  const u = mediaUrl(path);
  return u ? `${u}#t=0.1` : undefined;
}

/** 后端返回的媒体地址是相对路径（/api/v1/files/...），这里补上后端地址。 */
export function mediaUrl(path: string | null | undefined): string | undefined {
  if (!path) return undefined;
  if (/^https?:\/\//.test(path)) return path;
  return `${baseUrl}${path}`;
}

export function eventsUrl(): string {
  if (baseUrl) return baseUrl.replace(/^http/, 'ws') + '/api/v1/events';
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/api/v1/events`;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
    public detail?: unknown,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, headers, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/api/v1${path}`, {
      ...rest,
      headers: { ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: json !== undefined ? JSON.stringify(json) : rest.body,
    });
  } catch {
    throw new ApiError('连不上后端，请确认后端已启动，或在设置里检查后端地址', 0, 'network');
  }
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = body as ApiErrorBody;
    throw new ApiError(e.message ?? `请求失败（HTTP ${res.status}）`, res.status, e.code, e.detail);
  }
  return body as T;
}
