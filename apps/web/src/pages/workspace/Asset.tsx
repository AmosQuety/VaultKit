import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { AssetDetail } from '@vaultkit/shared';
import { api, ApiError, errorMessage } from '../../lib/api';
import { useAsync } from '../../lib/useAsync';
import { useAuthed } from '../../lib/session';
import { useUploads } from '../../lib/uploads';
import { bytes, statusLabel, when } from '../../lib/format';
import { useToast } from '../../components/ui/toast';
import { BlurhashCanvas } from '../../components/asset/BlurhashCanvas';
import { Dropzone } from '../../components/asset/UploadPanel';
import { ShareDialog } from '../../components/share/ShareDialog';
import { Badge, Button, Card, ErrorBanner, Field, Input, Spinner, Textarea } from '../../components/ui';

export function AssetPage() {
  const { id = '' } = useParams();
  const { can, session } = useAuthed();
  const { version } = useUploads();
  const navigate = useNavigate();
  const toast = useToast();
  const [refresh, setRefresh] = useState(0);
  const asset = useAsync(() => api<AssetDetail>(`/assets/${id}`), [id, refresh, version]);
  const [showFull, setShowFull] = useState(false);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: '', description: '', tags: '' });
  const [sharing, setSharing] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  if (asset.loading && !asset.data) return <Spinner label="Loading file" />;
  if (asset.error || !asset.data) return <ErrorBanner message={asset.error ?? 'File not found'} />;
  const a = asset.data;
  const isImage = (a.file_type ?? '').startsWith('image/');
  const preview = a.previews.lg ?? a.previews.md;
  const canDelete = can('files:delete') && (session.member.role === 'admin' || a.uploaded_by.id === session.member.id);

  async function save() {
    setSaveError(null);
    try {
      await api(`/assets/${a.id}`, {
        method: 'PATCH',
        body: { name: form.name, description: form.description || null, tags: form.tags.split(',').map((t) => t.trim()).filter(Boolean), version_number: a.version_number }
      });
      setEditing(false);
      setRefresh((r) => r + 1);
    } catch (err) {
      setSaveError(err instanceof ApiError && err.code === 'CONFLICT' ? 'Someone changed this file while you were editing. Reload to see their changes.' : errorMessage(err));
    }
  }

  return (
    <>
      <div className="page-header">
        <div className="stack" style={{ gap: 4, minWidth: 0 }}>
          <div className="breadcrumbs">
            <Link to="/files">Files</Link>
            {a.collection ? (
              <span>
                / <Link to={`/collections/${a.collection.id}`}>{a.collection.name}</Link>
              </span>
            ) : null}
          </div>
          <h1 className="t-title truncate">{a.name}</h1>
          <div className="row wrap">
            <Badge status={a.approval_status} />
            {a.status !== 'ready' ? <Badge status={a.status} /> : null}
            <span className="t-mono-sm">v{a.version_number}</span>
          </div>
        </div>
        <div className="row wrap">
          <a className="btn btn-secondary" href={a.download_url} target="_blank" rel="noreferrer">
            Download
          </a>
          {can('files:upload') ? (
            <Button variant="secondary" onClick={() => setSharing(true)}>
              Share for approval
            </Button>
          ) : null}
          {canDelete ? (
            <Button
              variant="danger"
              onClick={async () => {
                if (!window.confirm(`Delete ${a.name}? Its share links stop working.`)) return;
                try {
                  await api(`/assets/${a.id}`, { method: 'DELETE' });
                  navigate(a.collection ? `/collections/${a.collection.id}` : '/files');
                } catch (err) {
                  toast(errorMessage(err), 'error');
                }
              }}
            >
              Delete
            </Button>
          ) : null}
        </div>
      </div>
      <div className="detail-layout">
        <div className="stack">
          <div className="preview-frame">
            <BlurhashCanvas hash={a.blur_hash} />
            {showFull && isImage ? (
              <img src={a.download_url} alt={a.name} style={{ position: 'relative' }} />
            ) : preview ? (
              <img src={preview} alt={a.name} style={{ position: 'relative' }} />
            ) : (
              <span className="thumb-ext" style={{ position: 'relative' }}>
                {a.status === 'processing' ? 'Making previews…' : a.extension ?? 'file'}
              </span>
            )}
          </div>
          {isImage && !showFull ? (
            <Button variant="ghost" size="sm" onClick={() => setShowFull(true)}>
              Load full resolution ({bytes(a.size_bytes)})
            </Button>
          ) : null}
          {a.status === 'processing_failed' && can('files:upload') ? (
            <div className="banner banner-error row-between">
              <span>Previews could not be made. The original file is fine.</span>
              <Button
                size="sm"
                variant="secondary"
                onClick={async () => {
                  await api(`/assets/${a.id}/reprocess`, { method: 'POST' });
                  setRefresh((r) => r + 1);
                }}
              >
                Try again
              </Button>
            </div>
          ) : null}
          {can('files:upload') ? <Dropzone versionOf={a.id} label="Drop a file here to upload a new version" /> : null}
        </div>
        <div className="stack">
          <Card className="stack">
            {editing ? (
              <>
                <ErrorBanner message={saveError} />
                <Field label="Name">
                  <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                </Field>
                <Field label="Notes">
                  <Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
                </Field>
                <Field label="Tags" hint="Separate with commas">
                  <Input value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} />
                </Field>
                <div className="row">
                  <Button onClick={save}>Save</Button>
                  <Button variant="secondary" onClick={() => setEditing(false)}>
                    Cancel
                  </Button>
                </div>
              </>
            ) : (
              <>
                <div className="row-between">
                  <span className="t-label">Details</span>
                  {can('files:upload') ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setForm({ name: a.name, description: a.description ?? '', tags: a.tags.join(', ') });
                        setEditing(true);
                      }}
                    >
                      Edit
                    </Button>
                  ) : null}
                </div>
                <dl className="kv">
                  <dt>Size</dt>
                  <dd className="t-mono">{bytes(a.size_bytes)}</dd>
                  <dt>Type</dt>
                  <dd className="t-mono">{a.file_type ?? '—'}</dd>
                  {a.metadata?.width ? (
                    <>
                      <dt>Pixels</dt>
                      <dd className="t-mono">
                        {String(a.metadata.width)} × {String(a.metadata.height)}
                      </dd>
                    </>
                  ) : null}
                  {a.metadata?.page_count ? (
                    <>
                      <dt>Pages</dt>
                      <dd className="t-mono">{String(a.metadata.page_count)}</dd>
                    </>
                  ) : null}
                  <dt>Uploaded by</dt>
                  <dd>{a.uploaded_by.name}</dd>
                  <dt>Changed</dt>
                  <dd>{when(a.updated_at)}</dd>
                  <dt>Status</dt>
                  <dd>{statusLabel(a.status)}</dd>
                  <dt>SHA-256</dt>
                  <dd className="t-mono-sm" title={a.content_hash}>
                    {a.content_hash.slice(0, 16)}…
                  </dd>
                  <dt>Tags</dt>
                  <dd className="row wrap" style={{ gap: 4 }}>
                    {a.tags.length ? a.tags.map((t) => <Link key={t} className="tag" to={`/files?tag=${encodeURIComponent(t)}`}>{t}</Link>) : <span className="muted">None</span>}
                  </dd>
                </dl>
                {a.description ? <p style={{ margin: 0 }}>{a.description}</p> : null}
              </>
            )}
          </Card>
          <Card className="stack" style={{ gap: 8 }}>
            <span className="t-label">Versions</span>
            {a.versions.map((v) => (
              <div key={v.version_number} className="row-between">
                <div className="stack" style={{ gap: 0 }}>
                  <span className="t-mono">v{v.version_number} · {bytes(v.size_bytes)}</span>
                  <span className="t-small">{v.note ?? when(v.created_at)}</span>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={async () => {
                    const { url } = await api<{ url: string }>(`/assets/${a.id}/presign?version=${v.version_number}`);
                    window.open(url, '_blank', 'noopener');
                  }}
                >
                  Download
                </Button>
              </div>
            ))}
          </Card>
        </div>
      </div>
      <ShareDialog open={sharing} onClose={() => setSharing(false)} assetId={a.id} name={a.name} />
    </>
  );
}
