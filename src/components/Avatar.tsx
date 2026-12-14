/** Profile photo, or the first letter on a coloured disc when there is none (or it fails to load). */
import { useState } from 'react';

export function Avatar({ url, name, size = 32, className = 'bg-navy-800' }: { url?: string | null; name?: string | null; size?: number; className?: string }) {
  const [broken, setBroken] = useState(false);
  const letter = (name?.trim()?.[0] || '?').toUpperCase();
  const style = { width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.42)) };
  if (url && !broken) {
    return <img src={url} alt="" width={size} height={size} loading="lazy" decoding="async" onError={() => setBroken(true)} className="flex-none rounded-full object-cover ring-1 ring-ink-100" style={style} />;
  }
  return <span aria-hidden className={`flex flex-none items-center justify-center rounded-full font-bold text-white ${className}`} style={style}>{letter}</span>;
}
