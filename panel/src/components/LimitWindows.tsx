import { Flex, Progress, Typography, theme } from "antd";
import type { GlobalToken } from "antd";
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  ExclamationCircleOutlined,
} from "@ant-design/icons";
import type { AccountLimits } from "../api";
import { formatAgo, formatDateTime, formatDurationUntil } from "../format";
import { isOutdated, levelOf } from "../limits";

export function statusWord(percent: number): string {
  const level = levelOf(percent);
  if (level === "almost-out") return "Almost out";
  if (level === "close") return "Getting close";
  return "OK";
}

export function getStatusDetails(percent: number, token: GlobalToken) {
  const level = levelOf(percent);
  if (level === "almost-out") {
    return {
      color: token.colorError,
      icon: <CloseCircleOutlined style={{ color: token.colorError }} />,
      word: "Almost out",
      wordColor: token.colorError,
    };
  }
  if (level === "close") {
    return {
      color: token.colorWarning,
      icon: <ExclamationCircleOutlined style={{ color: token.colorWarning }} />,
      word: "Getting close",
      wordColor: token.colorWarning,
    };
  }
  return {
    color: token.colorSuccess,
    icon: <CheckCircleOutlined style={{ color: token.colorSuccess }} />,
    word: "OK",
    wordColor: token.colorSuccess,
  };
}

export function LimitWindows({ limits }: { limits: AccountLimits }) {
  const { token } = theme.useToken();
  const allOutdated =
    limits.windows.length > 0 && limits.windows.every((win) => isOutdated(win.validUntil));

  return (
    <Flex vertical gap={8}>
      {limits.windows.map((win) => {
        if (isOutdated(win.validUntil)) {
          return (
            <Flex justify="space-between" align="center" wrap gap={4} key={win.name}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {win.label}
              </Typography.Text>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {win.usedPercent !== null
                  ? `Out of date (was ${Math.round(win.usedPercent)}%)`
                  : "Out of date"}
              </Typography.Text>
            </Flex>
          );
        }

        const pct = win.usedPercent ?? 0;
        const status = getStatusDetails(pct, token);
        return (
          <Flex vertical gap={2} key={win.name}>
            <Flex justify="space-between" align="center" wrap gap={4}>
              <Typography.Text style={{ fontSize: 12 }}>{win.label}</Typography.Text>
              <Flex align="center" gap={4}>
                {status.icon}
                <Typography.Text
                  style={{ color: status.wordColor, fontSize: 12, fontWeight: 500 }}
                >
                  {status.word}
                </Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  ({win.usedPercent !== null ? `${Math.round(win.usedPercent)}%` : "N/A"})
                </Typography.Text>
              </Flex>
            </Flex>
            <Progress
              percent={pct}
              strokeColor={status.color}
              showInfo={false}
              size="small"
              style={{ margin: 0 }}
            />
            {win.resetsAt && (
              <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                resets in {formatDurationUntil(win.resetsAt)}
              </Typography.Text>
            )}
          </Flex>
        );
      })}
      <Typography.Text
        type="secondary"
        style={{ fontSize: 11 }}
        title={formatDateTime(limits.checkedAt)}
      >
        Checked {formatAgo(limits.checkedAt)}
        {allOutdated ? ". Updates with the next task on this account." : ""}
      </Typography.Text>
    </Flex>
  );
}
