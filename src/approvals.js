const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');
const { replaceFile } = require('./platform');
const settings = require('./settings');
const { audit } = require('./session-audit');

const APPROVALS_FILE = process.env.A2A_APPROVALS_FILE || path.join(DATA_DIR, 'approvals.json');
const KEPT = 200;
const MAX_PENDING = 50;
const KEPT_DETAILS = 2000;
const MAX_TIMER_MS = 2 ** 31 - 1;
const ID_PATTERN = /^ap_[a-f0-9]{16}$/;
const CLIENT_ID_PATTERN = /^[\w-]{8,64}$/;
const INTERRUPTED = 'The panel stopped while this was being carried out. Check the task list before you try it again.';

class ApprovalError extends Error {
  constructor(message, status = 400, code = 'invalid', approval = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.approval = approval;
  }
}

const actions = new Map();
const listeners = new Set();
const waiters = new Set();
let records = null;
let timer = null;

const isOpen = (record) => record.state === 'pending' || record.state === 'executing';
const oneLine = (text, max) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, max);

function register(kind, action) {
  actions.set(kind, action);
}

function onChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function load() {
  if (records) return records;
  try {
    const saved = JSON.parse(fs.readFileSync(APPROVALS_FILE, 'utf-8'));
    records = Array.isArray(saved) ? saved.filter((record) => record && ID_PATTERN.test(record.id)) : [];
  } catch (err) {
    records = [];
  }
  const interrupted = records.filter((record) => record.state === 'executing');
  for (const record of interrupted) finish(record, 'failed', { error: INTERRUPTED });
  if (interrupted.length) save();
  scheduleExpiry();
  return records;
}

const closedInOrder = () => records.filter((record) => !isOpen(record)).sort((a, b) => (a.decidedAt || a.createdAt).localeCompare(b.decidedAt || b.createdAt));

function save() {
  const open = records.filter(isOpen);
  const closed = closedInOrder().slice(-KEPT);
  records = [...closed, ...open].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  fs.mkdirSync(path.dirname(APPROVALS_FILE), { recursive: true, mode: 0o700 });
  const temp = `${APPROVALS_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(records, null, 2)}\n`, { mode: 0o600 });
  replaceFile(temp, APPROVALS_FILE);
}

function view(record) {
  const { params, clientId, requesterId, ...card } = record;
  return card;
}

function log(step, record, details = {}) {
  audit(`approval-${step}`, { approval: record.id, kind: record.kind, fingerprint: record.fingerprint, ...details });
}

function announce(record) {
  const card = view(record);
  for (const listener of listeners) {
    try {
      listener(card);
    } catch (err) {}
  }
  if (isOpen(record)) return;
  for (const waiter of [...waiters]) if (waiter.id === record.id) waiter.done(card);
}

function finish(record, state, { error = null, result = null, by, via } = {}) {
  record.state = state;
  record.error = error ? oneLine(error, 600) : null;
  record.result = result;
  if (record.details && record.details.length > KEPT_DETAILS) record.details = `${record.details.slice(0, KEPT_DETAILS)}\n…`;
  log(state, record, { by, via, ...(result || {}), ...(record.error ? { error: record.error } : {}) });
}

function expireOld() {
  const now = Date.now();
  const old = load().filter((record) => record.state === 'pending' && Date.parse(record.expiresAt) <= now);
  if (!old.length) return;
  for (const record of old) finish(record, 'expired');
  save();
  old.forEach(announce);
}

function scheduleExpiry() {
  clearTimeout(timer);
  timer = null;
  const next = Math.min(...records.filter((record) => record.state === 'pending').map((record) => Date.parse(record.expiresAt)));
  if (!Number.isFinite(next)) return;
  timer = setTimeout(() => {
    expireOld();
    scheduleExpiry();
  }, Math.min(Math.max(next - Date.now(), 0) + 20, MAX_TIMER_MS));
  timer.unref();
}

function fingerprintOf({ kind, params, title, facts, details, risk }) {
  return crypto.createHash('sha256').update(JSON.stringify([kind, params, title, facts, details, risk])).digest('hex').slice(0, 32);
}

function find(id) {
  expireOld();
  const record = ID_PATTERN.test(id) ? load().find((entry) => entry.id === id) : null;
  if (!record) throw new ApprovalError('This request does not exist anymore.', 404, 'unknown');
  return record;
}

