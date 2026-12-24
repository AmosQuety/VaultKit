import { Image } from 'expo-image';
import { Pressable, Text, View } from 'react-native';
import type { AssetListItem } from '@vaultkit/shared';
import { absoluteUrl } from '../config';
import { formatBytes } from '../lib/format';
import { radius, spacing, type, useColors } from '../theme';
import { Badge, type BadgeTone } from './ui';

export function approvalTone(status: string): BadgeTone {
  return status === 'approved' ? 'success' : status === 'pending' ? 'warning' : status === 'changes_requested' || status === 'rejected' ? 'danger' : 'neutral';
}

export function approvalLabel(status: string): string {
  return { approved: 'Approved', pending: 'Waiting for approval', changes_requested: 'Changes asked', rejected: 'Rejected' }[status] ?? 'No review';
}

/** One file tile. The blur-hash shows instantly while the 400 px preview loads (FR4). */
export function AssetCard({ asset, onPress, width }: { asset: AssetListItem; onPress: () => void; width: number }) {
  const c = useColors();
  const preview = absoluteUrl(asset.previews.md ?? asset.previews.sm);
  const ext = (asset.extension ?? asset.name.split('.').pop() ?? 'file').toUpperCase().slice(0, 5);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${asset.name}, ${formatBytes(asset.size_bytes)}`}
      style={({ pressed }) => ({ width, opacity: pressed ? 0.85 : 1, backgroundColor: c.surface, borderRadius: radius.card, borderWidth: 1, borderColor: c.border, overflow: 'hidden' })}
    >
      <View style={{ width: '100%', aspectRatio: 1, backgroundColor: c.surface2, alignItems: 'center', justifyContent: 'center' }}>
        {preview || asset.blur_hash ? (
          <Image source={preview ? { uri: preview } : undefined} placeholder={asset.blur_hash ? { blurhash: asset.blur_hash } : undefined} contentFit="cover" transition={200} style={{ width: '100%', height: '100%' }} />
        ) : (
          <Text style={[type.mono, { color: c.text3 }]}>{ext}</Text>
        )}
        {asset.status === 'processing' ? (
          <View style={{ position: 'absolute', top: spacing.xs, left: spacing.xs }}>
            <Badge tone="info">Processing</Badge>
          </View>
        ) : null}
      </View>
      <View style={{ padding: spacing.sm, gap: spacing.tight }}>
        <Text numberOfLines={1} style={[type.body, { color: c.text }]}>
          {asset.name}
        </Text>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text style={[type.monoSm, { color: c.text3 }]}>{formatBytes(asset.size_bytes)}</Text>
          {asset.approval_status !== 'none' ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: { success: c.success, warning: c.warning, danger: c.danger }[approvalTone(asset.approval_status) as 'success'] ?? c.text3 }} /> : null}
        </View>
      </View>
    </Pressable>
  );
}
