import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { NotificationPreferences, WorkspaceDetail } from '@vaultkit/shared';
import { api, errorMessage } from '../../lib/api';
import { useAsync } from '../../lib/useAsync';
import { useAuthed } from '../../lib/session';
import { useToast } from '../../components/ui/toast';
import { StorageBar } from '../../components/workspace/StorageBar';
import { Button, Card, Field, Input, Select } from '../../components/ui';

const PREF_LABELS: Record<keyof NotificationPreferences, string> = {
  approval: 'A client approves or asks for changes',
  upload_ready: 'My uploads finish processing',
  share_accessed: 'Someone opens a link I shared (when I asked to be told)',
  quota_warning: 'Storage is nearly full',
  member_joined: 'Someone joins the workspace'
};

interface Webhook {
  id: string;
  url: string;
  events: string[];
  last_delivery_status: number | null;
}

export function SettingsPage() {
  const { session, isRole, reload, signOut } = useAuthed();
  const toast = useToast();
  const navigate = useNavigate();
  const admin = isRole('admin');
  const ws = useAsync(() => api<WorkspaceDetail>('/workspaces/current'), []);
  const prefs = useAsync(() => api<NotificationPreferences>('/notifications/preferences'), []);
  const hooks = useAsync(() => (admin ? api<Webhook[]>('/webhooks') : Promise.resolve([])), [admin]);
  const [name, setName] = useState('');
  const [hookUrl, setHookUrl] = useState('');
  const [hookEvent, setHookEvent] = useState('asset.approved');
  const [secret, setSecret] = useState<string | null>(null);
  const [confirm, setConfirm] = useState('');
  useEffect(() => setName(ws.data?.name ?? ''), [ws.data]);

  const attempt = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn();
      if (done) toast(done, 'success');
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  return (
    <>
      <div className="page-header">
        <div>
          <div className="t-label">Settings</div>
          <h1 className="t-display">Workspace settings</h1>
        </div>
      </div>
      <Card className="stack">
        <span className="t-label">Workspace</span>
        {ws.data ? <StorageBar used={ws.data.storage_used_bytes} quota={ws.data.storage_quota_bytes} /> : null}
        <p className="t-small" style={{ margin: 0 }}>
          Plan: {ws.data?.plan ?? '—'} · Address: {session.workspace.slug} · AuthHub client: <span className="t-mono-sm">{ws.data?.authhub_client_id}</span>
        </p>
        {admin ? (
          <form
            className="row wrap"
            onSubmit={(e) => {
              e.preventDefault();
              void attempt(async () => {
                await api(`/workspaces/${session.workspace.id}`, { method: 'PATCH', body: { name } });
                await reload();
              }, 'Saved');
            }}
          >
            <Input className="grow" value={name} onChange={(e) => setName(e.target.value)} aria-label="Workspace name" />
            <Button type="submit" variant="secondary">
              Rename
            </Button>
          </form>
        ) : null}
      </Card>

      <Card className="stack">
        <span className="t-label">Notify me when</span>
        {prefs.data
          ? (Object.keys(PREF_LABELS) as (keyof NotificationPreferences)[]).map((k) => (
              <label key={k} className="checkbox">
                <input
                  type="checkbox"
                  checked={prefs.data![k]}
                  onChange={(e) =>
                    attempt(async () => {
                      prefs.setData(await api<NotificationPreferences>('/notifications/preferences', { method: 'PUT', body: { [k]: e.target.checked } }));
                    })
                  }
                />
                {PREF_LABELS[k]}
              </label>
            ))
          : null}
      </Card>

      {admin ? (
        <Card className="stack">
          <span className="t-label">Webhooks</span>
          <p className="t-small" style={{ margin: 0 }}>
            VaultKit posts signed JSON (X-VaultKit-Signature) to these URLs, for example to update a CRM when a client approves.
          </p>
          {(hooks.data ?? []).map((h) => (
            <div key={h.id} className="row-between">
              <span className="t-mono truncate">
                {h.url} · {h.events.join(', ')} {h.last_delivery_status !== null ? `· last ${h.last_delivery_status}` : ''}
              </span>
              <Button variant="ghost" size="sm" onClick={() => attempt(async () => { await api(`/webhooks/${h.id}`, { method: 'DELETE' }); await hooks.reload(); })}>
                Remove
              </Button>
            </div>
          ))}
          <form
            className="row wrap"
            onSubmit={(e) => {
              e.preventDefault();
              void attempt(async () => {
                const created = await api<{ secret: string }>('/webhooks', { method: 'POST', body: { url: hookUrl, events: [hookEvent] } });
                setSecret(created.secret);
                setHookUrl('');
                await hooks.reload();
              });
            }}
          >
            <Input className="grow" type="url" required value={hookUrl} onChange={(e) => setHookUrl(e.target.value)} placeholder="https://example.com/vaultkit" aria-label="Webhook URL" />
            <Select style={{ width: 210 }} value={hookEvent} onChange={(e) => setHookEvent(e.target.value)} aria-label="Event">
              {['asset.approved', 'asset.revision_requested', 'asset.uploaded', 'member.joined', 'share_link.accessed'].map((ev) => (
                <option key={ev}>{ev}</option>
              ))}
            </Select>
            <Button type="submit" variant="secondary">
              Add webhook
            </Button>
          </form>
          {secret ? (
            <Field label="Signing secret (shown once)">
              <Input readOnly value={secret} onFocus={(e) => e.currentTarget.select()} />
            </Field>
          ) : null}
        </Card>
      ) : null}

      {admin ? (
        <Card className="stack" style={{ borderColor: 'rgba(248,113,113,0.25)' }}>
          <span className="t-label" style={{ color: 'var(--vk-danger)' }}>
            Danger zone
          </span>
          <p className="t-small" style={{ margin: 0 }}>
            Deleting the workspace signs everyone out and turns off every share link. Type {session.workspace.slug} to confirm.
          </p>
          <div className="row wrap">
            <Input className="grow" value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-label="Confirm workspace slug" />
            <Button
              variant="danger"
              disabled={confirm !== session.workspace.slug}
              onClick={() =>
                attempt(async () => {
                  await api(`/workspaces/${session.workspace.id}`, { method: 'DELETE', body: { confirm_slug: confirm } });
                  await signOut();
                  navigate('/login');
                })
              }
            >
              Delete workspace
            </Button>
          </div>
        </Card>
      ) : null}
    </>
  );
}
