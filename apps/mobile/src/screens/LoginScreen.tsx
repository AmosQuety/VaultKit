import { useState } from 'react';
import { KeyboardAvoidingView, Platform, Text, View } from 'react-native';
import { useSession } from '../state/session';
import { Body, Button, ErrorNote, Input, Screen } from '../components/ui';
import { spacing, type, useColors } from '../theme';

/** Sign in through AuthHub. The workspace name picks which workspace's sign-in page opens. */
export function LoginScreen() {
  const c = useColors();
  const { signIn, error } = useSession();
  const [slug, setSlug] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    await signIn(slug);
    setBusy(false);
  };
  return (
    <Screen>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, justifyContent: 'center' }}>
        <View style={{ width: '100%', maxWidth: 420, alignSelf: 'center', gap: spacing.sm }}>
          <Text style={[type.display, { color: c.text }]}>
            Vault<Text style={{ color: c.accent }}>Kit</Text>
          </Text>
          <Body muted style={{ marginBottom: spacing.xl }}>
            Your team's files, previews and approvals. Works offline and syncs when you reconnect.
          </Body>
          {error ? <ErrorNote message={error} /> : null}
          <Input label="Workspace" placeholder="e.g. acme-studio" autoCapitalize="none" autoCorrect={false} value={slug} onChangeText={setSlug} onSubmitEditing={go} returnKeyType="go" />
          <Button title="Sign in" onPress={go} busy={busy} disabled={!slug.trim()} />
          <Body muted style={{ marginTop: spacing.md, fontSize: 11 }}>
            You sign in on your organisation's AuthHub page. VaultKit never sees your password.
          </Body>
        </View>
      </KeyboardAvoidingView>
    </Screen>
  );
}
