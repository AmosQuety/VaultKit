import { useState } from 'react';
import { Link } from 'react-router-dom';
import { publicApi, errorMessage, ApiError } from '../../lib/api';
import { Button, Card, ErrorBanner, Field, Input } from '../../components/ui';

interface Created {
  workspace: { name: string; slug: string };
  login_url: string;
}

/**
 * Phase 1 sign-up: the team first creates a tenant and OAuth client in the AuthHub
 * dashboard, then pastes their ids here. VaultKit checks them with AuthHub.
 */
export function CreateWorkspacePage() {
  const [form, setForm] = useState({ name: '', slug: '', email: '', password: '', authhub_tenant_id: '', authhub_client_id: '', authhub_client_secret: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      setCreated(await publicApi<Created>('/workspaces', { method: 'POST', body: form }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (created) {
    return (
      <div className="center-page">
        <Card className="auth-card stack">
          <h1 className="t-title">{created.workspace.name} is ready</h1>
          <p className="muted">Sign in with the email and password you just chose.</p>
          <Link className="btn btn-primary" to={`/login?workspace=${created.workspace.slug}`}>
            Sign in
          </Link>
        </Card>
      </div>
    );
  }

  return (
    <div className="center-page">
      <Card className="stack" style={{ width: 'min(520px, 100%)' }}>
        <div>
          <h1 className="t-title">Create a workspace</h1>
          <p className="t-small">First create a tenant and an OAuth client in the AuthHub dashboard, with {window.location.origin}/auth/callback as its redirect URL.</p>
        </div>
        <ErrorBanner message={error} />
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Field label="Workspace name">
            <Input required value={form.name} onChange={set('name')} placeholder="Agency Alpha" />
          </Field>
          <Field label="Short name" hint="Lowercase letters, numbers and dashes">
            <Input required value={form.slug} onChange={(e) => setForm((f) => ({ ...f, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-') }))} placeholder="agency-alpha" />
          </Field>
          <Field label="Your email">
            <Input required type="email" value={form.email} onChange={set('email')} autoComplete="email" />
          </Field>
          <Field label="Choose a password" hint="At least 8 characters. Your AuthHub account uses it.">
            <Input required type="password" minLength={8} value={form.password} onChange={set('password')} autoComplete="new-password" />
          </Field>
          <Field label="AuthHub tenant id">
            <Input required value={form.authhub_tenant_id} onChange={set('authhub_tenant_id')} />
          </Field>
          <Field label="AuthHub client id">
            <Input required value={form.authhub_client_id} onChange={set('authhub_client_id')} />
          </Field>
          <Field label="AuthHub client secret" hint="Stored encrypted on the server and never shown again">
            <Input required type="password" value={form.authhub_client_secret} onChange={set('authhub_client_secret')} autoComplete="off" />
          </Field>
          <Button type="submit" loading={busy}>
            Create workspace
          </Button>
        </form>
        <p className="t-small">
          Already have one? <Link to="/login">Sign in</Link>
        </p>
      </Card>
    </div>
  );
}
