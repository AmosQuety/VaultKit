import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { errorMessage, API_BASE } from '../../lib/api';
import { useSession } from '../../lib/session';
import { Card, ErrorBanner, Spinner } from '../../components/ui';

export function CallbackPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { reload } = useSession();
  const [error, setError] = useState<string | null>(null);
  const ran = useRef(false);

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    const code = params.get('code');
    const state = params.get('state');
    const oauthError = params.get('error');
    if (oauthError) return setError(params.get('error_description') ?? oauthError);
    if (!code || !state) return setError('The sign-in link is missing its code. Start signing in again.');
    (async () => {
      try {
        // Cookies are set by this response, so it must include credentials.
        const res = await fetch(`${API_BASE}/auth/callback`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code, state })
        });
        const body = await res.json();
        if (!res.ok) throw new Error(body?.error?.message ?? 'Sign-in failed');
        await reload();
        const to = typeof body.data?.return_to === 'string' && body.data.return_to.startsWith('/') ? body.data.return_to : '/';
        navigate(to, { replace: true });
      } catch (err) {
        setError(errorMessage(err));
      }
    })();
  }, [params, navigate, reload]);

  return (
    <div className="center-page">
      <Card className="auth-card stack">
        {error ? (
          <>
            <h1 className="t-title">Sign-in didn't finish</h1>
            <ErrorBanner message={error} />
            <Link to="/login">Back to sign in</Link>
          </>
        ) : (
          <Spinner label="Signing you in" />
        )}
      </Card>
    </div>
  );
}
