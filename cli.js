#!/usr/bin/env node
if (process.argv[2] === 'session' || process.argv[2] === 'sessions') require('./src/session-cli').main(process.argv.slice(3));
else require('./src/cli');
