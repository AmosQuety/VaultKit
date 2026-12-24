import { View } from 'react-native';
import type { CollectionDetail } from '@vaultkit/shared';
import { api } from '../state/services';
import { useAuthed } from '../state/session';
import { useSync } from '../state/sync';
import { useAsync } from '../lib/useAsync';
import { AssetGrid } from '../components/AssetGrid';
import { Body, Button, Empty, ErrorNote, Label, Loading, Screen } from '../components/ui';
import { spacing } from '../theme';
import type { StackProps } from '../navigation/types';
import { CollectionList, loadCollections, useAssetPages } from './FilesScreen';

export function CollectionScreen({ route, navigation }: StackProps<'Collection'>) {
  const { id, name } = route.params;
  const me = useAuthed();
  const { online, queue } = useSync();
  const detail = useAsync(() => api.get<CollectionDetail>(`/collections/${id}`).catch(() => null), [id, online]);
  const children = useAsync(() => loadCollections(me.workspaceId, id), [id, online]);
  const files = useAssetPages(me.workspaceId, '', id, `${online}-${queue.filter((q) => q.status === 'synced').length}`);
  const crumbs = detail.data?.breadcrumbs?.map((b) => b.name).join(' / ');
  const header = (
    <View>
      {crumbs ? <Body muted style={{ marginBottom: spacing.md }}>{crumbs}</Body> : null}
      {me.role !== 'viewer' ? (
        <Button title={`Upload to ${name}`} kind="secondary" style={{ marginBottom: spacing.lg }} onPress={() => navigation.navigate('Tabs', { screen: 'Upload', params: { collectionId: id, collectionName: name } } as never)} />
      ) : null}
      <CollectionList items={children.data ?? []} onOpen={(col) => navigation.push('Collection', { id: col.id, name: col.name })} />
      {files.error ? <ErrorNote message={files.error.message} onRetry={files.reload} /> : null}
      <Label>Files</Label>
    </View>
  );
  return (
    <Screen>
      <AssetGrid
        items={files.page?.items ?? []}
        header={header}
        onOpen={(a) => navigation.push('Asset', { id: a.id, name: a.name })}
        footer={files.loading && !files.page ? <Loading /> : files.page && !files.page.items.length ? <Empty title="This folder is empty" /> : undefined}
        onEndReached={files.loadMore}
        refreshing={files.loading && !!files.page}
        onRefresh={files.reload}
      />
    </Screen>
  );
}
