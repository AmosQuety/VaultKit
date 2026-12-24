import { Pressable, Text, View } from 'react-native';
import { useSync } from '../state/sync';
import { spacing, type, useColors } from '../theme';

/** Thin bar at the top when offline or when work is waiting to sync. Hidden otherwise. */
export function SyncBar() {
  const c = useColors();
  const { online, syncing, queue, pendingEdits, notices, dismissNotices, syncNow } = useSync();
  const waiting = queue.filter((q) => q.status === 'queued' || q.status === 'uploading').length + pendingEdits;
  let text: string | null = null;
  let color = c.info;
  if (!online) {
    text = waiting ? `Offline. ${waiting} change${waiting === 1 ? '' : 's'} will sync when you reconnect.` : 'Offline. Showing files saved on this device.';
    color = c.warning;
  } else if (syncing && waiting) text = `Syncing ${waiting} change${waiting === 1 ? '' : 's'}…`;
  else if (notices.length) {
    text = notices[notices.length - 1];
    color = c.danger;
  }
  if (!text) return null;
  return (
    <Pressable onPress={notices.length ? dismissNotices : () => void syncNow()} accessibilityRole="button" accessibilityLabel={text}>
      <View style={{ backgroundColor: c.surface2, borderBottomWidth: 1, borderBottomColor: c.border, paddingVertical: spacing.xs, paddingHorizontal: spacing.lg, flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />
        <Text style={[type.small, { color: c.text2, flex: 1 }]} numberOfLines={2}>
          {text}
        </Text>
      </View>
    </Pressable>
  );
}
