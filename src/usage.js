const fs = require('fs');
const os = require('os');
const path = require('path');

const LIMIT_MEMORY_MS = 7 * 86400000;
const UNIT_MS = { d: 86400000, h: 3600000, m: 60000, s: 1000 };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function getPeriodStart(period, now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  if (period === 'day') {
    return start;
  }
  if (period === 'week') {
    const day = now.getDay();
    const diff = day === 0 ? 6 : day - 1;
    start.setDate(start.getDate() - diff);
    return start;
  }
  if (period === 'month') {
    return new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
  }
  throw new Error(`Invalid budget period: ${period}`);
}

let usageCache = { key: null, records: [], byAccount: new Map() };

function readUsageIndex() {
  const { USAGE_LOG } = require('./dispatcher');
  let stat;
  try {
    stat = fs.statSync(USAGE_LOG);
  } catch (err) {
    return { records: [], byAccount: new Map() };
  }
  const key = `${USAGE_LOG}:${stat.mtimeMs}:${stat.size}`;
  if (usageCache.key === key) return usageCache;
  let content = '';
  try {
    content = fs.readFileSync(USAGE_LOG, 'utf-8');
  } catch (err) {
    return { records: [], byAccount: new Map() };
  }
  const lines = content.split('\n');
  const records = [];
  const byAccount = new Map();
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const raw = JSON.parse(line);
      const account = raw.account || 'agy';
      const atMs = raw.at ? Date.parse(raw.at) : NaN;
      const record = { ...raw, account, provider: raw.provider || 'agy', _atMs: atMs };
      records.push(record);
      let bucket = byAccount.get(account);
      if (!bucket) {
        bucket = [];
        byAccount.set(account, bucket);
      }
      bucket.push(record);
    } catch (err) {}
  }
  usageCache = { key, records, byAccount };
  return usageCache;
}

function readUsageRecords() {
  return readUsageIndex().records;
}

function usageCountsFor(account, record, createdAtMs = account.createdAt ? Date.parse(account.createdAt) : NaN) {
  if (record.account !== account.id) return false;
  if (Number.isNaN(createdAtMs) || !record.at) return true;
  const recMs = typeof record._atMs === 'number' ? record._atMs : Date.parse(record.at);
  return recMs >= createdAtMs;
}

function recordsForAccount(account, explicitRecords) {
  if (explicitRecords) return explicitRecords;
  return readUsageIndex().byAccount.get(account.id) || [];
}

function accountUsageTotals(account, records = null) {
  const totals = { tasks: 0, total_tokens: 0 };
  const createdAtMs = account.createdAt ? Date.parse(account.createdAt) : NaN;
  for (const r of recordsForAccount(account, records)) {
    if (!usageCountsFor(account, r, createdAtMs)) continue;
    totals.tasks++;
    totals.total_tokens += Number(r.usage && r.usage.total_tokens) || 0;
  }
  return totals;
}

function getBudgetUsed(account, records = null, now = new Date()) {
  if (!account || !account.budget) return null;
  const { period, tokens } = account.budget;
  const start = getPeriodStart(period, now);
  const startMs = start.getTime();
  const { ids, since } = account.signInGroup || { ids: [account.id], since: account.createdAt };
  const createdAtMs = since ? Date.parse(since) : NaN;
  let used = 0;
  for (const id of ids) {
    for (const r of recordsForAccount({ id }, records)) {
      if (usageCountsFor({ id }, r, createdAtMs) && r.usage && r.at) {
        const recMs = typeof r._atMs === 'number' ? r._atMs : Date.parse(r.at);
        if (recMs >= startMs) {
          used += Number(r.usage.total_tokens) || 0;
        }
      }
    }
  }
  const percent = tokens > 0 ? Math.round((100 * used) / tokens) : 0;
  return {
    tokens: used,
    percent,
    periodStart: start.toISOString()
  };
}

