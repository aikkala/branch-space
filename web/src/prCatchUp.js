// The short "going in" moment after a PR is accepted here, and the notes when the main line here can't simply catch
// up with GitHub's (see runCatchUp in server/project.js, and PrCatchUpNote.jsx).

/**
 * The PRs being brought into their main line right now: the ones whose Accept was pressed and hasn't been answered
 * yet (`accepting`, kept on the page) and the server's entries still 'going' (`catchUps`, state.prCatchUps), each PR
 * once. Resolves to [{ number, branch, base, title }].
 */
export function goingInList({ catchUps = [], accepting = [] } = {}) {
  const out = new Map();
  for (const a of accepting ?? []) if (a?.number != null) out.set(a.number, { number: a.number, branch: a.branch ?? null, base: a.base ?? null, title: a.title ?? null });
  for (const c of catchUps ?? []) {
    if (c?.state !== 'going' || c.number == null) continue;
    const had = out.get(c.number);
    out.set(c.number, { number: c.number, branch: c.branch ?? had?.branch ?? null, base: c.base ?? had?.base ?? null, title: c.title ?? had?.title ?? null });
  }
  return [...out.values()];
}

/** How the main line `base` is named in the notes: "main line" for the project's main line, else its name. */
function lineName(base, defaultBranch) {
  return !base || base === defaultBranch ? 'main line' : `“${base}”`;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * What the note on the picture says about one PR being brought in, or that couldn't be: { kind, text, hint, bringIn,
 * retry, dismiss }. `kind` is the entry's state ('going', 'diverged', 'held' or 'failed'); `hint` a second, quieter
 * line (or null); `bringIn` whether to offer bringing GitHub's changes in (the person's choice, never by itself),
 * `retry` whether to offer "Try again", `dismiss` whether the note can be put away.
 */
export function catchUpNote(entry, { defaultBranch = null } = {}) {
  const n = entry.number;
  const line = lineName(entry.base, defaultBranch);
  const theirs = line === 'main line' ? "GitHub's main line" : `GitHub's ${line}`;
  const base = { kind: entry.state, hint: null, bringIn: false, retry: false, dismiss: true };
  switch (entry.state) {
    case 'going':
      return { ...base, text: `Bringing PR #${n} into your ${line}…`, dismiss: false };
    case 'diverged':
      return {
        ...base,
        text: `PR #${n} is in ${theirs}. Yours has ${plural(entry.ahead ?? 0, 'commit', 'commits')} not sent yet.`,
        hint: `Bring GitHub's changes into yours (you'll see what that does first), then send yours to GitHub with the button at the top.`,
        bringIn: true,
      };
    case 'held':
      return {
        ...base,
        text: `PR #${n} is in ${theirs}. ${entry.reason === 'busy'
          ? 'Yours will catch up by itself once Claude has finished working on it.'
          : entry.reason === 'dirty'
          ? 'Yours will catch up by itself once the uncommitted changes in your project folder are committed or discarded.'
          : "Yours couldn't be brought up to date: something in your project folder is in the way."}`,
        retry: entry.reason !== 'busy',
      };
    default:
      return {
        ...base,
        kind: 'failed',
        text: `PR #${n} was accepted, but your ${line} couldn't be brought up to date.`,
        hint: entry.error ?? null,
        retry: true,
      };
  }
}
