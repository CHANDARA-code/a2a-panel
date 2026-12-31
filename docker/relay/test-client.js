const http = require('http');
const relay = require('../../src/relay-client');

const app = http.createServer((req, res) => res.end(req.url === '/healthz' ? JSON.stringify({ instance: 'test' }) : 'hello from the computer\n'));
relay.onChange(({ state, lastError }) => console.log(`state ${state} ${lastError || ''}`));
app.listen(0, '127.0.0.1', () => relay.configure({ port: app.address().port, instance: 'test', hostname: 'localhost', key: process.env.TEST_KEY }));
