import { useState, type FormEvent } from "react";
import type { MiniAppApi } from "../api/calls";
import { ApiError } from "../api/resilience";

export interface UnlockFormProps {
  api: MiniAppApi;
  onUnlocked: () => void;
}

export function UnlockForm({ api, onUnlocked }: UnlockFormProps) {
  const [code, setCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const digits = code.replace(/\D/g, "");
    if (digits.length !== 6) {
      setError("Enter the 6 digits from your authenticator app.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await api.unlockTerminals(digits);
      setCode("");
      onUnlocked();
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : "Wrong unlock code. Try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="card">
      <h2 className="section-title">Terminals are locked</h2>
      <p className="hint-text">Enter the 6-digit code from your authenticator app to see your sessions.</p>
      <form className="form-stack" onSubmit={(e) => void handleSubmit(e)}>
        <div className="field">
          <label htmlFor="unlock-code">6-digit code</label>
          <input
            id="unlock-code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            placeholder="000000"
            required
          />
        </div>
        {error ? (
          <div className="banner banner-error" role="alert">
            {error}
          </div>
        ) : null}
        <button
          type="submit"
          className="btn-primary btn-full"
          disabled={submitting || code.length !== 6}
        >
          {submitting ? "Unlocking..." : "Unlock"}
        </button>
      </form>
    </section>
  );
}
