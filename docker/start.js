const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const DOCKER_DESKTOP_SUBNET = ['192.168.65.0', 24];
const DOCKER_DESKTOP_KERNEL = /linuxkit|microsoft/i;

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf-8');
  } catch (err) {
    return '';
  }
}

function gateways(routeTable) {
  return routeTable.split('\n').slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter(([, destination, gateway]) => destination === '00000000' && /^[0-9A-F]{8}$/i.test(gateway || '') && gateway !== '00000000')
    .map(([, , gateway]) => gateway.match(/../g).reverse().map((byte) => parseInt(byte, 16)).join('.'));
}

function allowedClients({ routeTable = '', kernel = '', extra = '' }) {
  const allowed = new net.BlockList();
  for (const address of gateways(routeTable)) allowed.addAddress(address);
  if (DOCKER_DESKTOP_KERNEL.test(kernel)) allowed.addSubnet(...DOCKER_DESKTOP_SUBNET);
  for (const entry of extra.split(/[\s,]+/).filter(Boolean)) {
    const [address, prefix] = entry.split('/');
    if (!net.isIPv4(address) || (prefix !== undefined && !(/^\d{1,2}$/.test(prefix) && Number(prefix) >= 8 && Number(prefix) <= 32))) {
      throw new Error(`A2A_DOCKER_CLIENTS has "${entry}". Use IPv4 addresses such as 192.168.65.1 or networks such as 192.168.65.0/24.`);
    }
    if (prefix === undefined) allowed.addAddress(address);
    else allowed.addSubnet(address, Number(prefix));
  }
  return allowed;
}

function createForwarder({ port, allowed, onRefused = () => {} }) {
  return net.createServer({ allowHalfOpen: true, noDelay: true }, (client) => {
    client.on('error', () => client.destroy());
    const address = String(client.remoteAddress || '').replace(/^::ffff:/, '');
    if (!net.isIPv4(address) || !allowed.check(address)) {
      onRefused(address);
      client.destroy();
      return;
    }
    const upstream = net.connect({ port, host: '127.0.0.1', allowHalfOpen: true, noDelay: true });
    upstream.on('error', () => client.destroy());
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
    client.pipe(upstream);
    upstream.pipe(client);
  });
}

function containerAddresses() {
  return Object.values(os.networkInterfaces()).flat().filter((entry) => entry.family === 'IPv4' && !entry.internal).map((entry) => entry.address);
}

function openToThisComputer(port) {
  const refused = new Set();
  const allowed = allowedClients({
    routeTable: readText('/proc/net/route'),
    kernel: os.release(),
    extra: process.env.A2A_DOCKER_CLIENTS || ''
  });
  const onRefused = (address) => {
    if (refused.has(address) || refused.size > 100) return;
    refused.add(address);
    console.warn(`[a2a-panel] Refused a connection from ${address}. The panel can start agents and commands, so only your own computer may use it. If this address is your own computer, set A2A_DOCKER_CLIENTS=${address}`);
  };
  for (const address of containerAddresses()) {
    const forwarder = createForwarder({ port, allowed, onRefused });
    forwarder.on('error', (err) => {
      console.error(`[a2a-panel] Could not listen on ${address}:${port}: ${err.message}`);
      process.exit(1);
    });
    forwarder.listen(port, address);
  }
}

function checkProjects(folder) {
  if (!folder) return;
  try {
    fs.accessSync(folder, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
  } catch (err) {
    console.warn(`[a2a-panel] User ${process.getuid()} cannot write to ${folder}, so agents cannot change files there. Set A2A_UID and A2A_GID to the owner of that folder (see "id -u" and "id -g").`);
  }
}

function start() {
  const port = parseInt(process.env.A2A_PORT || '5188', 10);
  const { version } = require('../package.json');
  const { server, startServer } = require('../src/server');
  server.once('listening', () => {
    openToThisComputer(port);
    console.log(`[a2a-panel] A2A Panel ${version} is running: http://localhost:${port}/dashboard`);
    checkProjects(process.env.A2A_PROJECTS);
    if ((process.env.A2A_AGENTS || '').trim()) {
      spawn(path.join(__dirname, 'agents.sh'), ['--missing'], { stdio: 'inherit' }).on('error', (err) => console.error(`[a2a-panel] Could not install agents: ${err.message}`));
    }
  });
  startServer();
}

if (require.main === module) start();

module.exports = { gateways, allowedClients, createForwarder };
