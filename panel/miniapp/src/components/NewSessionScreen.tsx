import { useEffect, useState, type FormEvent } from "react";
import type { MiniAppApi } from "../api/calls";
import { ApiError } from "../api/resilience";
import { useDraft, useKept } from "../state/keptValues";
import { useRequest } from "../state/useRequest";
import type { Approval, Autonomy, Conversation, Effort, Options, Permissions, SessionKind } from "../types";
import { effortOf, modeOf } from "../../../src/agentModes";
import { kindLabel } from "./format";
import { ModeFields } from "./ModeFields";
import { UnlockForm } from "./UnlockForm";

const KINDS: SessionKind[] = ["claude", "codex", "agy", "shell"];
const OTHER_FOLDER = "other";

export interface NewSessionScreenProps {
  permissions: Permissions;
  api: MiniAppApi;
  onBack: () => void;
  onApprovalCreated: (approval: Approval) => void;
  onStateRefresh: () => void;
}

function foldersOf(options: Options | null, conversations: Conversation[] | null) {
  const folders = new Map<string, string>();
  for (const { path, name } of options?.workspaces ?? []) folders.set(path, name);
  for (const { folder, folderName } of conversations ?? []) folders.set(folder, folderName);
  return [...folders].map(([path, name]) => ({ path, name }));
}

export function NewSessionScreen({
  permissions,
  api,
  onBack,
  onApprovalCreated,
  onStateRefresh,
}: NewSessionScreenProps) {
  const [options, setOptions] = useKept<Options | null>("new.options", null);
  const [conversations] = useKept<Conversation[] | null>("conversations", null);
  const [kind, setKind] = useKept<SessionKind>("session.kind", "claude");
  const [name, setName] = useKept("session.name", "");
  const [chosenFolder, setChosenFolder] = useKept("session.folder", "");
  const [otherFolder, setOtherFolder] = useKept("session.otherFolder", "");
  const [account, setAccount] = useKept("session.account", "");
  const [autonomy, setAutonomy] = useKept<Autonomy>("session.autonomy", "ask");
  const [effort, setEffort] = useKept<Effort | null>("session.effort", null);
  const [prompt, setPrompt] = useDraft("session.new");
  const [locked, setLocked] = useState(permissions.terminals !== "unlocked");
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const { busyKind, error, send } = useRequest({
    api,
    onCreated: onApprovalCreated,
    onLocked: () => setLocked(true),
  });

  useEffect(() => {
    if (permissions.terminals !== "unlocked") setLocked(true);
  }, [permissions.terminals]);

  useEffect(() => {
    const controller = new AbortController();
    api
      .fetchOptions(controller.signal)
      .then(setOptions)
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setOptionsError(err instanceof ApiError ? err.message : "Could not load the choices.");
        }
      });
    return () => controller.abort();
  }, [api, setOptions]);

  const folders = foldersOf(options, conversations);
  const folder = chosenFolder || folders[0]?.path || OTHER_FOLDER;
  const workspace = folder === OTHER_FOLDER ? otherFolder.trim() : folder;
  const accounts = (options?.accounts ?? []).filter((item) => item.provider === kind);
  const isShell = kind === "shell";
  const mode = kind === "shell" ? null : modeOf(kind, autonomy).id;
  const chosenEffort = kind === "shell" ? null : effortOf(kind, effort);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const firstMessage = prompt.trim();
    void send(
      {
        kind: "session-start",
        params: {
          kind,
          workspace,
          ...(name.trim() ? { name: name.trim() } : {}),
          ...(firstMessage ? { prompt: firstMessage } : {}),
          ...(mode ? { autonomy: mode } : {}),
          ...(chosenEffort ? { effort: chosenEffort } : {}),
          ...(!isShell && account ? { account } : {}),
        },
      },
      () => {
        setPrompt("");
        setName("");
      },
    );
  };

  return (
    <div className="screen detail-screen">
      <div className="detail-header">
        <button type="button" className="btn-ghost back-btn" onClick={onBack}>
          Back
        </button>
        <h1 className="detail-title">New session</h1>
      </div>

      {locked ? (
        <UnlockForm
          api={api}
          onUnlocked={() => {
            setLocked(false);
            onStateRefresh();
          }}
        />
      ) : (
        <section className="card">
          <form className="form-stack" onSubmit={handleSubmit}>
            <div className="segmented" role="group" aria-label="Type of session">
              {KINDS.map((item) => (
                <button
                  key={item}
                  type="button"
                  className={`segmented-btn ${kind === item ? "segmented-active" : ""}`}
                  aria-pressed={kind === item}
                  onClick={() => {
                    setKind(item);
                    setAccount("");
                  }}
                >
                  {kindLabel(item)}
                </button>
              ))}
            </div>
            {isShell ? (
              <p className="hint-text">
                A normal terminal. Run any other tool in it, for example aider, opencode or npm run dev.
              </p>
            ) : null}

            <div className="field">
              <label htmlFor="session-folder">Folder</label>
              <select id="session-folder" value={folder} onChange={(e) => setChosenFolder(e.target.value)}>
                {folders.map((item) => (
                  <option key={item.path} value={item.path}>
                    {item.name}
                  </option>
                ))}
                <option value={OTHER_FOLDER}>Another folder...</option>
              </select>
              {folder === OTHER_FOLDER ? (
                <input
                  type="text"
                  aria-label="Full path of the folder"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={otherFolder}
                  onChange={(e) => setOtherFolder(e.target.value)}
                  placeholder="~/projects/shop"
                />
              ) : (
                <p className="hint-text wrap-anywhere">{folder}</p>
              )}
            </div>
            {optionsError && !options ? <p className="hint-text">{optionsError}</p> : null}

            <div className="field">
              <label htmlFor="session-name">Name (optional)</label>
              <input
                id="session-name"
                type="text"
                maxLength={60}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="For example: shop"
              />
            </div>

            {kind === "shell" || !mode ? null : (
              <>
                <div className="field">
                  <label htmlFor="session-account">Account</label>
                  <select id="session-account" value={account} onChange={(e) => setAccount(e.target.value)}>
                    <option value="">Default</option>
                    {accounts.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </div>
                <ModeFields
                  id="session-new-mode"
                  kind={kind}
                  autonomy={mode}
                  effort={chosenEffort}
                  onAutonomy={setAutonomy}
                  onEffort={setEffort}
                />
              </>
            )}

            <div className="field">
              <label htmlFor="session-prompt">
                {isShell ? "First command (optional)" : "First message (optional)"}
              </label>
              <textarea
                id="session-prompt"
                rows={3}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
              />
            </div>

            {error ? (
              <div className="banner banner-error" role="alert">
                {error}
              </div>
            ) : null}
            <button type="submit" className="btn-primary btn-full" disabled={busyKind !== null || !workspace}>
              {busyKind ? "Creating request..." : "Continue"}
            </button>
          </form>
        </section>
      )}
    </div>
  );
}
