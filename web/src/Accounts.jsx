import { useEffect, useState } from 'react';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';
import { switchNote } from './usageStop.js';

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
 * Settings), not a choice in the list. `quiet`: drawn as a small muted line ("Claude account: Personal ▾") that only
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
      <span className="account-picker-label">{quiet ? 'Claude account:' : 'Claude account'}</span>
      {quiet ? <span className="account-picker-select">{select}</span> : select}
      {error && <span className="problem small">{error}</span>}
      {switched && <AccountSwitchNote note={switched} onDone={() => setSwitched(null)} />}
    </span>
  );
}

/**
 * Said under the account picker after another account was chosen while Claude works in the project, or while work
 * there is stopped by the usage limit: work already going keeps the old account; the stopped work can carry on on
 * the new one ("Continue them on …"), with a line saying Claude picks up its earlier conversation there.
 */
function AccountSwitchNote({ note, onDone }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const carryOn = async () => {
    setBusy(true);
    try {
      const res = await api(`/api/p/${encodeURIComponent(note.project)}/branches/continue-stopped`, {});
      const went = res.continued?.length ?? 0;
      const problem = res.problems?.[0];
      setResult(problem ? `${went ? `Claude carries on with ${went}. ` : ''}${problem.branch}: ${problem.error}` : went ? 'Claude carries on from where it stopped.' : 'Nothing was waiting to carry on any more.');
    } catch (e) {
      setResult(/^unknown request$/i.test(e.message) ? "Couldn't carry on just now. Try again from the branch's own page." : e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="account-switch-note" role="status">
      {note.text}{' '}
      {note.stopped.length > 0 && !result && (
        <button className="link" disabled={busy} onClick={carryOn}>
          {busy ? 'Starting…' : `Continue ${note.stopped.length === 1 ? 'it' : 'them'} on ${note.to ?? 'this account'}`}
        </button>
      )}
      {note.stopped.length > 0 && !result && note.carry && <span className="muted"> {note.carry}</span>}
      {result && <span className="muted">{result} </span>}
      {' · '}<button className="link muted" onClick={onDone}>OK</button>
    </span>
  );
}

/** The accounts a project can use: those still waiting for their sign-in are left out. */
export const usableAccounts = (accounts) => accounts?.filter((a) => !a.pending) ?? accounts;

/**
 * The window listing the Claude accounts: whether each is signed in, how to sign one in, and adding or removing
 * one. A new account waits for its sign-in: it can be chosen for projects only once the sign-in has worked, and if
 * the window is closed before that, it is not kept. `onChanged(accounts)` whenever the usable accounts change.
 */
export function AccountsDialog({ onClose, onChanged, startAdding = false }) {
  const [accounts, setAccounts] = useState(null);
  const [name, setName] = useState('');
  const [adding, setAdding] = useState(startAdding);
  const [added, setAdded] = useState(null); // the account just added: show how to sign it in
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

  const justAdded = added && (accounts?.find((a) => a.id === added.id) ?? added);

  return (
    <Modal onCancel={close} name="accounts" label="Claude accounts">
      <div className="accounts">
        <h2>Claude accounts</h2>
        <p className="muted">
          Each project can use its own Claude account, for example a personal plan for your own projects and a team plan
          for work. {ACCOUNT_NOTE} “{defaultAccountName(accounts)}” is the account Claude Code normally uses on this computer.
        </p>
        {!accounts && !error && <p className="muted">Looking at the accounts…</p>}
        {accounts && (
          <ul className="account-list">
            {accounts.filter((a) => a.id !== added?.id).map((a) => (
              <li key={a.id}>
                {renaming?.id === a.id ? (
                  <form className="account-rename" onSubmit={rename}>
                    <input value={renaming.name} onChange={(e) => setRenaming({ ...renaming, name: e.target.value })}
                           aria-label={`New name for “${a.name}”`} placeholder={a.id === 'default' ? 'Default' : ''}
                           maxLength={MAX_NAME} autoFocus disabled={busy}
                           onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setRenaming(null))} />
                    <button type="button" className="small" onClick={() => setRenaming(null)} disabled={busy}>Cancel</button>
                    <button type="submit" className="small primary" disabled={busy || (a.id !== 'default' && !renaming.name.trim())}>Save</button>
                  </form>
                ) : (
                  <div className="account-line">
                    <strong>{a.name}</strong>
                    {a.pending ? <span className="account-status bad">Sign-in not finished</span> : <SignedIn account={a} />}
                    {!a.pending && (
                      <button className="small" title="Give this account another name (its sign-in and settings stay the same)"
                              onClick={() => { setRenaming({ id: a.id, name: a.name }); setError(null); }}>Rename</button>
                    )}
                    {a.id !== 'default' && <button className="small" onClick={() => remove(a)}>Remove</button>}
                  </div>
                )}
                <div className="muted small">
                  {a.dir ? `Kept in ${a.dir}` : 'Uses your normal Claude login (~/.claude)'}
                  {a.pending && ' · It can be chosen for a project once it is signed in.'}
                </div>
                {a.dir && a.signedIn === false && <SignInSteps account={a} onCheck={load} />}
              </li>
            ))}
          </ul>
        )}
        {justAdded && (
          <div className="account-added">
            {justAdded.pending ? (
              <>
                <p>
                  <strong>Sign “{justAdded.name}” in to finish adding it.</strong> It can be chosen for a project once the
                  sign-in has worked. If you close this window before that, it isn’t added.
                </p>
                <SignInSteps account={justAdded} onCheck={load} />
                <button className="link" onClick={() => remove(justAdded)}>Don’t add this account</button>
              </>
            ) : (
              <p><strong>“{justAdded.name}” is added and signed in.</strong> You can now choose it for a project.</p>
            )}
          </div>
        )}
        {adding ? (
          <form className="account-add" onSubmit={add}>
            <label>
              Name
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="For example: Team" maxLength={40} autoFocus disabled={busy} />
            </label>
            <div className="actions">
              <button type="button" onClick={() => setAdding(false)} disabled={busy}>Cancel</button>
              <button type="submit" className="primary" disabled={busy || !name.trim()}>Add account</button>
            </div>
          </form>
        ) : (
          !justAdded?.pending && <button onClick={() => { setAdding(true); setAdded(null); }}>Add account…</button>
        )}
        {error && <p className="problem">{error}</p>}
      </div>
      <div className="actions">
        <button className="primary" onClick={close}>Done</button>
      </div>
    </Modal>
  );
}

