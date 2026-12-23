import { useColorScheme } from 'react-native';
import { palette, type Colors } from './colors';

export * from './colors';
export * from './spacing';
export * from './typography';

export function useColors(): Colors {
  return useColorScheme() === 'light' ? palette.light : palette.dark;
}
