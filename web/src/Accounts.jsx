import { useEffect, useState } from 'react';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';
import { switchNote } from './usageStop.js';
import { ClaudeSignIn } from './ClaudeSignIn.jsx';
import { endsSoon, untilWords } from './signInNotice.js';

// Which Claude account (a personal plan, a team plan…) each project uses: a small picker on each project on the
// start screen and in a project's Settings, and the window for adding accounts and signing them in. The accounts
// and each project's choice are kept by the server (server/accounts.js).

export const ACCOUNT_NOTE = 'Each account has its own sign-in, and its own Claude Code settings, memory and plugins.';
const MAX_NAME = 40; // as in server/accounts.js

/** The name the default account (the normal Claude login) goes by: the one the person gave it, else "Default". */
export const defaultAccountName = (accounts) => accounts?.find((a) => a.id === 'default')?.name ?? 'Default';

/**
 * The account picker for the project in the folder `path`. `accounts`: the accounts to choose from (from the
 * server; those still waiting for their sign-in aren't offered), `value`: the one it uses. `onChanged(accountId)`
 * once a new one is saved. Adding or removing accounts is a link next to the picker (on the start screen and in
 * Settings), not a choice in the list. `quiet`: drawn as a small pill ("Claude account · Personal ▾") that only
 * looks like a control when pointed at, for under a project's name on the start screen.
 */