function getAccountsUsageReport(days = 30, now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const dayDates = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    dayDates.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
  }
  const fromStr = dayDates[0];
  const toStr = dayDates[dayDates.length - 1];

  const rangeStartMs = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1), 0, 0, 0, 0).getTime();
  const rangeEndMs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();
  const todayStartMs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
  const last7dStartMs = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6, 0, 0, 0, 0).getTime();

  const { records: allRecords, byAccount } = readUsageIndex();
  const inRangeByAccount = new Map();
  const totals = {
    tasks: 0,
    total_tokens: 0,
    cost_usd: 0
  };
  for (const r of allRecords) {
    if (!r.at || Number.isNaN(r._atMs) || r._atMs < rangeStartMs || r._atMs > rangeEndMs) continue;
    totals.tasks++;
    const u = r.usage || {};
    totals.total_tokens += Number(u.total_tokens) || 0;
    if (u.cost_usd !== undefined) totals.cost_usd += Number(u.cost_usd) || 0;
    let bucket = inRangeByAccount.get(r.account);
    if (!bucket) {
      bucket = [];
      inRangeByAccount.set(r.account, bucket);
    }
    bucket.push(r);
  }
  totals.cost_usd = Math.round(totals.cost_usd * 1000000) / 1000000;

  const { listAccounts } = require('./accounts');
  const allAccounts = listAccounts();

  const accountEntries = allAccounts.map((acc) => {
    const createdAtMs = acc.createdAt ? Date.parse(acc.createdAt) : NaN;
    const rawRange = inRangeByAccount.get(acc.id) || [];
    const rawAll = byAccount.get(acc.id) || [];
    const accRecords = Number.isNaN(createdAtMs) ? rawRange : rawRange.filter((r) => usageCountsFor(acc, r, createdAtMs));
    const accAllRecords = Number.isNaN(createdAtMs) ? rawAll : rawAll.filter((r) => usageCountsFor(acc, r, createdAtMs));

    const accTotals = {
      tasks: accRecords.length,
      input_tokens: 0,
      output_tokens: 0,
      thinking_tokens: 0,
      cache_read_tokens: 0,
      total_tokens: 0,
      cost_usd: 0
    };
    for (const r of accRecords) {
      const u = r.usage || {};
      accTotals.input_tokens += Number(u.input_tokens) || 0;
      accTotals.output_tokens += Number(u.output_tokens) || 0;
      accTotals.thinking_tokens += Number(u.thinking_tokens) || 0;
      accTotals.cache_read_tokens += Number(u.cache_read_tokens) || 0;
      accTotals.total_tokens += Number(u.total_tokens) || 0;
      if (u.cost_usd !== undefined) accTotals.cost_usd += Number(u.cost_usd) || 0;
    }
    accTotals.cost_usd = Math.round(accTotals.cost_usd * 1000000) / 1000000;

    let todayTasks = 0;
    let todayTokens = 0;
    let last7dTasks = 0;
    let last7dTokens = 0;
    for (const r of accAllRecords) {
      if (!r.at || Number.isNaN(r._atMs)) continue;
      const tok = Number(r.usage && r.usage.total_tokens) || 0;
      if (r._atMs >= todayStartMs) {
        todayTasks++;
        todayTokens += tok;
      }
      if (r._atMs >= last7dStartMs) {
        last7dTasks++;
        last7dTokens += tok;
      }
    }

    const byDayMap = new Map();
    for (const dateStr of dayDates) {
      byDayMap.set(dateStr, { date: dateStr, tasks: 0, total_tokens: 0 });
    }
    for (const r of accRecords) {
      const d = new Date(r.at);
      const dateStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      const slot = byDayMap.get(dateStr);
      if (slot) {
        slot.tasks++;
        slot.total_tokens += Number(r.usage && r.usage.total_tokens) || 0;
      }
    }
    const byDay = Array.from(byDayMap.values());

    const roleMap = new Map();
    for (const r of accRecords) {
      const role = r.role || 'unknown';
      let entry = roleMap.get(role);
      if (!entry) {
        entry = { role, tasks: 0, total_tokens: 0 };
        roleMap.set(role, entry);
      }
      entry.tasks++;
      entry.total_tokens += Number(r.usage && r.usage.total_tokens) || 0;
    }
    const byRole = Array.from(roleMap.values()).sort((a, b) => b.total_tokens - a.total_tokens);

    const modelMap = new Map();
    for (const r of accRecords) {
      if (r.models && typeof r.models === 'object' && Object.keys(r.models).length > 0) {
        for (const [mName, mInfo] of Object.entries(r.models)) {
          let entry = modelMap.get(mName);
          if (!entry) {
            entry = { model: mName, tasks: 0, total_tokens: 0, cost_usd: 0 };
            modelMap.set(mName, entry);
          }
          entry.tasks++;
          entry.total_tokens += Number(mInfo.total_tokens) || 0;
          entry.cost_usd += Number(mInfo.cost_usd) || 0;
        }
      } else {
        const mName = r.model || 'default';
        let entry = modelMap.get(mName);
        if (!entry) {
          entry = { model: mName, tasks: 0, total_tokens: 0, cost_usd: 0 };
          modelMap.set(mName, entry);
        }
        entry.tasks++;
        entry.total_tokens += Number(r.usage && r.usage.total_tokens) || 0;
        entry.cost_usd += Number(r.usage && r.usage.cost_usd) || 0;
      }
    }
    const byModel = Array.from(modelMap.values()).sort((a, b) => b.total_tokens - a.total_tokens);
    for (const bm of byModel) {
      bm.cost_usd = Math.round(bm.cost_usd * 1000000) / 1000000;
    }

    let lastUsedAt = null;
    for (const r of accAllRecords) {
      if (r.at && (!lastUsedAt || r.at > lastUsedAt)) {
        lastUsedAt = r.at;
      }
    }

    const budgetUsed = acc.budget ? getBudgetUsed(acc, null, now) : null;

    return {
      id: acc.id,
      provider: acc.provider,
      label: acc.label,
      system: Boolean(acc.system),
      identity: acc.identity || null,
      sharesSignInWith: acc.sharesSignInWith || null,
      totals: accTotals,
      today: { tasks: todayTasks, total_tokens: todayTokens },
      last7d: { tasks: last7dTasks, total_tokens: last7dTokens },
      byDay,
      byRole,
      byModel,
      lastUsedAt,
      limits: limitsView(acc.limits),
      budget: acc.budget || null,
      budgetUsed
    };
  });

  return {
    days,
    from: fromStr,
    to: toStr,
    generatedAt: now.toISOString(),
    totals,
    accounts: accountEntries
  };
}

