import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { radius, spacing, type, useColors } from '../theme';

export function Screen({ children, padded = true }: { children: ReactNode; padded?: boolean }) {
  const c = useColors();
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'left', 'right']}>
      <View style={{ flex: 1, padding: padded ? spacing.lg : 0, width: '100%', maxWidth: 960, alignSelf: 'center' }}>{children}</View>
    </SafeAreaView>
  );
}

export function Title({ children, sub }: { children: ReactNode; sub?: ReactNode }) {
  const c = useColors();
  return (
    <View style={{ marginBottom: spacing.lg }}>
      <Text style={[type.display, { color: c.text }]} accessibilityRole="header">
        {children}
      </Text>
      {sub ? <Text style={[type.body, { color: c.text2, marginTop: spacing.tight }]}>{sub}</Text> : null}
    </View>
  );
}

export function Label({ children }: { children: ReactNode }) {
  const c = useColors();
  return <Text style={[type.label, { color: c.text3, marginBottom: spacing.sm }]}>{children}</Text>;
}

export function Body({ children, muted, style }: { children: ReactNode; muted?: boolean; style?: object }) {
  const c = useColors();
  return <Text style={[type.body, { color: muted ? c.text2 : c.text }, style]}>{children}</Text>;
}

export function Card({ children, style, onPress, label }: { children: ReactNode; style?: StyleProp<ViewStyle>; onPress?: () => void; label?: string }) {
  const c = useColors();
  const base = [{ backgroundColor: c.surface, borderColor: c.border, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.card, padding: spacing.card }, style];
  if (!onPress) return <View style={base}>{children}</View>;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => [base, pressed && { opacity: 0.8 }]}>
      {children}
    </Pressable>
  );
}

type ButtonKind = 'primary' | 'secondary' | 'danger' | 'ghost';
export function Button({ title, onPress, kind = 'primary', disabled, busy, style }: { title: string; onPress: () => void; kind?: ButtonKind; disabled?: boolean; busy?: boolean; style?: StyleProp<ViewStyle> }) {
  const c = useColors();
  const bg = { primary: c.accent, secondary: c.surface2, danger: c.dangerDim, ghost: 'transparent' }[kind];
  const fg = { primary: '#ffffff', secondary: c.text, danger: c.danger, ghost: c.text2 }[kind];
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy}
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || busy, busy }}
      style={({ pressed }) => [
        { backgroundColor: bg, borderRadius: radius.button, paddingVertical: 11, paddingHorizontal: spacing.lg, alignItems: 'center', justifyContent: 'center', minHeight: 44, opacity: disabled ? 0.5 : pressed ? 0.85 : 1 },
        kind === 'secondary' && { borderWidth: StyleSheet.hairlineWidth, borderColor: c.border2 },
        style
      ]}
    >
      {busy ? <ActivityIndicator color={fg} /> : <Text style={[type.heading, { color: fg, fontSize: 14 }]}>{title}</Text>}
    </Pressable>
  );
}

export function Input(props: TextInputProps & { label?: string }) {
  const c = useColors();
  const { label, style, ...rest } = props;
  return (
    <View style={{ marginBottom: spacing.md }}>
      {label ? <Label>{label}</Label> : null}
      <TextInput
        placeholderTextColor={c.text3}
        accessibilityLabel={label ?? props.placeholder}
        {...rest}
        style={[type.body, { color: c.text, backgroundColor: c.surface2, borderRadius: radius.button, borderWidth: StyleSheet.hairlineWidth, borderColor: c.border2, paddingHorizontal: spacing.md, paddingVertical: 10, minHeight: 44 }, style]}
      />
    </View>
  );
}

export type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'accent';
export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: BadgeTone }) {
  const c = useColors();
  const map = {
    neutral: [c.surface3, c.text2],
    success: [c.successDim, c.success],
    warning: [c.warningDim, c.warning],
    danger: [c.dangerDim, c.danger],
    info: [c.infoDim, c.info],
    accent: [c.accentDim, c.accent]
  } as const;
  const [bg, fg] = map[tone];
  return (
    <View style={{ backgroundColor: bg, borderRadius: radius.badge, paddingHorizontal: spacing.xs, paddingVertical: 2, alignSelf: 'flex-start' }}>
      <Text style={[type.monoSm, { color: fg }]}>{children}</Text>
    </View>
  );
}

export function Empty({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  const c = useColors();
  return (
    <View style={{ alignItems: 'center', padding: spacing.section, gap: spacing.sm }}>
      <Text style={[type.heading, { color: c.text }]}>{title}</Text>
      {body ? <Text style={[type.body, { color: c.text2, textAlign: 'center' }]}>{body}</Text> : null}
      {action}
    </View>
  );
}

export function Loading() {
  const c = useColors();
  return (
    <View style={{ padding: spacing.section, alignItems: 'center' }}>
      <ActivityIndicator color={c.accent} />
    </View>
  );
}

export function ErrorNote({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const c = useColors();
  return (
    <View style={{ backgroundColor: c.dangerDim, borderRadius: radius.card, padding: spacing.md, marginBottom: spacing.md, gap: spacing.sm }} accessibilityRole="alert">
      <Text style={[type.body, { color: c.danger }]}>{message}</Text>
      {onRetry ? <Button title="Try again" kind="secondary" onPress={onRetry} /> : null}
    </View>
  );
}

export function Row({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }, style]}>{children}</View>;
}
