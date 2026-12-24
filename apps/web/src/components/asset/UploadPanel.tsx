import { useRef, useState } from 'react';
import { useUploads } from '../../lib/uploads';
import { bytes } from '../../lib/format';
import { Button, Progress } from '../ui';

const DOT: Record<string, string> = { queued: 'queued', uploading: 'uploading', processing: 'uploading', synced: 'synced', failed: 'failed' };

export function Dropzone({ collectionId, versionOf, label = 'Drop files here or choose files' }: { collectionId?: string | null; versionOf?: string; label?: string }) {
  const { enqueue } = useUploads();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      className={`dropzone ${over ? 'over' : ''}`}
      onClick={() => input.current?.click()}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const files = Array.from(e.dataTransfer.files);
        if (files.length) enqueue(versionOf ? files.slice(0, 1) : files, { collectionId, versionOf });
      }}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && input.current?.click()}
    >
      {label}
      <input
        ref={input}
        type="file"
        multiple={!versionOf}
        hidden
        data-testid="file-input"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length) enqueue(files, { collectionId, versionOf });
          e.target.value = '';
        }}
      />
    </div>
  );
}

/** Upload queue with a sync dot per file (design system "Sync Status Row"). */
export function UploadQueue() {
  const { items, retry, clearFinished } = useUploads();
  if (!items.length) return null;
  return (
    <div className="card stack" style={{ gap: 8 }}>
      <div className="row-between">
        <span className="t-label">Uploads</span>
        <Button variant="ghost" size="sm" onClick={clearFinished}>
          Clear finished
        </Button>
      </div>
      {items.slice(0, 8).map((i) => (
        <div key={i.id} className="stack" style={{ gap: 4 }}>
          <div className="row">
            <span className={`dot dot-${DOT[i.status]}`} aria-label={i.status} />
            <span className="grow truncate">{i.name}</span>
            <span className="t-mono-sm">{bytes(i.size)}</span>
            {i.status === 'failed' ? (
              <Button variant="secondary" size="sm" onClick={() => retry(i.id)}>
                Retry
              </Button>
            ) : null}
          </div>
          {i.status === 'uploading' ? <Progress value={i.progress} /> : null}
          {i.error ? <span className="field-error">{i.error}</span> : null}
        </div>
      ))}
    </div>
  );
}