function formatClaudeWindowLabel(key) {
  if (key === 'five_hour') return '5-hour';
  if (key === 'seven_day') return '7-day';
  if (key === 'seven_day_opus') return '7-day Opus';
  if (key === 'seven_day_sonnet') return '7-day Sonnet';
  return key.replace(/_/g, ' ');
}

function formatCodexWindowLabel(minutes) {
  if (minutes === 300) return '5-hour';
  if (minutes === 10080) return 'Weekly';
  return `${minutes}-minute`;
}

function parseClaudeQuota(rateLimitInfo, taskRecord) {
  if (!rateLimitInfo) {
    if (taskRecord && taskRecord.status === 'failed' && /usage limit|hit your limit|rate limit/i.test(taskRecord.agentError || '')) {
      return {
        checkedAt: new Date().toISOString(),
        status: 'limited',
        detail: taskRecord.agentError || 'Usage limit reached',
        windows: []
      };
    }
    return null;
  }
  const windows = [];
  const uWindows = rateLimitInfo.unifiedWindows || {};
  for (const [key, win] of Object.entries(uWindows)) {
    if (!win) continue;
    const resetsAt = win.resetsAt
      ? (typeof win.resetsAt === 'number' && win.resetsAt < 1e11
          ? new Date(win.resetsAt * 1000).toISOString()
          : new Date(win.resetsAt).toISOString())
      : null;
    windows.push({
      name: key,
      label: formatClaudeWindowLabel(key),
      usedPercent: Math.round((Number(win.utilization) || 0) * 100),
      resetsAt
    });
  }
  const refused = Boolean(rateLimitInfo.status) && !String(rateLimitInfo.status).startsWith('allowed');
  const failedOnLimit = Boolean(taskRecord && taskRecord.status === 'failed' && /usage limit|hit your limit|rate limit/i.test(taskRecord.agentError || ''));
  const isLimited = failedOnLimit || (refused && !(taskRecord && taskRecord.status === 'completed'));
  return {
    checkedAt: new Date().toISOString(),
    status: isLimited ? 'limited' : 'ok',
    detail: isLimited ? (taskRecord && taskRecord.agentError) || (refused ? rateLimitInfo.status : null) : null,
    windows
  };
}

