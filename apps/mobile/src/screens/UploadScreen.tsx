import { useState } from 'react';
import { FlatList, Platform, Pressable, Text, View } from 'react-native';
import { useRoute, type RouteProp } from '@react-navigation/native';
import type { QueueItem } from '../core/uploadQueue';
import { pickDocuments, pickMedia, type PickedFile } from '../platform/picker';
import { useAuthed } from '../state/session';
import { useSync } from '../state/sync';
import { formatBytes, parseTags } from '../lib/format';
import { Body, Button, Card, Empty, ErrorNote, Input, Label, Row, Screen, Title } from '../components/ui';
import { radius, spacing, type, useColors } from '../theme';
import type { TabParams } from '../navigation/types';

function StatusDot({ item }: { item: QueueItem }) {
  const c = useColors();
  const color = { queued: c.warning, uploading: c.info, synced: c.success, failed: c.danger }[item.status];
  const label = { queued: 'Waiting', uploading: 'Uploading', synced: 'Synced', failed: 'Failed' }[item.status];
  return (
    <Row>
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />
      <Text style={[type.monoSm, { color: c.text2 }]}>{label}</Text>
    </Row>
  );
}

function QueueRow({ item, onRetry, onRemove }: { item: QueueItem; onRetry: () => void; onRemove: () => void }) {
  const c = useColors();
  const pct = item.totalChunks ? Math.round((item.uploadedChunks / item.totalChunks) * 100) : 0;
  return (
    <Card style={{ marginBottom: spacing.sm, gap: spacing.xs }}>
      <Row style={{ justifyContent: 'space-between' }}>
        <Text style={[type.body, { color: c.text, flex: 1 }]} numberOfLines={1}>
          {item.name}
        </Text>
        <StatusDot item={item} />
      </Row>
      <View style={{ height: 4, backgroundColor: c.surface3, borderRadius: radius.round, overflow: 'hidden' }} accessibilityLabel={`${pct}% uploaded`}>
        <View style={{ width: `${item.status === 'synced' ? 100 : pct}%`, height: '100%', backgroundColor: item.status === 'failed' ? c.danger : c.accent }} />
      </View>
      <Row style={{ justifyContent: 'space-between' }}>
        <Text style={[type.monoSm, { color: c.text3 }]}>
          {formatBytes(item.size)} · {item.uploadedChunks}/{item.totalChunks} parts
        </Text>
        <Row>
          {item.status === 'failed' ? (
            <Pressable onPress={onRetry} accessibilityRole="button">
              <Text style={[type.small, { color: c.accent }]}>Retry</Text>
            </Pressable>
          ) : null}
          {item.status !== 'uploading' ? (
            <Pressable onPress={onRemove} accessibilityRole="button" accessibilityLabel={`Remove ${item.name} from the list`}>
              <Text style={[type.small, { color: c.text3 }]}>{item.status === 'synced' ? 'Clear' : 'Remove'}</Text>
            </Pressable>
          ) : null}
        </Row>
      </Row>
      {item.error && item.status !== 'synced' ? <Text style={[type.small, { color: item.status === 'failed' ? c.danger : c.text3 }]}>{item.error}</Text> : null}
    </Card>
  );
}

/**
 * Upload (FR1 + FR6): files go into a queue saved on the device and are sent in 512 KB
 * parts. If the connection drops, the upload resumes from the last part when it returns.
 */
export function UploadScreen() {
  const me = useAuthed();
  const route = useRoute<RouteProp<TabParams, 'Upload'>>();
  const { queue, enqueue, retry, remove, online, syncNow } = useSync();
  const [tags, setTags] = useState('');
  const [error, setError] = useState<string | null>(null);
  const collectionId = route.params?.collectionId ?? null;
  const add = async (pick: () => Promise<PickedFile[]>) => {
    setError(null);
    try {
      const files = await pick();
      for (const f of files) await enqueue(f, collectionId, parseTags(tags));
    } catch (err) {
      setError((err as Error).message);
    }
  };
  if (me.role === 'viewer') {
    return (
      <Screen>
        <Title>Upload</Title>
        <Empty title="View-only access" body="Viewers can browse and download. Ask an admin for editor access to upload." />
      </Screen>
    );
  }
  const items = [...queue].reverse();
  return (
    <Screen>
      <FlatList
        data={items}
        keyExtractor={(i) => i.id}
        renderItem={({ item }) => <QueueRow item={item} onRetry={() => retry(item.id)} onRemove={() => remove(item.id)} />}
        ListHeaderComponent={
          <View>
            <Title sub={route.params?.collectionName ? `Into ${route.params.collectionName}` : `Into ${me.workspaceName}`}>Upload</Title>
            {error ? <ErrorNote message={error} /> : null}
            <Input label="Tags for these files (optional)" placeholder="e.g. campaign, draft" value={tags} onChangeText={setTags} autoCapitalize="none" />
            <Row style={{ marginBottom: spacing.md }}>
              {Platform.OS !== 'web' ? <Button title="Photos & videos" onPress={() => add(pickMedia)} style={{ flex: 1 }} /> : null}
              <Button title={Platform.OS === 'web' ? 'Choose files' : 'Files'} kind={Platform.OS === 'web' ? 'primary' : 'secondary'} onPress={() => add(pickDocuments)} style={{ flex: 1 }} />
            </Row>
            <Body muted style={{ marginBottom: spacing.lg }}>
              {online ? 'Files upload in small parts, so a weak connection only repeats the last part.' : "You're offline. Files wait here and upload when you reconnect."}
              {Platform.OS === 'web' ? ' Keep this tab open until uploads finish.' : ''}
            </Body>
            {queue.some((q) => q.status === 'queued') && online ? <Button title="Sync now" kind="ghost" onPress={() => void syncNow()} /> : null}
            {items.length ? <Label>Queue</Label> : null}
          </View>
        }
        ListEmptyComponent={<Empty title="Nothing waiting" body="Pick files above. They'll show here with their sync status." />}
        contentContainerStyle={{ paddingBottom: spacing.section }}
      />
    </Screen>
  );
}
