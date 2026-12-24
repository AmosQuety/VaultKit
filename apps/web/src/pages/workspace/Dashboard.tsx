import { Link } from 'react-router-dom';
import type { AssetListItem, CollectionItem, WorkspaceDetail } from '@vaultkit/shared';
import { api } from '../../lib/api';
import { useAsync } from '../../lib/useAsync';
import { useAuthed } from '../../lib/session';
import { useUploads } from '../../lib/uploads';
import { AssetCard } from '../../components/asset/AssetCard';
import { Dropzone } from '../../components/asset/UploadPanel';
import { StorageBar } from '../../components/workspace/StorageBar';
import { Card, Empty, ErrorBanner, Spinner } from '../../components/ui';

type Detail = WorkspaceDetail & { asset_count: number; pending_approval_count: number };

export function DashboardPage() {
  const { session, can } = useAuthed();
  const { version } = useUploads();
  const ws = useAsync(() => api<Detail>('/workspaces/current'), [version]);
  const recent = useAsync(() => api<AssetListItem[]>('/assets/recent'), [version]);
  const folders = useAsync(() => api<CollectionItem[]>('/collections'), []);

  return (
    <>
      <div className="page-header">
        <div>
          <div className="t-label">Dashboard</div>
          <h1 className="t-display">{session.workspace.name}</h1>
        </div>
      </div>
      <ErrorBanner message={ws.error ?? recent.error} />
      <div className="row wrap" style={{ alignItems: 'stretch', gap: 12 }}>
        <Card className="grow" style={{ minWidth: 240 }}>
          {ws.data ? <StorageBar used={ws.data.storage_used_bytes} quota={ws.data.storage_quota_bytes} /> : <Spinner />}
          {ws.data ? <p className="t-small" style={{ margin: '8px 0 0' }}>{ws.data.plan} plan · {ws.data.member_count} members · {ws.data.asset_count} files</p> : null}
        </Card>
        <Card style={{ minWidth: 200 }}>
          <div className="t-label">Waiting for clients</div>
          <div className="t-display" style={{ marginTop: 4 }}>
            {ws.data?.pending_approval_count ?? '—'}
          </div>
          <Link to="/approvals" className="t-small">
            See approvals
          </Link>
        </Card>
      </div>
      {can('files:upload') ? <Dropzone label="Drop files here to upload, or click to choose" /> : null}
      <section className="stack">
        <div className="row-between">
          <h2 className="t-title">Folders</h2>
          <Link to="/files">All files</Link>
        </div>
        {folders.data?.length ? (
          <div className="row wrap">
            {folders.data.map((f) => (
              <Link key={f.id} to={`/collections/${f.id}`} className="card" style={{ minWidth: 160, color: 'inherit', textDecoration: 'none' }}>
                <div style={{ fontWeight: 500 }}>{f.name}</div>
                <div className="t-mono-sm">{f.asset_count} files</div>
              </Link>
            ))}
          </div>
        ) : folders.loading ? (
          <Spinner />
        ) : (
          <Empty title="No folders yet">Create one from the Files page.</Empty>
        )}
      </section>
      <section className="stack">
        <h2 className="t-title">Recent files</h2>
        {recent.loading && !recent.data ? <Spinner /> : null}
        {recent.data?.length ? (
          <div className="asset-grid">
            {recent.data.map((a) => (
              <AssetCard key={a.id} asset={a} />
            ))}
          </div>
        ) : recent.data ? (
          <Empty title="No files yet">Upload your first file above.</Empty>
        ) : null}
      </section>
    </>
  );
}