function parseCodexQuota(rateLimits) {
  if (!rateLimits) return null;
  const windows = [];
  if (rateLimits.primary) {
    const p = rateLimits.primary;
    windows.push({
      name: 'primary',
      label: formatCodexWindowLabel(p.window_minutes),
      usedPercent: Math.round(Number(p.used_percent) || 0),
      resetsAt: p.resets_at ? new Date(p.resets_at * 1000).toISOString() : null
    });
  }
  if (rateLimits.secondary) {
    const s = rateLimits.secondary;
    windows.push({
      name: 'secondary',
      label: formatCodexWindowLabel(s.window_minutes),
      usedPercent: Math.round(Number(s.used_percent) || 0),
      resetsAt: s.resets_at ? new Date(s.resets_at * 1000).toISOString() : null
    });
  }
  const isLimited = rateLimits.rate_limit_reached_type !== null && rateLimits.rate_limit_reached_type !== undefined;
  return {
    checkedAt: new Date().toISOString(),
    status: isLimited ? 'limited' : 'ok',
    detail: isLimited ? String(rateLimits.rate_limit_reached_type) : null,
    windows
  };
}

function findCodexRolloutRateLimits(usedAccount, conversationId) {
  if (!conversationId) return null;
  const { accountFolder, signInAccount } = require('./accounts');
  const account = signInAccount(usedAccount);
  let codexHome;
  if (account.system) {
    codexHome = process.env.CODEX_HOME || path.join(process.env.HOME || os.homedir(), '.codex');
  } else {
    codexHome = accountFolder(account);
  }
  const pad = (n) => String(n).padStart(2, '0');
  const now = new Date();
  const yesterday = new Date(Date.now() - 86400000);
  const dirs = [
    path.join(codexHome, 'sessions', String(now.getFullYear()), pad(now.getMonth() + 1), pad(now.getDate())),
    path.join(codexHome, 'sessions', String(yesterday.getFullYear()), pad(yesterday.getMonth() + 1), pad(yesterday.getDate()))
  ];

  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    let files = [];
    try {
      files = fs.readdirSync(dir);
    } catch (err) {
      continue;
    }
    const matchingFiles = files.filter((f) => f.includes(conversationId) && f.endsWith('.jsonl'));
    for (const file of matchingFiles) {
      try {
        const fullPath = path.join(dir, file);
        const lines = fs.readFileSync(fullPath, 'utf-8').split('\n');
        let lastRateLimits = null;
        for (const line of lines) {
          if (!line.includes('rate_limits')) continue;
          try {
            const parsed = JSON.parse(line);
            const rl = (parsed.payload && parsed.payload.rate_limits) || parsed.rate_limits;
            if (rl) lastRateLimits = rl;
          } catch (err) {}
        }
        if (lastRateLimits) return lastRateLimits;
      } catch (err) {}
    }
  }
  return null;
}

function checkAgyQuotaExhaustion(taskRecord, stderrTail = '') {
  if (!taskRecord || taskRecord.status !== 'failed') return null;
  const failureText = `${taskRecord.agentError || ''}\n${stderrTail}`;
  const pattern = /quota|resource.?exhausted|capacity.?exhausted|rate.?limit|resets in/i;
  if (pattern.test(failureText)) {
    const match = failureText.match(pattern);
    return {
      checkedAt: new Date().toISOString(),
      status: 'limited',
      detail: match ? match[0] : 'Quota or rate limit reached',
      resetsAt: resetTimeIn(failureText),
      windows: []
    };
  }
  return null;
}

function resetTimeIn(text, now = Date.now()) {
  const [, duration] = text.match(/resets?\s+in\s+((?:\d+\s*[dhms][a-z]*[\s,]*)+)/i) || [];
  if (!duration) return null;
  const ms = [...duration.matchAll(/(\d+)\s*([dhms])/gi)].reduce((sum, [, amount, unit]) => sum + Number(amount) * UNIT_MS[unit.toLowerCase()], 0);
  return ms > 0 && ms <= 31 * UNIT_MS.d ? new Date(now + ms).toISOString() : null;
}

function limitsAfterSuccess(limits, taskRecord) {
  if (!limits || limits.status !== 'limited' || !taskRecord || taskRecord.status !== 'completed') return null;
  if (Date.parse(taskRecord.startedAt) < Date.parse(limits.checkedAt)) return null;
  return { checkedAt: new Date().toISOString(), status: 'ok', detail: null, windows: [] };
}

