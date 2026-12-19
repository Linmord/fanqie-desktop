import { useEffect, useState } from 'react';
import { loadDramaCover, peekDramaCover } from '@/services/dramaCoverCache';

/** 带本地缓存的改编剧封面：重开抽屉/切换当前剧时不会重新拉图。 */
export default function DramaCover({ src, alt = '' }: { src: string; alt?: string }) {
  const [resolved, setResolved] = useState(() => (src ? peekDramaCover(src) || src : ''));

  useEffect(() => {
    if (!src) {
      setResolved('');
      return;
    }
    const cached = peekDramaCover(src);
    setResolved(cached || src);
    if (cached) return;
    let alive = true;
    void loadDramaCover(src).then((value) => {
      if (alive && value) setResolved(value);
    });
    return () => {
      alive = false;
    };
  }, [src]);

  if (!resolved) return null;
  return <img src={resolved} alt={alt} referrerPolicy="no-referrer" draggable={false} />;
}
