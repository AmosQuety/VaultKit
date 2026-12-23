import { useState } from 'react';
import { FlatList, RefreshControl, View, type ListRenderItem } from 'react-native';
import type { AssetListItem } from '@vaultkit/shared';
import { spacing, useColors } from '../theme';
import { AssetCard } from './AssetCard';

/** Responsive grid: 2 columns on a phone, more on a tablet or a wide browser window. */
export function AssetGrid({ items, onOpen, header, footer, onEndReached, refreshing, onRefresh }: { items: AssetListItem[]; onOpen: (a: AssetListItem) => void; header?: React.ReactElement; footer?: React.ReactElement; onEndReached?: () => void; refreshing?: boolean; onRefresh?: () => void }) {
  const c = useColors();
  const [width, setWidth] = useState(360);
  const cols = Math.max(2, Math.min(6, Math.floor(width / 170)));
  const cell = Math.floor((width - spacing.md * (cols - 1)) / cols);
  const render: ListRenderItem<AssetListItem> = ({ item }) => <AssetCard asset={item} width={cell} onPress={() => onOpen(item)} />;
  return (
    <View style={{ flex: 1 }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <FlatList
        key={cols}
        data={items}
        numColumns={cols}
        keyExtractor={(a) => a.id}
        renderItem={render}
        columnWrapperStyle={{ gap: spacing.md }}
        contentContainerStyle={{ gap: spacing.md, paddingBottom: spacing.section }}
        ListHeaderComponent={header}
        ListFooterComponent={footer}
        onEndReached={onEndReached}
        onEndReachedThreshold={0.4}
        refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={c.accent} /> : undefined}
      />
    </View>
  );
}