function SignedIn({ account }) {
  if (account.signedIn === undefined) return null;
  if (account.signedIn === true) return <span className="account-status ok">✓ Signed in{account.plan ? ` (${account.plan})` : ''}</span>;
  if (account.signedIn === false) return <span className="account-status bad">Not signed in yet</span>;
  return <span className="account-status muted">Couldn’t check the sign-in</span>;
}

/** How to sign an account in: the command to run once in a terminal, then /login. */
function SignInSteps({ account, onCheck }) {
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(account.command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* the person can still select it */
    }
  };
  const check = async () => {
    setChecking(true);
    try {
      await onCheck();
    } finally {
      setChecking(false);
    }
  };
  return (
    <div className="sign-in-steps">
      <ol>
        <li>
          Open a terminal and run:
          <div className="command-line">
            <code>{account.command}</code>
            <button className="link" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
          </div>
        </li>
        <li>In Claude, type <code>/login</code> and sign in with the account you want here. Then close Claude (type <code>/exit</code>).</li>
      </ol>
      <div className="account-line">
        <SignedIn account={account} />
        <button className="link" onClick={check} disabled={checking}>{checking ? 'Checking…' : 'Check again'}</button>
      </div>
    </div>
  );
}

/**
 * Settings → Claude account: which account this project uses (the project in the folder `path`, using `current`).
 * `onChanged()` once another one is chosen; `onManage()` opens the accounts window. `Section`: Settings' section frame.
 */
export function AccountSection({ path, current, onChanged, onManage, Section }) {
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
    </Section>
  );
}