export function AccountPicker({ path, value, accounts, onChanged, className = '', quiet = false }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  // After a switch while Claude works (or after work the usage limit stopped): what to tell the person (see switchNote).
  const [switched, setSwitched] = useState(null);
  const choose = async (id) => {
    setSaving(true);
    setError(null);
    setSwitched(null);
    try {
      const res = await api('/api/accounts/project', { path, account: id });
      const note = switchNote(res.switched, res.account?.name);
      if (note) setSwitched({ ...note, project: res.switched.project, to: res.account?.name ?? null });
      onChanged?.(res.account.id);
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  const note = `The Claude account Claude uses in this project. ${ACCOUNT_NOTE} A change applies to Claude's next piece of work; work already going carries on as it is.`;
  const select = (
    <select className="plain-select" value={value ?? 'default'} disabled={saving || !accounts} aria-label="Claude account"
            onChange={(e) => choose(e.target.value)}>
      {(usableAccounts(accounts) ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
    </select>
  );
  return (
    <span className={`account-picker ${quiet ? 'quiet' : ''} ${className}`} title={note}>
      <span className="account-picker-label">{quiet ? 'Claude account ·' : 'Claude account'}</span>
      {quiet ? <span className="account-picker-select">{select}</span> : select}
      {error && <span className="problem small">{error}</span>}
      {switched && <AccountSwitchNote note={switched} onDone={() => setSwitched(null)} />}
    </span>
  );
}

/**
 * Said under the account picker after another account was chosen while Claude works in the project, or while work
 * there is stopped by the usage limit: work already going keeps the old account (one short sentence); the stopped
 * branches are listed as chips, with a "Continue on <account>" button (hover text: what happens to Claude's
 * conversation) and "Not now", which only closes the note. Continuing is all-or-nothing: exactly the branches shown
 * are sent to the server. Every branch that couldn't carry on gets a line of its own in the result.
 */
function AccountSwitchNote({ note, onDone }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null); // lines to show instead of the buttons
  const carryOn = async () => {
    setBusy(true);
    try {
      const res = await api(`/api/p/${encodeURIComponent(note.project)}/branches/continue-stopped`, { branches: note.stopped });
      const went = res.continued?.length ?? 0;
      const problems = res.problems ?? [];
      const lines = [];
      if (went) lines.push(problems.length ? `Claude carries on with ${went}.` : 'Claude carries on from where it stopped.');
      for (const p of problems) lines.push(`${p.branch}: ${p.error}`);
      setResult(lines.length ? lines : ['Nothing was waiting to carry on any more.']);
    } catch (e) {
      setResult([/^unknown request$/i.test(e.message) ? "Couldn't carry on just now. Try again from the branch's own page." : e.message]);
    } finally {
      setBusy(false);
    }
  };
  const waiting = note.stopped.length > 0 && !result;
  return (
    <span className="account-switch-note" role="status">
      {note.text && <span className="account-switch-line muted">{note.text}</span>}
      {note.stopped.length > 0 && (
        <span className="account-switch-line">
          {note.intro}
          {note.stopped.map((b) => <span key={b} className="chip default branch-chip">{b}</span>)}
        </span>
      )}
      {result && result.map((line) => <span key={line} className="account-switch-line muted">{line}</span>)}
      <span className="account-switch-buttons">
        {waiting && (
          <button className="primary" disabled={busy} onClick={carryOn} title={note.carry}>
            {busy ? 'Starting…' : note.label}
          </button>
        )}
        <button disabled={busy} onClick={onDone} title={waiting ? note.notNow : undefined}>{waiting ? 'Not now' : 'OK'}</button>
      </span>
    </span>
  );
}

/** The accounts a project can use: those still waiting for their sign-in are left out. */
export const usableAccounts = (accounts) => accounts?.filter((a) => !a.pending) ?? accounts;

/**
 * The window listing the Claude accounts, one card each (as the branch panel's cards): its name with whether it is
 * signed in, where its settings are kept, its buttons in one row, and, for one that isn't signed in, how to sign it in.
 * A new account waits for its sign-in as a card of its own: it can be chosen for projects only once the sign-in has
 * worked, and if the window is closed before that, it is not kept. `onChanged(accounts)` whenever the usable accounts
 * change. `startAdding`: open with the new account's card showing.
 */
export function AccountsDialog({ onClose, onChanged, startAdding = false }) {
  const [accounts, setAccounts] = useState(null);
  const [name, setName] = useState('');
  const [adding, setAdding] = useState(startAdding);
  const [added, setAdded] = useState(null); // the account just added, until the window closes or another one is added
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState(null); // { id, name }: the account being renamed and the name typed

  const show = (list) => {
    setAccounts(list);
    onChanged?.(usableAccounts(list));
  };
  // The list straight away, then again with whether each one is signed in (asking Claude Code takes a moment).
  const load = async () => {
    try {
      show((await api('/api/accounts?status=1')).accounts);
    } catch (e) {
      setError(e.message);
    }
  };
  useEffect(() => {
    api('/api/accounts').then((res) => setAccounts((cur) => cur ?? res.accounts)).catch(() => {});
    load();
  }, []);

  const add = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api('/api/accounts/add', { name });
      setAdded(res.account);
      setName('');
      setAdding(false);
      setAccounts(res.accounts);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const rename = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api('/api/accounts/rename', { id: renaming.id, name: renaming.name });
      setRenaming(null);
      show(res.accounts);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const forget = async (a) => {
    const res = await api('/api/accounts/remove', { id: a.id });
    if (added?.id === a.id) setAdded(null);
    show(res.accounts);
  };

  const remove = async (a) => {
    const where = a.dir ? ` Anything Claude Code saved for it stays on this computer, in ${a.dir}.` : '';
    const message = a.pending
      ? `Stop adding the account "${a.name}"?${where}`
      : `Remove the account "${a.name}" from Branch Space?\n\nProjects that use it go back to "${defaultAccountName(accounts)}".${where}`;
    if (!window.confirm(message)) return;
    setError(null);
    try {
      await forget(a);
    } catch (err) {
      setError(err.message);
    }
  };

  // Closing the window before the new account's sign-in worked: it is not kept.
  const close = async () => {
    const current = added && accounts?.find((a) => a.id === added.id);
    if (current?.pending) {
      try {
        await forget(current);
      } catch {
        /* it can still be removed later */
      }
    }
    onClose();
  };

  // While the account just added waits for its sign-in, no other is added (as closing the window drops it).
  const waiting = added && accounts?.find((a) => a.id === added.id)?.pending;
  const startRename = (a) => {
    setRenaming({ id: a.id, name: a.name });
    setError(null);
  };
  const about = `${ACCOUNT_NOTE} “${defaultAccountName(accounts)}” is the account Claude Code normally uses on this computer.`;
  const whereChosen = `${about} A project’s account is chosen on the start screen, in the “Claude account” line under the project’s name (shown once there is more than one account), and in the project’s Settings → Claude account.`;

  return (
    <Modal onCancel={close} name="accounts" label="Claude accounts">
      <div className="accounts">
        <h2 title={about}>Claude accounts</h2>
        <p className="muted" title={whereChosen}>Each project can pick its own Claude account.</p>
        {!accounts && !error && <p className="muted">Looking at the accounts…</p>}
        {accounts && (
          <ul className="account-list">
            {accounts.map((a) => (
              <AccountCard key={a.id} account={a} busy={busy} justAdded={added?.id === a.id}
                           renaming={renaming?.id === a.id ? renaming : null} onRenaming={setRenaming}
                           onStartRename={() => startRename(a)} onRename={rename} onRemove={() => remove(a)} onCheck={load} />
            ))}
            {adding && (
              <li className="account-card">
                <form className="account-add" onSubmit={add}>
                  <label>
                    Name
                    <input value={name} onChange={(e) => setName(e.target.value)} placeholder="For example: Team" maxLength={MAX_NAME}
                           autoFocus disabled={busy} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setAdding(false))}
                           onFocus={(e) => e.target.closest('.account-card')?.scrollIntoView({ block: 'nearest' })} />
                  </label>
                  <div className="account-buttons">
                    <button type="button" className="small" onClick={() => setAdding(false)} disabled={busy}>Cancel</button>
                    <button type="submit" className="small primary" disabled={busy || !name.trim()}
                            title="Add it, then sign it in: it can be chosen for a project once the sign-in has worked">Add</button>
                  </div>
                </form>
              </li>
            )}
          </ul>
        )}
        {error && <p className="problem">{error}</p>}
      </div>
      <div className="actions">
        {!adding && !waiting && (
          <button onClick={() => { setAdding(true); setAdded(null); setError(null); }}
                  title="Add another Claude account (for example a team plan), with its own sign-in">Add account…</button>
        )}
        <span className="spacer" />
        <button className="primary" onClick={close}
                title={waiting ? `“${accounts.find((a) => a.id === added.id)?.name}” isn’t signed in yet: closing the window drops it, and it isn’t added. Anything Claude Code saved for it stays on this computer.` : undefined}>Done</button>
      </div>
    </Modal>
  );
}

/**
 * One account's card in the accounts window: its name (or, while renaming, the field for the new one) with its
 * sign-in status, where it's kept, its buttons in one row, and the sign-in steps when it isn't signed in.
 * `justAdded`: added in this window just now (it then says so once signed in, and a waiting one can't be kept past
 * the window closing).
 */
function AccountCard({ account: a, busy, justAdded, renaming, onRenaming, onStartRename, onRename, onRemove, onCheck }) {
  const [checking, setChecking] = useState(false);
  const [again, setAgain] = useState(false); // signing in an account that is signed in already
  const check = async () => {
    setChecking(true);
    try {
      await onCheck();
    } finally {
      setChecking(false);
    }
  };
  const isDefault = a.id === 'default';
  // An account that isn't signed in (one still being added never is): its sign-in, and "Check again".
  // One Claude Code couldn't say anything about (signedIn null) has "Check again" too, but no sign-in steps.
  const needsSignIn = a.pending || a.signedIn === false;
  const couldntCheck = a.signedIn === null && !a.pending;
  const checkAgain = (needsSignIn || couldntCheck) && (
    <button className="small" onClick={check} disabled={checking || busy}
            title={couldntCheck ? 'Ask Claude Code again whether this account is signed in (it didn’t say last time: it may be missing here, or too old to tell)'
              : 'Ask Claude Code again whether this account is signed in'}>{checking ? 'Checking…' : 'Check again'}</button>
  );
  // Only for an account still waiting for its sign-in: it isn't kept, so this drops it (nothing was set up for good).
  const discard = a.pending && (
    <button className="small" onClick={onRemove} disabled={busy}
            title={`Drop “${a.name}”: its sign-in isn’t finished, so it isn’t added. Anything Claude Code saved for it stays on this computer.`}>Discard this account</button>
  );
  const pendingNote = `It can be chosen for a project once the sign-in has worked.${justAdded ? ' If you close this window before that, it isn’t added.' : ''}`;
  const where = <p className="account-where muted small">{a.dir ? `Kept in ${a.dir}` : 'Uses your normal Claude login (~/.claude)'}</p>;
  // The name (or the field for the new one) with the place it's kept under it on the left, the buttons on the right.
  return (
    <li className="account-card">
      {renaming ? (
        <form className="account-head" onSubmit={onRename}>
          <div className="account-title">
            <input className="account-name-input" value={renaming.name} onChange={(e) => onRenaming({ ...renaming, name: e.target.value })}
                   aria-label={`New name for “${a.name}”`} placeholder={isDefault ? 'Default' : ''}
                   maxLength={MAX_NAME} autoFocus disabled={busy}
                   onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onRenaming(null))} />
            {where}
          </div>
          <div className="account-buttons">
            <button type="button" className="small" onClick={() => onRenaming(null)} disabled={busy}>Cancel</button>
            <button type="submit" className="small primary" disabled={busy || (!isDefault && !renaming.name.trim())}>Save</button>
          </div>
        </form>
      ) : (
        <div className="account-head">
          <div className="account-title">
            <div className="account-name">
              <h3 title={isDefault ? 'The account Claude Code normally uses on this computer' : undefined}>{a.name}</h3>
              {a.pending ? <StatusChip kind="warn" mark="!" text="Sign-in not finished" title={pendingNote} /> : <SignedIn account={a} />}
            </div>
            {where}
          </div>
          <div className="account-buttons">
            {a.signedIn === true && !a.pending && !again && (
              <button className={`small${endsSoon(a) ? ' primary' : ''}`} onClick={() => setAgain(true)} disabled={busy}
                      title={`${a.expiresAt ? `This sign-in ends ${new Date(a.expiresAt).toLocaleString()}. ` : ''}Signing in again starts a new one`}>Sign in again…</button>
            )}
            {!a.pending && (
              <button className="small" onClick={onStartRename} disabled={busy}
                      title="Give this account another name (its sign-in and settings stay the same)">Rename</button>
            )}
            {!a.pending && (
              !isDefault && (
                <button className="small danger" onClick={onRemove} disabled={busy}
                        title="Remove this account from Branch Space; projects that use it go back to the default account">Remove</button>
              )
            )}
          </div>
        </div>
      )}
      {justAdded && !a.pending && <p className="account-added-note small">Added. It can now be chosen for a project.</p>}
      {(needsSignIn || again) && <ClaudeSignIn account={a} again={!needsSignIn} autoStart={again && !needsSignIn}
                                                  onDone={() => { setAgain(true); onCheck(); }} />}
      {needsSignIn && <SignInSteps account={a} />}
      {(checkAgain || discard) && <div className="account-buttons account-after-steps">{checkAgain}{discard}</div>}
    </li>
  );
}

