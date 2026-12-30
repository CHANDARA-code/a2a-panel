const { tools, efforts: EFFORT_LABELS } = require('./agent-modes.json');

const AUTONOMY = ['plan', 'ask', 'edits', 'guarded', 'auto'];
const EFFORTS = Object.keys(EFFORT_LABELS);
const NEXT_MODE_KEY = '\x1b[Z';
const FOOTER_LINES = 6;
const CLAUDE_FLAGS = { ask: 'default', edits: 'acceptEdits', plan: 'plan', guarded: 'auto' };
const AGY_FLAGS = { ask: 'plan', edits: 'accept-edits', plan: 'plan', guarded: 'auto' };
const CLAUDE_NAMES = { default: 'ask', manual: 'ask', acceptEdits: 'edits', plan: 'plan', auto: 'guarded', bypassPermissions: 'auto' };
const CLAUDE_FOOTERS = { manual: 'ask', default: 'ask', 'accept edits': 'edits', plan: 'plan', auto: 'guarded', 'bypass permissions': 'auto' };
const AGY_FOOTERS = { 'accept-edits': 'edits', plan: 'plan', auto: 'guarded' };
const CLAUDE_FOOTER = /(?:⏸|⏵⏵)\s*(manual|default|accept edits|plan|auto|bypass permissions)(?: mode)? on\b/;
const OLD_CLAUDE_FOOTER = /^\s*\? for shortcuts/;
const AGY_FOOTER = /(?:^|\s)(accept-edits|plan|auto) · .+ · (?:none|low|medium|high|xhigh|max)\s*$/;
const AGY_MANUAL_FOOTER = /\S · (?:none|low|medium|high|xhigh|max)\s*$/;

const modeOf = (kind, id) => tools[kind]?.modes.find((mode) => mode.id === id) || null;
const labelOf = (kind, id) => modeOf(kind, id)?.label || id;
const wordsFor = (kind, id) => {
  const mode = modeOf(kind, id);
  return mode ? `${mode.label}: ${mode.hint}` : id;
};
const effortLabel = (effort) => EFFORT_LABELS[effort] || 'As set in the tool';
const freedom = (id) => AUTONOMY.indexOf(id);
const atStart = (kind, id) => (modeOf(kind, id)?.onlyRunning ? 'edits' : id);
const fromClaude = (name) => (Object.hasOwn(CLAUDE_NAMES, name) ? CLAUDE_NAMES[name] : null);
const effortFrom = (value) => {
  const level = value && typeof value === 'object' ? value.level : value;
  return EFFORTS.includes(level) ? level : null;
};

function problemWith(kind, { autonomy, effort }) {
  const tool = tools[kind];
  if (!tool) return 'A terminal has no modes';
  if (!modeOf(kind, autonomy)) return `Choose one of these modes: ${tool.modes.map(({ id, label }) => `${id} (${label})`).join(', ')}`;
  if (effort && !tool.efforts.includes(effort)) return `Choose one of these efforts: ${tool.efforts.join(', ')}`;
  return null;
}

function modeOnScreen(kind, text, startedFree) {
  const lines = text.split('\n').filter((line) => line.trim()).slice(-FOOTER_LINES).reverse();
  if (kind === 'claude') {
    const found = lines.map((line) => line.match(CLAUDE_FOOTER)).find(Boolean);
    if (found) return CLAUDE_FOOTERS[found[1]];
    return lines.some((line) => OLD_CLAUDE_FOOTER.test(line)) ? 'ask' : null;
  }
  if (kind !== 'agy' || !lines.length) return null;
  const found = lines[0].match(AGY_FOOTER);
  if (!found) return AGY_MANUAL_FOOTER.test(lines[0]) ? 'ask' : null;
  return found[1] === 'auto' && startedFree ? 'auto' : AGY_FOOTERS[found[1]];
}

const switchesLive = (kind, id, startedFree) => (kind === 'claude' || kind === 'agy') && (id !== 'auto' || Boolean(startedFree));

module.exports = { AUTONOMY, EFFORTS, NEXT_MODE_KEY, CLAUDE_FLAGS, AGY_FLAGS, labelOf, wordsFor, effortLabel, freedom, atStart, fromClaude, effortFrom, problemWith, modeOnScreen, switchesLive };
