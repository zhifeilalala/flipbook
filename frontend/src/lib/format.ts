export function formatDuration(sec: number | null | undefined): string {
  if (!sec || sec < 0) return '00:00';
  const s = Math.round(sec);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function parseUtc(iso: string): number {
  // 后端 SQLite 返回的时间可能不带时区，按 UTC 处理
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);
}

/** 生成中：已经等了多久（模型不给进度时显示这个） */
export function waited(iso: string): string {
  const sec = Math.max(0, Math.floor((Date.now() - parseUtc(iso)) / 1000));
  if (sec < 60) return `已等 ${sec} 秒`;
  return `已等 ${Math.floor(sec / 60)} 分 ${String(sec % 60).padStart(2, '0')} 秒`;
}

export function timeAgo(iso: string): string {
  // 后端 SQLite 返回的时间可能不带时区，按 UTC 处理
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);
  const diff = (Date.now() - t) / 1000;
  if (Number.isNaN(diff)) return '';
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  if (diff < 86400 * 2) return '昨天';
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)} 天前`;
  return new Date(t).toLocaleDateString();
}

export const SLOT_NAMES: Record<string, string> = {
  reference: '参考图',
  first_frame: '首帧',
  last_frame: '尾帧',
  character: '角色',
  location: '场景',
  style: '风格',
  motion: '动作参考',
  audio: '音频',
};

/** 镜头和上一镜的接法；continuous / match 要把上一镜的尾帧放进参考图 */
export const LINK_NAMES: Record<string, { label: string; hint: string; needsTail: boolean }> = {
  continuous: { label: '动作连续', hint: '同一个动作接着拍，人物位置、方向、光线都接上一镜结尾', needsTail: true },
  match: { label: '同一时刻换机位', hint: '同一瞬间换个角度拍，人物关系和位置照上一镜结尾', needsTail: true },
  cut: { label: '同场跳切', hint: '同一场景，时间略跳，只沿用场景和人物设定', needsTail: false },
  new: { label: '换场', hint: '新场景或时间跳跃，不接上一镜', needsTail: false },
};

export const STATUS_NAMES: Record<string, string> = {
  pending: '待生成',
  queued: '排队中',
  generating: '生成中',
  failed: '生成失败',
  review: '挑选中',
  selected: '已选定',
};
