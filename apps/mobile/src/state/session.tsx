import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import * as Linking from 'expo-linking';
import type { StoredSession } from '../core/api';
import { tokenStore } from '../platform/tokens';
import { api, localDb, onSessionExpired } from './services';

WebBrowser.maybeCompleteAuthSession();

interface CallbackResponse {
  user: { id: string; email: string; name: string | null };
  member: { id: string; role: StoredSession['role']; display_name: string | null };
  workspace: { id: string; name: string; slug: string; plan: string };
  access_token: string;
  refresh_token: string | null;
}

interface SessionValue {
  session: StoredSession | null;
  loading: boolean;
  error: string | null;
  signIn(workspaceSlug: string): Promise<void>;
  signOut(): Promise<void>;
}

const Ctx = createContext<SessionValue | null>(null);
const PENDING_KEY = 'vaultkit.pendingLogin';

/** Where AuthHub sends the user back. The API only accepts redirect URIs on its allowlist. */
export function redirectUri(): string {
  if (Platform.OS === 'web') return `${globalThis.location.origin}/auth/callback`;
  return Linking.createURL('auth/callback', { scheme: 'vaultkit' });
}

async function finishSignIn(code: string, state: string): Promise<StoredSession> {
  const data = await api.send<CallbackResponse>('POST', '/auth/callback', { code, state });
  const session: StoredSession = {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    workspaceId: data.workspace.id,
    workspaceSlug: data.workspace.slug,
    workspaceName: data.workspace.name,
    memberId: data.member.id,
    role: data.member.role,
    email: data.user.email,
    name: data.member.display_name ?? data.user.name
  };
  await tokenStore.set(session);
  return session;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<StoredSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      await localDb.init().catch(() => undefined);
      // Web build: AuthHub redirects the whole page back to /auth/callback?code=&state=.
      if (Platform.OS === 'web' && globalThis.location?.pathname === '/auth/callback') {
        const params = new URLSearchParams(globalThis.location.search);
        const code = params.get('code');
        const state = params.get('state');
        globalThis.history?.replaceState(null, '', '/');
        if (params.get('error')) setError(params.get('error_description') ?? 'Sign-in was cancelled.');
        else if (code && state && globalThis.sessionStorage?.getItem(PENDING_KEY) === state) {
          globalThis.sessionStorage.removeItem(PENDING_KEY);
          try {
            const s = await finishSignIn(code, state);
            if (alive) setSession(s);
          } catch (err) {
            if (alive) setError((err as Error).message);
          }
          if (alive) setLoading(false);
          return;
        }
      }
      const stored = await tokenStore.get();
      if (alive) {
        setSession(stored);
        setLoading(false);
      }
    })();
    const off = onSessionExpired(() => {
      setSession(null);
      setError('Your session ended. Sign in again.');
    });
    return () => {
      alive = false;
      off();
    };
  }, []);

  const signIn = useCallback(async (workspaceSlug: string) => {
    setError(null);
    const slug = workspaceSlug.trim().toLowerCase();
    if (!slug) {
      setError('Enter your workspace name.');
      return;
    }
    const uri = redirectUri();
    try {
      const start = await api.get<{ authorize_url: string; state: string }>(
        `/auth/login?workspace=${encodeURIComponent(slug)}&platform=mobile&format=json&redirect_uri=${encodeURIComponent(uri)}`
      );
      if (Platform.OS === 'web') {
        globalThis.sessionStorage?.setItem(PENDING_KEY, start.state);
        globalThis.location.assign(start.authorize_url);
        return;
      }
      const result = await WebBrowser.openAuthSessionAsync(start.authorize_url, uri);
      if (result.type !== 'success') {
        setError('Sign-in was cancelled.');
        return;
      }
      const params = Linking.parse(result.url).queryParams ?? {};
      if (params.error) {
        setError(String(params.error_description ?? params.error));
        return;
      }
      if (params.state !== start.state || typeof params.code !== 'string') {
        setError('The sign-in response did not match. Try again.');
        return;
      }
      setSession(await finishSignIn(params.code, start.state));
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  const signOut = useCallback(async () => {
    const current = await tokenStore.get();
    if (current?.refreshToken) await api.send('POST', '/auth/logout', { refresh_token: current.refreshToken }).catch(() => undefined);
    await tokenStore.clear();
    await localDb.clear().catch(() => undefined);
    setSession(null);
  }, []);

  const value = useMemo(() => ({ session, loading, error, signIn, signOut }), [session, loading, error, signIn, signOut]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession outside SessionProvider');
  return v;
}

/** For screens that only render when signed in. */
export function useAuthed(): StoredSession & { signOut(): Promise<void> } {
  const { session, signOut } = useSession();
  if (!session) throw new Error('Not signed in');
  return { ...session, signOut };
}
