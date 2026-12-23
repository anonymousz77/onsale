import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { api, ApiError } from '../lib/api';
import { adopt, useAuth } from '../lib/auth';
import { saysInline, useFly } from '../lib/signal';
import { say } from '../lib/say';
import { MastArena } from '../components/StatePage';
import { Icon } from '../components/Icon';
import { FlagButton } from '../ui/FlagButton';
import { GlideTabs } from '../ui/GlideTabs';
import { reduced } from '../ui/motion';
import './auth.css';

type Mode = 'signup' | 'signin';
export const SignInPage = () => <AuthPage mode="signin" />;
export const SignUpPage = () => <AuthPage mode="signup" />;

const TAKEN = 'There’s already an account for that email. Sign in instead.';
type Errors = { email?: string; password?: string; form?: string };

/** Where to go afterwards: back where the visitor came from, or My tickets. Only paths on this site. */
function backTo(state: unknown): string {
  const from = (state as { from?: unknown } | null)?.from;
  return typeof from === 'string' && from.startsWith('/') && !from.startsWith('//') && !/^\/sign(in|up)\b/.test(from) ? from : '/tickets';
}

/** The server's refusal, under the field it is about, in plain words. */
function explain(err: unknown, mode: Mode): Errors {
  if (!(err instanceof ApiError)) return { form: 'Something went wrong on our side. Try again.' };
  switch (err.code) {
    case 'invalid_credentials':
      return { password: 'That email and password don’t match. Try again.' };
    case 'email_taken':
      return { email: TAKEN };
    case 'already_upgraded':
      return { form: err.message };
    case 'validation_error': {
      const issues = Array.isArray(err.body.issues) ? (err.body.issues as unknown[]).map(String) : [];
      const pw = issues.find((m) => /character/i.test(m));
      if (pw && mode === 'signup') return { password: `${pw.replace(/\.?$/, '.')}` };
      if (issues.some((m) => /email/i.test(m))) return { email: 'That doesn’t look like an email address.' };
      return { form: issues[0] ? `${issues[0].replace(/\.?$/, '.')}` : err.message };
    }
    default:
      return { form: err.status === 0 ? err.message : err.message.replace(/\.?$/, '.') };
  }
}

/** The gate with flag K on the mast, and one card: keep your tickets. */
function AuthPage({ mode: start }: { mode: Mode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const current = useAuth();
  const [mode, setMode] = useState<Mode>(start);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [reveal, setReveal] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const signin = mode === 'signin';
  useFly('K', signin ? 'Sign in' : 'Keep your tickets');
  const back = backTo(location.state);

  function check(): Errors {
    const e: Errors = {};
    if (!email.trim()) e.email = 'Enter your email.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) e.email = 'That doesn’t look like an email address.';
    if (!password) e.password = 'Enter your password.';
    else if (!signin && password.length < 8) e.password = 'Use at least 8 characters.';
    return e;
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || done) return;
    const local = check();
    setErrors(local);
    if (local.email || local.password) {
      document.getElementById(local.email ? 'au-email' : 'au-password')?.focus();
      return;
    }
    setBusy(true);
    // Bring the guest along, so tickets bought as a guest end up in the account.
    const guestToken = current?.user.guest ? current.refreshToken : undefined;
    try {
      const session = signin ? await api.signin(email.trim(), password, guestToken) : await api.signup(email.trim(), password, guestToken);
      adopt(session);
      setBusy(false);
      setDone(true);
      say(signin ? 'Signed in.' : 'Your account is saved.');
      setTimeout(() => navigate(back, { replace: true }), reduced() ? 0 : 450);
    } catch (err) {
      const next = explain(err, mode);
      setErrors(next);
      setBusy(false);
      requestAnimationFrame(() => document.getElementById(next.email ? 'au-email' : next.password ? 'au-password' : 'au-form-error')?.focus());
    }
  }

  const intro = !current
    ? 'Everything works without this. Add an email to see your tickets on another device.'
    : current.user.guest
      ? 'You already have a guest account and everything works without this. Add an email to see your tickets on another device.'
      : `You’re signed in as ${current.user.email}. Signing in here switches to another account.`;

  return (
    <section className="au">
      <MastArena flag="K" />
      <div className="au-card solid">
        <h1 tabIndex={-1}>Keep your tickets</h1>
        <p className="au-intro">{intro}</p>
        <div className="au-tabs">
          <GlideTabs<Mode>
            label="Save or sign in"
            value={mode}
            onChange={(m) => {
              setMode(m);
              setErrors({});
            }}
            items={[
              { value: 'signup', label: 'Save this account' },
              { value: 'signin', label: 'Sign in' },
            ]}
          />
        </div>
        <form onSubmit={submit} noValidate>
          <div className="au-field">
            <label htmlFor="au-email">Email</label>
            <input
              id="au-email"
              type="email"
              autoComplete="email"
              inputMode="email"
              spellCheck={false}
              maxLength={254}
              value={email}
              aria-invalid={errors.email ? true : undefined}
              aria-describedby={errors.email ? 'au-email-error' : undefined}
              onChange={(e) => setEmail(e.target.value)}
            />
            {errors.email && (
              <p id="au-email-error" className="au-error">
                {errors.email === TAKEN ? (
                  <>
                    There’s already an account for that email.{' '}
                    <button type="button" className="au-inline" onClick={() => { setMode('signin'); setErrors({}); }}>
                      Sign in instead.
                    </button>
                  </>
                ) : (
                  errors.email
                )}
              </p>
            )}
          </div>
          <div className="au-field">
            <label htmlFor="au-password">Password</label>
            <div className="au-pw">
              <input
                id="au-password"
                type={reveal ? 'text' : 'password'}
                autoComplete={signin ? 'current-password' : 'new-password'}
                maxLength={128}
                value={password}
                aria-invalid={errors.password ? true : undefined}
                aria-describedby={errors.password ? 'au-password-error' : undefined}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button type="button" className="au-show" aria-label={reveal ? 'Hide password' : 'Show password'} aria-controls="au-password" onClick={() => setReveal((r) => !r)}>
                <Icon name="eye" />
                {reveal ? 'Hide' : 'Show'}
              </button>
            </div>
            {errors.password && (
              <p id="au-password-error" className="au-error">
                {errors.password}
              </p>
            )}
          </div>
          {errors.form && (
            <p id="au-form-error" className="au-error au-form-error" role="alert" tabIndex={-1}>
              {errors.form}
            </p>
          )}
          <div className="au-acts">
            <FlagButton
              type="submit"
              progress={busy ? { step: 0, of: 1, label: signin ? 'Signing in…' : 'Saving your account…' } : null}
              done={done ? (signin ? 'Signed in' : 'Saved') : null}
            >
              {signin ? 'Sign in' : 'Save my account'}
            </FlagButton>
            <Link className="au-guest" to={back === '/tickets' ? '/' : back}>
              {current && !current.user.guest ? 'Go back' : 'Stay a guest'}
            </Link>
          </div>
        </form>
      </div>
      <p className="cap solid">Flag K means “{saysInline('K')}”</p>
    </section>
  );
}
