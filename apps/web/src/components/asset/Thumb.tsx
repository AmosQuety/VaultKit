import { useState } from 'react';
import { BlurhashCanvas } from './BlurhashCanvas';
import { fileKind } from '../../lib/format';

/**
 * The 4-step data-saver load from the workplan: solid surface -> blur-hash -> WebP
 * preview. The original is only ever loaded on the asset page, on request.
 */
export function Thumb({ blurHash, src, alt, fileType, extension }: { blurHash: string | null; src: string | null; alt: string; fileType: string | null; extension: string | null }) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div className="thumb">
      {!src || failed ? <span className="thumb-ext">{fileKind(fileType, extension)}</span> : null}
      <BlurhashCanvas hash={blurHash} />
      {src && !failed ? <img src={src} alt={alt} loading="lazy" decoding="async" className={loaded ? 'loaded' : ''} onLoad={() => setLoaded(true)} onError={() => setFailed(true)} /> : null}
    </div>
  );
}
