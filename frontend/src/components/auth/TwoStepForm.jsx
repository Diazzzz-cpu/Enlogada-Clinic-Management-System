import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowLeft, ArrowRight, Copy, KeyRound, ShieldCheck } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import CodeInput, { CODE_LENGTH } from './CodeInput';

/**
 * The second step of signing in, on the front of the sign-in card. [1.198.0]
 *
 * `challenge` is what /auth/login or /auth/google returned instead of a session: a ticket and a
 * mode. 'verify' asks for the code the authenticator app shows (or a recovery code). 'enrol' is the
 * first sign-in after the person's role was switched on: scan the QR (or type the key), confirm one
 * code, then the ten recovery codes are shown ONCE, and the session starts only when the person
 * says they have kept them, so the codes cannot vanish behind the next screen.
 *
 * Test contract: `two-step` with `data-mode` (verify | enrol | recovery-codes), `#two-step-code`,
 * `#two-step-recovery`, `two-step-qr`, `two-step-key`, `two-step-recovery-codes`.
 */
const groupKey = (key) => (key || '').replace(/(.{4})/g, '$1 ').trim();

/**
 * [1.201.0] One start per ticket, whatever mounts the screen: React mounts a component twice in
 * development, and each mount asked the server for a setup. The server now answers the same ticket
 * with the same secret, and the screen no longer asks twice. A failed start is forgotten, so trying
 * again asks again.
 */
const enrolmentStarts = new Map();
function startOnce(ticket, start) {
  if (!enrolmentStarts.has(ticket)) {
    enrolmentStarts.set(ticket, start(ticket).catch((err) => { enrolmentStarts.delete(ticket); throw err; }));
  }
  return enrolmentStarts.get(ticket);
}

