import { Link } from 'react-router-dom';
import type { NotificationItem } from '@vaultkit/shared';
import { api } from '../../lib/api';
import { useAsync } from '../../lib/useAsync';
import { when } from '../../lib/format';
import { Button, Card, Empty, ErrorBanner, Spinner } from '../../components/ui';

export function NotificationsPage() {
  const list = useAsync(() => api<NotificationItem[]>('/notifications?limit=50'), []);
  return (
    <>
      <div className="page-header">
        <div>
          <div className="t-label">Inbox</div>
          <h1 className="t-display">Notifications</h1>
        </div>
        <Button
          variant="secondary"
          onClick={async () => {
            await api('/notifications/read', { method: 'POST', body: { all: true } });
            void list.reload();
          }}
        >
          Mark all as read
        </Button>
      </div>
      <ErrorBanner message={list.error} />
      {list.loading && !list.data ? <Spinner /> : null}
      {list.data?.length === 0 ? <Empty title="You're all caught up" /> : null}
      {list.data?.length ? (
        <Card style={{ padding: 0 }}>
          {list.data.map((n) => (
            <div key={n.id} className="row" style={{ padding: '10px 16px', borderBottom: '0.5px solid var(--vk-border)', alignItems: 'flex-start' }}>
              <span className={`dot ${n.read_at ? '' : 'dot-uploading'}`} style={{ marginTop: 7, background: n.read_at ? 'var(--vk-border2)' : undefined, animation: 'none' }} />
              <div className="grow stack" style={{ gap: 2 }}>
                {n.asset_id ? <Link to={`/assets/${n.asset_id}`}>{n.title}</Link> : <span>{n.title}</span>}
                {n.body ? <span className="muted">{n.body}</span> : null}
                <span className="t-small">{when(n.created_at)}</span>
              </div>
            </div>
          ))}
        </Card>
      ) : null}
    </>
  );
}
