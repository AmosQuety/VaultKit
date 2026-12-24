import { StatusBar } from 'expo-status-bar';
import { View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useFonts, Sora_300Light, Sora_400Regular, Sora_500Medium, Sora_600SemiBold } from '@expo-google-fonts/sora';
import { IBMPlexMono_400Regular, IBMPlexMono_500Medium } from '@expo-google-fonts/ibm-plex-mono';
import { SessionProvider } from './src/state/session';
import { SyncProvider } from './src/state/sync';
import { RootNavigator } from './src/navigation/RootNavigator';
import { useColors } from './src/theme';

export default function App() {
  const c = useColors();
  const [loaded, failed] = useFonts({ Sora_300Light, Sora_400Regular, Sora_500Medium, Sora_600SemiBold, IBMPlexMono_400Regular, IBMPlexMono_500Medium });
  // If the fonts fail to load (offline first run), carry on with the system font.
  if (!loaded && !failed) return <View style={{ flex: 1, backgroundColor: c.bg }} />;
  return (
    <SafeAreaProvider>
      <SessionProvider>
        <SyncProvider>
          <StatusBar style="auto" />
          <RootNavigator />
        </SyncProvider>
      </SessionProvider>
    </SafeAreaProvider>
  );
}
