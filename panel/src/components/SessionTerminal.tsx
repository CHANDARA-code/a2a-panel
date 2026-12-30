import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { Alert, App as AntApp, Button, Flex, Input, Skeleton, Tag, Typography, theme } from "antd";
import { SendOutlined } from "@ant-design/icons";
import type { ITheme, Terminal } from "@xterm/xterm";
import { api, streamSession } from "../api";
import type { Session, SessionStreamStatus } from "../api";
import { useTheme } from "../theme";

export interface SessionTerminalProps {
  session: Session;
  isMobile: boolean;
  onSessionUpdated?: (session: Session) => void;
}

const MIN_COLS = 20;
const MAX_COLS = 400;
const MIN_ROWS = 5;
const MAX_ROWS = 200;
const RESIZE_DEBOUNCE_MS = 200;

const QUICK_KEYS: { label: string; ariaLabel: string; sequence: string }[] = [
  { label: "Enter", ariaLabel: "Send Enter key", sequence: "\r" },
  { label: "Esc", ariaLabel: "Send Escape key", sequence: "\x1b" },
  { label: "Up", ariaLabel: "Send Up arrow key", sequence: "\x1b[A" },
  { label: "Down", ariaLabel: "Send Down arrow key", sequence: "\x1b[B" },
  { label: "Tab", ariaLabel: "Send Tab key", sequence: "\t" },
  { label: "Ctrl+C", ariaLabel: "Send Control C", sequence: "\x03" },
];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function isOscQuery(data: string): boolean {
  return data.split(";").some((part) => part.trim() === "?");
}

const JOINED_SYLLABLE =
  /[\u0900-\u0DFF\u1000-\u109F\u1780-\u17B3](?:[\u094D\u09CD\u0A4D\u0ACD\u0B4D\u0BCD\u0C4D\u0CCD\u0D4D\u1039\u17D2][\u0900-\u0DFF\u1000-\u109F\u1780-\u17B3]|\p{M})+/gu;

export function joinedSyllables(text: string): [number, number][] {
  return [...text.matchAll(JOINED_SYLLABLE)].map((match) => [match.index, match.index + match[0].length]);
}

export function registerSilentQueryHandlers(term: Terminal): void {
  term.parser.registerCsiHandler({ final: "c" }, () => true);
  term.parser.registerCsiHandler({ prefix: ">", final: "c" }, () => true);
  term.parser.registerCsiHandler({ prefix: "=", final: "c" }, () => true);
  term.parser.registerCsiHandler({ final: "n" }, () => true);
  term.parser.registerCsiHandler({ prefix: "?", final: "n" }, () => true);
  term.parser.registerCsiHandler({ prefix: "?", intermediates: "$", final: "p" }, () => true);
  term.parser.registerCsiHandler({ intermediates: "$", final: "p" }, () => true);
  term.parser.registerCsiHandler({ prefix: ">", final: "q" }, () => true);

  for (const oscCode of [4, 10, 11, 12]) {
    term.parser.registerOscHandler(oscCode, (data) => isOscQuery(data));
  }

  term.parser.registerOscHandler(8, () => true);
}

