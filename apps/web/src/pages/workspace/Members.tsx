import { useState } from 'react';
import type { InviteItem, MemberItem } from '@vaultkit/shared';
import { api, errorMessage } from '../../lib/api';
import { useAsync } from '../../lib/useAsync';
import { useAuthed } from '../../lib/session';
import { when } from '../../lib/format';
import { useToast } from '../../components/ui/toast';
import { Button, Card, ErrorBanner, Field, Input, Select, Spinner } from '../../components/ui';

export function MembersPage() {
  const { session, isRole } = useAuthed();
  const toast = useToast();
  const wsId = session.workspace.id;
  const admin = isRole('admin');
  const members = useAsync(() => api<MemberItem[]>(`/workspaces/${wsId}/members`), [wsId]);
  const invites = useAsync(() => (admin ? api<InviteItem[]>(`/workspaces/${wsId}/invites`) : Promise.resolve([])), [wsId, admin]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('editor');
  const [busy, setBusy] = useState(false);
  const [joinUrl, setJoinUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function invite() {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ join_url: string; email: string }>(`/workspaces/${wsId}/members/invite`, { method: 'POST', body: { email, role } });
      setJoinUrl(res.join_url);
      setEmail('');
      void invites.reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function act(fn: () => Promise<unknown>) {
    try {
      await fn();
      void members.reload();
      void invites.reload();
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  }

  return (
    <>
      <div className="page-header">
        <div>
          <div className="t-label">Team</div>
          <h1 className="t-display">Members</h1>
        </div>
      </div>
      {admin ? (
        <Card className="stack">
          <span className="t-label">Invite someone</span>
          <ErrorBanner message={error} />
          <form
            className="row wrap"
            onSubmit={(e) => {
              e.preventDefault();
              void invite();
            }}
          >
            <Input className="grow" style={{ minWidth: 220 }} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="designer@agency.co" aria-label="Email" />
            <Select style={{ width: 130 }} value={role} onChange={(e) => setRole(e.target.value)} aria-label="Role">
              <option value="viewer">Viewer</option>
              <option value="editor">Editor</option>
              <option value="admin">Admin</option>
            </Select>
            <Button type="submit" loading={busy}>
              Invite
            </Button>
          </form>
          {joinUrl ? (
            <Field label="Send them this sign-in link" hint="They sign in with AuthHub using the invited email. The invite lasts 7 days.">
              <Input readOnly value={joinUrl} onFocus={(e) => e.currentTarget.select()} />
            </Field>
          ) : null}
        </Card>
      ) : null}
      <ErrorBanner message={members.error} />
      {members.loading && !members.data ? <Spinner /> : null}
      <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
        <table className="table">
          <thead>
            <tr>
              <th>Member</th>
              <th>Role</th>
              <th>Joined</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {(members.data ?? []).map((m) => (
              <tr key={m.id}>
                <td>
                  <div>{m.display_name ?? m.email}</div>
                  <div className="t-mono-sm">{m.email}</div>
                </td>
                <td>
                  {admin && m.id !== session.member.id ? (
                    <Select value={m.role} style={{ width: 120 }} aria-label={`Role for ${m.email}`} onChange={(e) => act(() => api(`/workspaces/${wsId}/members/${m.id}`, { method: 'PATCH', body: { role: e.target.value } }))}>
                      <option value="viewer">Viewer</option>
                      <option value="editor">Editor</option>
                      <option value="admin">Admin</option>
                    </Select>
                  ) : (
                    <span className="t-mono">{m.role}</span>
                  )}
                </td>
                <td className="t-small">{when(m.joined_at ?? m.created_at)}</td>
                <td style={{ textAlign: 'right' }}>
                  {admin && m.id !== session.member.id ? (
                    <Button variant="danger" size="sm" onClick={() => window.confirm(`Remove ${m.email}?`) && act(() => api(`/workspaces/${wsId}/members/${m.id}`, { method: 'DELETE' }))}>
                      Remove
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
            {(invites.data ?? []).map((i) => (
              <tr key={i.id}>
                <td>
                  <div>{i.email}</div>
                  <div className="t-mono-sm">invited · expires {new Date(i.expires_at).toLocaleDateString()}</div>
                </td>
                <td className="t-mono">{i.role}</td>
                <td className="t-small">pending</td>
                <td style={{ textAlign: 'right' }}>
                  <Button variant="ghost" size="sm" onClick={() => act(() => api(`/workspaces/${wsId}/invites/${i.id}`, { method: 'DELETE' }))}>
                    Cancel invite
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
