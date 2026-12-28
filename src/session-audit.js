const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');

const AUDIT_FILE = path.join(DATA_DIR, 'session-audit.jsonl');
const MAX_AUDIT_BYTES = 1024 * 1024;

function audit(action, details) {
  try {
    if (fs.existsSync(AUDIT_FILE) && fs.statSync(AUDIT_FILE).size > MAX_AUDIT_BYTES) fs.renameSync(AUDIT_FILE, `${AUDIT_FILE}.old`);
    fs.appendFileSync(AUDIT_FILE, `${JSON.stringify({ at: new Date().toISOString(), action, ...details })}\n`, { mode: 0o600 });
  } catch (err) {}
}

module.exports = { audit, AUDIT_FILE };
