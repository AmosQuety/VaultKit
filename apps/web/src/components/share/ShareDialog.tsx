import { useState } from 'react';
import type { ShareLinkItem } from '@vaultkit/shared';
import { api, errorMessage } from '../../lib/api';
import { Button, ErrorBanner, Field, Input, Modal, Select } from '../ui';

export function ShareDialog({ open, onClose, assetId, collectionId, name }: { open: boolean; onClose: () => void; assetId?: string; collectionId?: string; name: string }) {
  const [permission, setPermission] = useState<'view' | 'download'>('view');
  const [expires, setExpires] = useState('7d');
  const [customDate, setCustomDate] = useState('');
  const [password, setPassword] = useState('');
  const [singleUse, setSingleUse] = useState(false);
  const [notify, setNotify] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<ShareLinkItem | null>(null);
  const [copied, setCopied] = useState(false);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const created = await api<ShareLinkItem>('/share', {
        method: 'POST',
        body: {
          ...(assetId ? { asset_id: assetId } : { collection_id: collectionId }),
          permission,
          expires_in: expires,
          ...(expires === 'custom' ? { expires_at: new Date(customDate).toISOString() } : {}),
          ...(password ? { password } : {}),
          single_use: singleUse,
          notify_on_access: notify,
          is_whatsapp: true
        }
      });
      setLink(created);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function close() {
    setLink(null);
    setPassword('');
    setCopied(false);
    onClose();
  }

  return (
    <Modal title={`Share ${name}`} open={open} onClose={close}>
      {link ? (
        <div className="stack">
          <Field label="Link">
            <Input readOnly value={link.url} onFocus={(e) => e.currentTarget.select()} />
          </Field>
          <div className="row wrap">
            <Button
              onClick={async () => {
                await navigator.clipboard?.writeText(link.url);
                setCopied(true);
              }}
            >
              {copied ? 'Copied' : 'Copy link'}
            </Button>
            <a className="btn btn-secondary" href={link.whatsapp_url} target="_blank" rel="noreferrer">
              Send on WhatsApp
            </a>
          </div>
          <p className="t-small">
            {link.expires_at ? `Expires ${new Date(link.expires_at).toLocaleString()}.` : 'Never expires.'} {link.password_protected ? 'Password protected.' : ''}{' '}
            {link.single_use ? 'Stops working after one download.' : ''}
          </p>
        </div>
      ) : (
        <div className="stack">
          <ErrorBanner message={error} />
          <Field label="Client can">
            <Select value={permission} onChange={(e) => setPermission(e.target.value as 'view' | 'download')}>
              <option value="view">View and approve</option>
              <option value="download">View, approve and download</option>
            </Select>
          </Field>
          <Field label="Link expires">
            <Select value={expires} onChange={(e) => setExpires(e.target.value)}>
              <option value="1h">In 1 hour</option>
              <option value="24h">In 24 hours</option>
              <option value="7d">In 7 days</option>
              <option value="custom">On a date</option>
              <option value="never">Never</option>
            </Select>
          </Field>
          {expires === 'custom' ? (
            <Field label="Expiry date">
              <Input type="datetime-local" value={customDate} onChange={(e) => setCustomDate(e.target.value)} />
            </Field>
          ) : null}
          <Field label="Password (optional)">
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" placeholder="Leave empty for no password" />
          </Field>
          {permission === 'download' ? (
            <label className="checkbox">
              <input type="checkbox" checked={singleUse} onChange={(e) => setSingleUse(e.target.checked)} /> Stop working after one download
            </label>
          ) : null}
          <label className="checkbox">
            <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> Tell me when someone opens it
          </label>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Button variant="secondary" onClick={close}>
              Cancel
            </Button>
            <Button onClick={create} loading={busy} disabled={expires === 'custom' && !customDate}>
              Create link
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
