import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { CollectionItem } from '@vaultkit/shared';
import { api, errorMessage } from '../../lib/api';
import { useAsync } from '../../lib/useAsync';
import { useAuthed } from '../../lib/session';
import { useUploads } from '../../lib/uploads';
import { AssetGrid } from '../../components/asset/AssetGrid';
import { Dropzone } from '../../components/asset/UploadPanel';
import { Button, ErrorBanner, Field, Input, Modal, Select } from '../../components/ui';
import { BulkBar } from './BulkBar';

export function NewFolderButton({ parentId, onCreated }: { parentId?: string; onCreated: () => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        New folder
      </Button>
      <Modal title="New folder" open={open} onClose={() => setOpen(false)}>
        <form
          className="stack"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await api('/collections', { method: 'POST', body: { name, parent_id: parentId ?? null } });
              setOpen(false);
              setName('');
              onCreated();
            } catch (err) {
              setError(errorMessage(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          <ErrorBanner message={error} />
          <Field label="Folder name" hint="Files in it are tagged with the folder name automatically">
            <Input autoFocus required value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme campaign Q1" />
          </Field>
          <Button type="submit" loading={busy}>
            Create
          </Button>
        </form>
      </Modal>
    </>
  );
}

export function FilesPage() {
  const { can } = useAuthed();
  const { version } = useUploads();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [refresh, setRefresh] = useState(0);
  const folders = useAsync(() => api<CollectionItem[]>('/collections'), [refresh]);
  const allFolders = useAsync(async () => {
    // Flattened tree for the bulk "move to" menu.
    const out: CollectionItem[] = [];
    const walk = async (parent?: string) => {
      const items = await api<CollectionItem[]>(`/collections${parent ? `?parent_id=${parent}` : ''}`);
      for (const c of items) {
        out.push(c);
        if (c.child_count) await walk(c.id);
      }
    };
    await walk();
    return out;
  }, [refresh]);

  const query = useMemo(() => {
    const sp = new URLSearchParams();
    for (const k of ['q', 'type', 'tag', 'approval_status', 'sort']) if (params.get(k)) sp.set(k, params.get(k)!);
    if (!sp.get('sort')) sp.set('sort', 'updated_at');
    return `/assets?${sp.toString()}`;
  }, [params]);

  const setFilter = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <>
      <div className="page-header">
        <div>
          <div className="t-label">Files</div>
          <h1 className="t-display">All files</h1>
        </div>
        {can('files:upload') ? <NewFolderButton onCreated={() => setRefresh((r) => r + 1)} /> : null}
      </div>
      {folders.data?.length ? (
        <div className="row wrap">
          {folders.data.map((f) => (
            <Link key={f.id} to={`/collections/${f.id}`} className="btn btn-secondary btn-sm">
              {f.name} <span className="t-mono-sm">{f.asset_count}</span>
            </Link>
          ))}
        </div>
      ) : null}
      <form
        className="row wrap"
        onSubmit={(e) => {
          e.preventDefault();
          setFilter('q', q.trim());
        }}
      >
        <Input className="grow" style={{ minWidth: 200 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search file names" aria-label="Search" />
        <Select style={{ width: 140 }} value={params.get('type') ?? ''} onChange={(e) => setFilter('type', e.target.value)} aria-label="Type">
          <option value="">All types</option>
          <option value="image">Images</option>
          <option value="video">Video</option>
          <option value="audio">Audio</option>
          <option value="document">Documents</option>
        </Select>
        <Select style={{ width: 170 }} value={params.get('approval_status') ?? ''} onChange={(e) => setFilter('approval_status', e.target.value)} aria-label="Approval">
          <option value="">Any approval</option>
          <option value="pending">Pending</option>
          <option value="approved">Approved</option>
          <option value="revision_requested">Revision requested</option>
        </Select>
        <Input style={{ width: 130 }} value={params.get('tag') ?? ''} onChange={(e) => setFilter('tag', e.target.value)} placeholder="Tag" aria-label="Tag filter" />
        <Select style={{ width: 150 }} value={params.get('sort') ?? 'updated_at'} onChange={(e) => setFilter('sort', e.target.value)} aria-label="Sort">
          <option value="updated_at">Recently changed</option>
          <option value="created_at">Newest</option>
          <option value="name">Name</option>
          <option value="size">Size</option>
        </Select>
        <Button type="submit" variant="secondary">
          Search
        </Button>
      </form>
      {can('files:upload') ? <Dropzone /> : null}
      {can('files:upload') ? (
        <BulkBar
          ids={[...selected]}
          folders={allFolders.data ?? []}
          onDone={() => {
            setSelected(new Set());
            setRefresh((r) => r + 1);
          }}
        />
      ) : null}
      <AssetGrid query={query} refreshKey={version + refresh} selected={selected} onToggle={can('files:upload') ? toggle : undefined} emptyTitle="No files match" />
    </>
  );
}
