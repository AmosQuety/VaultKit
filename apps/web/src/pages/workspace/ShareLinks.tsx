import { Link } from 'react-router-dom';
import type { ShareLinkItem } from '@vaultkit/shared';
import { api, errorMessage } from '../../lib/api';
import { useAsync } from '../../lib/useAsync';
import { useAuthed } from '../../lib/session';
import { useToast } from '../../components/ui/toast';
import { Badge, Button, Empty, ErrorBanner, Spinner } from '../../components/ui';

export function ShareLinksPage() {
  const { can } = useAuthed();
  const toast = useToast();
  const links = useAsync(() => api<ShareLinkItem[]>('/share'), []);
  return (
    <>
      <div className="page-header">
        <div>
          <div className="t-label">Sharing</div>
          <h1 className="t-display">Active share links</h1>
        </div>
      </div>
      <ErrorBanner message={links.error} />
      {links.loading && !links.data ? <Spinner /> : null}
      {links.data && links.data.length === 0 ? <Empty title="No active links">Open a file or folder and choose “Share for approval”.</Empty> : null}
      {links.data?.length ? (
        <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
          <table className="table">
            <thead>
              <tr>
                <th>Shared</th>
                <th>Access</th>
                <th>Opened</th>
                <th>Expires</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {links.data.map((l) => (
                <tr key={l.id}>
                  <td>
                    <Link to={l.link_type === 'asset' ? `/assets/${l.asset_id}` : `/collections/${l.collection_id}`}>{l.target_name}</Link>
                    <div className="t-mono-sm">{l.link_type === 'collection' ? 'folder' : 'file'}</div>
                  </td>
                  <td className="row wrap" style={{ gap: 4 }}>
                    <Badge status="neutral">{l.permission}</Badge>
                    {l.password_protected ? <Badge status="neutral">password</Badge> : null}
                    {l.single_use ? <Badge status="neutral">single use</Badge> : null}
                  </td>
                  <td className="t-mono">{l.access_count}×</td>
                  <td className="t-small">{l.expires_at ? new Date(l.expires_at).toLocaleString() : 'Never'}</td>
                  <td>
                    <div className="row" style={{ justifyContent: 'flex-end' }}>
                      <Button variant="ghost" size="sm" onClick={() => navigator.clipboard?.writeText(l.url).then(() => toast('Link copied', 'success'))}>
                        Copy
                      </Button>
                      <a className="btn btn-ghost btn-sm" href={l.whatsapp_url} target="_blank" rel="noreferrer">
                        WhatsApp
                      </a>
                      {can('files:upload') ? (
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={async () => {
                            try {
                              await api(`/share/${l.id}`, { method: 'DELETE' });
                              links.setData((links.data ?? []).filter((x) => x.id !== l.id));
                            } catch (err) {
                              toast(errorMessage(err), 'error');
                            }
                          }}
                        >
                          Turn off
                        </Button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}
