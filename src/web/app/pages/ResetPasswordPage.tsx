import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { authClient as client } from '../../lib/auth.ts';
import { emailErrorMessage, requestPasswordReset } from '../../lib/email.ts';
import { AuthAlert, AuthField, AuthPasswordField, AuthShell } from './AuthShell.tsx';

// The request answer is the same whether or not the address exists, so it cannot reveal accounts. Only the server checks the token.
export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const token = (params.get('token') ?? '').trim();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const [done, setDone] = useState(false);

  async function requestLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      await requestPasswordReset(email.trim().toLowerCase());
      setSent(true);
    } catch (cause) {
      setError(emailErrorMessage(cause, 'Intake could not send the reset email. Try again shortly.'));
    } finally {
      setBusy(false);
    }
  }

  async function choosePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || password !== confirmation) return;
    setError('');
    setBusy(true);
    try {
      const result = await client.resetPassword({ newPassword: password, token });
      if (result.error) {
        setError(result.error.message || 'That reset link is no longer valid. Request a new one.');
        return;
      }
      setDone(true);
      window.setTimeout(() => window.location.replace('/auth/sign-in'), 2200);
    } catch {
      setError('Intake could not reach the server. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  const heading = done ? 'Password updated' : token ? 'Choose a new password' : sent ? 'Check your email' : 'Reset your password';
  const intro = done
    ? 'Every other session on this account was signed out. Taking you to log in.'
    : token
      ? 'Use at least 8 characters. This link works once.'
      : sent
        ? <>If an Intake account uses <b>{email}</b>, a reset link is on its way. It expires in 30 minutes.</>
        : 'Enter your account email and we will send you a link.';

  return (
    <AuthShell
      pageTitle="Reset your password"
      heading={heading}
      intro={intro}
      footer={done || token ? undefined : sent
        ? <button type="button" className="au-link" onClick={() => setSent(false)}>Use a different address</button>
        : <>Remembered it? <Link to="/auth/sign-in">Back to log in</Link></>}
    >
      {done && <div className="au-form"><AuthAlert tone="ok"><p>All set.</p></AuthAlert></div>}
      {!done && token && (
        <form className="au-form" onSubmit={choosePassword}>
          {error && <AuthAlert><p>{error}</p></AuthAlert>}
          {confirmation && password !== confirmation && <AuthAlert><p>The two passwords do not match.</p></AuthAlert>}
          <AuthPasswordField id="reset-password" label="New password" required minLength={8} autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} placeholder="New password" disabled={busy} />
          <AuthPasswordField id="reset-confirm" label="Confirm new password" required minLength={8} autoComplete="new-password" value={confirmation} onChange={event => setConfirmation(event.target.value)} placeholder="Type it again" disabled={busy} />
          <button className="site-button site-button--primary au-submit" type="submit" disabled={busy || !password || password !== confirmation}>
            {busy ? 'Updating...' : 'Set new password'}
          </button>
        </form>
      )}
      {!done && !token && !sent && (
        <form className="au-form" onSubmit={requestLink}>
          {error && <AuthAlert><p>{error}</p></AuthAlert>}
          <AuthField id="reset-email" label="Email" required type="email" inputMode="email" autoComplete="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="you@example.com" disabled={busy} />
          <button className="site-button site-button--primary au-submit" type="submit" disabled={busy || !email}>
            {busy ? 'Sending...' : 'Send reset link'}
          </button>
        </form>
      )}
    </AuthShell>
  );
}
