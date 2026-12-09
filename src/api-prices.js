'use strict';

// Rough API-price valuation for the digest card ("at API prices").
// Claude rates: $ per million tokens from the Claude API reference (models +
// prompt-caching pages), cached 2026-11-03. Rules are ordered most specific
// first: opus-5-5 must match before opus-5, fable-5-2 before fable-5.
// Unmatched Claude models (opus-4-5, opus-4-1, anything older) stay unpriced
// and count against coverage, so callers hide the dollar line instead of
// guessing. The /gpt/ and /gemini/ rules below are unverified list prices.
// Haiku 5.5 is the <=100K-token prompt tier.
// Cache writes cost 1.25x input for every model (the 5-minute TTL price, so a
// lower bound if a 1-hour TTL was used).
const RATES = [
  { match: /fable-5-2|mytho-?s?-5-2/i, input: 8, output: 40, cacheRead: 0.20 },
  { match: /fable-5-1|mythos-5-1|mytho5-1/i, input: 10, output: 50, cacheRead: 0.25 },
  { match: /fable-5|mytho-?s?-5/i, input: 10, output: 50, cacheRead: 1.00 },
  { match: /opus-5-5/i, input: 4, output: 20, cacheRead: 0.20 },
  { match: /opus-5|opus-4-8|opus-4-7|opus-4-6/i, input: 5, output: 25, cacheRead: 0.50 },
  { match: /sonnet-5-5/i, input: 2, output: 10, cacheRead: 0.10 },
  { match: /sonnet-5/i, input: 2, output: 10, cacheRead: 0.20 },
  { match: /sonnet-4-6/i, input: 3, output: 15, cacheRead: 0.30 },
  { match: /haiku-5-5/i, input: 0.10, output: 0.50, cacheRead: 0.01 },
  { match: /haiku-4-5/i, input: 1, output: 5, cacheRead: 0.10 },
  { match: /gpt/i, input: 2, output: 8 },
  { match: /gemini/i, input: 1.25, output: 5 }
];
const CACHE_WRITE_FACTOR = 1.25;

// Scan ids vary: a `claude-` prefix, a provider prefix (`org/model`,
// `org:model`), an 8-digit date suffix, or a `[1m]` suffix. Strip those so
// `claude-opus-5-5-20250929` and `opus-5-5[1m]` both match the opus-5-5 rule.
function normalizeId(model) {
  let s = String(model || '').toLowerCase();
  const cut = Math.max(s.lastIndexOf('/'), s.lastIndexOf(':'));
  if (cut >= 0) s = s.slice(cut + 1);
  return s.replace(/^claude-/, '').replace(/\[1m\]$/, '').replace(/-\d{8}$/, '');
}

function rateFor(model) {
  const id = normalizeId(model);
  return RATES.find((r) => r.match.test(id)) || null;
}

// models: { [model]: combined tokens }. totals: { input, output, cacheRead, cacheCreate }.
// Each model's tokens are split by the global input/output/cache ratio; reads
// use the model's cache-read rate, writes 1.25x its input rate.
function estimateValue(models, totals) {
  const t = {
    input: (totals && totals.input) || 0,
    output: (totals && totals.output) || 0,
    cacheRead: (totals && totals.cacheRead) || 0,
    cacheCreate: (totals && totals.cacheCreate) || 0
  };
  const all = t.input + t.output + t.cacheRead + t.cacheCreate;
  const entries = Object.entries(models || {});
  const modelTokens = entries.reduce((s, [, n]) => s + (n || 0), 0);
  if (!all || !modelTokens) return { value: 0, coverage: 0 };
  let value = 0, known = 0;
  for (const [model, tokens] of entries) {
    const rate = rateFor(model);
    if (!rate || !tokens) continue;
    known += tokens;
    const read = typeof rate.cacheRead === 'number' ? rate.cacheRead : rate.input * 0.1;
    value += tokens / all * (t.input * rate.input + t.output * rate.output +
      t.cacheRead * read + t.cacheCreate * rate.input * CACHE_WRITE_FACTOR) / 1e6;
  }
  return { value, coverage: known / modelTokens };
}

function formatValue(value) {
  if (!(value > 0)) return '';
  return value >= 100 ? '$' + Math.round(value) : '$' + value.toFixed(2);
}

module.exports = { estimateValue, formatValue, rateFor };
