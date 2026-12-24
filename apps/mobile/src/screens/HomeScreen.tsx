import { ScrollView, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { AssetListItem, WorkspaceDetail } from '@vaultkit/shared';
import { api, localDb } from '../state/services';
import { useAuthed } from '../state/session';
import { useSync } from '../state/sync';
import { useAsync } from '../lib/useAsync';
import { formatBytes, timeAgo } from '../lib/format';
import { Body, Card, ErrorNote, Label, Loading, Row, Screen, Title } from '../components/ui';
import { AssetCard } from '../components/AssetCard';
import { radius, spacing, type, useColors } from '../theme';
import type { RootStackParams } from '../navigation/types';

export function HomeScreen() {
  const c = useColors();
  const me = useAuthed();
  const nav = useNavigation<NativeStackNavigationProp<RootStackParams>>();
  const { queue, online } = useSync();
  const ws = useAsync(() => api.get<WorkspaceDetail>('/workspaces/current'), [me.workspaceId]);
  const recent = useAsync(async () => {
    try {
      const items = await api.get<AssetListItem[]>('/assets/recent');
      await localDb.cacheAssets(me.workspaceId, items);
      return items;
    } catch (err) {
      const cached = await localDb.cachedAssets(me.workspaceId, { limit: 12 });
      if (cached.length) return cached;
      throw err;
    }
  }, [me.workspaceId, online]);
  const approvals = useAsync(() => api.get<AssetListItem[]>('/approvals'), [me.workspaceId, online]);
  const waiting = queue.filter((q) => q.status !== 'synced').length;
  const pct = ws.data ? Math.min(100, ws.data.storage_used_percent) : 0;
  return (
    <Screen>
      <ScrollView contentContainerStyle={{ paddingBottom: spacing.section }}>
        <Title sub={`Signed in as ${me.name ?? me.email}`}>{me.workspaceName}</Title>
        {ws.data ? (
          <Card style={{ marginBottom: spacing.lg }}>
            <Label>Storage</Label>
            <Text style={[type.title, { color: c.text }]}>
              {formatBytes(ws.data.storage_used_bytes)} <Text style={[type.body, { color: c.text2 }]}>of {formatBytes(ws.data.storage_quota_bytes)}</Text>
            </Text>
            <View style={{ height: 6, backgroundColor: c.surface3, borderRadius: radius.round, marginTop: spacing.sm, overflow: 'hidden' }} accessibilityLabel={`${pct}% of storage used`}>
              <View style={{ width: `${pct}%`, height: '100%', backgroundColor: pct >= 100 ? c.danger : pct >= 80 ? c.warning : c.accent }} />
            </View>
            <Body muted style={{ marginTop: spacing.sm }}>
              {ws.data.plan.toUpperCase()} plan · {ws.data.member_count} member{ws.data.member_count === 1 ? '' : 's'}
            </Body>
          </Card>
        ) : ws.error && online ? (
          <ErrorNote message={ws.error.message} onRetry={ws.reload} />
        ) : null}

        <Row style={{ marginBottom: spacing.lg }}>
          <Card style={{ flex: 1 }} onPress={() => nav.navigate('Tabs', { screen: 'Upload' } as never)} label="Uploads waiting">
            <Label>Waiting to sync</Label>
            <Text style={[type.title, { color: c.text }]}>{waiting}</Text>
          </Card>
          <Card style={{ flex: 1 }}>
            <Label>Waiting for approval</Label>
            <Text style={[type.title, { color: approvals.data?.length ? c.warning : c.text }]}>{approvals.data?.length ?? '–'}</Text>
          </Card>
        </Row>

        {approvals.data?.length ? (
          <View style={{ marginBottom: spacing.lg }}>
            <Label>Client feedback</Label>
            {approvals.data.slice(0, 5).map((a) => (
              <Card key={a.id} style={{ marginBottom: spacing.sm }} onPress={() => nav.navigate('Asset', { id: a.id, name: a.name })} label={a.name}>
                <Text style={[type.body, { color: c.text }]} numberOfLines={1}>
                  {a.name}
                </Text>
                <Text style={[type.small, { color: c.text3 }]}>Updated {timeAgo(a.updated_at)}</Text>
              </Card>
            ))}
          </View>
        ) : null}

        <Label>Recent files</Label>
        {recent.loading && !recent.data ? <Loading /> : null}
        {recent.error && !recent.data ? <ErrorNote message={recent.error.message} onRetry={recent.reload} /> : null}
        {recent.data?.length === 0 ? <Body muted>No files yet. Upload your first one from the Upload tab.</Body> : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md }}>
          {recent.data?.slice(0, 8).map((a: AssetListItem) => <AssetCard key={a.id} asset={a} width={150} onPress={() => nav.navigate('Asset', { id: a.id, name: a.name })} />)}
        </View>
      </ScrollView>
    </Screen>
  );
}
