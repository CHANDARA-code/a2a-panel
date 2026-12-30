import { useState, type FormEvent } from "react";
import { ApiError } from "../api/resilience";
import { isLockedError } from "../state/useRequest";

export interface RenameFormProps {
  id: string;
  current: string;
  onSave: (name: string) => Promise<unknown>;
  onSaved: () => void;
  onLocked: () => void;
}

export function RenameForm({ id, current, onSave, onSaved, onLocked }: RenameFormProps) {
  const [name, setName] = useState(current);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving || !name.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(name.trim());
      onSaved();
    } catch (err: unknown) {
      if (isLockedError(err)) onLocked();
      else setError(err instanceof ApiError ? err.message : "Could not change the name.");
      setSaving(false);
    }
  };

  return (
    <form className="form-stack" onSubmit={(e) => void handleSubmit(e)}>
      <div className="field">
        <label htmlFor={id}>New name</label>
        <input id={id} type="text" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      {error ? (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      ) : null}
      <button type="submit" className="btn-primary btn-full" disabled={saving || !name.trim()}>
        {saving ? "Saving..." : "Save name"}
      </button>
    </form>
  );
}
