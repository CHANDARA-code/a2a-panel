import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, App as AntApp, Button, Card, Collapse, Dropdown, Empty, Flex, Form, Input, Modal, Pagination, Select, Skeleton, Tag, Tooltip, Typography, theme } from "antd";
import type { MenuProps } from "antd";
import { ApiOutlined, CopyOutlined, DeleteOutlined, EditOutlined, KeyOutlined, LoginOutlined, LogoutOutlined, MoreOutlined, PictureOutlined, PlusOutlined, ReloadOutlined } from "@ant-design/icons";
import { accountDisplayName, accountEmail, api } from "../api";
import type { Account, LoginSession, Provider, ProviderId } from "../api";
import { useServerEvent } from "../events";
import { formatAgo, formatDateTime, formatEndingIn, formatShortDate } from "../format";
import { isOutdated, pressureOf } from "../limits";
import { SignInModal } from "./SignInModal";
import { AccountAvatar, loadAccounts } from "./AccountAvatar";
import { AvatarModal } from "./AvatarModal";
import { statusWord } from "./LimitWindows";
import { ModelSelect } from "./ModelSelect";
import { ProviderIcon } from "./ProviderIcon";
import { ApiKeyModal } from "./ApiKeyModal";
import type { ApiKeyModalMode } from "./ApiKeyModal";
import { DuplicateAccountModal } from "./DuplicateAccountModal";
import { YearTokenModal } from "./YearTokenModal";
import { ServiceLogo } from "./ServiceLogo";

interface AccountsViewProps {
  isMobile: boolean;
}

const PROVIDER_IDS: ProviderId[] = ["agy", "claude", "codex"];

const PROVIDER_DEFAULTS: Record<ProviderId, { name: string; bin: string }> = {
  agy: { name: "Antigravity", bin: "agy" },
  claude: { name: "Claude Code", bin: "claude" },
  codex: { name: "Codex", bin: "codex" },
};

const PROVIDER_CARDS: { id: ProviderId; name: string; hint: string }[] = [
  { id: "agy", name: "Antigravity", hint: "Sign in with Google" },
  { id: "claude", name: "Claude", hint: "Sign in with your Claude account" },
  { id: "codex", name: "Codex", hint: "Sign in with ChatGPT" },
];

interface AddFormValues {
  provider: ProviderId;
  id: string;
  label?: string;
  model?: string;
}

interface EditFormValues {
  label?: string;
  model?: string;
}

interface PendingAccountInfo {
  id: string;
  method?: string;
}

const PAGE_SIZE = 24;
const AUTO_CHECK_LIMIT = 6;
const AUTO_CHECK_CONCURRENCY = 2;

