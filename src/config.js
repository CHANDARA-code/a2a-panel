const fs = require('fs');
const os = require('os');
const path = require('path');

const PACKAGE_ROOT = path.join(__dirname, '..');
const installedAsPackage = PACKAGE_ROOT.split(path.sep).includes('node_modules')
  || fs.existsSync(path.join(PACKAGE_ROOT, '.desktop-bundle'))
  || PACKAGE_ROOT.includes(`${path.sep}Contents${path.sep}Resources${path.sep}`);
// npm installs keep data in ~/.a2a-panel; an existing folder from the old name (agy-bridge) is kept in use.
function packageDataDir() {
  const current = path.join(os.homedir(), '.a2a-panel');
  const legacy = path.join(os.homedir(), '.agy-bridge');
  return !fs.existsSync(current) && fs.existsSync(legacy) ? legacy : current;
}

const DATA_DIR = process.env.A2A_HOME || (installedAsPackage ? packageDataDir() : PACKAGE_ROOT);

module.exports = { DATA_DIR, PACKAGE_ROOT };
