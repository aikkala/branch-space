import { useEffect, useMemo, useRef, useState } from 'react';
import { GO_TO_LIMITS, goToMatches } from './goTo.js';

/** Whether a key press happened while typing somewhere (then "/" is just a character, not "Go to…"). */
const typing = (target) => !!target?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]');

/**
 * Opens "Go to…" with Ctrl+K (⌘K on a Mac) anywhere but in a terminal, or with "/" when not typing in a field. `open()`
 * is called then.
 */
export function useGoToKeys(open, enabled = true) {
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    if (!enabled) return undefined;
    const onKey = (e) => {
      if (e.defaultPrevented || e.altKey) return;
      // (Not in a terminal, where Ctrl+K belongs to the shell.)
      const ctrlK = (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'k' && !e.target?.closest?.('.xterm');
      const slash = e.key === '/' && !e.ctrlKey && !e.metaKey && !typing(e.target);
      if (!ctrlK && !slash) return;
      e.preventDefault();
      openRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled]);
}

/** The button that opens "Go to…", always an item in the top bar's "More" menu (with its keys shown, except on a phone). */
export function GoToButton({ onOpen, phone, active }) {
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');
  return (
    <button className={`fit goto-toggle${active ? ' active' : ''}`} onClick={onOpen} aria-haspopup="dialog" aria-expanded={!!active}
            title={`Go to a release, branch or commit on the picture and open its panel${phone ? '' : ` (${mac ? '⌘K' : 'Ctrl+K'} or /)`}. From a release's panel, "🔧 Fix …" starts a fix to it.`}>
      <span aria-hidden="true">⌕</span> Go to…{!phone && <kbd className="goto-key">{mac ? '⌘K' : 'Ctrl K'}</kbd>}
    </button>
  );
}

const KIND_LABEL = { release: 'release', branch: 'branch', commit: 'commit' };

function rowTitle(r) {
  if (r.kind === 'release') return `Go to release ${r.label} and open its commit's panel, where "🔧 Fix ${r.label}…" starts a fix to it`;
  if (r.kind === 'branch') return `Go to the end of ${r.label} and open its panel`;
  return `Go to commit ${r.label} and open its panel${r.notLoaded ? ' (it is older than what the picture shows, so it is added to the picture)' : ''}`;
}

/**
 * "Go to…": a box to type a release, branch name, commit hash or words from a commit's subject in, with what matches
 * listed under it as you type (see goToMatches). Arrow keys and Enter pick one, Esc or a click outside closes it.
 * A hash that no loaded commit starts with is looked up on the server (`resolveHash(hash)`, resolving to the commit or
 * { error: 'none' | 'ambiguous' }); `onPick(result)` gets the chosen result (with `notLoaded` for such a commit).
 */
