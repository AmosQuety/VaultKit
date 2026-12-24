import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';

/**
 * Asks for notification permission and returns the Expo push token, or null when the
 * user says no, on the web build, or when the app has no EAS project id yet.
 */
export async function registerForPush(): Promise<string | null> {
  if (Platform.OS === 'web') return null;
  const settings = await Notifications.getPermissionsAsync();
  let granted = settings.granted;
  if (!granted) granted = (await Notifications.requestPermissionsAsync()).granted;
  if (!granted) return null;
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', { name: 'VaultKit', importance: Notifications.AndroidImportance.DEFAULT });
  }
  const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId ?? Constants.easConfig?.projectId;
  if (!projectId) return null;
  const token = await Notifications.getExpoPushTokenAsync({ projectId });
  return token.data;
}
