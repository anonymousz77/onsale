import { useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { api, ApiError } from '../lib/api';
import { signOut, useAuth, withUser } from '../lib/auth';

/** Who you are, in the header: a guest is offered an account, an account sees its email. */
export function AccountMenu() {
  const auth = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [error, setError] = useState<string | null>(null);

  if (!auth) return <NavLink to="/signin">Sign in</NavLink>;
  const { user } = auth;

  const leave = () => {
    signOut();
    // The store pages belong to the user who joined; everywhere else can stay put.
    if (pathname === '/seats' || pathname === '/queue') navigate('/');
  };
  const everywhere = async () => {
    setError(null);
    try {
      await withUser((token) => api.signoutEverywhere(token));
      leave();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not sign out everywhere. Try again.');
    }
  };

  return (
    // Keyed by page, so it closes once a link in it has been followed.
    <details className="account-menu" key={pathname}>
      <summary>{user.guest ? 'Guest' : user.email}</summary>
      <div className="account-panel">
        {user.guest && <Link to="/signup">Save your tickets: create an account</Link>}
        <Link to="/me">My tickets</Link>
        {!user.guest && (
          <p className="fineprint">
            Your user id
            <br />
            <code>{user.id}</code>
          </p>
        )}
        {!user.guest && (
          <button type="button" className="btn btn-quiet" onClick={everywhere}>
            Sign out everywhere
          </button>
        )}
        <button type="button" className="btn btn-quiet" onClick={leave}>
          Sign out
        </button>
        {error && (
          <p className="notice" role="alert">
            {error}
          </p>
        )}
      </div>
    </details>
  );
}
