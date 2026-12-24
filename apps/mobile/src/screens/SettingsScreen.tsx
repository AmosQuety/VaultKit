import { useState } from 'react';
import { Platform, ScrollView, Switch, Text, View } from 'react-native';
import type { NotificationPreferences } from '@vaultkit/shared';
import { API_BASE_URL } from '../config';
import { registerForPush } from '../platform/push';
import { api } from '../state/services';
import { useAuthed } from '../state/session';
import { useSync } from '../state/sync';
import { useAsync } from '../lib/useAsync';
import { Badge, Body, Button, Card, ErrorNote, Label, Row, Screen, Title } from '../components/ui';
import { spacing, type, useColors } from '../theme';

const PREF_LABELS: Record<keyof NotificationPreferences, string> = {
  approval: 'Client approvals and feedback',
  upload_ready: 'Uploads finished processing',
  share_accessed: 'Someone opened a share link',
  quota_warning: 'Storage running low',
  member_joined: 'New team members'
};

export function SettingsScreen() {
  const c = useColors();
  const me = useAuthed();
  const { queue, pendingEdits } = useSync();
  const prefs = useAsync(() => api.get<NotificationPreferences>('/notifications/preferences'), []);
  const [push, setPush] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const unsynced = queue.filter((q) => q.status !== 'synced').length + pendingEdits;

  const toggle = async (key: keyof NotificationPreferences, value: boolean) => {
    if (!prefs.data) return;
    const next = { ...prefs.data, [key]: value };
    prefs.setData(next);
    try {
      prefs.setData(await api.send<NotificationPreferences>('PUT', '/notifications/preferences', next));
    } catch (err) {
      setError((err as Error).message);
      void prefs.reload();
    }
  };

  const enablePush = async () => {
    setError(null);
    try {
      const token = await registerForPush();
      if (!token) {
        setPush('Push notifications are not available on this device yet.');
        return;
      }
      await api.send('POST', '/notifications/push-tokens', { token, platform: Platform.OS });
      setPush('Push notifications are on for this device.');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ gap: spacing.lg, paddingBottom: spacing.section }}>
        <Title>Settings</Title>
        {error ? <ErrorNote message={error} /> : null}
        <Card>
          <Label>Account</Label>
          <Text style={[type.heading, { color: c.text }]}>{me.name ?? me.email}</Text>
          <Body muted>{me.email}</Body>
          <Row style={{ marginTop: spacing.sm }}>
            <Badge tone="accent">{me.role}</Badge>
            <Badge>{me.workspaceSlug}</Badge>
          </Row>
        </Card>

        <Card>
          <Label>Notifications</Label>
          {prefs.data
            ? (Object.keys(PREF_LABELS) as (keyof NotificationPreferences)[]).map((key) => (
                <Row key={key} style={{ justifyContent: 'space-between', paddingVertical: spacing.xs }}>
                  <Body style={{ flex: 1 }}>{PREF_LABELS[key]}</Body>
                  <Switch value={prefs.data![key]} onValueChange={(v) => toggle(key, v)} trackColor={{ true: c.accent, false: c.surface3 }} accessibilityLabel={PREF_LABELS[key]} />
                </Row>
              ))
            : <Body muted>{prefs.error ? 'Connect to change notification settings.' : 'Loading…'}</Body>}
          {Platform.OS !== 'web' ? <Button title="Turn on push notifications" kind="secondary" onPress={enablePush} style={{ marginTop: spacing.md }} /> : null}
          {push ? <Body muted style={{ marginTop: spacing.sm }}>{push}</Body> : null}
        </Card>

        <Card>
          <Label>This device</Label>
          <Body muted>Server: {API_BASE_URL}</Body>
          <Body muted>{unsynced ? `${unsynced} change${unsynced === 1 ? '' : 's'} not synced yet.` : 'Everything is synced.'}</Body>
        </Card>

        <View>
          {unsynced ? <Body muted style={{ marginBottom: spacing.sm }}>Signing out removes changes that haven't synced from this device.</Body> : null}
          <Button title="Sign out" kind="danger" onPress={() => void me.signOut()} />
        </View>
      </ScrollView>
    </Screen>
  );
}