export default function TwoStepForm({ challenge, onCancel }) {
  const { verifyTwoStep, startTwoStepEnrolment, confirmTwoStepEnrolment, finishTwoStepSession } = useAuth();
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [error, setError] = useState('');
  const [rejections, setRejections] = useState(0);
  const [busy, setBusy] = useState(false);
  const [setup, setSetup] = useState(null); // { qr, secret, account, issuer }
  const [issued, setIssued] = useState(null); // { token, user, recoveryCodes }
  const [kept, setKept] = useState(false);
  const [copied, setCopied] = useState(false);
  const codeRef = useRef(null);
  const enrolling = challenge.mode === 'enrol';

  useEffect(() => {
    if (!enrolling) return undefined;
    let live = true;
    startOnce(challenge.ticket, startTwoStepEnrolment)
      .then((data) => { if (live) setSetup(data); })
      .catch((err) => { if (live) setError(err); });
    return () => { live = false; };
    // The ticket is the whole input; one start per ticket.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [challenge.ticket, enrolling]);

  const fail = (err) => {
    setRejections((n) => n + 1);
    setError(typeof err === 'string' ? err : 'That code could not be checked. Please try again.');
    setCode('');
    codeRef.current?.focus();
  };

  const submit = async (event, given) => {
    event?.preventDefault();
    setError('');
    const value = useRecovery ? recovery.trim() : (given ?? code);
    if (!useRecovery && value.length !== CODE_LENGTH) { setError('Enter the 6 digits your authenticator app shows.'); return; }
    if (useRecovery && value.replace(/[^A-Za-z0-9]/g, '').length !== 10) { setError('A recovery code has 10 letters and numbers, like ABCDE-23456.'); return; }
    setBusy(true);
    try {
      if (enrolling) setIssued(await confirmTwoStepEnrolment(challenge.ticket, value));
      else await verifyTwoStep(challenge.ticket, value);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const copyCodes = async () => {
    try {
      await navigator.clipboard.writeText(issued.recoveryCodes.join('\n'));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const alert = error && (
    <div key={rejections} role="alert" className="alert alert-error animate-shake">
      <AlertCircle />
      <span>{error}</span>
    </div>
  );

  const back = (
    <p className="m-0 mt-6 text-center text-note text-slate-500">
      <button type="button" onClick={onCancel} className="auth-link inline-flex items-center gap-1">
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
        Back to sign in
      </button>
    </p>
  );

  // Step 3 of setting up: the recovery codes, once.
  if (issued) {
    return (
      <div data-testid="two-step" data-mode="recovery-codes">
        <div className="text-center">
          <h1 className="m-0 text-2xl font-bold tracking-tight text-slate-900">Keep your recovery codes</h1>
          <p className="m-0 mt-1 text-note leading-relaxed text-slate-500">
            If you lose your phone, each code signs you in once. They are shown only now. Write them down or save them somewhere safe, away from your phone.
          </p>
        </div>
        <ul data-testid="two-step-recovery-codes" className="m-0 mt-5 grid list-none grid-cols-1 gap-2 p-0 min-[360px]:grid-cols-2">
          {issued.recoveryCodes.map((c) => (
            <li key={c} className="rounded-lg border border-line bg-slate-50 px-3 py-2 text-center font-mono text-sm font-semibold tracking-wider text-slate-900">{c}</li>
          ))}
        </ul>
        <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={copyCodes}>
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            {copied ? 'Copied' : 'Copy codes'}
          </Button>
        </div>
        <label className="mt-5 flex items-start gap-2 text-note text-slate-700">
          <input type="checkbox" checked={kept} onChange={(e) => setKept(e.target.checked)} className="mt-1 h-4 w-4 flex-shrink-0" />
          <span>I have kept these codes somewhere safe.</span>
        </label>
        <Button type="button" variant="brand" size="lg" className="mt-4 w-full rounded-full" disabled={!kept} onClick={() => finishTwoStepSession(issued)}>
          <span>Continue</span>
          <ArrowRight className="h-4 w-4" />
        </Button>
      </div>
    );
  }

  return (
    <div data-testid="two-step" data-mode={challenge.mode}>
      <div className="text-center">
        <ShieldCheck className="mx-auto h-8 w-8 text-brand-600" aria-hidden="true" />
        <h1 className="m-0 mt-2 text-2xl font-bold tracking-tight text-slate-900">
          {enrolling ? 'Set up two-step sign-in' : 'Enter your sign-in code'}
        </h1>
        <p className="m-0 mt-1 text-note leading-relaxed text-slate-500">
          {enrolling
            ? 'Your account needs a code from an authenticator app at every sign-in. Scan this with the app on your phone (Google Authenticator, Microsoft Authenticator or similar), then enter the code it shows.'
            : 'Open the authenticator app on your phone and enter the 6-digit code it shows for Enlogada Clinic.'}
        </p>
      </div>

      {enrolling && (
        <div className="mt-5 flex flex-col items-center gap-3">
          {setup ? (
            <>
              <img data-testid="two-step-qr" src={setup.qr} alt="QR code to add Enlogada Clinic to your authenticator app" className="h-48 w-48 rounded-lg border border-line bg-white p-2" />
              <div className="w-full text-center">
                <p className="m-0 text-fine text-slate-500">Can&apos;t scan it? In the app, choose to enter a setup key, and type:</p>
                <p data-testid="two-step-key" data-key={setup.secret} className="m-0 mt-1 break-all font-mono text-sm font-semibold tracking-wider text-slate-900">{groupKey(setup.secret)}</p>
                <p className="m-0 mt-1 break-all text-meta text-slate-500">Account: {setup.account}</p>
              </div>
            </>
          ) : !error && (
            <p className="m-0 text-note text-slate-500">Preparing your code…</p>
          )}
        </div>
      )}

      <form onSubmit={submit} className="mt-5 space-y-4" noValidate>
        {alert}
        {useRecovery ? (
          <div>
            <label htmlFor="two-step-recovery" className="field-label">Recovery code</label>
            <div className="relative">
              <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
              <Input
                id="two-step-recovery"
                autoComplete="off"
                spellCheck={false}
                placeholder="ABCDE-23456"
                value={recovery}
                onChange={(e) => setRecovery(e.target.value)}
                className="h-11 pl-10 font-mono uppercase"
                disabled={busy}
              />
            </div>
          </div>
        ) : (
          <div>
            <label htmlFor="two-step-code" className="field-label">Code from your authenticator app</label>
            <CodeInput
              id="two-step-code"
              ref={codeRef}
              value={code}
              onChange={setCode}
              onComplete={(full) => submit(null, full)}
              disabled={busy || (enrolling && !setup)}
              invalid={Boolean(error)}
              autoFocus
            />
          </div>
        )}
        <Button type="submit" variant="brand" size="lg" loading={busy} className="w-full rounded-full" disabled={enrolling && !setup}>
          <span>{enrolling ? 'Turn on two-step sign-in' : 'Continue'}</span>
          <ArrowRight className="h-4 w-4" />
        </Button>
      </form>

      {!enrolling && (
        <p className="m-0 mt-4 text-center text-fine text-slate-500">
          <button type="button" className="auth-link" onClick={() => { setUseRecovery((v) => !v); setError(''); }}>
            {useRecovery ? 'Use the code from my app' : 'Lost your phone? Use a recovery code'}
          </button>
        </p>
      )}
      {!enrolling && (
        <p className="m-0 mt-2 text-center text-meta text-slate-500">
          No phone and no recovery code? Ask an Admin to reset your two-step sign-in.
        </p>
      )}
      {back}
    </div>
  );
}
