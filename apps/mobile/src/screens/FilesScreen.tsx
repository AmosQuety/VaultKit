import { useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { AssetListItem, CollectionItem } from '@vaultkit/shared';
import { api, localDb } from '../state/services';
import { useAuthed } from '../state/session';
import { useSync } from '../state/sync';
import { useAsync } from '../lib/useAsync';
import { AssetGrid } from '../components/AssetGrid';
import { Body, Card, Empty, ErrorNote, Input, Label, Loading, Screen, Title } from '../components/ui';
import { spacing, type, useColors } from '../theme';
import type { RootStackParams } from '../navigation/types';

interface Page {
  items: AssetListItem[];
  cursor: string | null;
  offline: boolean;
}

/** Load a page of files from the server; when offline, search the copy kept on the device. */
export async function loadAssets(workspaceId: string, opts: { q?: string; collectionId?: string | null; cursor?: string | null }): Promise<Page> {
  const params = new URLSearchParams({ limit: '40' });
  if (opts.q) params.set('q', opts.q);
  if (opts.cursor) params.set('cursor', opts.cursor);
  const path = opts.collectionId ? `/collections/${opts.collectionId}/assets?${params}` : `/assets?${params}`;
  try {
    const res = await api.request<AssetListItem[]>(path);
    await localDb.cacheAssets(workspaceId, res.data);
    return { items: res.data, cursor: res.meta?.hasMore ? res.meta.cursor ?? null : null, offline: false };
  } catch (err) {
    if (opts.cursor) throw err;
    const cached = await localDb.cachedAssets(workspaceId, { q: opts.q, collectionId: opts.collectionId ?? undefined });
    if (cached.length || (err as { isNetwork?: boolean }).isNetwork) return { items: cached, cursor: null, offline: true };
    throw err;
  }
}

export async function loadCollections(workspaceId: string, parentId: string | null): Promise<CollectionItem[]> {
  try {
    const items = await api.get<CollectionItem[]>(parentId ? `/collections?parent_id=${parentId}` : '/collections');
    await localDb.cacheCollections(workspaceId, items);
    return items;
  } catch (err) {
    const cached = await localDb.cachedCollections(workspaceId, parentId);
    if (cached.length || (err as { isNetwork?: boolean }).isNetwork) return cached;
    throw err;
  }
}

export function useAssetPages(workspaceId: string, q: string, collectionId: string | null, refreshKey: unknown) {
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const load = async () => {
    setLoading(true);
    try {
      setPage(await loadAssets(workspaceId, { q, collectionId }));
      setError(null);
    } catch (err) {
      setError(err as Error);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    const t = setTimeout(() => void load(), q ? 300 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, q, collectionId, refreshKey]);
  const loadMore = async () => {
    if (!page?.cursor || more) return;
    setMore(true);
    try {
      const next = await loadAssets(workspaceId, { q, collectionId, cursor: page.cursor });
      setPage({ items: [...page.items, ...next.items], cursor: next.cursor, offline: false });
    } catch {
      /* keep what we have */
    } finally {
      setMore(false);
    }
  };
  return { page, error, loading, reload: load, loadMore };
}

export function CollectionList({ items, onOpen }: { items: CollectionItem[]; onOpen: (c: CollectionItem) => void }) {
  const c = useColors();
  if (!items.length) return null;
  return (
    <View style={{ marginBottom: spacing.lg }}>
      <Label>Folders</Label>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }}>
        {items.map((col) => (
          <Card key={col.id} onPress={() => onOpen(col)} label={`Folder ${col.name}`} style={{ minWidth: 140 }}>
            <Text style={[type.heading, { color: c.text }]} numberOfLines={1}>
              {col.name}
            </Text>
            <Text style={[type.small, { color: c.text3 }]}>
              {col.asset_count} file{col.asset_count === 1 ? '' : 's'}
              {col.child_count ? ` · ${col.child_count} folder${col.child_count === 1 ? '' : 's'}` : ''}
            </Text>
          </Card>
        ))}
      </ScrollView>
    </View>
  );
}

export function FilesScreen() {
  const me = useAuthed();
  const nav = useNavigation<NativeStackNavigationProp<RootStackParams>>();
  const { online, queue } = useSync();
  const [q, setQ] = useState('');
  const syncedCount = queue.filter((i) => i.status === 'synced').length;
  const files = useAssetPages(me.workspaceId, q.trim(), null, `${online}-${syncedCount}`);
  const folders = useAsync(() => loadCollections(me.workspaceId, null), [me.workspaceId, online]);
  const header = (
    <View>
      <Title>Files</Title>
      <Input placeholder="Search by name or tag" value={q} onChangeText={setQ} autoCapitalize="none" accessibilityLabel="Search files" />
      {files.page?.offline ? <Body muted style={{ marginBottom: spacing.md }}>You're offline. Results come from files saved on this device.</Body> : null}
      {!q ? <CollectionList items={folders.data ?? []} onOpen={(col) => nav.navigate('Collection', { id: col.id, name: col.name })} /> : null}
      {files.error ? <ErrorNote message={files.error.message} onRetry={files.reload} /> : null}
      <Label>{q ? 'Results' : 'All files'}</Label>
    </View>
  );
  return (
    <Screen>
      <AssetGrid
        items={files.page?.items ?? []}
        onOpen={(a) => nav.navigate('Asset', { id: a.id, name: a.name })}
        header={header}
        footer={files.loading && !files.page ? <Loading /> : files.page && !files.page.items.length ? <Empty title={q ? 'Nothing matches' : 'No files yet'} body={q ? 'Try another word or tag.' : 'Upload from the Upload tab.'} /> : undefined}
        onEndReached={files.loadMore}
        refreshing={files.loading && !!files.page}
        onRefresh={files.reload}
      />
    </Screen>
  );
}
