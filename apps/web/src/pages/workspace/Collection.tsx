import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { CollectionDetail } from '@vaultkit/shared';
import { api, errorMessage } from '../../lib/api';
import { useAsync } from '../../lib/useAsync';
import { useAuthed } from '../../lib/session';
import { useUploads } from '../../lib/uploads';
import { useToast } from '../../components/ui/toast';
import { AssetGrid } from '../../components/asset/AssetGrid';
import { Dropzone } from '../../components/asset/UploadPanel';
import { ShareDialog } from '../../components/share/ShareDialog';
import { Button, ErrorBanner, Field, Input, Modal, Spinner } from '../../components/ui';
import { NewFolderButton } from './Files';

export function CollectionPage() {
  const { id = '' } = useParams();
  const { can } = useAuthed();
  const { version } = useUploads();
  const navigate = useNavigate();
  const toast = useToast();
  const [refresh, setRefresh] = useState(0);
  const [sharing, setSharing] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState('');
  const col = useAsync(() => api<CollectionDetail>(`/collections/${id}`), [id, refresh, version]);

  if (col.loading && !col.data) return <Spinner label="Loading folder" />;
  if (col.error || !col.data) return <ErrorBanner message={col.error ?? 'Folder not found'} />;
  const c = col.data;

  return (
    <>
      <div className="page-header">
        <div className="stack" style={{ gap: 4 }}>
          <div className="breadcrumbs">
            <Link to="/files">Files</Link>
            {c.breadcrumbs.map((b) => (
              <span key={b.id}>
                / <Link to={`/collections/${b.id}`}>{b.name}</Link>
              </span>
            ))}
          </div>
          <h1 className="t-display">{c.name}</h1>
          <span className="t-mono-sm">
            {c.path} · {c.asset_count} files
          </span>
        </div>
        <div className="row wrap">
          {can('files:upload') ? <NewFolderButton parentId={c.id} onCreated={() => setRefresh((r) => r + 1)} /> : null}
          {can('files:upload') ? (
            <Button
              variant="secondary"
              onClick={() => {
                setName(c.name);
                setRenaming(true);
              }}
            >
              Rename
            </Button>
          ) : null}
          <Button variant="secondary" onClick={() => setSharing(true)}>
            Share folder
          </Button>
          {can('files:delete') ? (
            <Button
              variant="danger"
              onClick={async () => {
                if (!window.confirm(`Delete the folder ${c.name}?`)) return;
                try {
                  await api(`/collections/${c.id}`, { method: 'DELETE' });
                  navigate(c.parent_id ? `/collections/${c.parent_id}` : '/files');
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
      {c.children.length ? (
        <div className="row wrap">
          {c.children.map((f) => (
            <Link key={f.id} to={`/collections/${f.id}`} className="btn btn-secondary btn-sm">
              {f.name} <span className="t-mono-sm">{f.asset_count}</span>
            </Link>
          ))}
        </div>
      ) : null}
      {can('files:upload') ? <Dropzone collectionId={c.id} label={`Drop files to upload into ${c.name}`} /> : null}
      <AssetGrid query={`/collections/${c.id}/assets?sort=name&order=asc`} refreshKey={version + refresh} emptyTitle="This folder is empty" />
      <ShareDialog open={sharing} onClose={() => setSharing(false)} collectionId={c.id} name={c.name} />
      <Modal title="Rename folder" open={renaming} onClose={() => setRenaming(false)}>
        <form
          className="stack"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await api(`/collections/${c.id}`, { method: 'PATCH', body: { name } });
              setRenaming(false);
              setRefresh((r) => r + 1);
            } catch (err) {
              toast(errorMessage(err), 'error');
            }
          }}
        >
          <Field label="Name">
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Button type="submit">Save</Button>
        </form>
      </Modal>
    </>
  );
}
