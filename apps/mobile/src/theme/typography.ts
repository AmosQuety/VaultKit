import { Platform } from 'react-native';

/** Font family names registered in App.tsx via @expo-google-fonts. */
export const fonts = {
  light: 'Sora_300Light',
  regular: 'Sora_400Regular',
  medium: 'Sora_500Medium',
  semibold: 'Sora_600SemiBold',
  mono: 'IBMPlexMono_400Regular',
  monoMedium: 'IBMPlexMono_500Medium'
} as const;

export const type = {
  display: { fontFamily: fonts.semibold, fontSize: 28, lineHeight: 34, letterSpacing: -0.5 },
  title: { fontFamily: fonts.medium, fontSize: 18, lineHeight: 23 },
  heading: { fontFamily: fonts.medium, fontSize: 15, lineHeight: 21 },
  body: { fontFamily: fonts.regular, fontSize: 13, lineHeight: 21 },
  small: { fontFamily: fonts.regular, fontSize: 11, lineHeight: 16 },
  label: { fontFamily: fonts.mono, fontSize: 10, lineHeight: 14, letterSpacing: 0.8, textTransform: 'uppercase' as const },
  mono: { fontFamily: fonts.mono, fontSize: 12, lineHeight: 18 },
  monoSm: { fontFamily: fonts.mono, fontSize: 10, lineHeight: 14 }
};

export const isWeb = Platform.OS === 'web';
