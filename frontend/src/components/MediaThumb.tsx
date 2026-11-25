import { FileText, Film, Music, UserRound } from 'lucide-react';
import { mediaUrl } from '../api/client';

/** 方形 / 任意比例的缩略图：图片、视频截帧、音频和文档用图标 */
export default function MediaThumb({ kind, url, alt = '', size, ratio = '1', rounded = 10 }: {
  kind: string;
  url: string | null | undefined;
  alt?: string;
  size?: number;
  ratio?: string;
  rounded?: number;
}) {
  const style = { width: size ?? '100%', height: size, aspectRatio: size ? undefined : ratio, borderRadius: rounded, overflow: 'hidden' as const, flex: 'none' as const };
  if (url && (kind === 'image' || kind === 'video' || ['character', 'location', 'style', 'prop'].includes(kind))) {
    return (
      <div className="media-empty" style={style}>
        <img src={mediaUrl(url)} alt={alt} loading="lazy" draggable={false} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
      </div>
    );
  }
  const Icon = kind === 'audio' ? Music : kind === 'video' ? Film : kind === 'doc' ? FileText : UserRound;
  return (
    <div style={{ ...style, background: 'var(--in)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--dim)' }}>
      <Icon size={20} />
    </div>
  );
}
