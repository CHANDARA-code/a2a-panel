const PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bglpat-[A-Za-z0-9_-]{16,}/g,
  /\bnpm_[A-Za-z0-9]{20,}/g,
  /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bAIza[A-Za-z0-9_-]{30,}/g,
  /\bya29\.[A-Za-z0-9_-]{20,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\b\d{8,12}:[A-Za-z0-9_-]{30,}/g
];
const NAMED = /\b([\w.-]*(?:passw(?:or)?d|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)[\w.-]*)(["']?\s*[=:]\s*["']?)([^\s"',;]{6,})/gi;
const URL_LOGIN = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)([^\s@/]+)(@)/gi;
const HIDDEN = '•••hidden•••';

function hideSecrets(text) {
  let clean = String(text || '');
  for (const pattern of PATTERNS) clean = clean.replace(pattern, HIDDEN);
  return clean.replace(URL_LOGIN, `$1${HIDDEN}$3`).replace(NAMED, (match, name, separator, value) => (value.startsWith('•') ? match : `${name}${separator}${HIDDEN}`));
}

module.exports = { hideSecrets, HIDDEN };
