import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { platform } from '../platform';
import { eventsUrl } from './client';
import { keys } from './hooks';

interface ServerEvent {
  type: string;
  job_id?: string;
  take_id?: string;
  shot_id?: string;
  status?: string;
  progress?: number | null;
  kind?: string;          // generate（视频 Take）/ image（生图）
  target_key?: string;
}

/**
 * 订阅后端的 WebSocket 事件，收到后刷新相关数据。断线后自动重连（1s、2s、4s… 最多 15s）。
 * 返回当前是否连上，界面右上角用。
 */
export function useServerEvents(): boolean {
  const qc = useQueryClient();
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let retry = 0;
    let timer: number | undefined;
    let closed = false;
    const pending = new Set<string>();
    let flush: number | undefined;
    let progressTimer: number | undefined;
    const jobStatus = new Map<string, string>();

    // 进度事件很密，合并到 300ms 一次再刷新
    const invalidate = (k: string) => {
      pending.add(k);
      if (flush) return;
      flush = window.setTimeout(() => {
        flush = undefined;
        for (const key of pending) {
          if (key === 'jobs') qc.invalidateQueries({ queryKey: keys.jobs });
          else if (key === 'projects') qc.invalidateQueries({ queryKey: keys.projects });
          else if (key === 'scenes') qc.invalidateQueries({ queryKey: ['scenes'] });
          else if (key === 'images') qc.invalidateQueries({ queryKey: ['image-jobs'] });
          else if (key === 'library') for (const k of ['assets', 'library-summary', 'library-needs', 'entities', 'shot-needs', 'bare-shots', 'inputs']) qc.invalidateQueries({ queryKey: [k] });
          else qc.invalidateQueries({ queryKey: keys.takes(key) });
        }
        pending.clear();
      }, 300);
    };

    const connect = () => {
      ws = new WebSocket(eventsUrl());
      ws.onopen = () => {
        retry = 0;
        setConnected(true);
        // 重连后补齐断线期间错过的变化
        qc.invalidateQueries({ queryKey: keys.jobs });
        qc.invalidateQueries({ queryKey: ['takes'] });
      };
      ws.onmessage = (msg) => {
        let e: ServerEvent;
        try {
          e = JSON.parse(msg.data);
        } catch {
          return;
        }
        // 进度事件每个任务每 3 秒一条，任务一多会让队列列表（带完整参数，十几万字节）一秒刷好几遍：进度只低频刷新
        if (e.type === 'job.progress') {
          if (e.job_id && e.status && jobStatus.get(e.job_id) !== e.status) {
            jobStatus.set(e.job_id, e.status);
            invalidate('scenes');
          }
          if (!progressTimer) progressTimer = window.setTimeout(() => { progressTimer = undefined; invalidate('jobs'); }, 3000);
          return;
        }
        invalidate('jobs');
        if (e.kind === 'image') {
          invalidate('images');
          if (e.type === 'job.done') invalidate('library');
          if (e.type === 'job.failed') platform.notify('生图失败', '有一张图没生成出来，可以在队列里重试');
          return;
        }
        jobStatus.set(e.job_id ?? '', e.status ?? '');
        if (e.shot_id) invalidate(e.shot_id);
        if (e.type === 'job.done' || e.type === 'job.failed' || e.type === 'job.canceled' || e.type === 'shot.updated' || e.type === 'take.created') {
          invalidate('scenes');
          invalidate('projects');
        }
        if (e.type === 'job.done') platform.notify('生成完成', '有一条 Take 生成好了');
        if (e.type === 'job.failed') platform.notify('生成失败', '有一条 Take 失败了，可以在队列里重试');
      };
      ws.onclose = () => {
        setConnected(false);
        if (closed) return;
        const delay = Math.min(15000, 1000 * 2 ** retry++);
        timer = window.setTimeout(connect, delay);
      };
    };

    connect();
    return () => {
      closed = true;
      window.clearTimeout(timer);
      window.clearTimeout(flush);
      window.clearTimeout(progressTimer);
      ws?.close();
    };
  }, [qc]);

  return connected;
}
