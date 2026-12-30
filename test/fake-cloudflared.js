const fs = require('fs');

const args = process.argv.slice(2);
if (args.includes('--version')) {
  console.log('cloudflared version 2026.11.0 (built 2026-11-12T11:21:11Z)');
  process.exit(0);
}

const record = process.env.FAKE_CLOUDFLARED_RECORD;
const starts = record && fs.existsSync(record) ? fs.readFileSync(record, 'utf-8').split('\n').filter(Boolean).length : 0;
if (record) fs.appendFileSync(record, `${JSON.stringify({ pid: process.pid, args, token: process.env.TUNNEL_TOKEN || null, env: Object.keys(process.env) })}\n`);

const say = (level, text) => process.stderr.write(`2026-12-30T04:11:47Z ${level} ${text}\n`);
const modeFile = process.env.FAKE_CLOUDFLARED_MODE_FILE;
const mode = modeFile && fs.existsSync(modeFile) ? fs.readFileSync(modeFile, 'utf-8').trim() : 'ok';

process.on('SIGTERM', () => process.exit(0));
setInterval(() => {}, 1000);

if (mode === 'refuse') {
  say('ERR', 'Provided Tunnel token is not valid.');
  process.exit(1);
}
if (args.includes('--url')) say('INF', `|  https://fake-address-${starts + 1}.trycloudflare.com                                |`);
if (mode !== 'silent') setTimeout(() => say('INF', 'Registered tunnel connection connIndex=0 connection=82c9 event=0 ip=198.41.192.77 location=sin19 protocol=quic'), 20);

let last = mode;
if (modeFile) {
  setInterval(() => {
    const next = fs.existsSync(modeFile) ? fs.readFileSync(modeFile, 'utf-8').trim() : 'ok';
    if (next === last) return;
    last = next;
    if (next === 'crash') process.exit(1);
    if (next === 'lost') {
      say('ERR', 'Serve tunnel error error="timeout: no recent network activity" connIndex=0');
      say('INF', 'Retrying connection in up to 2s connIndex=0 event=0');
    }
    if (next === 'back') say('INF', 'Registered tunnel connection connIndex=0 connection=82c9 event=0');
  }, 30);
}
