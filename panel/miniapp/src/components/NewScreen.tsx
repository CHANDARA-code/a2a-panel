import { useEffect, useRef, useState, type FormEvent } from "react";
import { generateClientId, type MiniAppApi } from "../api/calls";
import { ApiError } from "../api/resilience";
import { useDraft, useKept } from "../state/keptValues";
import type { Approval, Options, Permissions } from "../types";

const KEYBOARD_CLOSE_MS = 1000;

function stillOffered(chosen: string, offered: string[]): string {
  return offered.includes(chosen) ? chosen : (offered[0] ?? "");
}

export interface NewScreenProps {
  permissions: Permissions;
  api: MiniAppApi;
  onApprovalCreated: (approval: Approval) => void;
}

const NOTHING_OFFERED: Options = { roles: [], accounts: [], teams: [], workspaces: [], modes: [], efforts: [] };

export function NewScreen({
  permissions,
  api,
  onApprovalCreated,
}: NewScreenProps) {
  const [kind, setKind] = useKept<"agent" | "team">("new.kind", "agent");
  const [options, setOptions] = useKept<Options | null>("new.options", null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [optionsTry, setOptionsTry] = useState(0);
  const { roles, accounts, teams, workspaces, modes, efforts } = options ?? NOTHING_OFFERED;
  const stillLoading = options ? null : <option value="">{optionsError ? "Not available" : "Loading..."}</option>;

  const [role, setRole] = useKept("new.role", "");
  const [account, setAccount] = useKept("new.account", "");
  const [workspace, setWorkspace] = useKept("new.workspace", "");
  const [prompt, setPrompt] = useDraft("prompt");
  const [showMore, setShowMore] = useKept("new.more", false);
  const [mode, setMode] = useKept<"" | "accept-edits" | "plan">("new.mode", "");
  const [effort, setEffort] = useKept<"" | "low" | "medium" | "high">("new.effort", "");

  const [teamId, setTeamId] = useKept("new.team", "");
  const [goal, setGoal] = useDraft("goal");
  const [teamWorkspace, setTeamWorkspace] = useKept("new.teamWorkspace", "");

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const [leaderText, setLeaderText] = useDraft("leader");
  const messageRef = useRef({ text: "", clientId: "" });
  const [sendingMsg, setSendingMsg] = useState(false);
  const [msgNotice, setMsgNotice] = useState<{ type: "ok" | "error"; text: string } | null>(null);
  const msgNoticeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!msgNotice) return;
    const viewport = window.visualViewport;
    const reveal = () => msgNoticeRef.current?.scrollIntoView?.({ block: "center" });
    const stop = () => viewport?.removeEventListener("resize", reveal);
    reveal();
    viewport?.addEventListener("resize", reveal);
    const timer = setTimeout(stop, KEYBOARD_CLOSE_MS);
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [msgNotice]);

  useEffect(() => {
    if (!permissions.startWork) return;
    const controller = new AbortController();
    setOptionsError(null);

    api
      .fetchOptions(controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setOptions(data);
        const folders = data.workspaces.map(({ path }) => path);
        setRole((prev) => stillOffered(prev, data.roles.map(({ id }) => id)));
        setTeamId((prev) => stillOffered(prev, data.teams.map(({ id }) => id)));
        setWorkspace((prev) => stillOffered(prev, folders));
        setTeamWorkspace((prev) => stillOffered(prev, ["", ...folders]));
        setAccount((prev) => stillOffered(prev, ["", ...data.accounts.map(({ id }) => id)]));
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setOptionsError(err instanceof ApiError ? err.message : "Could not load options.");
      });

    return () => controller.abort();
  }, [api, optionsTry, permissions.startWork, setAccount, setOptions, setRole, setTeamId, setTeamWorkspace, setWorkspace]);

  const handleAgentSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const trimmedPrompt = prompt.trim();
    if (!role || !workspace || !trimmedPrompt) {
      setSubmitError("Fill in role, workspace and prompt.");
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const approval = await api.createRequest({
        kind: "start-task",
        params: {
          role,
          workspace,
          prompt: trimmedPrompt,
          ...(account ? { account } : {}),
          ...(mode ? { mode } : {}),
          ...(effort ? { effort } : {}),
        },
      });
      setPrompt("");
      onApprovalCreated(approval);
    } catch (err: unknown) {
      setSubmitError(err instanceof ApiError ? err.message : "Could not create request.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleTeamSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const trimmedGoal = goal.trim();
    if (!teamId || !trimmedGoal) {
      setSubmitError("Choose a team and write a goal.");
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const approval = await api.createRequest({
        kind: "start-team",
        params: {
          teamId,
          goal: trimmedGoal,
          ...(teamWorkspace ? { workspace: teamWorkspace } : {}),
        },
      });
      setGoal("");
      onApprovalCreated(approval);
    } catch (err: unknown) {
      setSubmitError(err instanceof ApiError ? err.message : "Could not create request.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleMessageSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (sendingMsg) return;
    const trimmed = leaderText.trim();
    if (!trimmed) return;
    setSendingMsg(true);
    setMsgNotice(null);
    if (messageRef.current.text !== trimmed) {
      messageRef.current = { text: trimmed, clientId: generateClientId() };
    }
    try {
      const res = await api.sendMessage(trimmed, messageRef.current.clientId);
      messageRef.current = { text: "", clientId: "" };
      setLeaderText("");
      setMsgNotice({
        type: "ok",
        text: res.delivered
          ? "Message sent to your team leader."
          : "Message saved for your team leader.",
      });
    } catch (err: unknown) {
      setMsgNotice({
        type: "error",
        text: err instanceof ApiError ? err.message : "Could not send message.",
      });
    } finally {
      setSendingMsg(false);
    }
  };

  return (
    <div className="screen">
      {!permissions.startWork ? (
        <section className="card" aria-label="Start work disabled">
          <h2 className="section-title">Starting work is turned off</h2>
          <p className="hint-text">
            {permissions.startWorkReason ||
              "Starting new tasks and teams is disabled in the panel settings."}
          </p>
        </section>
      ) : (
        <section className="card">
          <div className="segmented" role="group" aria-label="Work type">
            <button
              type="button"
              className={`segmented-btn ${kind === "agent" ? "segmented-active" : ""}`}
              aria-pressed={kind === "agent"}
              onClick={() => {
                setKind("agent");
                setSubmitError(null);
              }}
            >
              One agent
            </button>
            <button
              type="button"
              className={`segmented-btn ${kind === "team" ? "segmented-active" : ""}`}
              aria-pressed={kind === "team"}
              onClick={() => {
                setKind("team");
                setSubmitError(null);
              }}
            >
              Team
            </button>
          </div>

          {optionsError ? (
            <div className="banner banner-error" role="alert">
              {optionsError}
              <button type="button" className="btn-link" onClick={() => setOptionsTry((count) => count + 1)}>
                Try again
              </button>
            </div>
          ) : null}

          {kind === "agent" ? (
            <form className="form-stack" onSubmit={(e) => void handleAgentSubmit(e)}>
              <div className="field">
                <label htmlFor="new-role">Role</label>
                <select
                  id="new-role"
                  disabled={!options}
                  value={role}
                  onChange={(e) => setRole(e.target.value)}
                  required
                >
                  {stillLoading}
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="new-account">Account</label>
                <select
                  id="new-account"
                  disabled={!options}
                  value={account}
                  onChange={(e) => setAccount(e.target.value)}
                >
                  <option value="">Default</option>
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.label} ({acc.provider})
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="new-workspace">Workspace</label>
                <select
                  id="new-workspace"
                  disabled={!options}
                  value={workspace}
                  onChange={(e) => setWorkspace(e.target.value)}
                  required
                >
                  {stillLoading}
                  {workspaces.map((ws) => (
                    <option key={ws.path} value={ws.path}>
                      {ws.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="new-prompt">Prompt</label>
                <textarea
                  id="new-prompt"
                  rows={4}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="Describe what the agent should do"
                  required
                />
              </div>

              <div>
                <button
                  type="button"
                  className="btn-link"
                  aria-expanded={showMore}
                  onClick={() => setShowMore((v) => !v)}
                >
                  {showMore ? "Hide more" : "More"}
                </button>
              </div>

              {showMore ? (
                <div className="form-stack more-box">
                  <div className="field">
                    <label htmlFor="new-mode">Mode</label>
                    <select
                      id="new-mode"
                      value={mode}
                      onChange={(e) =>
                        setMode(e.target.value as "" | "accept-edits" | "plan")
                      }
                    >
                      <option value="">Default</option>
                      {modes.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="field">
                    <label htmlFor="new-effort">Effort</label>
                    <select
                      id="new-effort"
                      value={effort}
                      onChange={(e) =>
                        setEffort(e.target.value as "" | "low" | "medium" | "high")
                      }
                    >
                      <option value="">Default</option>
                      {efforts.map((ef) => (
                        <option key={ef} value={ef}>
                          {ef}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ) : null}

              {submitError ? (
                <div className="banner banner-error" role="alert">
                  {submitError}
                </div>
              ) : null}

              <button
                type="submit"
                className="btn-primary btn-full"
                disabled={submitting || !options || !prompt.trim()}
              >
                {submitting ? "Creating request..." : "Continue"}
              </button>
            </form>
          ) : null}

          {kind === "team" ? (
            <form className="form-stack" onSubmit={(e) => void handleTeamSubmit(e)}>
              <div className="field">
                <label htmlFor="new-team">Team</label>
                <select
                  id="new-team"
                  disabled={!options}
                  value={teamId}
                  onChange={(e) => setTeamId(e.target.value)}
                  required
                >
                  {stillLoading}
                  {teams.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="new-goal">Goal</label>
                <textarea
                  id="new-goal"
                  rows={4}
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                  placeholder="Describe the goal for the team"
                  required
                />
              </div>

              <div className="field">
                <label htmlFor="new-team-workspace">Workspace</label>
                <select
                  id="new-team-workspace"
                  disabled={!options}
                  value={teamWorkspace}
                  onChange={(e) => setTeamWorkspace(e.target.value)}
                >
                  <option value="">Team default</option>
                  {workspaces.map((ws) => (
                    <option key={ws.path} value={ws.path}>
                      {ws.name}
                    </option>
                  ))}
                </select>
              </div>

              {submitError ? (
                <div className="banner banner-error" role="alert">
                  {submitError}
                </div>
              ) : null}

              <button
                type="submit"
                className="btn-primary btn-full"
                disabled={submitting || !options || !goal.trim()}
              >
                {submitting ? "Creating request..." : "Continue"}
              </button>
            </form>
          ) : null}
        </section>
      )}

      <section className="card">
        <h2 className="section-title">Message to your team leader</h2>
        <form className="form-stack" onSubmit={(e) => void handleMessageSubmit(e)}>
          <div className="field">
            <label htmlFor="leader-message">Message</label>
            <textarea
              id="leader-message"
              rows={2}
              value={leaderText}
              onChange={(e) => setLeaderText(e.target.value)}
              placeholder="Write a short note for your team leader"
            />
          </div>
          {msgNotice ? (
            <div
              ref={msgNoticeRef}
              className={`banner ${msgNotice.type === "error" ? "banner-error" : "banner-ok"}`}
              aria-live="polite"
            >
              {msgNotice.text}
            </div>
          ) : null}
          <button
            type="submit"
            className="btn-secondary btn-full"
            disabled={sendingMsg || !leaderText.trim()}
          >
            {sendingMsg ? "Sending..." : "Send message"}
          </button>
        </form>
      </section>
    </div>
  );
}
