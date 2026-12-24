import { useEffect, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { apiRequest } from '../../lib/api';
import { useAuthed } from '../../lib/session';
import { UploadQueue } from '../asset/UploadPanel';
import { Button } from '../ui';

function useUnreadCount() {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = () =>
      apiRequest<unknown[]>('/notifications?limit=1')
        .then((r) => alive && setUnread(Number(r.meta?.unread ?? 0)))
        .catch(() => undefined);
    void load();
    const t = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  return unread;
}

export function AppShell() {
  const { session, signOut, isRole } = useAuthed();
  const unread = useUnreadCount();
  const navigate = useNavigate();
  const link = ({ isActive }: { isActive: boolean }) => `nav-link ${isActive ? 'active' : ''}`;
  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Main">
        <div className="brand" style={{ padding: '4px 10px 16px' }}>
          <div className="t-heading">VaultKit</div>
          <div className="t-mono-sm truncate">{session.workspace.name}</div>
        </div>
        <NavLink to="/" end className={link}>
          Dashboard
        </NavLink>
        <NavLink to="/files" className={link}>
          Files
        </NavLink>
        <NavLink to="/approvals" className={link}>
          Approvals
        </NavLink>
        <NavLink to="/share-links" className={link}>
          Share links
        </NavLink>
        <NavLink to="/notifications" className={link}>
          <span>Notifications</span>
          {unread > 0 ? <span className="badge badge-accent">{unread}</span> : null}
        </NavLink>
        <NavLink to="/members" className={link}>
          Members
        </NavLink>
        <NavLink to="/settings" className={link}>
          Settings
        </NavLink>
        <div className="sidebar-footer" style={{ marginTop: 'auto', padding: '12px 10px 0', borderTop: '0.5px solid var(--vk-border)' }}>
          <div className="truncate" style={{ fontSize: 12 }}>
            {session.member.display_name ?? session.user.email}
          </div>
          <div className="row-between">
            <span className="t-mono-sm">{session.member.role}{isRole('admin') ? '' : ''}</span>
            <Button
              variant="ghost"
              size="sm"
              onClick={async () => {
                await signOut();
                navigate('/login');
              }}
            >
              Sign out
            </Button>
          </div>
        </div>
      </nav>
      <main className="main">
        <div className="stack-lg">
          <Outlet />
          <UploadQueue />
        </div>
      </main>
    </div>
  );
}