function StatusChip({ kind, mark, text, title }) {
  return (
    <span className={`status-chip account-status ${kind}`} title={title}>
      {mark && <span className="mark">{mark}</span>}
      {text}
    </span>
  );
}

/** Whether an account is signed in (with its plan when Claude Code says), as a chip beside its name. */
function SignedIn({ account }) {
  if (account.signedIn === undefined) return <StatusChip kind="muted" text="Checking…" />;
  if (endsSoon(account)) return <StatusChip kind="warn" mark="!" text={`Sign-in ends ${untilWords(account.expiresAt)}`} title={`Signed in${account.plan ? ` (${account.plan})` : ''} until ${new Date(account.expiresAt).toLocaleString()}`} />;
  if (account.signedIn === true) return <StatusChip kind="ok" mark="✓" text={`Signed in${account.plan ? ` (${account.plan})` : ''}`} />;
  if (account.signedIn === false) return <StatusChip kind="bad" mark="!" text="Not signed in" title="Sign it in with the button below" />;
  return <StatusChip kind="warn" mark="?" text="Couldn’t check" title="Claude Code didn’t say whether this account is signed in (it may be missing here, or too old to tell)" />;
}

/** The other way to sign an account in, folded away: the command to run in a terminal. */
function SignInSteps({ account }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(account.command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* the person can still select it */
    }
  };
  return (
    <details className="sign-in-steps">
      <summary>Or sign in from a terminal</summary>
      <div className="command-line">
        <code>{account.command}</code>
        <button className="small" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
      </div>
    </details>
  );
}

