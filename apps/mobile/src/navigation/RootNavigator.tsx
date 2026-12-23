import { Text } from 'react-native';
import { DarkTheme, DefaultTheme, NavigationContainer, type LinkingOptions } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useColorScheme } from 'react-native';
import * as Linking from 'expo-linking';
import { useSession } from '../state/session';
import { useSync } from '../state/sync';
import { Loading, Screen } from '../components/ui';
import { SyncBar } from '../components/SyncBar';
import { fonts, useColors } from '../theme';
import { LoginScreen } from '../screens/LoginScreen';
import { HomeScreen } from '../screens/HomeScreen';
import { FilesScreen } from '../screens/FilesScreen';
import { UploadScreen } from '../screens/UploadScreen';
import { InboxScreen } from '../screens/InboxScreen';
import { SettingsScreen } from '../screens/SettingsScreen';
import { CollectionScreen } from '../screens/CollectionScreen';
import { AssetScreen } from '../screens/AssetScreen';
import type { RootStackParams, TabParams } from './types';

const Stack = createNativeStackNavigator<RootStackParams>();
const Tabs = createBottomTabNavigator<TabParams>();

const ICONS: Record<keyof TabParams, string> = { Home: '⌂', Files: '▦', Upload: '↑', Inbox: '✉', Settings: '⚙' };

function TabsScreen() {
  const c = useColors();
  const { queue } = useSync();
  const waiting = queue.filter((q) => q.status === 'queued' || q.status === 'uploading').length;
  return (
    <Tabs.Navigator
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarActiveTintColor: c.accent,
        tabBarInactiveTintColor: c.text3,
        tabBarStyle: { backgroundColor: c.surface, borderTopColor: c.border },
        tabBarLabelStyle: { fontFamily: fonts.medium, fontSize: 11 },
        tabBarIcon: ({ color }) => <Text style={{ color, fontSize: 18 }}>{ICONS[route.name]}</Text>
      })}
    >
      <Tabs.Screen name="Home" component={HomeScreen} />
      <Tabs.Screen name="Files" component={FilesScreen} />
      <Tabs.Screen name="Upload" component={UploadScreen} options={{ tabBarBadge: waiting || undefined }} />
      <Tabs.Screen name="Inbox" component={InboxScreen} />
      <Tabs.Screen name="Settings" component={SettingsScreen} />
    </Tabs.Navigator>
  );
}

const linking: LinkingOptions<RootStackParams> = {
  prefixes: [Linking.createURL('/'), 'vaultkit://'],
  config: {
    screens: {
      Tabs: { screens: { Home: '', Files: 'files', Upload: 'upload', Inbox: 'inbox', Settings: 'settings' } },
      Collection: 'collections/:id',
      Asset: 'assets/:id'
    }
  }
};

export function RootNavigator() {
  const c = useColors();
  const scheme = useColorScheme();
  const { session, loading } = useSession();
  const base = scheme === 'light' ? DefaultTheme : DarkTheme;
  const theme = { ...base, colors: { ...base.colors, background: c.bg, card: c.surface, text: c.text, border: c.border, primary: c.accent } };
  if (loading) return <Screen><Loading /></Screen>;
  if (!session) return <LoginScreen />;
  return (
    <NavigationContainer theme={theme} linking={linking} documentTitle={{ formatter: (opts, route) => `${opts?.title ?? route?.name ?? 'VaultKit'} · VaultKit` }}>
      <SyncBar />
      <Stack.Navigator screenOptions={{ headerStyle: { backgroundColor: c.surface }, headerTintColor: c.text, headerTitleStyle: { fontFamily: fonts.medium } }}>
        <Stack.Screen name="Tabs" component={TabsScreen} options={{ headerShown: false, title: session.workspaceName }} />
        <Stack.Screen name="Collection" component={CollectionScreen} options={({ route }) => ({ title: route.params.name ?? 'Folder' })} />
        <Stack.Screen name="Asset" component={AssetScreen} options={({ route }) => ({ title: route.params.name ?? 'File' })} />
      </Stack.Navigator>
    </NavigationContainer>
  );
}
