import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import NetInfo from '@react-native-community/netinfo';
import { flushQueue, newQueueItem, type QueueItem } from '../core/uploadQueue';
import { applyEdit, newEdit, type PendingEdit } from '../core/offlineEdits';
import { forgetFile, keepFile, readChunk } from '../platform/files';
import { api, localDb } from './services';
import { useSession } from './session';

interface SyncValue {
  online: boolean;
  syncing: boolean;
  queue: QueueItem[];
  pendingEdits: number;
  /** Plain-language results of the last sync (conflicts, failures). */
  notices: string[];
  enqueue(file: { uri: string; name: string; type?: string; size: number }, collectionId?: string | null, tags?: string[]): Promise<void>;
  retry(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  editOffline(assetId: string, baseVersion: number, changes: PendingEdit['changes']): Promise<'applied' | 'queued' | 'conflict' | 'error'>;
  syncNow(): Promise<void>;
  dismissNotices(): void;
}

const Ctx = createContext<SyncValue | null>(null);

/**
 * Offline-first sync (FR6): uploads and metadata edits are saved locally first and sent
 * when a connection appears. Runs on reconnect, on start, and every 60 seconds.
 */
export function SyncProvider({ children }: { children: ReactNode }) {
  const { session } = useSession();
  const [online, setOnline] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [pendingEdits, setPendingEdits] = useState(0);
  const [notices, setNotices] = useState<string[]>([]);
  const running = useRef(false);

  const reload = useCallback(async () => {
    setQueue(await localDb.queue());
    setPendingEdits((await localDb.edits()).length);
  }, []);

  const syncNow = useCallback(async () => {
    if (running.current || !session) return;
    running.current = true;
    setSyncing(true);
    const found: string[] = [];
    try {
      for (const edit of await localDb.edits()) {
        const outcome = await applyEdit(api, edit);
        if (outcome === 'offline') break;
        await localDb.removeEdit(edit.id);
        if (outcome === 'conflict') found.push('A file you changed offline was also changed on the server. The server version was kept.');
        if (outcome === 'gone') found.push('A file you changed offline was deleted on the server.');
        if (outcome === 'error') found.push('One offline change could not be saved.');
      }
      const items = (await localDb.queue()).filter((i) => i.workspaceId === session.workspaceId);
      await flushQueue(items, {
        api,
        readChunk,
        save: async (item) => {
          await localDb.putQueueItem(item);
          setQueue((q) => q.map((x) => (x.id === item.id ? item : x)));
          if (item.status === 'synced') void forgetFile(item.uri);
          if (item.status === 'failed' && item.error) found.push(`${item.name}: ${item.error}`);
        }
      });
    } finally {
      running.current = false;
      setSyncing(false);
      if (found.length) setNotices((n) => [...n, ...found]);
      await reload();
    }
  }, [session, reload]);

  useEffect(() => {
    void reload();
    const unsubscribe = NetInfo.addEventListener((state) => {
      const isOnline = state.isConnected !== false && state.isInternetReachable !== false;
      setOnline(isOnline);
      if (isOnline) void syncNow();
    });
    const timer = setInterval(() => void syncNow(), 60_000);
    return () => {
      unsubscribe();
      clearInterval(timer);
    };
  }, [reload, syncNow]);

  const enqueue = useCallback<SyncValue['enqueue']>(
    async (file, collectionId, tags) => {
      if (!session) return;
      const uri = await keepFile(file.uri, file.name);
      const item = newQueueItem({ workspaceId: session.workspaceId, collectionId, uri, name: file.name, type: file.type, size: file.size, tags });
      await localDb.putQueueItem(item);
      await reload();
      void syncNow();
    },
    [session, reload, syncNow]
  );

  const retry = useCallback(
    async (id: string) => {
      const item = (await localDb.queue()).find((i) => i.id === id);
      if (!item) return;
      await localDb.putQueueItem({ ...item, status: 'queued', error: null });
      await reload();
      void syncNow();
    },
    [reload, syncNow]
  );

  const remove = useCallback(
    async (id: string) => {
      const item = (await localDb.queue()).find((i) => i.id === id);
      if (item) await forgetFile(item.uri);
      await localDb.removeQueueItem(id);
      await reload();
    },
    [reload]
  );

  const editOffline = useCallback<SyncValue['editOffline']>(
    async (assetId, baseVersion, changes) => {
      const edit = newEdit(assetId, baseVersion, changes);
      const outcome = await applyEdit(api, edit);
      if (outcome === 'applied') return 'applied';
      if (outcome === 'offline') {
        await localDb.putEdit(edit);
        await reload();
        return 'queued';
      }
      return outcome === 'conflict' ? 'conflict' : 'error';
    },
    [reload]
  );

  const value = useMemo(
    () => ({ online, syncing, queue, pendingEdits, notices, enqueue, retry, remove, editOffline, syncNow, dismissNotices: () => setNotices([]) }),
    [online, syncing, queue, pendingEdits, notices, enqueue, retry, remove, editOffline, syncNow]
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSync() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSync outside SyncProvider');
  return v;
}
