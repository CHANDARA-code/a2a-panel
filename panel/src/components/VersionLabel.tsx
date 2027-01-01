import { useEffect, useState } from "react";
import { App as AntApp, Badge, Button, Descriptions, Flex, Popover, Tag, Typography } from "antd";
import { CloudDownloadOutlined, LinkOutlined, ReloadOutlined } from "@ant-design/icons";
import { api } from "../api";
import type { VersionInfo } from "../api";
import { getDesktopInfo } from "../desktop";
import { formatAgo } from "../format";

const INSTALL_LABELS = {
  "npm-global": "npm",
  homebrew: "Homebrew",
  desktop: "Desktop app",
  source: "Git clone",
  docker: "Docker",
  other: "Other",
};

const isTestVersion = (version: string) => version.includes("-");

function releaseState(info: VersionInfo): { status: "success" | "warning" | "processing" | "default"; text: string } {
  if (info.updateAvailable) return { status: "processing", text: `Version ${info.latest} is available` };
  if (!info.checksEnabled) return { status: "default", text: "Update checks are off in Settings" };
  if (info.error) return { status: "warning", text: `Could not check for updates: ${info.error}` };
  if (!info.latest) return { status: "default", text: "Not checked for updates yet" };
  if (info.latest === info.current) return { status: "success", text: "Up to date" };
  return { status: "success", text: "Newer than the latest release" };
}

interface VersionLabelProps {
  info: VersionInfo;
  uptime: string;
  isMobile: boolean;
  onChange: (info: VersionInfo) => void;
  onUpdate: () => void;
}

export function VersionLabel({ info, uptime, isMobile, onChange, onUpdate }: VersionLabelProps) {
  const { message } = AntApp.useApp();
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [desktopVersion, setDesktopVersion] = useState<string | null>(null);
  const state = releaseState(info);

  useEffect(() => {
    getDesktopInfo().then((desktop) => setDesktopVersion(desktop?.version ?? null));
  }, []);

  const check = async () => {
    setChecking(true);
    try {
      onChange(await api.version(true));
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Could not check for updates");
    } finally {
      setChecking(false);
    }
  };

  const rows = [
    {
      key: "current",
      label: "Running",
      children: (
        <Flex align="center" gap={6} wrap>
          <Typography.Text strong copyable={{ text: info.current }}>
            {info.current}
          </Typography.Text>
          {isTestVersion(info.current) && <Tag color="warning">Test version</Tag>}
        </Flex>
      ),
    },
    ...(desktopVersion ? [{ key: "desktop", label: "Desktop app", children: desktopVersion }] : []),
    ...(info.latest ? [{ key: "latest", label: "Latest release", children: info.latest }] : []),
    ...(info.install ? [{ key: "install", label: "Installed with", children: INSTALL_LABELS[info.install] }] : []),
    ...(uptime ? [{ key: "uptime", label: "Up for", children: uptime }] : []),
  ];

  const details = (
    <Flex vertical gap={12} style={{ width: 300 }}>
      <Descriptions size="small" column={1} items={rows} />
      <div>
        <Badge status={state.status} text={state.text} />
        {info.checkedAt && (
          <Typography.Text type="secondary" style={{ display: "block", fontSize: 12 }}>
            Checked {formatAgo(info.checkedAt)}
          </Typography.Text>
        )}
      </div>
      <Flex gap={8} align="center">
        {info.updateAvailable ? (
          <Button
            size="small"
            type="primary"
            icon={<CloudDownloadOutlined />}
            onClick={() => {
              setOpen(false);
              onUpdate();
            }}
          >
            Update
          </Button>
        ) : (
          info.checksEnabled && (
            <Button size="small" icon={<ReloadOutlined />} loading={checking} onClick={check}>
              Check for updates
            </Button>
          )
        )}
        {info.notesUrl && (
          <Button size="small" type="link" icon={<LinkOutlined />} href={info.notesUrl} target="_blank" rel="noreferrer noopener">
            What's new
          </Button>
        )}
      </Flex>
    </Flex>
  );

  return (
    <Popover open={open} onOpenChange={setOpen} trigger="click" placement={isMobile ? "top" : "bottomLeft"} title={info.name} content={details}>
      <Button size="small" color="default" variant="filled" aria-label={`${info.name} version ${info.current}, show details`} style={{ fontSize: 12, fontVariantNumeric: "tabular-nums" }}>
        {isMobile ? `${info.name} ${info.current}` : `v${info.current}`}
      </Button>
    </Popover>
  );
}
