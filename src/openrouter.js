'use strict';
const { redactText } = require('./walkthrough/agent');

// One paid request to OpenRouter. The voice and the pictures of a story go through here, with the same key.
// An error says why in OpenRouter's own words; final means that asking again is no use (bad key, no credits, no such model).
async function post(path, apiKey, body, signal, ms) {
  const res = await fetch(`https://openrouter.ai/api/v1/${path}`, {
    method: 'POST',
    signal: AbortSignal.any([signal, AbortSignal.timeout(ms)]),
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.ok) return res;
  const error = (await res.json().catch(() => null))?.error; // not every error page is JSON
  const busy = error?.metadata?.limit_source === 'openrouter_in_flight_budget'; // a 402 that passes by itself
  throw Object.assign(new Error(`OpenRouter: ${error?.message ? String(error.message).slice(0, 200).replace(/\.$/, '') : `HTTP ${res.status}`}`), { final: [401, 402, 403, 404].includes(res.status) && !busy });
}

// What a request cost in dollars, or undefined when that cannot be told. With the reader's own provider key OpenRouter
// takes little or nothing itself and gives the provider's price apart.
function costOf(usage) {
  const upstream = usage?.cost_details?.upstream_inference_cost;
  const cost = !usage?.is_byok ? usage?.cost : Number.isFinite(upstream) ? upstream + (usage.cost || 0) : undefined;
  return Number.isFinite(cost) ? cost : undefined;
}

// Known secrets are removed from sentences. redactText leaves a value followed by a dot alone, as in code; here that dot ends a sentence.
const redactProse = text => redactText(text.replace(/\.(?=\s|$)/g, ' .')).text.replace(/ \.(?=\s|$)/g, '.');

module.exports = { post, costOf, redactProse };