export function GoToPanel({ state, onPick, onClose, resolveHash, searchMessages, phone }) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [lookup, setLookup] = useState(null); // { hash, status: 'looking' | 'found' | 'none' | 'ambiguous', commit }
  const [found, setFound] = useState({ q: '', commits: [] }); // commits whose message has `q`, from the server
  const inputRef = useRef(null);
  const boxRef = useRef(null);
  const listRef = useRef(null);
  const { results, hashLookup } = useMemo(() => goToMatches(query, state), [query, state]);
  const hash = query.trim().toLowerCase();

  useEffect(() => inputRef.current?.focus(), []);

  // A hash no loaded commit starts with: ask the server, after a short pause in typing.
  useEffect(() => {
    if (!hashLookup) {
      setLookup(null);
      return undefined;
    }
    let stale = false;
    setLookup({ hash, status: 'looking' });
    const t = setTimeout(async () => {
      let found;
      try {
        found = await resolveHash(hash);
      } catch {
        found = { error: 'none' };
      }
      if (stale) return;
      setLookup(found?.sha ? { hash, status: 'found', commit: found } : { hash, status: found?.error === 'ambiguous' ? 'ambiguous' : 'none' });
    }, 250);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [hashLookup, hash, resolveHash]);

  // Words in a commit message: the server searches all of history, as only the newest commits are loaded here.
  const q = query.trim();
  useEffect(() => {
    if (!searchMessages || q.length < 3) return undefined;
    let stale = false;
    const t = setTimeout(async () => {
      let commits = [];
      try {
        commits = (await searchMessages(q))?.commits ?? [];
      } catch {
        // (the loaded commits' matches are still listed)
      }
      if (!stale) setFound({ q, commits });
    }, 300);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [q, searchMessages]);

  const all = useMemo(() => {
    const have = new Set(results.map((r) => r.sha));
    const loaded = new Set((state?.commits ?? []).map((c) => c.sha));
    const older = found.q === q ? found.commits.filter((c) => !have.has(c.sha) && !loaded.has(c.sha)) : [];
    const olderRows = older.slice(0, GO_TO_LIMITS.older).map((c) => ({
      kind: 'commit', key: `message:${c.sha}`, label: c.sha.slice(0, 7), sha: c.sha, detail: c.subject ?? '', why: 'message', notLoaded: true,
    }));
    const extra = lookup?.status === 'found' && lookup.hash === hash
      ? [{ kind: 'commit', key: `lookup:${lookup.commit.sha}`, label: lookup.commit.sha.slice(0, 7), sha: lookup.commit.sha, detail: lookup.commit.subject ?? '', why: 'hash', notLoaded: true }]
      : [];
    return [...results, ...olderRows, ...extra];
  }, [results, lookup, hash, found, q, state?.commits]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    if (active >= all.length) setActive(Math.max(0, all.length - 1));
  }, [all.length, active]);
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  // A click or tap outside the box closes it (not on its own button, which closes it by itself).
  useEffect(() => {
    const away = (e) => !boxRef.current?.contains(e.target) && !e.target.closest?.('.goto-toggle') && onClose();
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [onClose]);

  const pick = (r) => r && onPick(r);
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!all.length) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive((i) => (i + step + all.length) % all.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      pick(all[active]);
    }
  };

  const message = (() => {
    if (all.length) return null;
    if (!hash) return 'No releases yet. Type a branch name, a commit hash or words from a commit message.';
    if (hashLookup) {
      if (lookup?.status === 'ambiguous') return `More than one commit starts with ${hash}: type more of it`;
      if (lookup?.status === 'none') return 'No such commit';
      return 'Looking for that commit…';
    }
    return `Nothing matches "${query.trim()}"`;
  })();

  return (
    <div className={`goto-pop${phone ? ' phone' : ''}`} ref={boxRef} role="dialog" aria-label="Go to a release, branch or commit">
      <input ref={inputRef} className="goto-input" type="search" value={query} placeholder="Release, branch, commit hash or message…"
             onChange={(e) => setQuery(e.target.value)} onKeyDown={onKeyDown} aria-controls="goto-list" spellCheck={false}
             autoComplete="off" autoCapitalize="off" enterKeyHint="go"
             aria-activedescendant={all[active] ? `goto-${active}` : undefined} />
      {!hash && all.length > 0 && <div className="goto-heading">Releases</div>}
      <ul className="goto-list" id="goto-list" role="listbox" ref={listRef}>
        {all.map((r, i) => (
          <li key={r.key} id={`goto-${i}`} role="option" aria-selected={i === active} className={`goto-row${i === active ? ' active' : ''}`}
              title={rowTitle(r)} onPointerMove={() => i !== active && setActive(i)} onClick={() => pick(r)}>
            <span className={`goto-kind ${r.kind}`}>{KIND_LABEL[r.kind]}</span>
            <span className={`goto-label${r.kind === 'commit' ? ' mono' : ''}`}>{r.label}</span>
            <span className="goto-detail">{r.detail}</span>
          </li>
        ))}
        {message && <li className="goto-empty" role="presentation">{message}</li>}
      </ul>
    </div>
  );
}
