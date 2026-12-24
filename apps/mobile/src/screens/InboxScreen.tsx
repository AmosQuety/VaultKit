import { FlatList, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { NotificationItem } from '@vaultkit/shared';
import { api } from '../state/services';
import { useSync } from '../state/sync';
import { useAsync } from '../lib/useAsync';
import { timeAgo } from '../lib/format';
import { Button, Card, Empty, ErrorNote, Loading, Screen, Title } from '../components/ui';
import { spacing, type, useColors } from '../theme';
import type { RootStackParams } from '../navigation/types';

export function InboxScreen() {
  const c = useColors();
  const nav = useNavigation<NativeStackNavigationProp<RootStackParams>>();
  const { online } = useSync();
  const list = useAsync(() => api.request<NotificationItem[]>('/notifications?limit=50'), [online]);
  const items = list.data?.data ?? [];
  const unread = list.data?.meta?.unread ?? 0;
  const open = async (n: NotificationItem) => {
    if (!n.read_at) await api.send('POST', '/notifications/read', { notification_ids: [n.id] }).catch(() => undefined);
    if (n.asset_id) nav.navigate('Asset', { id: n.asset_id });
    else void list.reload();
  };
  return (
    <Screen>
      <FlatList
        data={items}
        keyExtractor={(n) => n.id}
        onRefresh={list.reload}
        refreshing={list.loading && !!list.data}
        ListHeaderComponent={
          <View>
            <Title sub={unread ? `${unread} unread` : undefined}>Notifications</Title>
            {unread ? <Button title="Mark all as read" kind="ghost" onPress={async () => { await api.send('POST', '/notifications/read', { all: true }).catch(() => undefined); void list.reload(); }} /> : null}
            {list.error ? <ErrorNote message={list.error.message} onRetry={list.reload} /> : null}
            {list.loading && !list.data ? <Loading /> : null}
          </View>
        }
        ListEmptyComponent={list.data ? <Empty title="You're all caught up" body="Approvals, finished uploads and storage warnings show here." /> : null}
        renderItem={({ item }) => (
          <Card onPress={() => open(item)} label={item.title} style={{ marginBottom: spacing.sm, borderLeftWidth: item.read_at ? 0 : 3, borderLeftColor: c.accent }}>
            <Text style={[type.heading, { color: c.text }]}>{item.title}</Text>
            {item.body ? <Text style={[type.body, { color: c.text2 }]}>{item.body}</Text> : null}
            <Text style={[type.monoSm, { color: c.text3, marginTop: spacing.tight }]}>{timeAgo(item.created_at)}</Text>
          </Card>
        )}
      />
    </Screen>
  );
}