export function AccountsView({ isMobile }: AccountsViewProps) {
  const { token } = theme.useToken();
  const { message, modal } = AntApp.useApp();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [addSubmitting, setAddSubmitting] = useState(false);
  const [addForm] = Form.useForm<AddFormValues>();
  const addProvider = Form.useWatch("provider", addForm);

  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [editSubmitting, setEditSubmitting] = useState(false);
  const [editForm] = Form.useForm<EditFormValues>();

  const [signInTarget, setSignInTarget] = useState<{ account: Account; provider: Provider } | null>(null);
  const [signInAutoStart, setSignInAutoStart] = useState(false);
  const [pendingNewAccount, setPendingNewAccount] = useState<PendingAccountInfo | null>(null);

  const [checkingIds, setCheckingIds] = useState<Set<string>>(new Set());
  const [loggingOutIds, setLoggingOutIds] = useState<Set<string>>(new Set());
  const [deletingIds, setDeletingIds] = useState<Set<string>>(new Set());
  const [removingTokenIds, setRemovingTokenIds] = useState<Set<string>>(new Set());
  const [avatarAccount, setAvatarAccount] = useState<Account | null>(null);
  const [duplicateAccount, setDuplicateAccount] = useState<Account | null>(null);
  const [yearTokenAccount, setYearTokenAccount] = useState<Account | null>(null);
  const [apiKeyTarget, setApiKeyTarget] = useState<{ account: Account | null; mode?: ApiKeyModalMode } | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [pageByProvider, setPageByProvider] = useState<Record<ProviderId, number>>({ agy: 1, claude: 1, codex: 1 });

  const refresh = useCallback(async () => {
    try {
      const res = await loadAccounts();
      setAccounts(res.accounts);
      setProviders(res.providers);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load accounts");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);

  const autoChecked = useRef(false);
  useEffect(() => {
    if (autoChecked.current || loading || accounts.length === 0) return;
    autoChecked.current = true;
    // Cap automatic background checks to prevent request/process storms with 1,000+ accounts.
    const unchecked = accounts.filter((a) => !a.status?.checkedAt).slice(0, AUTO_CHECK_LIMIT);
    if (unchecked.length === 0) return;
    setCheckingIds((prev) => new Set([...prev, ...unchecked.map((a) => a.id)]));
    const runBounded = async () => {
      let cursor = 0;
      const worker = async () => {
        while (!left.current && cursor < unchecked.length) {
          const item = unchecked[cursor++];
          try {
            await api.checkAccount(item.id);
          } catch {}
          if (!left.current) {
            setCheckingIds((prev) => {
              const next = new Set(prev);
              next.delete(item.id);
              return next;
            });
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(AUTO_CHECK_CONCURRENCY, unchecked.length) }, () => worker()));
      if (!left.current) refresh();
    };
    runBounded();
  }, [accounts, loading, refresh]);

  const filteredAccounts = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase();
    if (!needle) return accounts;
    return accounts.filter((a) =>
      [a.id, a.label, accountDisplayName(a), accountEmail(a) ?? "", a.model ?? "", a.apiKey?.serviceName ?? "", a.apiKey?.service ?? ""].some(
        (field) => field.toLowerCase().includes(needle),
      ),
    );
  }, [accounts, searchQuery]);

  const endedAttention = useMemo(
    () => accounts.filter((a) => !a.sharesSignInWith && a.attention === "ended"),
    [accounts],
  );

  const endingAttention = useMemo(
    () => accounts.filter((a) => !a.sharesSignInWith && a.attention === "ending"),
    [accounts],
  );

  const installedProviders = providers.filter((p) => p.installed);

  const getUsageSummary = (acc: Account) => {
    const pressure = pressureOf({
      limits: acc.limits ?? null,
      budget: acc.budget ?? null,
      budgetUsed: acc.budgetUsed ?? null,
    });
    if (pressure) {
      return `${pressure.label}: ${Math.round(pressure.percent)}% (${statusWord(pressure.percent)})`;
    }
    if (
      acc.limits &&
      (isOutdated(acc.limits.validUntil) ||
        acc.limits.windows.some((w) => w.usedPercent !== null && isOutdated(w.validUntil)))
    ) {
      return "Limits out of date";
    }
    if (acc.budget) {
      return `Budget: ${acc.budget.tokens.toLocaleString()} / ${acc.budget.period}`;
    }
    return null;
  };

  const handleOpenAdd = () => {
    addForm.resetFields();
    if (installedProviders.length > 0) {
      addForm.setFieldValue("provider", installedProviders[0].id);
    }
    setAddOpen(true);
  };

  const handleCardClick = async (providerId: ProviderId) => {
    const prov = providers.find((p) => p.id === providerId);
    if (!prov?.installed || addSubmitting) return;

    setAddSubmitting(true);
    try {
      const existingIds = new Set(accounts.map((a) => a.id));
      let n = 2;
      const displayName = PROVIDER_CARDS.find((c) => c.id === providerId)?.name ?? providerId;
      let created: Account | null = null;
      let finalLabel = "";

      for (let attempt = 0; attempt < 20; attempt++) {
        while (existingIds.has(`${providerId}-${n}`)) {
          n++;
        }
        const targetId = `${providerId}-${n}`;
        finalLabel = `${displayName} account ${n}`;
        try {
          created = await api.createAccount({
            id: targetId,
            provider: providerId,
            label: finalLabel,
          });
          break;
        } catch (err) {
          if (err instanceof Error && "status" in err && (err as { status: number }).status === 409) {
            n++;
            continue;
          }
          throw err;
        }
      }

      if (!created) {
        throw new Error("Could not allocate account id");
      }

      setAddOpen(false);
      await refresh();

      const providerObj = providers.find((p) => p.id === created.provider) ?? prov;
      setPendingNewAccount({ id: created.id });
      setSignInAutoStart(true);
      setSignInTarget({ account: created, provider: providerObj });
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Failed to create account");
    } finally {
      setAddSubmitting(false);
    }
  };

  const handleAdvancedSubmit = async () => {
    let values: AddFormValues;
    try {
      values = await addForm.validateFields();
    } catch {
      return;
    }
    setAddSubmitting(true);
    try {
      const customLabel = values.label?.trim() || values.id.trim();
      const created = await api.createAccount({
        id: values.id.trim(),
        provider: values.provider,
        label: customLabel,
        model: values.model?.trim() || null,
      });
      setAddOpen(false);
      await refresh();

      const prov = providers.find((p) => p.id === created.provider) ?? {
        id: created.provider,
        name: PROVIDER_DEFAULTS[created.provider].name,
        installed: true,
        bin: PROVIDER_DEFAULTS[created.provider].bin,
        loginMethods: ["terminal"],
        canLogout: false,
      };
      setPendingNewAccount({ id: created.id });
      setSignInAutoStart(true);
      setSignInTarget({ account: created, provider: prov });
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Failed to create account");
    } finally {
      setAddSubmitting(false);
    }
  };

  const handleSignInSuccess = async () => {
    setPendingNewAccount(null);
    await refresh();
  };

  const [finishingLoginId, setFinishingLoginId] = useState<string | null>(null);

  useServerEvent("accounts", () => {
    refresh();
  });

  useServerEvent("login", (data: { id: string; state: string }) => {
    if (data.id !== finishingLoginId || data.state === "starting" || data.state === "waiting") return;
    setFinishingLoginId(null);
    refresh();
  });

  const handleSignInClose = async (session: LoginSession | null) => {
    const currentPending = pendingNewAccount;
    setSignInTarget(null);
    setSignInAutoStart(false);
    setPendingNewAccount(null);

    if (currentPending && session?.verifying && session.state === "waiting") {
      message.info("Finishing sign-in in the background.");
      setFinishingLoginId(session.id);
      return;
    }

    if (currentPending && currentPending.method === "terminal") {
      message.info("Finish signing in in the Terminal window, then press Check on the account.");
      await refresh();
      return;
    }

    if (currentPending) {
      try {
        const res = await loadAccounts();
        const targetAcc = res.accounts.find((a) => a.id === currentPending.id);
        if (targetAcc && targetAcc.status?.state !== "signed-in") {
          await api.deleteAccount(currentPending.id);
          message.info("Account not added because sign-in was not finished");
          await refresh();
        }
      } catch {}
    }
  };

  const handleOpenEdit = (acc: Account) => {
    setEditingAccount(acc);
    editForm.setFieldsValue({
      label: acc.label,
      model: acc.model ?? "",
    });
  };

  const handleEditSubmit = async () => {
    if (!editingAccount) return;
    let values: EditFormValues;
    try {
      values = await editForm.validateFields();
    } catch {
      return;
    }
    setEditSubmitting(true);
    try {
      await api.updateAccount(editingAccount.id, {
        label: values.label?.trim() || undefined,
        model: values.model?.trim() || null,
      });
      message.success("Account updated");
      setEditingAccount(null);
      await refresh();
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Failed to update account");
    } finally {
      setEditSubmitting(false);
    }
  };

  const handleCheck = async (acc: Account) => {
    setCheckingIds((prev) => new Set(prev).add(acc.id));
    try {
      await api.checkAccount(acc.id);
      message.success(`Status updated for ${acc.id}`);
      await refresh();
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Check status failed");
    } finally {
      setCheckingIds((prev) => {
        const next = new Set(prev);
        next.delete(acc.id);
        return next;
      });
    }
  };

  const handleLogout = async (acc: Account) => {
    setLoggingOutIds((prev) => new Set(prev).add(acc.id));
    try {
      await api.logoutAccount(acc.id);
      message.success(`Signed out of ${acc.id}`);
      await refresh();
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Sign out failed");
    } finally {
      setLoggingOutIds((prev) => {
        const next = new Set(prev);
        next.delete(acc.id);
        return next;
      });
    }
  };

  const handleDelete = async (acc: Account) => {
    setDeletingIds((prev) => new Set(prev).add(acc.id));
    try {
      await api.deleteAccount(acc.id);
      message.success(`Deleted account ${acc.id}`);
      await refresh();
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Delete failed");
    } finally {
      setDeletingIds((prev) => {
        const next = new Set(prev);
        next.delete(acc.id);
        return next;
      });
    }
  };

  const handleRemoveYearToken = async (acc: Account) => {
    setRemovingTokenIds((prev) => new Set(prev).add(acc.id));
    try {
      await api.removeYearToken(acc.id);
      message.success(`Removed one-year token for ${accountDisplayName(acc)}`);
      await refresh();
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Failed to remove one-year token");
    } finally {
      setRemovingTokenIds((prev) => {
        const next = new Set(prev);
        next.delete(acc.id);
        return next;
      });
    }
  };

  const openSignInFor = (acc: Account) => {
    setPendingNewAccount(null);
    setSignInAutoStart(false);
    const prov = providers.find((p) => p.id === acc.provider) ?? {
      id: acc.provider,
      name: PROVIDER_DEFAULTS[acc.provider].name,
      installed: true,
      bin: PROVIDER_DEFAULTS[acc.provider].bin,
      loginMethods: ["terminal"],
      canLogout: false,
    };
    setSignInTarget({ account: acc, provider: prov });
  };

  const renderStatusTag = (acc: Account) => {
    const state = acc.status?.state ?? "unknown";
    if (acc.apiKey && state === "signed-in") return <Tag color="success" style={{ marginInlineEnd: 0 }}>Key ready</Tag>;
    if (acc.apiKey && state === "signed-out") return <Tag color="error" style={{ marginInlineEnd: 0 }}>Key not working</Tag>;
    if (state === "signed-in") {
      const emailPart = acc.status?.email ? ` · ${acc.status.email}` : "";
      const planPart = acc.status?.plan ? ` (${acc.status.plan})` : "";
      return (
        <Tag color="success" style={{ marginInlineEnd: 0, maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis" }}>
          Signed in{emailPart}{planPart}
        </Tag>
      );
    }
    if (state === "signed-out") {
      return (
        <Tag color="default" style={{ marginInlineEnd: 0 }}>
          Signed out
        </Tag>
      );
    }
    if (state === "error") {
      return (
        <Tag color="error" style={{ marginInlineEnd: 0 }}>
          Error
        </Tag>
      );
    }
    return (
      <Tag color="warning" style={{ marginInlineEnd: 0 }}>
        {acc.status?.checkedAt ? "Unknown" : "Never checked"}
      </Tag>
    );
  };

  const renderStatusExtras = (acc: Account) => {
    const signedIn = acc.status?.state === "signed-in";
    const endsAt = acc.status?.endsAt ?? null;
    const endingTarget = endsAt ?? acc.yearToken?.endsAt ?? null;
    const shortEndDate = signedIn && endsAt ? formatShortDate(endsAt) : "";
    return (
      <>
        {acc.attention === "ending" ? (
          endingTarget ? (
            <Tooltip title={formatDateTime(endingTarget)}>
              <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                {formatEndingIn(endingTarget)}
              </Tag>
            </Tooltip>
          ) : (
            <Tag color="warning" style={{ marginInlineEnd: 0 }}>
              {formatEndingIn(null)}
            </Tag>
          )
        ) : (
          shortEndDate && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Sign-in ends by {shortEndDate}
            </Typography.Text>
          )
        )}
        {acc.yearToken && (
          <Tag style={{ marginInlineEnd: 0, maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis" }}>
            One-year token · …{acc.yearToken.last4}
          </Tag>
        )}
      </>
    );
  };

  const signInFromCard = (acc: Account, prov: Provider) => {
    const target = acc.sharesSignInWith ? accounts.find((a) => a.id === acc.sharesSignInWith) ?? acc : acc;
    if (!target.system) {
      openSignInFor(target);
      return;
    }
    modal.confirm({
      title: `Sign in to your default ${prov.name} sign-in?`,
      content: `This changes the sign-in ${prov.name} uses on this computer, also outside a2a-panel. To add another ${prov.name} account next to it, use Add account instead.`,
      okText: "Sign in",
      onOk: () => openSignInFor(target),
    });
  };

  const triggerAttentionAction = (acc: Account) => {
    if (acc.apiKey) {
      setApiKeyTarget({ account: acc });
      return;
    }
    if (acc.yearToken) {
      setYearTokenAccount(acc);
      return;
    }
    const prov = providers.find((p) => p.id === acc.provider) ?? {
      id: acc.provider,
      name: PROVIDER_DEFAULTS[acc.provider].name,
      installed: true,
      bin: PROVIDER_DEFAULTS[acc.provider].bin,
      loginMethods: ["terminal"],
      canLogout: false,
    };
    signInFromCard(acc, prov);
  };

  const confirmRemoveYearToken = (acc: Account) => {
    modal.confirm({
      title: `Remove one-year token for ${accountDisplayName(acc)}?`,
      content: "This account will then need a normal sign-in.",
      okText: "Remove",
      okButtonProps: { danger: true },
      onOk: () => handleRemoveYearToken(acc),
    });
  };

  const confirmDelete = (acc: Account) => {
    modal.confirm({
      title: `Delete ${accountDisplayName(acc)}?`,
      content: acc.sharesSignInWith
        ? `Only this copy is removed. The sign-in of ${acc.sharesSignInWith} stays.`
        : "Its sign-in and picture are removed from this computer. Teams that use it must be changed first.",
      okText: "Delete",
      okButtonProps: { danger: true },
      onOk: () => handleDelete(acc),
    });
  };

  const confirmLogout = (acc: Account, prov: Provider) => {
    modal.confirm({
      title: acc.system ? `Sign out of your default ${prov.name} sign-in?` : `Sign out of ${accountDisplayName(acc)}?`,
      content: acc.system
        ? `This signs ${prov.name} out on this computer, including when you use it outside a2a-panel.`
        : "You can sign in again at any time.",
      okText: "Sign out",
      okButtonProps: { danger: true },
      onOk: () => handleLogout(acc),
    });
  };

  const cardActions = (acc: Account, prov: Provider) => {
    const signedIn = acc.status?.state === "signed-in";
    const isCopy = Boolean(acc.sharesSignInWith);
    const hasYearToken = Boolean(acc.yearToken);
    const isEnding = acc.attention === "ending";
    const canManageYearToken = acc.provider === "claude" && !acc.system && !isCopy && !acc.apiKey;
    const showSignInAgainVisible = !acc.apiKey && !hasYearToken && !isCopy && signedIn && isEnding;
    const actions = [];
    if (acc.apiKey) {
      actions.push(
        <Button type="link" size="small" icon={<KeyOutlined />} key="key" onClick={() => setApiKeyTarget({ account: acc })}>
          Change key
        </Button>,
      );
    } else if (hasYearToken) {
      if (!isCopy && (!signedIn || isEnding)) {
        actions.push(
          <Button type="link" size="small" icon={<KeyOutlined />} key="year-token" onClick={() => setYearTokenAccount(acc)}>
            New token
          </Button>,
        );
      }
    } else if (!signedIn) {
      actions.push(
        <Button type="link" size="small" icon={<LoginOutlined />} key="login" onClick={() => signInFromCard(acc, prov)}>
          Sign in
        </Button>,
      );
    } else if (showSignInAgainVisible) {
      actions.push(
        <Button type="link" size="small" icon={<LoginOutlined />} key="login" style={{ paddingInline: 0 }} onClick={() => signInFromCard(acc, prov)}>
          Sign in again
        </Button>,
      );
    } else if (!acc.system && !isCopy && prov.canLogout) {
      actions.push(
        <Button type="link" size="small" danger icon={<LogoutOutlined />} key="logout" loading={loggingOutIds.has(acc.id)} onClick={() => confirmLogout(acc, prov)}>
          Sign out
        </Button>,
      );
    }
    actions.push(
      <Button type="link" size="small" icon={<ReloadOutlined />} key="check" loading={checkingIds.has(acc.id)} onClick={() => handleCheck(acc)}>
        Check
      </Button>,
    );
    const items: MenuProps["items"] = [
      ...(signedIn && !acc.apiKey && !hasYearToken && !showSignInAgainVisible ? [{ key: "signin", icon: <LoginOutlined />, label: "Sign in again" }] : []),
      ...(canManageYearToken
        ? [{ key: "year-token", icon: <KeyOutlined />, label: hasYearToken ? "Replace one-year token…" : "Use a one-year token…" }]
        : []),
      ...(canManageYearToken && hasYearToken
        ? [{ key: "remove-year-token", icon: <DeleteOutlined />, label: "Remove one-year token", danger: true }]
        : []),
      { key: "picture", icon: <PictureOutlined />, label: "Change picture" },
      ...(!acc.system ? [{ key: "edit", icon: <EditOutlined />, label: "Edit name or model" }] : []),
      ...((acc.system || showSignInAgainVisible) && signedIn && prov.canLogout && !acc.apiKey && !hasYearToken && !isCopy
        ? [{ key: "logout", icon: <LogoutOutlined />, label: acc.system ? "Sign out…" : "Sign out", danger: true }]
        : []),
      { key: "duplicate", icon: <CopyOutlined />, label: "Duplicate", disabled: acc.status?.state === "signed-out" },
      ...(!acc.system ? [{ type: "divider" as const }, { key: "delete", icon: <DeleteOutlined />, label: "Delete account", danger: true }] : []),
    ];
    const onMenuClick: MenuProps["onClick"] = ({ key }) => {
      if (key === "signin") signInFromCard(acc, prov);
      if (key === "year-token") setYearTokenAccount(acc);
      if (key === "remove-year-token") confirmRemoveYearToken(acc);
      if (key === "picture") setAvatarAccount(acc);
      if (key === "edit") handleOpenEdit(acc);
      if (key === "logout") confirmLogout(acc, prov);
      if (key === "duplicate") setDuplicateAccount(acc);
      if (key === "delete") confirmDelete(acc);
    };
    actions.push(
      <Dropdown key="more" trigger={["click"]} menu={{ items, onClick: onMenuClick }}>
        <Button
          type="link"
          size="small"
          icon={<MoreOutlined />}
          aria-label={`More actions for ${accountDisplayName(acc)}`}
          loading={deletingIds.has(acc.id) || removingTokenIds.has(acc.id)}
        />
      </Dropdown>,
    );
    return actions;
  };

  const renderAttentionLine = (prefix: string, list: Account[]) => {
    const visible = list.slice(0, 5);
    const remaining = list.length - visible.length;
    return (
      <div style={{ lineHeight: 1.6, overflowWrap: "anywhere" }}>
        <span>{prefix}: </span>
        {visible.map((acc, idx) => (
          <span key={acc.id}>
            {idx > 0 && ", "}
            <Button
              type="link"
              size="small"
              style={{ padding: 0, height: "auto", fontSize: "inherit", verticalAlign: "baseline" }}
              onClick={() => triggerAttentionAction(acc)}
            >
              {accountDisplayName(acc)} ({acc.id})
            </Button>
          </span>
        ))}
        {remaining > 0 && <span> and {remaining} more</span>}
      </div>
    );
  };

  return (
    <Flex vertical gap={20}>
      <Flex justify="space-between" align={isMobile ? "flex-start" : "center"} vertical={isMobile} gap={12}>
        <div>
          <Typography.Title level={4} style={{ margin: 0 }}>Accounts</Typography.Title>
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            Each account signs in separately and uses its own quota. Spread work across accounts: a leader plans, developers code. Duplicate an account to use one sign-in for several agents.
          </Typography.Text>
        </div>
        <Flex gap={8} align="center" wrap>
          {accounts.length > 12 && (
            <Input.Search
              allowClear
              placeholder={`Search ${accounts.length} accounts…`}
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPageByProvider({ agy: 1, claude: 1, codex: 1 });
              }}
              style={{ width: isMobile ? "100%" : 260 }}
            />
          )}
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={handleOpenAdd}
            disabled={installedProviders.length === 0}
          >
            Add account
          </Button>
        </Flex>
      </Flex>

      {error && <Alert type="error" showIcon message={error} />}
      {loading && !error && <Skeleton active paragraph={{ rows: 6 }} />}

      {!loading && (endedAttention.length > 0 || endingAttention.length > 0) && (
        <Alert
          type={endedAttention.length > 0 ? "error" : "warning"}
          showIcon
          title={
            <Flex vertical gap={4}>
              {endedAttention.length > 0 && renderAttentionLine("Sign in again", endedAttention)}
              {endingAttention.length > 0 && renderAttentionLine("Ending soon", endingAttention)}
            </Flex>
          }
        />
      )}

      {!loading && PROVIDER_IDS.map((pId) => {
        const prov = providers.find((p) => p.id === pId) ?? {
          id: pId,
          name: PROVIDER_DEFAULTS[pId].name,
          installed: false,
          bin: PROVIDER_DEFAULTS[pId].bin,
          loginMethods: ["terminal"],
          canLogout: false,
        };
        const provAccounts = filteredAccounts.filter((a) => a.provider === pId);
        const currentPage = Math.min(pageByProvider[pId] ?? 1, Math.max(1, Math.ceil(provAccounts.length / PAGE_SIZE)));
        const pagedAccounts = provAccounts.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

        return (
          <Flex vertical gap={12} key={pId}>
            <Flex align="center" justify="space-between" gap={8} wrap>
              <Flex align="center" gap={8}>
                <ProviderIcon provider={prov} size={20} />
                <Typography.Title level={5} style={{ margin: 0 }}>{prov.name}</Typography.Title>
                {provAccounts.length > 0 && <Tag style={{ marginInlineEnd: 0 }}>{provAccounts.length}</Tag>}
              </Flex>
              {provAccounts.length > PAGE_SIZE && (
                <Pagination
                  size="small"
                  current={currentPage}
                  pageSize={PAGE_SIZE}
                  total={provAccounts.length}
                  showSizeChanger={false}
                  onChange={(page) => setPageByProvider((prev) => ({ ...prev, [pId]: page }))}
                />
              )}
            </Flex>

            {!prov.installed && (
              <Alert
                type="warning"
                showIcon
                message={`${prov.name} is not installed on this computer`}
                style={{ marginBottom: 4 }}
              />
            )}

            {provAccounts.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={searchQuery.trim() ? `No matching ${prov.name} accounts` : `No ${prov.name} accounts configured`}
                style={{ margin: "8px 0 16px" }}
              />
            ) : (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: isMobile ? "minmax(0, 1fr)" : "repeat(auto-fill, minmax(340px, 1fr))",
                  gap: 16,
                }}
              >
                {pagedAccounts.map((acc) => (
                  <Card
                    key={acc.id}
                    size="small"
                    styles={{ body: { padding: 14 } }}
                    actions={cardActions(acc, prov)}
                  >
                    <Flex vertical gap={8}>
                      <Flex justify="space-between" align="flex-start" gap={8} wrap>
                        <Flex align="center" gap={12} style={{ minWidth: 0, flex: "1 1 180px" }}>
                          <button
                            type="button"
                            onClick={() => setAvatarAccount(acc)}
                            aria-label={`Change picture for ${accountDisplayName(acc)}`}
                            style={{
                              padding: 0,
                              margin: 0,
                              background: "none",
                              border: "none",
                              cursor: "pointer",
                              borderRadius: "50%",
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              flexShrink: 0,
                              lineHeight: 0,
                            }}
                          >
                            <AccountAvatar account={acc} size={40} />
                          </button>
                          <div style={{ minWidth: 0, flex: "1 1 auto" }}>
                            <Typography.Text strong style={{ fontSize: 15, display: "block" }} ellipsis>
                              {accountDisplayName(acc)}
                            </Typography.Text>
                            {accountEmail(acc) && accountEmail(acc) !== accountDisplayName(acc) && (
                              <Typography.Text type="secondary" style={{ fontSize: 12, display: "block" }} ellipsis>
                                {accountEmail(acc)}
                              </Typography.Text>
                            )}
                            <Typography.Text code copyable style={{ fontSize: 12, overflowWrap: "anywhere" }}>
                              {acc.id}
                            </Typography.Text>
                          </div>
                        </Flex>
                        <Flex gap={4} wrap align="center" style={{ minWidth: 0, maxWidth: "100%" }}>
                          <Tag style={{ marginInlineEnd: 0, display: "inline-flex", alignItems: "center", gap: 5 }}>
                            <ProviderIcon provider={prov} size={14} />
                            <span>{prov.name}</span>
                          </Tag>
                          {acc.system && <Tag color="blue" style={{ marginInlineEnd: 0 }}>Default sign-in</Tag>}
                          {acc.sharesSignInWith && (
                            <Tag style={{ marginInlineEnd: 0, maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis" }}>
                              Shares sign-in with {acc.sharesSignInWith}
                            </Tag>
                          )}
                          {acc.apiKey && (
                            <Tag style={{ marginInlineEnd: 0, display: "inline-flex", alignItems: "center", gap: 5, maxWidth: "100%" }}>
                              <ServiceLogo service={acc.apiKey.service} size={14} />
                              <span>{acc.apiKey.serviceName} · …{acc.apiKey.last4}</span>
                            </Tag>
                          )}
                          {acc.model && (
                            <Tag style={{ marginInlineEnd: 0, maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis" }}>
                              {acc.model}
                            </Tag>
                          )}
                        </Flex>
                      </Flex>

                      <Flex align="center" gap={6} wrap>
                        {renderStatusTag(acc)}
                        {renderStatusExtras(acc)}
                      </Flex>

                      {acc.status?.detail && acc.status.checkedAt && (
                        <Typography.Paragraph type="secondary" style={{ margin: 0, fontSize: 12 }}>
                          {acc.status.detail}
                        </Typography.Paragraph>
                      )}

                      {acc.status?.warning && (
                        <Alert type="warning" showIcon message={acc.status.warning} style={{ margin: "4px 0" }} />
                      )}

                      <Flex justify="space-between" align="center" style={{ fontSize: 12, marginTop: 4 }}>
                        <Typography.Text type="secondary">
                          {acc.usage?.tasks ?? 0} {(acc.usage?.tasks ?? 0) === 1 ? "task" : "tasks"} · {(acc.usage?.total_tokens ?? 0).toLocaleString()} tokens
                        </Typography.Text>
                        <Tooltip title={formatDateTime(acc.status?.checkedAt)}>
                          <Typography.Text type="secondary">
                            {acc.status?.checkedAt ? `Checked ${formatAgo(acc.status.checkedAt)}` : ""}
                          </Typography.Text>
                        </Tooltip>
                      </Flex>

                      <Flex justify="space-between" align="center" style={{ fontSize: 12, marginTop: 2 }}>
                        <Typography.Text type="secondary" ellipsis style={{ maxWidth: "75%" }}>
                          {getUsageSummary(acc) ?? ""}
                        </Typography.Text>
                        <a href="#usage" style={{ color: token.colorPrimary, fontWeight: 500, whiteSpace: "nowrap" }}>
                          Usage &rarr;
                        </a>
                      </Flex>
                    </Flex>
                  </Card>
                ))}
              </div>
            )}
          </Flex>
        );
      })}

      <Modal
        open={addOpen}
        title="Add account"
        onCancel={() => setAddOpen(false)}
        footer={null}
        destroyOnHidden
        width={isMobile ? "100%" : 640}
      >
        <Flex vertical gap={20} style={{ marginTop: 12 }}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: isMobile ? "1fr" : "repeat(3, 1fr)",
              gap: 16,
            }}
          >
            {PROVIDER_CARDS.map((card) => {
              const prov = providers.find((p) => p.id === card.id);
              const isInstalled = Boolean(prov?.installed);
              return (
                <Card
                  key={card.id}
                  hoverable={isInstalled && !addSubmitting}
                  onClick={() => {
                    if (isInstalled && !addSubmitting) {
                      handleCardClick(card.id);
                    }
                  }}
                  style={{
                    cursor: isInstalled && !addSubmitting ? "pointer" : "not-allowed",
                    opacity: isInstalled ? 1 : 0.6,
                    textAlign: "center",
                    border: `1px solid ${token.colorBorderSecondary}`,
                  }}
                  styles={{ body: { padding: "20px 14px" } }}
                  role="button"
                  tabIndex={isInstalled ? 0 : -1}
                  onKeyDown={(e) => {
                    if ((e.key === "Enter" || e.key === " ") && isInstalled && !addSubmitting) {
                      e.preventDefault();
                      handleCardClick(card.id);
                    }
                  }}
                  aria-disabled={!isInstalled}
                >
                  <Flex vertical align="center" gap={8}>
                    <ProviderIcon provider={prov ?? card.id} size={40} />
                    <Typography.Text strong style={{ fontSize: 16 }}>
                      {card.name}
                    </Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 13, minHeight: 38 }}>
                      {isInstalled ? card.hint : "Not installed"}
                    </Typography.Text>
                    {!isInstalled && (
                      <Tag style={{ marginInlineEnd: 0 }}>Not installed</Tag>
                    )}
                  </Flex>
                </Card>
              );
            })}
          </div>

          <Card
            hoverable
            onClick={() => {
              setAddOpen(false);
              setApiKeyTarget({ account: null, mode: "gateway" });
            }}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setAddOpen(false);
                setApiKeyTarget({ account: null, mode: "gateway" });
              }
            }}
            style={{ border: `1px solid ${token.colorBorderSecondary}` }}
            styles={{ body: { padding: "16px 18px" } }}
          >
            <Flex align="center" gap={14}>
              <ApiOutlined style={{ fontSize: 28, color: token.colorPrimary }} />
              <div>
                <Typography.Text strong style={{ fontSize: 16, display: "block" }}>Connect an open-source router or local proxy</Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                  Free Claude Code, 9Router, OmniRoute, Claude Code Router, LiteLLM, Ollama and other local Anthropic or OpenAI-compatible gateways.
                </Typography.Text>
              </div>
            </Flex>
          </Card>

          <Card
            hoverable
            onClick={() => {
              setAddOpen(false);
              setApiKeyTarget({ account: null, mode: "api-key" });
            }}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setAddOpen(false);
                setApiKeyTarget({ account: null, mode: "api-key" });
              }
            }}
            style={{ border: `1px solid ${token.colorBorderSecondary}` }}
            styles={{ body: { padding: "16px 18px" } }}
          >
            <Flex align="center" gap={14}>
              <KeyOutlined style={{ fontSize: 28, color: token.colorPrimary }} />
              <div>
                <Typography.Text strong style={{ fontSize: 16, display: "block" }}>Use an API key</Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                  DeepSeek, Kimi, GLM, MiniMax, Qwen, OpenRouter, Anthropic, OpenAI and other compatible APIs. Runs with Claude Code or Codex.
                </Typography.Text>
              </div>
            </Flex>
          </Card>

          <Collapse
            ghost
            items={[
              {
                key: "advanced",
                label: "Advanced",
                children: (
                  <Form
                    form={addForm}
                    layout="vertical"
                    requiredMark={false}
                    disabled={addSubmitting}
                    onFinish={handleAdvancedSubmit}
                  >
                    <Form.Item name="provider" label="Provider" rules={[{ required: true, message: "Select a provider" }]}>
                      <Select
                        options={providers.map((p) => {
                          const card = PROVIDER_CARDS.find((c) => c.id === p.id);
                          const name = card?.name ?? p.name;
                          return {
                            value: p.id,
                            label: p.installed ? name : `${name} (Not installed)`,
                            disabled: !p.installed,
                          };
                        })}
                      />
                    </Form.Item>
                    <Form.Item
                      name="id"
                      label="Account ID"
                      rules={[
                        { required: true, message: "Enter an id" },
                        { pattern: /^[a-z0-9][a-z0-9-]{0,47}$/, message: 'Lowercase letters, digits and "-"' },
                        {
                          validator: (_, value: string) =>
                            value === "none" || value === "default"
                              ? Promise.reject(new Error(`"${value}" is reserved`))
                              : Promise.resolve(),
                        },
                      ]}
                    >
                      <Input placeholder="my-agent-account" />
                    </Form.Item>
                    <Form.Item name="label" label="Label">
                      <Input placeholder="Descriptive name (e.g. Work Claude)" />
                    </Form.Item>
                    <Form.Item name="model" label="Model (optional)" extra="Models your default sign-in for this tool can use.">
                      <ModelSelect accountId={addProvider} placeholder="Default model" />
                    </Form.Item>
                    <Flex justify="flex-end" gap={8}>
                      <Button type="primary" htmlType="submit" loading={addSubmitting}>
                        Create and sign in
                      </Button>
                    </Flex>
                  </Form>
                ),
              },
            ]}
          />
        </Flex>
      </Modal>

      <Modal
        open={editingAccount !== null}
        title={`Edit ${editingAccount?.id ?? ""}`}
        okText="Save"
        onOk={handleEditSubmit}
        confirmLoading={editSubmitting}
        onCancel={() => setEditingAccount(null)}
        destroyOnHidden
      >
        <Form form={editForm} layout="vertical" requiredMark={false} disabled={editSubmitting}>
          <Form.Item name="label" label="Label" rules={[{ required: true, message: "Enter a label" }]}>
            <Input placeholder="Label" />
          </Form.Item>
          <Form.Item name="model" label="Model (optional)">
            <ModelSelect accountId={editingAccount?.id} placeholder="Default model" />
          </Form.Item>
        </Form>
      </Modal>

      <SignInModal
        open={signInTarget !== null}
        account={signInTarget?.account ?? null}
        provider={signInTarget?.provider ?? null}
        autoStart={signInAutoStart}
        onStarted={(method) => setPendingNewAccount((pending) => (pending ? { ...pending, method } : pending))}
        onClose={handleSignInClose}
        onSuccess={handleSignInSuccess}
      />

      <ApiKeyModal
        open={apiKeyTarget !== null}
        account={apiKeyTarget?.account ?? null}
        accounts={accounts}
        installed={installedProviders.map((p) => p.id)}
        isMobile={isMobile}
        mode={apiKeyTarget?.mode ?? "api-key"}
        onClose={() => setApiKeyTarget(null)}
        onSaved={() => {
          setApiKeyTarget(null);
          refresh();
        }}
      />

      <AvatarModal
        open={avatarAccount !== null}
        account={avatarAccount ? accounts.find((a) => a.id === avatarAccount.id) ?? avatarAccount : null}
        onClose={() => setAvatarAccount(null)}
        onSuccess={() => {
          refresh();
        }}
      />

      <DuplicateAccountModal
        account={duplicateAccount}
        onClose={() => setDuplicateAccount(null)}
        onDuplicated={async (created) => {
          const count = created.length;
          message.success(`Created ${count} ${count === 1 ? "copy" : "copies"}`);
          setDuplicateAccount(null);
          await refresh();
        }}
      />

      <YearTokenModal
        account={yearTokenAccount}
        onClose={() => setYearTokenAccount(null)}
        onSaved={async () => {
          setYearTokenAccount(null);
          await refresh();
        }}
      />
    </Flex>
  );
}
