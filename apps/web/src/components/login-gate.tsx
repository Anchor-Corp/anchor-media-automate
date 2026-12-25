"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, SESSION_ENDED_EVENT, fetchSession, logIn } from "../lib/api";

type GateState = "checking" | "locked" | "open";

function loginErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const message = (error.body as { error?: unknown } | null)?.error;
    if (typeof message === "string") return message;
  }
  return "ログインできませんでした。通信状況を確認して、もう一度お試しください";
}

function LoginForm({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await logIn(password);
      onLoggedIn();
    } catch (failure) {
      setError(loginErrorText(failure));
      setPassword("");
      setBusy(false);
    }
  };

  return (
    <div className="login-screen" role="dialog" aria-modal="true" aria-labelledby="login-title">
      <form className="login-card" onSubmit={submit}>
        <div className="row gap-12">
          <span className="brand-mark">A</span>
          <strong id="login-title">Anchor Media にログイン</strong>
        </div>
        <label className="field">
          <span className="small">パスワード</span>
          <input className="input" type="password" autoComplete="current-password" autoFocus required maxLength={200} value={password} onChange={(event) => setPassword(event.target.value)} />
        </label>
        {error ? <p className="warn-text small" role="alert">{error}</p> : null}
        <button className="btn primary block" type="submit" disabled={busy || password.length === 0}>
          {busy ? "確認中…" : "ログイン"}
        </button>
      </form>
    </div>
  );
}

/**
 * Shows the app only after a login. When a session ends while the app is open the login covers it instead of
 * replacing it, so nothing typed is lost.
 */
export function LoginGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GateState>("checking");
  /** The app has been shown once: keep it mounted under the login. */
  const [entered, setEntered] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const open = () => {
      setEntered(true);
      setState("open");
    };
    fetchSession()
      .then(() => !cancelled && open())
      .catch((error: unknown) => {
        if (cancelled) return;
        // Only the API's own refusal locks the app; with the API unreachable the app shows its offline state.
        const refused = error instanceof ApiError && (error.status === 401 || error.status === 503);
        if (refused) setState("locked");
        else open();
      });
    const lock = () => setState("locked");
    window.addEventListener(SESSION_ENDED_EVENT, lock);
    return () => {
      cancelled = true;
      window.removeEventListener(SESSION_ENDED_EVENT, lock);
    };
  }, []);

  return (
    <>
      {entered ? <div inert={state === "locked"}>{children}</div> : null}
      {state === "locked" ? (
        <LoginForm
          onLoggedIn={() => {
            setEntered(true);
            setState("open");
          }}
        />
      ) : null}
    </>
  );
}
