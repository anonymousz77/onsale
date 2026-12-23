import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, ApiError } from '../lib/api';
import { adopt, useAuth } from '../lib/auth';

export const SignInPage = () => <AuthForm mode="signin" />;
export const SignUpPage = () => <AuthForm mode="signup" />;

function AuthForm({ mode }: { mode: 'signin' | 'signup' }) {
  const navigate = useNavigate();
  const current = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const signin = mode === 'signin';

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    // Bring the guest along, so tickets bought as a guest end up in the account.
    const guestToken = current?.user.guest ? current.refreshToken : undefined;
    try {
      const session = signin ? await api.signin(email, password, guestToken) : await api.signup(email, password, guestToken);
      adopt(session);
      navigate('/me');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Try again.');
      setBusy(false);
    }
  }

  return (
    <section className="confirm">
      <article className="ticket stub" aria-labelledby="auth-heading">
        <form className="ticket-top" onSubmit={submit}>
          <h1 id="auth-heading">{signin ? 'Sign in' : 'Create an account'}</h1>
          <p>
            {signin
              ? 'Welcome back. Tickets you bought as a guest on this device come with you.'
              : 'Keep your tickets on any device. Tickets you bought as a guest on this device come with you.'}
          </p>
          <label className="field">
            Email
            <input
              type="email"
              autoComplete="email"
              required
              maxLength={254}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <label className="field">
            Password
            <input
              type="password"
              autoComplete={signin ? 'current-password' : 'new-password'}
              required
              minLength={8}
              maxLength={128}
              aria-describedby={signin ? undefined : 'password-hint'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {!signin && (
            <p id="password-hint" className="fineprint">
              At least 8 characters.
            </p>
          )}
          {error && (
            <p className="notice" role="alert">
              {error}
            </p>
          )}
          <button className="btn btn-primary btn-block" disabled={busy}>
            {signin ? 'Sign in' : 'Create account'}
          </button>
        </form>
        <div className="ticket-bottom">
          <p>
            {signin ? (
              <>
                New here? <Link to="/signup">Create an account</Link>
              </>
            ) : (
              <>
                Already have one? <Link to="/signin">Sign in</Link>
              </>
            )}
          </p>
          <Link to="/">Continue as a guest</Link>
        </div>
      </article>
    </section>
  );
}
