import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, ApiError, setSessionExpiredHandler, API_BASE } from './api';

export interface Session {
  user: { id: string; email: string; name: string | null };
  member: { id: string; role: 'admin' | 'editor' | 'viewer'; display_name: string | null; avatar_url: string | null };
  workspace: { id: string; name: string; slug: string; plan: string; logo_url: string | null };
  scopes: string[];
  workspaces: { id: string; name: string; slug: string; role: string }[];
}

interface SessionState {
  session: Session | null;
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;
  signOut: () => Promise<void>;
  can: (scope: string) => boolean;
  isRole: (...roles: Session['member']['role'][]) => boolean;
}

const SessionContext = createContext<SessionState | null>(null);
export const LAST_WORKSPACE_KEY = 'vaultkit:last-workspace';

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const s = await api<Session>('/auth/me');
      setSession(s);
      setError(null);
      localStorage.setItem(LAST_WORKSPACE_KEY, s.workspace.slug);
    } catch (err) {
      setSession(null);
      setError(err instanceof ApiError && err.status !== 401 ? err.message : null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setSessionExpiredHandler(() => setSession(null));
    void reload();
    return () => setSessionExpiredHandler(null);
  }, [reload]);

  const signOut = useCallback(async () => {
    await fetch(`${API_BASE}/auth/logout`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => undefined);
    setSession(null);
  }, []);

  const value = useMemo<SessionState>(
    () => ({
      session,
      loading,
      error,
      reload,
      signOut,
      can: (scope) => Boolean(session?.scopes.includes(scope)),
      isRole: (...roles) => Boolean(session && roles.includes(session.member.role))
    }),
    [session, loading, error, reload, signOut]
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionState {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside SessionProvider');
  return ctx;
}

/** Session that is known to be signed in (use inside the authenticated shell). */
export function useAuthed(): SessionState & { session: Session } {
  const ctx = useSession();
  if (!ctx.session) throw new Error('Not signed in');
  return ctx as SessionState & { session: Session };
}