async function create({ kind, params, source, requestedBy, requesterId = null, clientId = null, minutes }, context = {}) {
  const action = actions.get(kind);
  if (!action) throw new ApprovalError('Unknown kind of request.', 400, 'invalid');
  if (clientId !== null && (typeof clientId !== 'string' || !CLIENT_ID_PATTERN.test(clientId))) throw new ApprovalError('clientId must be 8 to 64 letters, digits, "-" or "_".', 400, 'invalid');
  const same = () => (clientId === null ? null : load().find((record) => record.clientId === clientId && record.requesterId === requesterId));
  if (same()) return { approval: view(same()), created: false };

  const card = await action.describe(params && typeof params === 'object' ? params : {}, context);
  if (same()) return { approval: view(same()), created: false };
  expireOld();
  if (load().filter((record) => record.state === 'pending').length >= MAX_PENDING) {
    throw new ApprovalError(`${MAX_PENDING} requests already wait for a decision. Decide some of them first.`, 429, 'too-many');
  }
  const now = Date.now();
  const lifetime = minutes || action.minutes || settings.get('A2A_APPROVAL_MINUTES');
  const record = {
    id: `ap_${crypto.randomBytes(8).toString('hex')}`,
    kind,
    state: 'pending',
    risk: card.risk || 'normal',
    title: oneLine(card.title, 200),
    facts: card.facts || [],
    details: card.details || null,
    onlyInPanel: Boolean(card.onlyInPanel),
    source,
    requestedBy: oneLine(requestedBy, 80),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + lifetime * 60000).toISOString(),
    decidedBy: null,
    decidedAt: null,
    result: null,
    error: null,
    fingerprint: '',
    params: card.params,
    clientId,
    requesterId
  };
  record.fingerprint = fingerprintOf(record);
  records.push(record);
  save();
  log('requested', record, { source, by: requesterId || record.requestedBy, detailsLength: (record.details || '').length });
  scheduleExpiry();
  announce(record);
  return { approval: view(record), created: true };
}

async function decide(id, { decision, fingerprint, by, byId = null, via }) {
  if (decision !== 'approve' && decision !== 'reject') throw new ApprovalError('decision must be "approve" or "reject".', 400, 'invalid');
  const record = find(id);
  if (record.state !== 'pending') throw new ApprovalError('This request was already decided or is over.', 409, 'already-decided', view(record));
  if (fingerprint !== record.fingerprint) throw new ApprovalError('This request is not the one you saw. Check it again.', 409, 'changed', view(record));
  const action = actions.get(record.kind);
  const context = { via, userId: byId };
  if (decision === 'approve' && action.check) await action.check(record.params, context);
  if (record.state !== 'pending') throw new ApprovalError('This request was already decided or is over.', 409, 'already-decided', view(record));

  const who = { by: byId || oneLine(by, 80), via };
  record.decidedBy = oneLine(by, 80);
  record.decidedAt = new Date().toISOString();
  record.state = 'executing';
  if (decision === 'approve') log('approved', record, who);
  save();
  scheduleExpiry();
  if (decision === 'approve' && action.run) announce(record);

  const step = decision === 'approve' ? action.run : action.reject;
  const outcome = { state: decision === 'approve' ? 'done' : 'rejected' };
  try {
    if (step) outcome.result = (await step(record.params, context)) || null;
  } catch (err) {
    outcome.error = err.message;
    if (decision === 'approve') outcome.state = 'failed';
  }
  finish(record, outcome.state, { ...outcome, ...who });
  save();
  announce(record);
  return view(record);
}

function withdraw(matches, reason) {
  expireOld();
  const gone = load().filter((record) => record.state === 'pending' && matches(record));
  if (!gone.length) return;
  for (const record of gone) finish(record, 'withdrawn', { error: reason });
  save();
  scheduleExpiry();
  gone.forEach(announce);
}

function list({ history = 20 } = {}) {
  expireOld();
  return {
    pending: load().filter(isOpen).reverse().map(view),
    history: closedInOrder().reverse().slice(0, history).map(view)
  };
}

const has = (matches) => load().some(matches);
const get = (id) => view(find(id));

function wait(id, timeoutMs, onRegister) {
  const record = find(id);
  if (!isOpen(record)) return Promise.resolve(view(record));
  return new Promise((resolve) => {
    const waiter = {
      id,
      done: (card) => {
        clearTimeout(waiter.timer);
        waiters.delete(waiter);
        resolve(card);
      }
    };
    waiter.timer = setTimeout(() => waiter.done(view(record)), Math.min(Math.max(timeoutMs, 0), MAX_TIMER_MS));
    waiters.add(waiter);
    if (onRegister) onRegister(() => waiter.done(view(record)));
  });
}

module.exports = { ApprovalError, ID_PATTERN, register, onChange, create, decide, withdraw, list, has, get, wait };
