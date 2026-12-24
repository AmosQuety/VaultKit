import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { uploadFile, type UploadStatus } from './upload';
import { errorMessage } from './api';

export interface UploadItem {
  id: string;
  file: File;
  name: string;
  size: number;
  status: UploadStatus;
  progress: number;
  error?: string;
  assetId?: string;
  collectionId: string | null;
  versionOf?: string;
}

interface UploadsState {
  items: UploadItem[];
  enqueue: (files: File[], opts?: { collectionId?: string | null; versionOf?: string }) => void;
  retry: (id: string) => void;
  clearFinished: () => void;
  /** Bumps whenever an upload finishes, so lists can refresh. */
  version: number;
}

const UploadsContext = createContext<UploadsState | null>(null);
const CONCURRENCY = 2;

export function UploadsProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<UploadItem[]>([]);
  const [version, setVersion] = useState(0);
  const running = useRef(0);
  const queue = useRef<UploadItem[]>([]);

  const patch = (id: string, p: Partial<UploadItem>) => setItems((list) => list.map((i) => (i.id === id ? { ...i, ...p } : i)));

  const pump = useCallback(() => {
    while (running.current < CONCURRENCY && queue.current.length) {
      const item = queue.current.shift()!;
      running.current += 1;
      patch(item.id, { status: 'uploading', error: undefined });
      uploadFile(item.file, {
        collectionId: item.collectionId,
        assetId: item.versionOf,
        onProgress: (p) => patch(item.id, { progress: p.totalChunks ? (p.uploadedChunks / p.totalChunks) * 100 : 0 })
      })
        .then((res) => {
          patch(item.id, { status: 'synced', progress: 100, assetId: res.asset_id });
          setVersion((v) => v + 1);
        })
        .catch((err) => patch(item.id, { status: 'failed', error: errorMessage(err) }))
        .finally(() => {
          running.current -= 1;
          pump();
        });
    }
  }, []);

  const enqueue = useCallback<UploadsState['enqueue']>(
    (files, opts = {}) => {
      const added = files.map((file) => ({
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        file,
        name: file.name,
        size: file.size,
        status: 'queued' as const,
        progress: 0,
        collectionId: opts.collectionId ?? null,
        versionOf: opts.versionOf
      }));
      setItems((list) => [...added, ...list]);
      queue.current.push(...added);
      pump();
    },
    [pump]
  );

  const retry = useCallback(
    (id: string) => {
      setItems((list) => {
        const item = list.find((i) => i.id === id);
        if (item) queue.current.push({ ...item, status: 'queued' });
        return list.map((i) => (i.id === id ? { ...i, status: 'queued', error: undefined } : i));
      });
      setTimeout(pump, 0);
    },
    [pump]
  );

  const clearFinished = useCallback(() => setItems((list) => list.filter((i) => i.status !== 'synced')), []);

  return <UploadsContext.Provider value={{ items, enqueue, retry, clearFinished, version }}>{children}</UploadsContext.Provider>;
}

export function useUploads(): UploadsState {
  const ctx = useContext(UploadsContext);
  if (!ctx) throw new Error('useUploads must be used inside UploadsProvider');
  return ctx;
}