export function SessionTerminal({ session, isMobile, onSessionUpdated }: SessionTerminalProps) {
  const { token } = theme.useToken();
  const { mode } = useTheme();
  const { message } = AntApp.useApp();

  const containerRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const stoppedRef = useRef(session.state === "stopped");
  const seenSessionsRef = useRef<Set<string>>(new Set());
  const inFlightRef = useRef(false);
  const pendingInputRef = useRef("");
  const generationRef = useRef(0);
  const onSessionUpdatedRef = useRef(onSessionUpdated);
  onSessionUpdatedRef.current = onSessionUpdated;

  const [terminalReady, setTerminalReady] = useState(false);
  const [streamStatus, setStreamStatus] = useState<SessionStreamStatus>("connecting");
  const [streamError, setStreamError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);

  const isStopped = session.state === "stopped";
  stoppedRef.current = isStopped;

  const xtermTheme = useMemo<ITheme>(() => {
    if (mode === "dark") {
      return {
        background: token.colorBgBase,
        foreground: token.colorText,
        cursor: token.colorPrimary,
        cursorAccent: token.colorBgBase,
        selectionBackground: "rgba(217, 123, 87, 0.35)",
        black: "#26241F",
        red: "#D9705A",
        green: "#6FA085",
        yellow: "#D0A85C",
        blue: "#6B9BD2",
        magenta: "#B585B8",
        cyan: "#6CA6A6",
        white: "#E3E1D9",
        brightBlack: "#7A766D",
        brightRed: "#E88B77",
        brightGreen: "#8BBCA1",
        brightYellow: "#E2C07A",
        brightBlue: "#8BB5E4",
        brightMagenta: "#CCA2CF",
        brightCyan: "#8CC2C2",
        brightWhite: "#FAF9F5",
      };
    }
    return {
      background: token.colorBgBase,
      foreground: token.colorText,
      cursor: token.colorPrimary,
      cursorAccent: token.colorBgBase,
      selectionBackground: "rgba(193, 95, 60, 0.22)",
      black: "#1F1E1C",
      red: "#B3492F",
      green: "#3E6B55",
      yellow: "#946E22",
      blue: "#2E5E99",
      magenta: "#7E4B82",
      cyan: "#2C6E70",
      white: "#6B6862",
      brightBlack: "#6B6862",
      brightRed: "#C95A3F",
      brightGreen: "#4A7862",
      brightYellow: "#B08838",
      brightBlue: "#3F73B3",
      brightMagenta: "#965E9B",
      brightCyan: "#3B878A",
      brightWhite: "#1F1E1C",
    };
  }, [mode, token.colorBgBase, token.colorPrimary, token.colorText]);

  const xtermThemeRef = useRef(xtermTheme);
  xtermThemeRef.current = xtermTheme;

  const enqueueInput = useCallback(
    (chunk: string) => {
      const generation = generationRef.current;
      if (!chunk || stoppedRef.current) return;
      pendingInputRef.current += chunk;
      if (inFlightRef.current) return;

      const drain = async () => {
        inFlightRef.current = true;
        while (pendingInputRef.current.length > 0 && generationRef.current === generation) {
          const batch = pendingInputRef.current;
          pendingInputRef.current = "";
          try {
            await api.sendSessionInput(session.id, batch);
          } catch (err) {
            if (generationRef.current === generation) {
              message.error(err instanceof Error ? err.message : "Could not send input to this session.");
            }
          }
        }
        if (generationRef.current === generation) {
          inFlightRef.current = false;
        }
      };

      void drain();
    },
    [message, session.id],
  );

  useEffect(() => {
    if (session.state !== "done") {
      seenSessionsRef.current.delete(session.id);
      return;
    }
    if (seenSessionsRef.current.has(session.id)) return;
    seenSessionsRef.current.add(session.id);
    api
      .markSessionSeen(session.id)
      .then((updated) => onSessionUpdatedRef.current?.(updated))
      .catch(() => {});
  }, [session.id, session.state]);

  useEffect(() => {
    const term = terminalRef.current;
    if (!term) return;
    term.options.theme = { ...xtermTheme };
    term.options.disableStdin = isStopped;
  }, [xtermTheme, isStopped]);

  useEffect(() => {
    generationRef.current += 1;
    pendingInputRef.current = "";
    inFlightRef.current = false;
    setTerminalReady(false);
    setStreamStatus("connecting");
    setStreamError(null);

    const abortController = new AbortController();
    let term: Terminal | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let resizeTimer: number | null = null;
    let dataDisposable: { dispose(): void } | null = null;
    let lastSentSize = { cols: session.cols, rows: session.rows };

    const init = async () => {
      const [{ Terminal: XTerm }, { FitAddon }] = await Promise.all([
        import("@xterm/xterm"),
        import("@xterm/addon-fit"),
        import("@xterm/xterm/css/xterm.css"),
      ]);

      if (abortController.signal.aborted || !containerRef.current) return;

      const instance = new XTerm({
        allowProposedApi: true,
        cursorBlink: true,
        fontSize: isMobile ? 12 : 13,
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
        scrollback: 5000,
        disableStdin: stoppedRef.current,
        theme: { ...xtermThemeRef.current },
        linkHandler: {
          activate: () => {},
        },
      });
      term = instance;
      terminalRef.current = instance;

      registerSilentQueryHandlers(instance);

      const fitAddon = new FitAddon();
      instance.loadAddon(fitAddon);
      instance.open(containerRef.current);
      instance.registerCharacterJoiner(joinedSyllables);
      setTerminalReady(true);

      dataDisposable = instance.onData((data) => {
        enqueueInput(data);
      });

      const scheduleResize = () => {
        if (abortController.signal.aborted) return;
        try {
          fitAddon.fit();
        } catch {
          return;
        }
        const cols = clamp(instance.cols, MIN_COLS, MAX_COLS);
        const rows = clamp(instance.rows, MIN_ROWS, MAX_ROWS);
        if (cols === lastSentSize.cols && rows === lastSentSize.rows) return;
        if (stoppedRef.current) return;

        if (resizeTimer !== null) {
          window.clearTimeout(resizeTimer);
        }
        resizeTimer = window.setTimeout(() => {
          resizeTimer = null;
          if (abortController.signal.aborted || stoppedRef.current) return;
          const nextCols = clamp(instance.cols, MIN_COLS, MAX_COLS);
          const nextRows = clamp(instance.rows, MIN_ROWS, MAX_ROWS);
          if (nextCols === lastSentSize.cols && nextRows === lastSentSize.rows) return;
          lastSentSize = { cols: nextCols, rows: nextRows };
          api.resizeSession(session.id, nextCols, nextRows).catch(() => {});
        }, RESIZE_DEBOUNCE_MS);
      };

      scheduleResize();

      resizeObserver = new ResizeObserver(() => {
        scheduleResize();
      });
      resizeObserver.observe(containerRef.current);

      void streamSession(session.id, {
        signal: abortController.signal,
        onEvent: (event) => {
          if (abortController.signal.aborted) return;
          if (event.type === "snapshot") {
            instance.reset();
            if (event.data) instance.write(event.data);
          } else if (event.type === "data") {
            if (event.data) instance.write(event.data);
          }
        },
        onStatusChange: (status, err) => {
          if (abortController.signal.aborted) return;
          setStreamStatus(status);
          setStreamError(err ?? null);
        },
      });
    };

    void init();

    return () => {
      generationRef.current += 1;
      abortController.abort();
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
        resizeTimer = null;
      }
      resizeObserver?.disconnect();
      dataDisposable?.dispose();
      term?.dispose();
      if (terminalRef.current === term) {
        terminalRef.current = null;
      }
    };
  }, [session.id, session.startedAt, enqueueInput, isMobile]);

  const sendMessage = async () => {
    const text = draft;
    if (!text.trim() || sending || isStopped) return;
    setSending(true);
    try {
      await api.sendSessionMessage(session.id, text);
      setDraft("");
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Could not send message.");
    } finally {
      setSending(false);
    }
  };

  const handleDraftKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void sendMessage();
    }
  };

  return (
    <Flex vertical gap={10} style={{ minWidth: 0 }}>
      {streamStatus === "reconnecting" && (
        <Alert
          type="warning"
          showIcon
          title="Reconnecting to the terminal stream."
          description={streamError ?? "Waiting for the server to respond."}
        />
      )}
      {streamStatus === "error" && (
        <Alert
          type="error"
          showIcon
          title="Could not connect to the terminal stream."
          description={streamError ?? "Check that this session is still available."}
        />
      )}
      <div
        style={{
          position: "relative",
          width: "100%",
          minWidth: 0,
          height: isMobile ? 340 : 440,
          borderRadius: token.borderRadius,
          border: `1px solid ${token.colorBorder}`,
          background: token.colorBgBase,
          padding: 8,
          overflow: "hidden",
        }}
      >
        {!terminalReady && <Skeleton active paragraph={{ rows: 6 }} />}
        <div
          ref={containerRef}
          className="session-terminal-host"
          aria-label={`Terminal for ${session.name}`}
          style={{ width: "100%", height: "100%", overflow: "hidden" }}
        />
      </div>

      <Flex gap={6} wrap align="center" justify="space-between">
        <Flex gap={6} wrap role="group" aria-label="Terminal keys">
          {QUICK_KEYS.map((item) => (
            <Button
              key={item.label}
              size="small"
              disabled={isStopped}
              aria-label={item.ariaLabel}
              onClick={() => enqueueInput(item.sequence)}
            >
              {item.label}
            </Button>
          ))}
        </Flex>
        {streamStatus === "ended" && (
          <Tag color="default" style={{ marginInlineEnd: 0 }}>
            Stream ended
          </Tag>
        )}
      </Flex>

      <Flex gap={8} align="flex-end" vertical={false}>
        <Input.TextArea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={handleDraftKeyDown}
          disabled={isStopped || sending}
          autoSize={{ minRows: 1, maxRows: 4 }}
          aria-label="Message to send to session"
          placeholder={
            isStopped
              ? "This session is stopped. Resume it to send messages."
              : "Type a message and press Enter to send. Press Shift+Enter for a new line."
          }
          style={{ flex: 1, minWidth: 0 }}
        />
        <Button
          type="primary"
          icon={<SendOutlined />}
          onClick={() => void sendMessage()}
          loading={sending}
          disabled={isStopped || !draft.trim()}
          aria-label="Send message"
        >
          Send
        </Button>
      </Flex>
      {isStopped && (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          This session is stopped. You can still review the terminal output above.
        </Typography.Text>
      )}
    </Flex>
  );
}
