import type { NativeStackScreenProps } from '@react-navigation/native-stack';

export type RootStackParams = {
  Tabs: undefined;
  Collection: { id: string; name: string };
  Asset: { id: string; name?: string };
};

export type TabParams = {
  Home: undefined;
  Files: undefined;
  Upload: { collectionId?: string | null; collectionName?: string } | undefined;
  Inbox: undefined;
  Settings: undefined;
};

export type StackProps<K extends keyof RootStackParams> = NativeStackScreenProps<RootStackParams, K>;
