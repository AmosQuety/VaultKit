import { useEffect, useRef } from 'react';
import { paintBlurhash } from '../../lib/blurhash';

export function BlurhashCanvas({ hash }: { hash: string | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (ref.current && hash) paintBlurhash(ref.current, hash);
  }, [hash]);
  if (!hash) return null;
  return <canvas ref={ref} aria-hidden data-testid="blurhash" />;
}
