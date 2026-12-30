const accounts = require('./accounts');
const settings = require('./settings');
const telegram = require('./telegram');

const HOUR_MS = 60 * 60 * 1000;
const CHECK_AFTER_MS = 24 * HOUR_MS;
const FIRST_ROUND_MS = Number(process.env.A2A_SIGN_IN_CARE_DELAY_MS) || 60000;

function isDue({ provider, apiKey, status }) {
  if (!status.checkedAt || Date.now() - Date.parse(status.checkedAt) < CHECK_AFTER_MS) return false;
  return status.state !== 'signed-out' || (!apiKey && provider !== 'agy');
}

async function recheck({ id, status: before }) {
  const { status } = await accounts.checkAccount(id);
  if (status.state === 'error' && before.state === 'signed-in') accounts.saveStatus(id, before);
}

function tellOwner() {
  if (!telegram.isActive() || !settings.get('A2A_TELEGRAM_NOTIFY_ACCOUNTS')) return;
  for (const account of accounts.listAccounts()) {
    const attention = accounts.attentionOf(account);
    if (!attention || account.sharesSignInWith) continue;
    const { endsAt, lostAt, noticed } = account.status;
    const notice = `${attention} ${attention === 'ending' ? endsAt : lostAt}`;
    if (noticed === notice) continue;
    telegram.accountNeedsSignIn(account, attention);
    accounts.saveStatus(account.id, { ...account.status, noticed: notice });
  }
}

async function careRound() {
  if (settings.get('A2A_KEEP_SIGN_INS')) {
    for (const account of accounts.listAccounts()) {
      if (account.sharesSignInWith || !isDue(account)) continue;
      await recheck(account).catch((err) => console.warn(`[A2A Accounts] Could not check ${account.id}: ${err.message}`));
    }
  }
  tellOwner();
}

function startSignInCare(delay = FIRST_ROUND_MS) {
  setTimeout(() => {
    careRound()
      .catch((err) => console.warn(`[A2A Accounts] Sign-in check failed: ${err.message}`))
      .finally(() => startSignInCare(HOUR_MS));
  }, delay).unref();
}

module.exports = { startSignInCare, careRound };
