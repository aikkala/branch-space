// How the chat shows a reply's numbers (folded under "Details", see ReplyDetails in ChatPanel.jsx) and the chat's
// context size (by the message box). The numbers come from the server (replyStats and chatContext in
// server/chatStats.js). Plain functions, so the server's tests can check them.

/** Past this share of the model's context, the indicator turns to the warning colour and offers a new chat. */
export const CONTEXT_WARN_AT = 0.65;

/** 84321 → "84k", 1000000 → "1M", 950 → "950". */
export function tokensShort(n) {
  if (n == null || !Number.isFinite(Number(n))) return '?';
  const v = Number(n);
  if (v >= 1_000_000) return `${Number((v / 1_000_000).toFixed(v % 1_000_000 ? 1 : 0))}M`;
  if (v >= 1000) return `${Math.round(v / 1000)}k`;
  return String(Math.round(v));
}

/** 7400 → "7.4 s", 420 → "0.42 s". */
export function secondsShort(ms) {
  if (ms == null || !Number.isFinite(Number(ms))) return '?';
  const s = Number(ms) / 1000;
  return `${s < 1 ? s.toFixed(2) : s.toFixed(1)} s`;
}

const tokens = (n) => (n == null ? '?' : Number(n).toLocaleString('en-US'));

/**
 * The context indicator for a chat's `context` ({ tokens, limit }): { text, warn, title }, or null to show nothing
 * (before the first reply has finished).
 */
export function contextView(context) {
  if (!context?.tokens) return null;
  const share = context.limit ? context.tokens / context.limit : 0;
  const warn = share >= CONTEXT_WARN_AT;
  const text = `Context ${tokensShort(context.tokens)}${context.limit ? ` / ${tokensShort(context.limit)}` : ''}`;
  const title = [
    `How much of this conversation Claude re-reads with every reply: ${tokens(context.tokens)} tokens${context.limit ? ` of the ${tokens(context.limit)} the model can hold (${Math.round(share * 100)}%)` : ''}, after its latest reply.`,
    'A long chat makes replies slower and uses more of your usage limit; starting a new chat resets it.',
    'Claude Code also shortens a long conversation by itself now and then, so the number can drop suddenly.',
  ].join(' ');
  return { text, warn, title };
}

/**
 * The rows of a reply's Details: [{ label, value, title }]. `stats` as the server keeps it with the reply (see
 * replyStats in server/chatStats.js); rows it can't fill are left out.
 */
export function detailRows(stats) {
  if (!stats) return [];
  const rows = [];
  const add = (label, value, title) => {
    if (value != null) rows.push({ label, value, title });
  };
  const prep = stats.prepMs && Object.keys(stats.prepMs).length
    ? Object.entries(stats.prepMs).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v} ms`).join(', ')
    : null;
  add('Claude started', stats.spawnMs != null ? `after ${secondsShort(stats.spawnMs)}` : null,
    `Time from your message until Branch Space started Claude: getting the branch's copy, jobs, tasks and GitHub notes ready.${prep ? ` Longest first: ${prep}.` : ''}`);
  add('First sign', stats.firstEventMs != null ? `after ${secondsShort(stats.firstEventMs)}` : null, 'Time from your message until Claude Code first reported back (it has started up).');
  add('First words', stats.firstTextMs != null ? `after ${secondsShort(stats.firstTextMs)}` : null, 'Time from your message until the first text of the answer (after any files Claude read first).');
  add('Done', stats.totalMs != null ? `after ${secondsShort(stats.totalMs)}` : null, `Time from your message until the reply was complete.${stats.durationMs != null ? ` Claude Code itself reported ${secondsShort(stats.durationMs)}${stats.apiMs != null ? `, ${secondsShort(stats.apiMs)} of it waiting for the model` : ''}.` : ''}`);
  if (stats.inputTokens != null || stats.cacheReadTokens != null) {
    add('Tokens read', `${tokens(stats.cacheReadTokens)} from cache · ${tokens(stats.cacheWriteTokens)} new · ${tokens(stats.inputTokens)} uncached`,
      `Summed over the reply's ${stats.steps ?? '?'} model call${stats.steps === 1 ? '' : 's'}: tokens read from the prompt cache (cheap and fast), written to it (new since the last reply) and read without it.`);
  }
  add('Tokens written', stats.outputTokens != null ? tokens(stats.outputTokens) : null, 'Tokens Claude wrote for this reply, thinking included.');
  add('Context', stats.contextTokens != null ? `${tokens(stats.contextTokens)}${stats.contextLimit ? ` of ${tokens(stats.contextLimit)}` : ''}` : null, 'The conversation as Claude held it after this reply.');
  add('Cost', stats.costUsd != null ? `$${Number(stats.costUsd).toFixed(4)}` : null, 'What Claude Code reports this reply would cost at API prices; on a subscription it counts against your usage limit instead.');
  add('Model', stats.model ?? null, stats.compacted ? 'Claude Code compacted the conversation during this reply.' : 'The model that answered.');
  return rows;
}
