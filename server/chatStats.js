// How long a chat reply took and what it used, read from Claude Code's stream (its events and the final `result`):
// kept with the reply (shown folded under "Details") and, for the chat's context size, with the chat (shown by itself,
// see web/src/chatStats.js). Plain functions, so tests can give them sample events.

import { contextWindowFor } from './models.js';

const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);

/** The token counts of one API call's `usage` ({ input_tokens, cache_read_input_tokens, … }), or null without one. */
export function usageTokens(usage) {
  if (!usage || typeof usage !== 'object') return null;
  return {
    input: num(usage.input_tokens) ?? 0,
    cacheRead: num(usage.cache_read_input_tokens) ?? 0,
    cacheWrite: num(usage.cache_creation_input_tokens) ?? 0,
    output: num(usage.output_tokens) ?? 0,
  };
}

/**
 * How many tokens Claude read for the last step of a reply: input + cache-read + cache-write of its last API call.
 * That is the conversation as Claude holds it now (it reads all of it again for every reply). From the `result`
 * event's last `usage.iterations` entry when there is one, else `lastUsage` (the `usage` of the last assistant event,
 * see Chats.run), else the result's totals (one call). null when nothing says.
 */
export function contextSize(result, lastUsage = null) {
  const iterations = result?.usage?.iterations;
  const last = usageTokens(Array.isArray(iterations) && iterations.length ? iterations.at(-1) : null) ?? usageTokens(lastUsage) ?? usageTokens(result?.usage);
  if (!last) return null;
  const total = last.input + last.cacheRead + last.cacheWrite;
  return total > 0 ? total : null;
}

/**
 * The model that answered (`model`, e.g. from the stream's assistant events): else the one in the result's
 * `modelUsage` that wrote the most (a run may also use a small model on the side).
 */
export function answeringModel(result, model = null) {
  if (model) return model;
  const usage = result?.modelUsage && typeof result.modelUsage === 'object' ? Object.entries(result.modelUsage) : [];
  if (!usage.length) return null;
  return usage.slice().sort((a, b) => (num(b[1]?.outputTokens) ?? 0) - (num(a[1]?.outputTokens) ?? 0))[0][0];
}

/** How much context `model` can hold: what the result's `modelUsage` reports for it, else CONTEXT_WINDOWS in models.js. */
export function contextLimit(result, model) {
  const reported = model ? num(result?.modelUsage?.[model]?.contextWindow) : null;
  return reported && reported > 0 ? reported : contextWindowFor(model);
}

/**
 * Everything kept about one reply (all numbers; null where unknown):
 * - timings in ms from the person's message (`times.at`): `spawnMs` (Claude's process started, after everything the
 *   app prepares), `firstEventMs` (its first stream event), `firstTextMs` (the first text of its answer), `totalMs`;
 *   `prepMs`: what the preparation before the start took, by part (see Chats.turn);
 * - from the `result` event: the tokens of the whole reply (`inputTokens`, `cacheReadTokens`, `cacheWriteTokens`,
 *   `outputTokens`), Claude Code's own `durationMs` and `apiMs`, `costUsd`, `steps` (API calls), `model`;
 * - `contextTokens` / `contextLimit`: the chat's context size after this reply (see contextSize), and `compacted` when
 *   Claude Code compacted the conversation during it.
 */
export function replyStats(result, { times = {}, lastUsage = null, model = null, compacted = false, prepMs = null, resumed = false } = {}) {
  const at = num(times.at);
  const since = (t) => (at != null && num(t) != null ? Math.max(0, Math.round(t - at)) : null);
  const totals = usageTokens(result?.usage);
  const answered = answeringModel(result, model);
  const stats = {
    at,
    spawnMs: since(times.spawnedAt),
    firstEventMs: since(times.firstEventAt),
    firstTextMs: since(times.firstTextAt),
    totalMs: since(times.endedAt),
    inputTokens: totals?.input ?? null,
    cacheReadTokens: totals?.cacheRead ?? null,
    cacheWriteTokens: totals?.cacheWrite ?? null,
    outputTokens: totals?.output ?? null,
    durationMs: num(result?.duration_ms),
    apiMs: num(result?.duration_api_ms),
    costUsd: num(result?.total_cost_usd),
    steps: num(result?.num_turns),
    model: answered,
    contextTokens: contextSize(result, lastUsage),
    contextLimit: contextLimit(result, answered),
    resumed: !!resumed,
  };
  if (compacted) stats.compacted = true;
  if (prepMs && typeof prepMs === 'object') stats.prepMs = Object.fromEntries(Object.entries(prepMs).filter(([, v]) => num(v) != null).map(([k, v]) => [k, Math.round(v)]));
  return stats;
}

/** The chat's context size to show, from a reply's stats: { tokens, limit, model, at }, or null when it isn't known. */
export function chatContext(stats) {
  if (!stats?.contextTokens) return null;
  return { tokens: stats.contextTokens, limit: stats.contextLimit ?? null, model: stats.model ?? null, at: stats.at ?? Date.now() };
}

/**
 * Time the parts of the preparation before a turn starts Claude: `part(name, promise)` resolves like `promise` and
 * notes how long it took; `ms` holds them by name.
 */
export function prepTimer(now = () => Date.now()) {
  const ms = {};
  const part = async (name, work) => {
    const start = now();
    try {
      return await (typeof work === 'function' ? work() : work);
    } finally {
      ms[name] = (ms[name] ?? 0) + (now() - start);
    }
  };
  return { ms, part };
}
