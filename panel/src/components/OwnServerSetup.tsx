import { CopyOutlined, KeyOutlined } from "@ant-design/icons";
import { Alert, App, Button, Card, Flex, Typography } from "antd";
import type { ReactNode } from "react";

const HOST_PATTERN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const KEY_PATTERN = /^[A-Za-z0-9_-]{32,200}$/;
const COMPOSE_URL = "https://raw.githubusercontent.com/CHANDARA-code/a2a-panel/main/docker/relay/compose.yaml";
const GUIDE_URL = "https://github.com/CHANDARA-code/a2a-panel/blob/main/docs/own-server.md";
const EXAMPLE_HOST = "panel.example.com";
const KEY_GAP = "PASTE_THE_KEY_HERE";

export function createServerKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function serverCommands(host: string, key: string): string {
  const cleanHost = host.trim().toLowerCase();
  const cleanKey = key.trim();
  return [
    "mkdir -p a2a-relay && cd a2a-relay",
    `curl -fsSLO ${COMPOSE_URL}`,
    "cat > .env <<'END'",
    `A2A_RELAY_HOST=${HOST_PATTERN.test(cleanHost) ? cleanHost : EXAMPLE_HOST}`,
    `A2A_RELAY_KEY=${KEY_PATTERN.test(cleanKey) ? cleanKey : KEY_GAP}`,
    "END",
    "chmod 600 .env",
    "docker compose up -d",
  ].join("\n");
}

interface OwnServerSetupProps {
  host: string;
  newKey: string;
  keySaved: boolean;
  keyLocked: boolean;
  onCreateKey: (key: string) => void;
  fields: ReactNode;
  incomplete: boolean;
}

export function OwnServerSetup({ host, newKey, keySaved, keyLocked, onCreateKey, fields, incomplete }: OwnServerSetupProps) {
  const { message } = App.useApp();
  const commands = serverCommands(host, newKey);
  const keyIsKnown = KEY_PATTERN.test(newKey.trim());

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(commands);
      message.success("Commands copied");
    } catch {
      message.error("Could not copy the commands. Select them and copy by hand.");
    }
  };

  return (
    <Card size="small">
      <Flex vertical gap={14}>
        <ol style={{ margin: 0, paddingInlineStart: 20 }}>
          <li>
            <Typography.Text>
              You need a small Linux server with a public address and Docker. Open its ports <Typography.Text strong>80</Typography.Text> and{" "}
              <Typography.Text strong>443</Typography.Text>.
            </Typography.Text>
          </li>
          <li>
            <Typography.Text>
              Let a hostname point to the server (DNS record of type A). Without a domain, use <Typography.Text code>203-0-113-7.sslip.io</Typography.Text> with the numbers of your server. If your DNS is at Cloudflare, set the record to <Typography.Text strong>DNS only</Typography.Text> (grey cloud).
            </Typography.Text>
          </li>
          <li>
            <Typography.Text>Enter the hostname, create a key, run the commands on the server, then save here.</Typography.Text>
          </li>
        </ol>

        {fields}

        <Flex gap={8} wrap align="center">
          <Button size="small" icon={<KeyOutlined />} disabled={keyLocked} onClick={() => onCreateKey(createServerKey())}>
            Create key
          </Button>
          {keySaved && !keyIsKnown && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              The saved key is not shown again. A new one has to be entered on the server too.
            </Typography.Text>
          )}
        </Flex>

        <Flex vertical gap={6}>
          <Flex justify="space-between" align="center" gap={8} wrap>
            <Typography.Text strong>Run this on your server</Typography.Text>
            <Button size="small" icon={<CopyOutlined />} onClick={() => void copy()}>
              Copy commands
            </Button>
          </Flex>
          <pre
            aria-label="Commands for your server"
            tabIndex={0}
            style={{ margin: 0, padding: 12, borderRadius: 8, background: "var(--ant-color-fill-tertiary)", fontSize: 12, overflowX: "auto" }}
          >
            {commands}
          </pre>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {keyIsKnown && "These commands contain your key. Do not share them. "}
            <Typography.Link href={GUIDE_URL} target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>
              Full guide
            </Typography.Link>
          </Typography.Text>
        </Flex>

        {incomplete && <Alert type="warning" showIcon title="Enter both the address of your server and the key to use your own server." />}
      </Flex>
    </Card>
  );
}
