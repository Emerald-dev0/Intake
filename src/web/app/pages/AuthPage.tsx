import { Link } from 'react-router-dom';
import { useEffect, useState, type FormEvent } from 'react';
import { authClient as client } from '../../lib/auth.ts';
import { fetchPublicEmailConfig, type PublicEmailConfig } from '../../lib/email.ts';
import { oauthErrorMessage } from '../../lib/sign-in-errors.ts';
import { useSignInConfig } from '../hooks/useSignInConfig.ts';
import { GoogleMark } from '../../components/LogoMark.tsx';
import { AuthAlert, AuthField, AuthPasswordField, AuthShell } from './AuthShell.tsx';

export function AuthPage({ signUp = false }: { signUp?: boolean }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [googleBusy, setGoogleBusy] = useState(false);
  const [emailConfig, setEmailConfig] = useState<PublicEmailConfig | null>(null);
  const google = useSignInConfig();

  useEffect(() => {
    let active = true;
    void fetchPublicEmailConfig().then(config => { if (active) setEmailConfig(config); }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  const params = new URLSearchParams(location.search);
  const oauthError = params.get('error');

  async function continueWithGoogle() {
    if (googleBusy || busy) return;
    setError('');
    if (google.status === 'unavailable' && google.reason === 'not_configured') {
      setError('Google sign-in is not set up yet. Use your email and password for now.');
      return;
    }
    setGoogleBusy(true);
    try {
      // Same-origin redirect: Better Auth sets the HttpOnly session cookie. Failures come back here with `?error=`.
      await client.signIn.social({ provider: 'google', callbackURL: '/app', errorCallbackURL: signUp ? '/auth/sign-up' : '/auth/sign-in' });
    } catch {
      setError('Unable to reach Intake right now. Please try again.');
      setGoogleBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const result = signUp
        ? await client.signUp.email({ name: name.trim(), email: email.trim(), password })
        : await client.signIn.email({ email: email.trim(), password });
      if (result.error) {
        // Don't reveal whether an email is registered.
        setError(signUp ? (result.error.message || 'Could not create your account. Please try again.') : 'Could not log in. Check your details and try again.');
        return;
      }
      const returnTarget = new URLSearchParams(window.location.search).get('redirect');
      if (emailConfig?.verificationRequired) {
        window.location.replace('/auth/verify');
        return;
      }
      window.location.replace(!signUp && returnTarget === '/admin' ? '/admin' : '/app');
    } catch {
      setError('Unable to reach Intake right now. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  const busyAny = busy || googleBusy;
  return (
    <AuthShell
      pageTitle={signUp ? 'Create your account' : 'Log in'}
      heading={signUp ? 'Create your account' : <>Log in to <span className="au-brand">Intake</span></>}
      intro={signUp ? '20 free credits a day. No card needed.' : 'Pick up right where you left off.'}
      footer={signUp
        ? <>Already have an account? <Link to="/auth/sign-in">Log in</Link></>
        : <>New to Intake? <Link to="/auth/sign-up">Create an account</Link></>}
    >
      <form className="au-form" onSubmit={submit}>
        {params.get('reason') === 'session_expired' && <AuthAlert><p>Your session ended before you finished connecting. Log in, then connect again.</p></AuthAlert>}
        {oauthError && <AuthAlert><p>{oauthErrorMessage(oauthError)}</p></AuthAlert>}
        {error && <AuthAlert><p>{error}</p></AuthAlert>}
        {signUp && <AuthField id="auth-name" label="Name" required autoComplete="name" value={name} onChange={e => setName(e.target.value)} placeholder="Your name" maxLength={100} disabled={busyAny} />}
        <AuthField id="auth-email" label="Email" required type="email" inputMode="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="you@example.com" disabled={busyAny} />
        <AuthPasswordField
          id="auth-password" label="Password" required minLength={signUp ? 8 : undefined}
          autoComplete={signUp ? 'new-password' : 'current-password'} value={password} onChange={e => setPassword(e.target.value)}
          placeholder="Password" hint={signUp ? 'At least 8 characters.' : undefined} disabled={busyAny}
        />
        {!signUp && <Link className="au-forgot" to="/auth/reset-password">Forgot password?</Link>}
        <button className="site-button site-button--primary au-submit" type="submit" disabled={busyAny}>
          {busy ? (signUp ? 'Creating your account...' : 'Logging in...') : signUp ? 'Create account' : 'Log in'}
        </button>
      </form>

      <div className="au-divider" role="separator"><span>or</span></div>
      <button className="au-social" type="button" onClick={() => void continueWithGoogle()} disabled={busyAny}>
        <GoogleMark />{googleBusy ? 'Opening Google...' : 'Continue with Google'}
      </button>

      {signUp && <p className="au-legal">By continuing you agree to our <Link to="/terms">Terms</Link> and <Link to="/privacy">Privacy Policy</Link>.</p>}
    </AuthShell>
  );
}
