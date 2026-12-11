import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { authClient as client } from '../../lib/auth.ts';
import {
  confirmVerificationCode, emailErrorMessage, fetchAccountEmailStatus, requestVerificationCode,
} from '../../lib/email.ts';
import { AuthAlert, AuthField, AuthShell } from './AuthShell.tsx';

type Phase = 'checking' | 'code' | 'verified' | 'unavailable';

const RESEND_SECONDS = 60;

export function VerifyEmailPage() {
  const [phase, setPhase] = useState<Phase>('checking');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void (async () => {
      try {
        const status = await fetchAccountEmailStatus();
        if (status.emailVerified) {
          setPhase('verified');
          return;
        }
        setEmail(status.email);
        if (!status.deliveryConfigured) {
          setPhase('unavailable');
          return;
        }
        setPhase('code');
        input.current?.focus();
      } catch {
        window.location.replace('/auth/sign-in');
      }
    })();
  }, []);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown(value => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  useEffect(() => {
    if (phase !== 'verified') return;
    const timer = setTimeout(() => window.location.replace('/app'), 1400);
    return () => clearTimeout(timer);
  }, [phase]);

  async function sendCode(): Promise<void> {
    setError('');
    setBusy(true);
    try {
      const result = await requestVerificationCode();
      if (result.status === 'already_verified') {
        setPhase('verified');
        return;
      }
      setCooldown(RESEND_SECONDS);
      setNotice(`A new code is on its way to ${email}.`);
    } catch (cause) {
      setError(emailErrorMessage(cause, 'Intake could not send the code. Try again shortly.'));
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !/^\d{6}$/.test(code)) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await confirmVerificationCode(code);
      setPhase('verified');
      window.setTimeout(() => window.location.replace('/app'), 1400);
    } catch (cause) {
      setCode('');
      setError(emailErrorMessage(cause, 'That code could not be confirmed. Try again.'));
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  const heading = phase === 'verified' ? 'You are verified' : phase === 'unavailable' ? 'Email delivery is off' : 'Check your inbox';
  const intro = phase === 'checking'
    ? 'Checking your account...'
    : phase === 'verified'
      ? 'Your email is confirmed. Taking you to your workspace.'
      : phase === 'unavailable'
        ? 'This server cannot send email, so there is no code to enter. You can still use your workspace.'
        : <>We sent a six-digit code to <b>{email || 'your inbox'}</b>. It expires in 10 minutes.</>;

  return (
    <AuthShell pageTitle="Verify your email" heading={heading} intro={intro}>
      {phase === 'unavailable' && <div className="au-form"><Link className="site-button site-button--primary au-submit" to="/app">Continue to your workspace</Link></div>}
      {phase === 'code' && <>
        <form className="au-form" onSubmit={submit}>
          {notice && <AuthAlert tone="ok"><p>{notice}</p></AuthAlert>}
          {error && <AuthAlert><p>{error}</p></AuthAlert>}
          <AuthField
            ref={input} id="verify-code" label="Verification code" required inputMode="numeric" autoComplete="one-time-code"
            pattern="\d{6}" maxLength={6} value={code} className="au-input--code" placeholder="000000" disabled={busy}
            onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
            hint="Five tries, then ask for a new code."
          />
          <button className="site-button site-button--primary au-submit" type="submit" disabled={busy || code.length !== 6}>
            {busy ? 'Confirming...' : 'Confirm email'}
          </button>
        </form>
        <p className="au-switch">
          {cooldown > 0
            ? `You can ask for a new code in ${cooldown}s`
            : <>Didn't get it? <button type="button" className="au-link" disabled={busy} onClick={() => void sendCode()}>Send a new code</button></>}
        </p>
        <p className="au-switch">
          Wrong address? <button type="button" className="au-link" onClick={() => void client.signOut().then(() => window.location.replace('/auth/sign-up'))}>Use a different email</button>
        </p>
      </>}
    </AuthShell>
  );
}
