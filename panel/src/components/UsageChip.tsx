import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Flex, Popover, Progress, Typography, theme } from "antd";
import { DashboardOutlined } from "@ant-design/icons";
import { accountDisplayName, api } from "../api";
import type { AccountUsageReport } from "../api";
import { formatCompactNumber } from "../format";
import { useServerEvent } from "../events";
import { budgetLabel, isLimited, levelOf, pressureOf } from "../limits";
import { AccountAvatar } from "./AccountAvatar";
import { LimitWindows, getStatusDetails } from "./LimitWindows";

export interface UsageChipProps {
  isMobile: boolean;
  compact: boolean;
  onOpenUsage: () => void;
}

export function UsageChip({ isMobile, compact, onOpenUsage }: UsageChipProps) {
  const { token } = theme.useToken();
  const [report, setReport] = useState<AccountUsageReport | null>(null);
  const [open, setOpen] = useState(false);
  const refetchTimerRef = useRef<number | null>(null);

  const now = new Date();
  const dayKey = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;

  const load = useCallback(() => {
    api.usage(7).then(setReport).catch(() => {});
  }, []);

  useEffect(() => {
    load();
  }, [load, dayKey]);

  useServerEvent("usage", () => {
    if (refetchTimerRef.current !== null) return;
    refetchTimerRef.current = window.setTimeout(() => {
      refetchTimerRef.current = null;
      load();
    }, 1500);
  });

  useEffect(() => {
    return () => {
      if (refetchTimerRef.current !== null) {
        window.clearTimeout(refetchTimerRef.current);
        refetchTimerRef.current = null;
      }
    };
  }, []);

  if (!report) return null;

  const rows = report.accounts
    .filter((account) => !account.sharesSignInWith)
    .map((account) => ({ account, pressure: pressureOf(account) }))
    .filter(({ account, pressure }) => pressure || account.limits?.windows.length || account.budget || account.today.total_tokens > 0)
    .sort((a, b) => (b.pressure?.percent ?? -1) - (a.pressure?.percent ?? -1) || b.account.today.total_tokens - a.account.today.total_tokens);
  const top = rows.find((row) => row.pressure);
  const todayTokens = report.accounts.reduce(
    (sum, account) => sum + account.today.total_tokens,
    0,
  );
  const todayTasks = report.accounts.reduce((sum, account) => sum + account.today.tasks, 0);
  const formattedToday = formatCompactNumber(todayTokens);
  const showFull = !isMobile && !compact;

  const content = (
    <Flex
      vertical
      gap={12}
      style={{ width: "min(340px, 80vw)", maxHeight: "60vh", overflowY: "auto" }}
    >
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        Today: {formattedToday} tokens in {todayTasks} {todayTasks === 1 ? "task" : "tasks"}
      </Typography.Text>
      {rows.length === 0 && (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          No usage today yet.
        </Typography.Text>
      )}
      {rows.map(({ account }) => {
        const budgetPct = account.budgetUsed ? Math.min(100, account.budgetUsed.percent) : 0;
        const budgetStatus = account.budget ? getStatusDetails(budgetPct, token) : null;
        return (
          <Flex key={account.id} vertical gap={6}>
            <Flex align="center" gap={8} justify="space-between">
              <Flex align="center" gap={8} style={{ minWidth: 0 }}>
                <AccountAvatar accountId={account.id} size={20} />
                <Typography.Text strong ellipsis style={{ maxWidth: 180 }}>
                  {accountDisplayName(account)}
                </Typography.Text>
              </Flex>
              <Typography.Text type="secondary" style={{ fontSize: 12, whiteSpace: "nowrap" }}>
                {formatCompactNumber(account.today.total_tokens)} today
              </Typography.Text>
            </Flex>
            {isLimited(account.limits) && (
              <Typography.Text type="danger" style={{ fontSize: 12, fontWeight: 500 }}>
                Limit reached
              </Typography.Text>
            )}
            {account.limits && account.limits.windows.length > 0 && (
              <LimitWindows limits={account.limits} />
            )}
            {account.budget && budgetStatus && (
              <Flex vertical gap={2}>
                <Flex justify="space-between" align="center" gap={4}>
                  <Typography.Text style={{ fontSize: 12 }}>
                    {budgetLabel(account.budget.period)}
                  </Typography.Text>
                  <Flex align="center" gap={4}>
                    {budgetStatus.icon}
                    <Typography.Text
                      style={{ color: budgetStatus.wordColor, fontSize: 12, fontWeight: 500 }}
                    >
                      {budgetStatus.word}
                    </Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      ({Math.round(budgetPct)}%)
                    </Typography.Text>
                  </Flex>
                </Flex>
                <Progress
                  percent={budgetPct}
                  strokeColor={budgetStatus.color}
                  showInfo={false}
                  size="small"
                  style={{ margin: 0 }}
                />
              </Flex>
            )}
          </Flex>
        );
      })}
      <Button
        size="small"
        onClick={() => {
          setOpen(false);
          onOpenUsage();
        }}
      >
        Open Usage
      </Button>
    </Flex>
  );

  let button: React.ReactNode;
  if (top?.pressure) {
    const topPercent = Math.round(top.pressure.percent);
    const topName = accountDisplayName(top.account);
    const topLevel = levelOf(top.pressure.percent);
    const accentColor =
      topLevel === "almost-out"
        ? token.colorError
        : topLevel === "close"
        ? token.colorWarning
        : undefined;
    const buttonLabel = `Usage: ${topName}, ${top.pressure.label} ${topPercent}%`;
    button = (
      <Button
        aria-label={buttonLabel}
        title={buttonLabel}
        style={accentColor ? { borderColor: accentColor } : undefined}
      >
        <Flex align="center" gap={6} style={{ minWidth: 0 }}>
          {!isMobile && <AccountAvatar accountId={top.account.id} size={18} />}
          {showFull && (
            <span
              style={{
                maxWidth: 160,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {topName}
            </span>
          )}
          <span style={accentColor ? { color: accentColor, fontWeight: 500 } : undefined}>
            {topPercent}%
          </span>
        </Flex>
      </Button>
    );
  } else {
    const buttonLabel = `Usage: today ${formattedToday} tokens`;
    button = (
      <Button icon={<DashboardOutlined />} aria-label={buttonLabel} title={buttonLabel}>
        {showFull ? `Today ${formattedToday} tokens` : null}
      </Button>
    );
  }

  return (
    <Popover
      content={content}
      title="Usage"
      trigger="click"
      open={open}
      onOpenChange={setOpen}
      placement={isMobile ? "bottom" : "bottomRight"}
    >
      {button}
    </Popover>
  );
}