/**
 * Settings → Claude account: which account this project uses (the project in the folder `path`, using `current`).
 * `onChanged()` once another one is chosen; `onManage()` opens the accounts window. `Section`: Settings' section frame.
 * `onModels()` (optional): a link to the Claude tab's models, so the two places about Claude find each other.
 */
export function AccountSection({ path, current, onChanged, onManage, Section, onModels = null }) {
  const [accounts, setAccounts] = useState(null);
  const [value, setValue] = useState(current ?? 'default');
  useEffect(() => setValue(current ?? 'default'), [current]);
  useEffect(() => {
    api('/api/accounts').then((res) => setAccounts(res.accounts)).catch(() => setAccounts([]));
  }, []);
  return (
    <Section title="Claude account" scope="Saved for this project">
      <div className="setting-row">
        <p className="muted">
          The Claude account Claude uses in this project. {ACCOUNT_NOTE} A change applies to Claude’s next piece of work; work already going carries on as it is.
        </p>
        {/* The choice on the right like the other settings, the link to manage accounts under it (the section's
            heading already names it, so the picker's own small label is left out here). */}
        <span className="setting-controls">
          <AccountPicker path={path} value={value} accounts={accounts} className="no-label"
                         onChanged={(id) => { setValue(id); onChanged?.(); }} />
          {onManage && <button className="link" onClick={onManage}>Add or remove accounts…</button>}
        </span>
      </div>
      {onModels && (
        <p className="muted small settings-crosslink">
          Which model and reasoning level Claude uses (for all projects):{' '}
          <button className="link" onClick={onModels} title="Opens the Claude tab at “Claude models”">Claude → Claude models</button>
        </p>
      )}
    </Section>
  );
}
