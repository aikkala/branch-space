import { useEffect, useState } from 'react';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';

// Which Claude account (a personal plan, a team plan…) each project uses: a small picker on each project on the
// start screen and in a project's Settings, and the window for adding accounts and signing them in. The accounts
// and each project's choice are kept by the server (server/accounts.js).

export const ACCOUNT_NOTE = 'Each account has its own sign-in, and its own Claude Code settings, memory and plugins.';
const ADD = '__add__';

/**
 * The account picker for the project in the folder `path`. `accounts`: the accounts to choose from (from the
 * server), `value`: the one it uses. `onChanged(accountId)` once a new one is saved; `onManage()` opens the
 * accounts window (it is also chosen from the list as "Add account…").
 */
export function AccountPicker({ path, value, accounts, onChanged, onManage, className = '' }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const choose = async (id) => {
    if (id === ADD) return onManage?.();
    setSaving(true);
    setError(null);
    try {
      const res = await api('/api/accounts/project', { path, account: id });
      onChanged?.(res.account.id);
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <span className={`account-picker ${className}`} title={`The Claude account Claude uses in this project. ${ACCOUNT_NOTE} A change applies to Claude's next piece of work; work already going carries on as it is.`}>
      <span className="account-picker-label">Claude account</span>
      <select className="plain-select" value={value ?? 'default'} disabled={saving || !accounts} aria-label="Claude account"
              onChange={(e) => choose(e.target.value)}>
        {(accounts ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        {onManage && <option value={ADD}>Add account…</option>}
      </select>
      {error && <span className="problem small">{error}</span>}
    </span>
  );
}

/**
 * The window listing the Claude accounts: whether each is signed in, how to sign one in, and adding or removing
 * one. `onChanged(accounts)` whenever the list changes.
 */
export function AccountsDialog({ onClose, onChanged, startAdding = false }) {
  const [accounts, setAccounts] = useState(null);
  const [name, setName] = useState('');
  const [adding, setAdding] = useState(startAdding);
  const [added, setAdded] = useState(null); // the account just added: show how to sign it in
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const res = await api('/api/accounts?status=1');
      setAccounts(res.accounts);
    } catch (e) {
      setError(e.message);
    }
  };
  useEffect(() => {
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
      onChanged?.(res.accounts);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (a) => {
    if (!window.confirm(`Remove the account "${a.name}" from Branch Space?\n\nProjects that use it go back to "Default". Its sign-in and settings stay on this computer, in ${a.dir}.`)) return;
    setError(null);
    try {
      const res = await api('/api/accounts/remove', { id: a.id });
      if (added?.id === a.id) setAdded(null);
      onChanged?.(res.accounts);
      await load();
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <Modal onCancel={onClose} name="accounts" label="Claude accounts">
      <div className="accounts">
        <h2>Claude accounts</h2>
        <p className="muted">
          Each project can use its own Claude account, for example a personal plan for your own projects and a team plan
          for work. {ACCOUNT_NOTE} “Default” is the account Claude Code normally uses on this computer.
        </p>
        {!accounts && !error && <p className="muted">Looking at the accounts…</p>}
        {accounts && (
          <ul className="account-list">
            {accounts.map((a) => (
              <li key={a.id}>
                <div className="account-line">
                  <strong>{a.name}</strong>
                  <SignedIn account={a} />
                  {a.id !== 'default' && <button className="link" onClick={() => remove(a)}>Remove</button>}
                </div>
                <div className="muted small">{a.dir ? `Kept in ${a.dir}` : 'Claude Code’s usual sign-in'}</div>
                {a.dir && a.signedIn === false && added?.id !== a.id && <SignInSteps account={a} onCheck={load} />}
              </li>
            ))}
          </ul>
        )}
        {added && (
          <div className="account-added">
            <p><strong>“{added.name}” is added.</strong> Sign it in once, then choose it for a project.</p>
            <SignInSteps account={accounts?.find((a) => a.id === added.id) ?? added} onCheck={load} />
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
          <button onClick={() => { setAdding(true); setAdded(null); }}>Add account…</button>
        )}
        {error && <p className="problem">{error}</p>}
      </div>
      <div className="actions">
        <button className="primary" onClick={onClose}>Done</button>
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
        <AccountPicker path={path} value={value} accounts={accounts} onManage={onManage}
                       onChanged={(id) => { setValue(id); onChanged?.(); }} />
      </div>
    </Section>
  );
}