function limitsView(limits) {
  if (!limits || (limits.status !== 'limited' && !(limits.windows || []).length)) return null;
  const forgottenAt = new Date((Date.parse(limits.checkedAt) || 0) + LIMIT_MEMORY_MS).toISOString();
  const windows = (limits.windows || []).map((win) => ({ ...win, validUntil: win.resetsAt || forgottenAt }));
  const highest = Math.max(0, ...windows.map((win) => win.usedPercent || 0));
  const blocking = windows.filter((win) => (win.usedPercent || 0) >= Math.min(100, highest)).map((win) => win.validUntil).sort();
  return { ...limits, windows, validUntil: limits.resetsAt || blocking.pop() || forgottenAt };
}

const isOutdated = (validUntil, now = new Date()) => Date.parse(validUntil) <= now.getTime();

function formatMoment(iso, now = new Date()) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'at an unknown time';
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  return date.toDateString() === now.toDateString() ? time : `${MONTHS[date.getMonth()]} ${date.getDate()} ${time}`;
}

function describeLimits(limits, now = new Date()) {
  const view = limitsView(limits);
  if (!view) return [];
  const parts = [];
  if (view.status === 'limited') {
    parts.push(isOutdated(view.validUntil, now)
      ? 'an earlier limit is out of date, try this account again'
      : `LIMITED${view.detail ? `: ${view.detail}` : ''}${view.resetsAt ? ` (resets ${formatMoment(view.resetsAt, now)})` : ''}`);
  }
  for (const win of view.windows) {
    if (isOutdated(win.validUntil, now)) parts.push(`${win.label} out of date (was ${win.usedPercent}%)`);
    else parts.push(`${win.label} ${win.usedPercent}%${win.resetsAt ? ` (resets ${formatMoment(win.resetsAt, now)})` : ''}`);
  }
  parts.push(`checked ${formatMoment(view.checkedAt, now)}`);
  return parts;
}

function fileStamp(file) {
  try {
    const { mtimeMs, size } = fs.statSync(file);
    return `${mtimeMs}:${size}`;
  } catch (err) {
    return 'none';
  }
}

function usageStamp() {
  return `${fileStamp(require('./dispatcher').USAGE_LOG)}|${fileStamp(path.join(require('./accounts').getAccountsDir(), 'accounts.json'))}`;
}

function formatAccountUsageForMcp(now = new Date()) {
  const { listAccounts } = require('./accounts');
  const accountsList = listAccounts();
  const allRecords = readUsageRecords();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const last7dStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6, 0, 0, 0, 0);

  const lines = accountsList.map((acc) => {
    let todayTokens = 0;
    let last7dTokens = 0;
    for (const r of allRecords) {
      if (!usageCountsFor(acc, r) || !r.at) continue;
      const d = new Date(r.at);
      const tok = Number(r.usage && r.usage.total_tokens) || 0;
      if (d >= todayStart) todayTokens += tok;
      if (d >= last7dStart) last7dTokens += tok;
    }

    const { PROVIDERS } = require('./providers');
    const pName = (PROVIDERS[acc.provider] && PROVIDERS[acc.provider].name) || acc.provider;
    const parts = [
      `today ${todayTokens.toLocaleString('en-US')}`,
      `7 days ${last7dTokens.toLocaleString('en-US')} tokens`
    ];

    parts.push(...describeLimits(acc.limits, now));

    if (acc.budget) {
      const bUsed = getBudgetUsed(acc, allRecords, now);
      if (bUsed) {
        parts.push(`budget ${bUsed.percent}% of ${acc.budget.tokens.toLocaleString('en-US')}/${acc.budget.period}`);
      }
    }

    if (acc.sharesSignInWith) parts.push(`same sign-in, limits and budget as ${acc.sharesSignInWith}`);

    return `- ${acc.id} (${pName}, ${acc.label}): ${parts.join(' · ')}`;
  });

  return lines.join('\n');
}

module.exports = {
  getPeriodStart,
  readUsageRecords,
  usageCountsFor,
  accountUsageTotals,
  getBudgetUsed,
  getAccountsUsageReport,
  formatClaudeWindowLabel,
  formatCodexWindowLabel,
  parseClaudeQuota,
  parseCodexQuota,
  findCodexRolloutRateLimits,
  checkAgyQuotaExhaustion,
  resetTimeIn,
  limitsAfterSuccess,
  limitsView,
  describeLimits,
  usageStamp,
  formatAccountUsageForMcp
};
