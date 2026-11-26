'use strict';
// Secret detection over a change and its surrounding context before sending to an external agent.

const SECRET_WORDS = new Set(['secret', 'password', 'passwd', 'token', 'credential', 'credentials']);
const KEY_PREFIXES = ['api', 'private', 'access', 'secret'];

const ASSIGNMENT = /(?:["'`])?([A-Za-z_][A-Za-z0-9_-]*)(?:["'`])?[ \t]*(?:[:=](?!=)[ \t]*["'`]|=(?!=)[ \t]*[A-Za-z0-9_/+=-]{8,}(?![A-Za-z0-9_/+=-]|[.\[(]))/g;

const VALUE_PATTERNS = [
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS access key'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/, 'GitHub token'],
  [/\bsk-[A-Za-z0-9_-]{20,}\b/, 'API key (sk-)'],
  [/\bxox[abprs]-/, 'Slack token'],
  [/\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+/, 'JWT'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
];

function splitIdentifier(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase()
    .split(/[_-]+/)
    .filter(Boolean);
}

function isSecretName(name) {
  const parts = new Set(splitIdentifier(name));
  for (const w of SECRET_WORDS) if (parts.has(w)) return true;
  return parts.has('key') && KEY_PREFIXES.some(p => parts.has(p));
}

function detectSecrets(text) {
  if (!text) return [];
  const found = new Set();
  for (const m of String(text).matchAll(ASSIGNMENT)) {
    if (isSecretName(m[1])) found.add(m[1]);
  }
  for (const [re, label] of VALUE_PATTERNS) {
    if (re.test(text)) found.add(label);
  }
  return [...found];
}

module.exports = { detectSecrets };
