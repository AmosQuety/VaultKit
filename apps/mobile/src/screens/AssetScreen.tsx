import { useEffect, useState } from 'react';
import { Linking, Platform, ScrollView, Share, Text, View } from 'react-native';
import { Image } from 'expo-image';
import type { AssetDetail, AssetListItem, ShareLinkItem } from '@vaultkit/shared';
import { absoluteUrl } from '../config';
import { api, localDb } from '../state/services';
import { useAuthed } from '../state/session';
import { useSync } from '../state/sync';
import { formatBytes, parseTags, timeAgo } from '../lib/format';
import { Badge, Body, Button, Card, ErrorNote, Input, Label, Loading, Row, Screen } from '../components/ui';
import { approvalLabel, approvalTone } from '../components/AssetCard';
import { radius, spacing, type, useColors } from '../theme';
import type { StackProps } from '../navigation/types';

type Loaded = { detail: AssetDetail | null; item: AssetListItem };

export function AssetScreen({ route, navigation }: StackProps<'Asset'>) {
  const c = useColors();
  const me = useAuthed();
  const { online, editOffline } = useSync();
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [tags, setTags] = useState('');
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [link, setLink] = useState<ShareLinkItem | null>(null);
  const [sharing, setSharing] = useState(false);
  const canEdit = me.role !== 'viewer';

  const load = async () => {
    setError(null);
    try {
      const detail = await api.get<AssetDetail>(`/assets/${route.params.id}`);
      await localDb.cacheAssets(me.workspaceId, [detail]);
      setData({ detail, item: detail });
      setName(detail.name);
      setTags(detail.tags.join(', '));
    } catch (err) {
      const cached = (await localDb.cachedAssets(me.workspaceId, { limit: 1000 })).find((a) => a.id === route.params.id);
      if (cached) {
        setData({ detail: null, item: cached });
        setName(cached.name);
        setTags(cached.tags.join(', '));
      } else setError((err as Error).message);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.params.id, online]);
  useEffect(() => {
    if (data) navigation.setOptions({ title: data.item.name });
  }, [data, navigation]);

  if (error) return <Screen><ErrorNote message={error} onRetry={load} /></Screen>;
  if (!data) return <Screen><Loading /></Screen>;
  const a = data.item;
  const preview = absoluteUrl(a.previews.lg ?? a.previews.md ?? a.previews.sm);
  const dirty = name.trim() !== a.name || parseTags(tags).join(',') !== a.tags.join(',');

  const save = async () => {
    setSaving(true);
    setNote(null);
    const changes = { name: name.trim(), tags: parseTags(tags) };
    const outcome = await editOffline(a.id, a.version_number, changes);
    setSaving(false);
    if (outcome === 'applied') {
      setNote('Saved.');
      void load();
    } else if (outcome === 'queued') {
      setNote('Saved on this device. It will sync when you are back online.');
      const local = { ...a, ...changes };
      await localDb.cacheAssets(me.workspaceId, [local]);
      setData({ ...data, item: local });
    } else if (outcome === 'conflict') {
      setNote('Someone changed this file while you were editing. The latest version is shown now.');
      void load();
    } else setNote('That change could not be saved.');
  };

  const shareLink = async () => {
    setSharing(true);
    setNote(null);
    try {
      const created = link ?? (await api.send<ShareLinkItem>('POST', '/share', { asset_id: a.id, permission: 'view', expires_in: '7d', is_whatsapp: true }));
      setLink(created);
      if (Platform.OS === 'web') {
        const nav = globalThis.navigator as Navigator & { share?: (d: { title: string; url: string }) => Promise<void> };
        if (nav?.share) await nav.share({ title: a.name, url: created.url }).catch(() => undefined);
        else await nav?.clipboard?.writeText(created.url).catch(() => undefined);
      } else {
        await Share.share({ message: `${a.name}: ${created.url}`, url: created.url });
      }
    } catch (err) {
      setNote((err as Error).message);
    } finally {
      setSharing(false);
    }
  };

  const download = async () => {
    try {
      const res = await api.get<{ url: string }>(`/assets/${a.id}/presign`);
      const url = absoluteUrl(res.url);
      if (url) await Linking.openURL(url);
    } catch (err) {
      setNote((err as Error).message);
    }
  };

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ gap: spacing.lg, paddingBottom: spacing.section }}>
        <View style={{ width: '100%', aspectRatio: 4 / 3, maxHeight: 520, backgroundColor: c.surface2, borderRadius: radius.card, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}>
          {preview || a.blur_hash ? (
            <Image source={preview ? { uri: preview } : undefined} placeholder={a.blur_hash ? { blurhash: a.blur_hash } : undefined} contentFit="contain" transition={250} style={{ width: '100%', height: '100%' }} accessibilityLabel={`Preview of ${a.name}`} />
          ) : (
            <Text style={[type.mono, { color: c.text3 }]}>{(a.extension ?? 'file').toUpperCase()}</Text>
          )}
        </View>

        <Row style={{ flexWrap: 'wrap' }}>
          <Badge tone={approvalTone(a.approval_status)}>{approvalLabel(a.approval_status)}</Badge>
          <Badge>v{a.version_number}</Badge>
          <Badge>{formatBytes(a.size_bytes)}</Badge>
          {a.status !== 'ready' ? <Badge tone={a.status === 'failed' ? 'danger' : 'info'}>{a.status}</Badge> : null}
        </Row>

        {note ? <Card><Body>{note}</Body></Card> : null}

        <Row>
          <Button title="Share link" onPress={shareLink} busy={sharing} disabled={!online || !canEdit} style={{ flex: 1 }} />
          <Button title="Download" kind="secondary" onPress={download} disabled={!online} style={{ flex: 1 }} />
        </Row>
        {link ? (
          <Card>
            <Label>Share link (7 days)</Label>
            <Text selectable style={[type.mono, { color: c.text }]}>{link.url}</Text>
          </Card>
        ) : null}

        <Card>
          <Label>Details</Label>
          <Input label="Name" value={name} onChangeText={setName} editable={canEdit} />
          <Input label="Tags (comma separated)" value={tags} onChangeText={setTags} editable={canEdit} autoCapitalize="none" />
          {canEdit ? <Button title={online ? 'Save changes' : 'Save offline'} onPress={save} busy={saving} disabled={!dirty || !name.trim()} /> : null}
        </Card>

        <Card>
          <Label>Info</Label>
          <Body muted>Uploaded by {a.uploaded_by.name} · {timeAgo(a.created_at)}</Body>
          {data.detail?.collection ? <Body muted>Folder: {data.detail.collection.path}</Body> : null}
          {data.detail?.versions?.length ? (
            <View style={{ marginTop: spacing.sm }}>
              {data.detail.versions.map((v) => (
                <Text key={v.version_number} style={[type.monoSm, { color: c.text3 }]}>
                  v{v.version_number} · {formatBytes(v.size_bytes)} · {timeAgo(v.created_at)}
                  {v.note ? ` · ${v.note}` : ''}
                </Text>
              ))}
            </View>
          ) : null}
          {!data.detail ? <Body muted>Offline copy. Connect to see versions and download.</Body> : null}
        </Card>
      </ScrollView>
    </Screen>
  );
}
