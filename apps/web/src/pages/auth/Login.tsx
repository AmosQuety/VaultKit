import { useEffect, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { API_BASE, publicApi, errorMessage } from '../../lib/api';
import { LAST_WORKSPACE_KEY, useSession } from '../../lib/session';
import { Button, Card, ErrorBanner, Field, Input } from '../../components/ui';

export function LoginPage() {
  const [params] = useSearchParams();
  const { session } = useSession();
  const [slug, setSlug] = useState(params.get('workspace') ?? localStorage.getItem(LAST_WORKSPACE_KEY) ?? '');
  const [name, setName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const returnTo = params.get('return_to') ?? '/';

  useEffect(() => {
    setName(null);
    const s = slug.trim().toLowerCase();
    if (s.length < 3) return;
    const t = setTimeout(() => {
      publicApi<{ name: string }>(`/auth/workspaces/${encodeURIComponent(s)}`)
        .then((w) => setName(w.name))
        .catch(() => setName(null));
    }, 300);
    return () => clearTimeout(t);
  }, [slug]);

  if (session) return <Navigate to={returnTo} replace />;

  async function start() {
    const s = slug.trim().toLowerCase();
    if (!s) return setError('Enter your workspace name to continue.');
    setBusy(true);
    setError(null);
    try {
      await publicApi(`/auth/workspaces/${encodeURIComponent(s)}`);
      localStorage.setItem(LAST_WORKSPACE_KEY, s);
      window.location.assign(`${API_BASE}/auth/login?workspace=${encodeURIComponent(s)}&return_to=${encodeURIComponent(returnTo)}`);
    } catch (err) {
      setError(errorMessage(err) === 'Workspace not found' ? `There is no workspace called "${s}".` : errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <div className="center-page">
      <Card className="auth-card stack">
        <div>
          <h1 className="t-display">VaultKit</h1>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            Sign in to your team's workspace.
          </p>
        </div>
        <ErrorBanner message={error ?? (params.get('error') ? params.get('error') : null)} />
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void start();
          }}
        >
          <Field label="Workspace" hint={name ? `Signing in to ${name}` : 'The short name in your workspace address, like agency-alpha'}>
            <Input value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="agency-alpha" autoFocus autoCapitalize="none" autoComplete="organization" />
          </Field>
          <Button type="submit" loading={busy}>
            Continue with AuthHub
          </Button>
        </form>
        <p className="t-small">
          New team? <Link to="/signup">Create a workspace</Link>
        </p>
      </Card>
    </div>
  );
}
