const path = require('node:path');
const chrome = require('./browsers/chrome');
const firefox = require('./browsers/firefox');
const safari = require('./browsers/safari');
const line = require('./browsers/line');
const { removeFolder, sleep } = require('./browsers/shared');

const wanted = process.env.A2A_TEST_BROWSER || '';
const browser = wanted === 'safari' ? safari : /^firefox/i.test(path.basename(wanted)) ? firefox : chrome;

const findBrowser = () => browser.find(wanted);
const openBrowser = (options) => browser.open(findBrowser(), options);
const openLine = (targetPort) => line.openLine(targetPort, browser);
const noBrowser = () => (findBrowser() ? false : browser.missing);
const cannot = (what) => browser.cannot[what] || false;

module.exports = { cannot, findBrowser, noBrowser, openBrowser, openLine, removeFolder, sleep };
