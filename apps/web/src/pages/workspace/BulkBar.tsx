import { useState } from 'react';
import type { CollectionItem } from '@vaultkit/shared';
import { api, errorMessage } from '../../lib/api';
import { useAuthed } from '../../lib/session';
import { useToast } from '../../components/ui/toast';
import { Button, Input, Select } from '../../components/ui';

/** FR3 bulk operations on the selected files. */
export function BulkBar({ ids, onDone, folders }: { ids: string[]; onDone: () => void; folders: CollectionItem[] }) {
  const { can } = useAuthed();
  const toast = useToast();
  const [tag, setTag] = useState('');
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  if (!ids.length) return null;
  async function run(body: Record<string, unknown>, done: string) {
    setBusy(true);
    try {
      await api('/assets/bulk', { method: 'POST', body: { asset_ids: ids, ...body } });
      toast(done, 'success');
      onDone();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="card row wrap" style={{ gap: 8, position: 'sticky', top: 8, zIndex: 5 }}>
      <span className="t-mono">{ids.length} selected</span>
      <Select value={target} onChange={(e) => setTarget(e.target.value)} style={{ width: 180 }} aria-label="Move to folder">
        <option value="">Move to…</option>
        <option value="root">No folder</option>
        {folders.map((f) => (
          <option key={f.id} value={f.id}>
            {f.path}
          </option>
        ))}
      </Select>
      <Button variant="secondary" size="sm" disabled={!target || busy} onClick={() => run({ action: 'move', collection_id: target === 'root' ? null : target }, 'Moved')}>
        Move
      </Button>
      <Input value={tag} onChange={(e) => setTag(e.target.value)} placeholder="tag" style={{ width: 120 }} aria-label="Tag" />
      <Button variant="secondary" size="sm" disabled={!tag || busy} onClick={() => run({ action: 'tag', tags: [tag] }, `Tagged ${tag}`)}>
        Add tag
      </Button>
      {can('files:delete') ? (
        <Button variant="danger" size="sm" disabled={busy} onClick={() => window.confirm(`Delete ${ids.length} files?`) && run({ action: 'delete' }, 'Deleted')}>
          Delete
        </Button>
      ) : null}
    </div>
  );
}
