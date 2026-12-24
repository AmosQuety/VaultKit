import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import type { PublicShareAsset, PublicShareView } from '@vaultkit/shared';
import { ApiError, publicApi } from '../../lib/api';
import { bytes } from '../../lib/format';
import { Thumb } from '../../components/asset/Thumb';

type State = { kind: 'loading' } | { kind: 'password'; wrong: boolean } | { kind: 'error'; message: string } | { kind: 'ready'; view: PublicShareView };

/**
 * The WhatsApp approval page (FR5, workplan 2-D): no login, no navbar, blur-hash then
 * a 400px WebP, and two buttons. Kept in the first bundle so it opens fast on 3G.
 */
export function ShareViewPage() {
  const { token = '' } = useParams();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [password, setPassword] = useState('');
  const [usedPassword, setUsedPassword] = useState<string | undefined>();

  const load = useCallback(
    async (pw?: string) => {
      try {
        const view = await publicApi<PublicShareView>(`/s/${encodeURIComponent(token)}`, { password: pw });
        setUsedPassword(pw);
        setState({ kind: 'ready', view });
      } catch (err) {
        if (err instanceof ApiError && (err.code === 'PASSWORD_REQUIRED' || err.code === 'INVALID_PASSWORD')) setState({ kind: 'password', wrong: err.code === 'INVALID_PASSWORD' });
        else setState({ kind: 'error', message: err instanceof ApiError ? err.message : 'This link could not be opened. Check your connection and try again.' });
      }
    },
    [token]
  );

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div style={{ maxWidth: 560, margin: '0 auto', padding: '20px 14px 40px' }} className="stack">
      {state.kind === 'loading' ? <p className="muted">Opening…</p> : null}
      {state.kind === 'error' ? (
        <div className="card stack">
          <h1 className="t-title">Link unavailable</h1>
          <p className="muted" style={{ margin: 0 }}>
            {state.message}
          </p>
        </div>
      ) : null}
      {state.kind === 'password' ? (
        <form
          className="card stack"
          onSubmit={(e) => {
            e.preventDefault();
            void load(password);
          }}
        >
          <h1 className="t-title">This link has a password</h1>
          <input className={`input ${state.wrong ? 'has-error' : ''}`} type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" aria-label="Password" autoFocus />
          {state.wrong ? <span className="field-error">That password is not right.</span> : null}
          <button className="btn btn-primary" type="submit">
            Open
          </button>
        </form>
      ) : null}
      {state.kind === 'ready' ? (
        <>
          <div>
            <div className="t-label">{state.view.workspace.name}</div>
            <h1 className="t-title">{state.view.collection ? state.view.collection.name : 'Please review'}</h1>
          </div>
          {state.view.assets.map((a) => (
            <ApprovalCard key={a.id} token={token} asset={a} password={usedPassword} isFolder={state.view.link_type === 'collection'} workspace={state.view.workspace.name} />
          ))}
          {state.view.assets.length === 0 ? <p className="muted">There are no files here yet.</p> : null}
        </>
      ) : null}
    </div>
  );
}

export function ApprovalCard({ token, asset, password, isFolder, workspace }: { token: string; asset: PublicShareAsset; password?: string; isFolder: boolean; workspace: string }) {
  const [status, setStatus] = useState(asset.approval_status);
  const [mode, setMode] = useState<'idle' | 'revise'>('idle');
  const [note, setNote] = useState('');
  const [name, setName] = useState(() => localStorage.getItem('vaultkit:client-name') ?? '');
  const [sent, setSent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(action: 'approved' | 'revision_requested') {
    setBusy(true);
    setError(null);
    try {
      if (name) localStorage.setItem('vaultkit:client-name', name);
      const res = await publicApi<{ message: string }>(`/s/${encodeURIComponent(token)}/action`, {
        method: 'POST',
        password,
        body: { action, ...(note ? { note } : {}), ...(name ? { name } : {}), ...(isFolder ? { asset_id: asset.id } : {}) }
      });
      setStatus(action);
      setSent(res.message);
      setMode('idle');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Couldn't send. Check your connection and try again.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card stack" style={{ padding: 0, overflow: 'hidden' }}>
      <Thumb blurHash={asset.blur_hash} src={asset.preview_url} alt={asset.name} fileType={asset.file_type} extension={null} />
      <div className="stack" style={{ padding: '0 14px 14px' }}>
        <div className="row-between">
          <strong className="truncate">{asset.name}</strong>
          <span className={`badge badge-${status}`}>{status.replace('_', ' ')}</span>
        </div>
        <span className="t-mono-sm">
          {bytes(asset.size_bytes)} · {asset.uploaded_by} · {new Date(asset.created_at).toLocaleDateString()}
        </span>
        {sent ? <div className="banner banner-success">{sent}</div> : null}
        {error ? <div className="banner banner-error">{error}</div> : null}
        {mode === 'revise' ? (
          <>
            <textarea className="textarea" value={note} onChange={(e) => setNote(e.target.value)} placeholder={`What should ${workspace} change?`} aria-label="What to change" autoFocus />
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name (optional)" aria-label="Your name" />
            <div className="row">
              <button className="btn btn-danger" disabled={busy || !note.trim()} onClick={() => submit('revision_requested')}>
                Send revision request
              </button>
              <button className="btn btn-ghost" onClick={() => setMode('idle')}>
                Back
              </button>
            </div>
          </>
        ) : (
          <div className="row">
            <button className="btn btn-primary grow" disabled={busy} onClick={() => submit('approved')}>
              Approve ✓
            </button>
            <button className="btn btn-secondary grow" disabled={busy} onClick={() => setMode('revise')}>
              Request revision ✗
            </button>
          </div>
        )}
        {asset.download_url ? (
          <a className="btn btn-ghost btn-sm" href={asset.download_url}>
            Download original
          </a>
        ) : null}
      </div>
    </div>
  );
}
