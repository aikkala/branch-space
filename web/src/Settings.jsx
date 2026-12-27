import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, projectIdFromPath } from './api.js';
import { Modal } from './Dialogs.jsx';
import { THEMES, loadTheme, saveTheme, themeById } from './themes.js';
import { flowPath, mergePath } from './layout.js';
import { ReportIssueDialog } from './ReportIssue.jsx';
import { AppLogDialog } from './AppLog.jsx';
import { LoginStartSection } from './LoginStart.jsx';
import { DeviceLoginSection } from './DeviceLogin.jsx';
import { AccountSection, AccountsDialog } from './Accounts.jsx';
import { BringAlongSection, LinkedBringAlongSection } from './BringAlong.jsx';
import { NotificationsSection } from './Notifications.jsx';
import { OutcomesCard } from './ModelOutcomes.jsx';
import { LeftoverSection } from './Leftover.jsx';
import { DiskUseSection } from './DiskUse.jsx';
import { BuildTimeSection } from './TimeBreakdown.jsx';
import { SlotsSection } from './Slots.jsx';
import { JOIN_WORDS, normalJoin } from './joinMethod.js';
import { useShowDepChips, LinkedProjectsDialog } from './Linked.jsx';
import { EnvironmentDialog, useEnvSummary } from './Environment.jsx';
import { varsWords } from './environment.js';
import { loadShowForkPrs, saveShowForkPrs, SHOW_FORK_PRS_EVENT, loadShowPrLines, saveShowPrLines, SHOW_PR_LINES_EVENT,
  loadHiddenPrLines, saveHiddenPrLines, setPrLineHidden, HIDDEN_PR_LINES_EVENT } from './forkPrs.js';
import { useUsedUpModels, usedUpNote } from './ModelPick.jsx';
import { consolesInUse, waitSentence, WAITS_FOR } from './updateWait.js';
import { defaultEffortOption, defaultModelOption, defaultsTitle } from './taskModel.js';

// The Settings window: choices about how Branch Space looks and works: the theme, which branch is this project's
// main line, whether autopilot carries on by itself after Claude's usage limit resets (kept with the project's task
// list), which Claude account the project uses (see Accounts.jsx), which files and folders not saved in git are
// brought along into branch copies and into the copies of the projects this one uses (see BringAlong.jsx), which Claude model and reasoning level each kind of Claude's work uses (kept for the whole app), how many closed chats
// are kept and how many days make a chat old (also for the whole app), notifications (browser and phone alerts, for the whole app; see Notifications.jsx), using leftover Claude allowance (autopilot starting by itself in ticked projects before an allowance starts over unused, for the whole app; see Leftover.jsx), looking for a newer version of the app (every change or releases only) and installing it once found (the
// top bar shows "Update app" then too), starting Branch Space when the person logs in to the computer (see LoginStart.jsx), logging in another device (a phone) with a one-time QR code (see DeviceLogin.jsx), the app log (what the app did lately and what went wrong, see AppLog.jsx), and
// reporting a problem or idea. The Project tab also shows how much room the project's Branch Space data takes, with
// "Clean up" for the logs and evidence of finished branches (see DiskUse.jsx), which folders are not looked in for the
// files a run made (see SkipFoldersSection), and how many slots the project's queue of jobs has: lines that run side by
// side (see Slots.jsx).

/** The theme in use (its full description from themes.js), following changes made in Settings. */
export function useTheme() {
  const [id, setId] = useState(loadTheme);
  useEffect(() => {
    const on = (e) => setId(e.detail);
    window.addEventListener('branch-space-theme', on);
    return () => window.removeEventListener('branch-space-theme', on);
  }, []);
  return themeById(id);
}

/** Whether PRs from someone else's copy of the project are drawn, following changes made in Settings. */
export function useShowForkPrs() {
  const [on, setOn] = useState(loadShowForkPrs);
  useEffect(() => {
    const changed = (e) => setOn(!!e.detail);
    window.addEventListener(SHOW_FORK_PRS_EVENT, changed);
    return () => window.removeEventListener(SHOW_FORK_PRS_EVENT, changed);
  }, []);
  return on;
}

/** Whether the dashed lines for open PRs are drawn, following changes made in Settings or a side panel. */
export function useShowPrLines() {
  const [on, setOn] = useState(loadShowPrLines);
  useEffect(() => {
    const changed = (e) => setOn(!!e.detail);
    window.addEventListener(SHOW_PR_LINES_EVENT, changed);
    return () => window.removeEventListener(SHOW_PR_LINES_EVENT, changed);
  }, []);
  return on;
}

/**
 * The PR lines hidden one by one in this page's project (a Set of prLineKey keys), following changes made from the
 * picture, a side panel or Settings. Returns [hidden, setHidden(link, on), showAll].
 */
export function useHiddenPrLines() {
  const id = projectIdFromPath();
  const [keys, setKeys] = useState(() => loadHiddenPrLines(id));
  useEffect(() => {
    const changed = (e) => e.detail.projectId === id && setKeys(e.detail.keys);
    window.addEventListener(HIDDEN_PR_LINES_EVENT, changed);
    return () => window.removeEventListener(HIDDEN_PR_LINES_EVENT, changed);
  }, [id]);
  const hidden = useMemo(() => new Set(keys), [keys]);
  const setHidden = useCallback((link, on) => setPrLineHidden(id, link, on), [id]);
  const showAll = useCallback(() => saveHiddenPrLines(id, []), [id]);
  return [hidden, setHidden, showAll];
}

export function SettingsDialog({ onClose, update, testCopy = null, checkingUpdate, updating = false, onCheckUpdate, onUpdate = null, updateBlocked = false, branch = null, project = null, onChanged = null, onUpdateChanged = null, autopilot = null, onAutopilot = null, opensAt = null }) {
  const current = useTheme();
  const showForkPrs = useShowForkPrs();
  const showPrLines = useShowPrLines();
  const [hiddenPrLines, , showAllPrLines] = useHiddenPrLines();
  const [showDepChips, setShowDepChips] = useShowDepChips();
  const [reporting, setReporting] = useState(false); // true, or 'log' from the app log (the log then goes with it)
  const [managingAccounts, setManagingAccounts] = useState(false);
  const [showingLog, setShowingLog] = useState(false);
  const [editing, setEditing] = useState(null); // 'env' | 'links': that window takes Settings' place
  // The settings are grouped into tabs; "Project" only shows when a project is open.
  const hasProject = !!(project?.mainLine || (autopilot && onAutopilot) || project?.repo?.path);
  const tabs = [
    { id: 'look', label: 'Look' },
    ...(hasProject ? [{ id: 'project', label: 'Project' }] : []),
    { id: 'claude', label: 'Claude' },
    { id: 'app', label: 'App' },
  ];
  // `opensAt` 'account': from the branch panel's "Pick another account in Settings", on the Project tab at that section.
  // `opensAt` 'models': from the "Set up this project" card's "Open Settings", on the Claude tab at "Claude models".
  const [tab, setTab] = useState(opensAt === 'account' && hasProject ? 'project' : opensAt === 'models' ? 'claude' : 'look');
  // The section to bring into view (its heading), once its tab shows: from `opensAt`, or a cross-link between tabs
  // ("Claude account" sits in Project, beside the project's other choices, while the models are in the Claude tab).
  const [focus, setFocus] = useState(opensAt === 'account' ? 'Claude account' : opensAt === 'models' ? 'Claude models' : null);
  useEffect(() => {
    if (!focus) return;
    const h = [...document.querySelectorAll('.settings-section h3')].find((e) => e.textContent.trim() === focus);
    h?.scrollIntoView({ block: 'start' });
    setFocus(null);
  }, [focus, tab]);
  const jump = (toTab, heading) => {
    setTab(toTab);
    setFocus(heading);
  };
  // "Report an issue" (and the Claude accounts window) take the window's place (one window at a time); closing it
  // comes back to Settings.
  if (reporting) return <ReportIssueDialog branch={branch} withLog={reporting === 'log'} onClose={() => setReporting(false)} />;
  if (managingAccounts) return <AccountsDialog onClose={() => setManagingAccounts(false)} />;
  if (showingLog) return <AppLogDialog onClose={() => setShowingLog(false)} onReport={() => { setShowingLog(false); setReporting('log'); }} />;
  if (editing === 'env') return <EnvironmentDialog project={project?.repo?.name} onClose={() => setEditing(null)} />;
  if (editing === 'links') return <LinkedProjectsDialog project={project?.repo?.name} onClose={() => setEditing(null)} onSaved={onChanged} />;
  return (
    <Modal onCancel={onClose} name="settings">
      <div className="settings">
        <h2>Settings</h2>
        <div className="settings-tabs" role="tablist" aria-label="Settings groups">
          {tabs.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'on' : ''}
                    onClick={() => setTab(t.id)}>{t.label}</button>
          ))}
        </div>
        <div role="tabpanel">
        {tab === 'look' && (<>
        <SettingsSection title="Theme" scope="Saved in this browser">
          <p className="muted">How the picture looks, in every project.</p>
          <div className="theme-list" role="radiogroup" aria-label="Theme">
            {THEMES.map((t) => (
              <button key={t.id} role="radio" aria-checked={current.id === t.id}
                      className={`theme-card${current.id === t.id ? ' on' : ''}`} onClick={() => saveTheme(t.id)}>
                <ThemePreview theme={t} />
                <strong>{t.name}</strong>
                <span className="muted">{t.description}</span>
              </button>
            ))}
          </div>
        </SettingsSection>
        <SettingsSection title="In the picture" scope="Saved in this browser">
          <SettingSwitch checked={showForkPrs} onChange={saveShowForkPrs}
                         title="Show changes suggested from other people's copies"
                         hint="Each open PR on GitHub that comes from someone's own copy of the project gets a row of its own below your branches, starting where its work started on the main line. “Show lines for open PRs” turns these off too." />
          <SettingSwitch checked={showPrLines} onChange={saveShowPrLines}
                         title="Show lines for open PRs"
                         hint="A dashed line from each branch with an open PR curves into the branch it is proposed to go into, labelled with the PR (“PR #6 → main”). When off, the lines are gone from the picture, and so are the rows of PRs from other people's copies; the branch's side panel still tells about its PR. To hide just one, click its line and pick “Hide this line”." />
          {hiddenPrLines.size > 0 && (
            <p className="muted small hidden-pr-lines">
              {hiddenPrLines.size === 1 ? '1 PR line is' : `${hiddenPrLines.size} PR lines are`} hidden in this project.{' '}
              <button className="link" onClick={showAllPrLines}
                      title="Draws the lines you hid one by one again (in this project)">Show {hiddenPrLines.size === 1 ? 'it' : 'them'} again</button>
            </p>
          )}
        </SettingsSection>
        </>)}
        {tab === 'project' && (<>
        {project?.mainLine && <MainLineSection project={project} onChanged={onChanged} />}
        {project?.mainLine && <JoinMethodSection project={project} onChanged={onChanged} />}
        {autopilot && onAutopilot && (
          <SettingsSection title="Autopilot" scope="Saved for this project">
            <SettingSwitch checked={autopilot.resumeAfterLimit !== false}
                           onChange={(on) => onAutopilot({ resumeAfterLimit: on })}
                           title="Carry on by itself once Claude's usage limit resets"
                           hint="Autopilot waits, then carries on with the task it was working on. When this is off, it stops instead and carries on when you switch it on again." />
          </SettingsSection>
        )}
        {project?.repo?.path && (
          <AccountSection path={project.repo.path} current={project.account?.id} onChanged={onChanged}
                          onManage={() => setManagingAccounts(true)} Section={SettingsSection}
                          onModels={() => jump('claude', 'Claude models')} />
        )}
        {project?.repo?.path && <HowCodeRunsSection onChange={() => setEditing('env')} />}
        {project?.repo?.path && (
          <SettingsSection title="Projects this one uses" scope="Saved in this browser only, so not on other computers">
            <div className="setting-row">
              <p className="muted setting-summary">
                {project.links?.length
                  ? <>In use: {project.links.map((l) => l.name).join(', ')}{project.links.some((l) => l.missing) ? ' (one or more could not be found)' : ''}</>
                  : 'None picked. Pick other projects this one uses (for example a library in a folder next to it); tasks then use the main line of each, unless you pick another branch.'}
              </p>
              <button onClick={() => setEditing('links')}>Change…</button>
            </div>
            <SettingSwitch checked={showDepChips && !!project.links?.length} disabled={!project.links?.length} onChange={setShowDepChips}
                           title="Show chips for other projects' branches"
                           hint={(project.links?.length ? '' : 'Nothing to show until you pick a project above. ') + "A chip beside a branch's name (⇄ bike-fit: feature/x) for each branch of another project it goes in together with, while there is something to do. When off, the side panel still says which branch was used."} />
          </SettingsSection>
        )}
        {project?.repo?.path && <TagsSection project={project} onChanged={onChanged} />}
        {project?.repo?.path && <BringAlongSection Section={SettingsSection} />}
        {project?.repo?.path && <LinkedBringAlongSection Section={SettingsSection} />}
        {project?.repo?.path && <SlotsSection Section={SettingsSection} />}
        {project?.repo?.path && <SkipFoldersSection />}
        {project?.repo?.path && <ChatReadFoldersSection />}
        {project?.repo?.path && <BuildTimeSection Section={SettingsSection} />}
        {project?.repo?.path && <DiskUseSection Section={SettingsSection} />}
        </>)}
        {tab === 'claude' && (<>
        {project?.repo?.path && (
          <p className="muted small settings-crosslink">
            The Claude account this project uses is chosen with the project’s other settings.{' '}
            <button className="link" onClick={() => jump('project', 'Claude account')}
                    title="Opens the Project tab at “Claude account”">Project → Claude account</button>
          </p>
        )}
        <ModelsSection project={project} />
        <LeftoverSection Section={SettingsSection} Switch={SettingSwitch} />
        <ChatsSection />
        </>)}
        {tab === 'app' && (<>
        <NotificationsSection Section={SettingsSection} Switch={SettingSwitch} />
        {testCopy && <TestCopySection testCopy={testCopy} />}
        {update && !testCopy && <UpdateSection update={update} checking={checkingUpdate} updating={updating} onCheck={onCheckUpdate} onUpdate={onUpdate} blocked={updateBlocked} onChanged={onUpdateChanged ?? onChanged} />}
        <LoginStartSection Section={SettingsSection} Switch={SettingSwitch} />
        <DeviceLoginSection Section={SettingsSection} />
        <SettingsSection title="App log">
          <div className="setting-row">
            <p className="muted">What the app did lately (starting, updating) and anything that went wrong, also from before it last restarted.</p>
            <button onClick={() => setShowingLog(true)}>Show the app log…</button>
          </div>
        </SettingsSection>
        <SettingsSection title="Report an issue">
          <div className="setting-row">
            <p className="muted">Found a problem, or have an idea? Tell the people who make Branch Space. You can write it yourself or with Claude.</p>
            <button onClick={() => setReporting(true)}>Report an issue…</button>
          </div>
        </SettingsSection>
        </>)}
        </div>
      </div>
      <div className="actions">
        <button className="primary" onClick={onClose}>Done</button>
      </div>
    </Modal>
  );
}

/**
 * "How the code runs": what the project's code runs with first (the toolchains found in its files, or its Python
 * environment: uv, a conda environment, …), then its own variables ("none yet" or their names), with "Change…" to
 * open the window for both (see Environment.jsx). Claude runs the code that way and never changes your own.
 */
function HowCodeRunsSection({ onChange }) {
  const summary = useEnvSummary();
  const [vars, setVars] = useState(undefined);
  useEffect(() => {
    let live = true;
    api('/api/variables').then((res) => live && setVars(res.vars ?? [])).catch(() => live && setVars(null));
    return () => { live = false; };
  }, []);
  return (
    <SettingsSection title="How the code runs" scope="Saved for this project">
      <div className="setting-row">
        <div className="setting-summary">
          <p className={summary?.warn ? 'warn' : undefined}>
            {summary ? <><span className="muted">{summary.label}:</span> {summary.warn && <span aria-hidden="true">⚠ </span>}<strong>{summary.text}</strong></> : <span className="muted">Looking…</span>}
          </p>
          {vars !== null && (
            <p className="muted code-runs-vars">
              Variables for its commands: {vars === undefined ? '…' : varsWords(vars)}
            </p>
          )}
          {summary?.note && <p className="muted small">{summary.note}</p>}
        </div>
        <button onClick={onChange} title="Change the variables for this project’s commands, and for a Python project which environment tool it uses">Change…</button>
      </div>
    </SettingsSection>
  );
}

/**
 * "How finished branches join the main line": keep all of a branch's commits (a merge commit, the default) or squash
 * them into one commit (see joinMethod.js and server/squash.js). Each merge can still switch just for itself.
 */
export function JoinMethodSection({ project, onChanged }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const current = normalJoin(project.mergeMethod);
  const choose = async (method) => {
    if (method === current) return;
    setSaving(true);
    setError(null);
    try {
      await api('/api/merge-method', { method });
      onChanged?.();
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <SettingsSection title="How finished branches join the main line" scope="Saved for this project">
      <div className="join-options" role="radiogroup" aria-label="How finished branches join the main line">
        {['merge', 'squash'].map((m) => (
          <label key={m} className={`check join-option${current === m ? ' on' : ''}`}>
            <input type="radio" name="join-method" checked={current === m} disabled={saving} onChange={() => choose(m)} />
            <span>
              <strong>{JOIN_WORDS[m].name}</strong>{m === 'merge' && <span className="muted"> (usual)</span>}
              <br /><span className="muted small">{JOIN_WORDS[m].hint}</span>
            </span>
          </label>
        ))}
      </div>
      <p className="muted setting-note">
        Used when you bring a branch into the main line here and when you accept a PR into it; each time, you can switch
        to the other way just for that one. Autopilot's work joins its round the same way, and the round itself always
        keeps its commits when it joins the main line, so separate pieces of work are never squashed together.
      </p>
      {error && <p className="error">{error}</p>}
    </SettingsSection>
  );
}

/**
 * "Branch Space tags": whether work Claude does in another project's copy for a task here, and this project's PR
 * descriptions, say which project and branch the work was made for (see tagsOn() in server/deps.js). They name this
 * project and its branches where others may see them (the other project's history, GitHub), so they can be turned off.
 */
export function TagsSection({ project, onChanged }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const choose = async (on) => {
    setSaving(true);
    setError(null);
    try {
      await api('/api/branch-space-tags', { on });
      onChanged?.();
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <SettingsSection title="Say which work was made for what" scope="Saved for this project">
      <SettingSwitch checked={project.branchSpaceTags !== false} disabled={saving} onChange={choose}
                     title="Say what work in other projects was made for"
                     hint={`Adds a short line naming ${project.repo?.name ?? 'this project'} and the branch to work saved in other projects and to PR descriptions. Anyone who sees those, for example on GitHub, can read it; when off it is left out.`} />
      {error && <p className="error">{error}</p>}
    </SettingsSection>
  );
}

/**
 * "Folders not looked in for files a run made": the folder names skipped when Branch Space lists the files a finished
 * run made (see server/skipFolders.js). Starts with the defaults (tools' folders, installed packages, caches); names can
 * be taken off and added, and the list reset. Shown as a wrapping row of small chips; each change is saved at once.
 */
export function SkipFoldersSection() {
  const [data, setData] = useState(null);
  const [typed, setTyped] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    api('/api/skip-folders').then((d) => live && setData(d)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, []);
  const change = async (step) => {
    setSaving(true);
    setError(null);
    try {
      setData(await api('/api/skip-folders', step));
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setSaving(false);
    }
  };
  const add = async () => {
    if (await change({ add: typed })) setTyped('');
  };
  const chipTitle = (r) => (r.fixed
    ? 'Always skipped: git’s own folder holds git’s files, never a run’s, so it can’t be taken off the list.'
    : r.cargo
      ? 'Cargo only: skipped only when a Cargo.toml sits in the same folder (Cargo’s build output). Any other target/ is looked in like a normal folder. To skip every target/, remove it and add target yourself.'
      : r.own
        ? 'Added for this project: every folder with this name is skipped.'
        : undefined);
  const removed = data?.removed ?? [];
  return (
    <SettingsSection title="Folders not looked in for files a run made" scope="Saved for this project">
      <p className="muted setting-note">
        When a command in the Console ends, its card lists the files it made or changed. Folders with these names are
        never looked in, wherever they are in the folder it ran in. <code>.git/</code> always stays: git’s own files are never a run’s.
      </p>
      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <ul className="skip-chips">
          {data.rows.map((r) => (
            <li key={r.name} className={`skip-chip${r.own ? ' own' : ''}${r.fixed ? ' fixed' : ''}`} title={chipTitle(r)}>
              <code>{r.name}/</code>
              {r.cargo && <span className="skip-chip-note">· Cargo only</span>}
              {r.fixed && <span className="skip-chip-note">· always</span>}
              {!r.fixed && (
                <button className="skip-chip-x" disabled={saving} onClick={() => change({ remove: r.name })}
                        aria-label={`Look in ${r.name} folders again`} title={`Look in folders named ${r.name} again`}>
                  ×
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {data && (
        <label className="skip-add">
          <span className="skip-add-label small">Add a folder name <span className="muted">(just the name, with or without a trailing /)</span></span>
          <span className="setting-row skip-add-row">
            <input className="plain" placeholder="e.g. build" value={typed} disabled={saving}
                   aria-label="Name of a folder not to look in"
                   onChange={(e) => setTyped(e.target.value)}
                   onKeyDown={(e) => { if (e.key === 'Enter' && typed.trim()) add(); }} />
            <button disabled={saving || !typed.trim()} onClick={(e) => { e.preventDefault(); add(); }} title="Never look in folders with this name for the files a run made">Add</button>
          </span>
        </label>
      )}
      {data?.changed && (
        <div className="setting-row skip-reset">
          <p className="muted">
            {removed.length ? <>Taken off: {removed.map((n) => `${n}/`).join(', ')}</> : 'Changed from the defaults.'}
          </p>
          <span className="skip-reset-buttons">
            {removed.length > 0 && (
              <button disabled={saving} onClick={() => change({ restore: true })}
                      title={`Put ${removed.map((n) => `${n}/`).join(', ')} back on the list, keeping the names you added`}>Restore defaults</button>
            )}
            <button disabled={saving} onClick={() => change({ reset: true })}
                    title="Put back the default list (tools’ folders, installed packages and caches) and drop the names you added">Reset all</button>
          </span>
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </SettingsSection>
  );
}

const READ_FOLDERS_HINT = 'Chat Claude can read everything inside these folders (read-only), in every chat of this project, including the chat while Claude builds and “Ask Claude” about a run. Never add folders with keys, passwords or tokens: text in an issue or a page could have Claude read them. Your home folder, ~/.ssh, ~/.config, ~/.claude and Branch Space’s own folder are refused. Builds don’t use this list.';

/**
 * "Folders chat Claude may read": folders outside the project this project's chats may read, read-only (see
 * server/chatReadFolders.js). Each is a chip with × to take it off; a full path is added below, checked by the server,
 * which says why when it refuses one. A saved folder that no longer passes the checks (removed, or now a link to a
 * refused folder) is shown struck through and left out of chats. Counts from the next chat message.
 */
export function ChatReadFoldersSection() {
  const [data, setData] = useState(null);
  const [typed, setTyped] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    api('/api/chat-read-folders').then((d) => live && setData(d)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, []);
  const change = async (step) => {
    setSaving(true);
    setError(null);
    try {
      setData(await api('/api/chat-read-folders', step));
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setSaving(false);
    }
  };
  const add = async () => {
    if (await change({ add: typed })) setTyped('');
  };
  const full = data && data.folders.length >= data.max;
  return (
    <SettingsSection title="Folders chat Claude may read" scope="Saved for this project">
      {!data && !error && <p className="muted">Loading…</p>}
      {data && (data.folders.length ? (
        <ul className="skip-chips read-folders" title={READ_FOLDERS_HINT}>
          {data.folders.map((r) => (
            <li key={r.folder} className={`skip-chip${r.problem ? ' read-folder-off' : ''}`}
                title={r.problem ? `Left out of chats: ${r.problem}` : `${r.folder}: chat Claude may read everything inside it`}>
              <code>{r.shown ?? r.folder}</code>
              {r.problem && <span className="skip-chip-note">· left out</span>}
              <button className="skip-chip-x" disabled={saving} onClick={() => change({ remove: r.folder })}
                      aria-label={`Stop chats reading ${r.folder}`} title={`Stop chats reading ${r.folder}`}>
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted setting-note" title={READ_FOLDERS_HINT}>None: chats read only the project and its copies.</p>
      ))}
      {data && (
        <label className="skip-add" title={READ_FOLDERS_HINT}>
          <span className="skip-add-label small">Add a folder outside the project <span className="muted">(full path; read-only)</span></span>
          <span className="setting-row skip-add-row">
            <input className="plain" placeholder="e.g. ~/data/shared" value={typed} disabled={saving || full}
                   aria-label="Full path of a folder chat Claude may read" spellCheck={false}
                   onChange={(e) => setTyped(e.target.value)}
                   onKeyDown={(e) => { if (e.key === 'Enter' && typed.trim()) add(); }} />
            <button disabled={saving || full || !typed.trim()} onClick={(e) => { e.preventDefault(); add(); }}
                    title={full ? `At most ${data.max} folders: remove one first` : 'Let this project’s chats read everything inside this folder, from the next message on'}>Add</button>
          </span>
        </label>
      )}
      {error && <p className="error">{error}</p>}
    </SettingsSection>
  );
}

/**
 * "Main line": which branch is this project's main line, the one finished work goes into and new work starts
 * from. "Automatic" lets Branch Space work it out (it says which branch that gives).
 */
export function MainLineSection({ project, onChanged }) {
  const { mainLine, branches, defaultBranch } = project;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const chosen = mainLine.chosen && branches.some((b) => b.name === mainLine.chosen) ? mainLine.chosen : '';
  const choose = async (name) => {
    setSaving(true);
    setError(null);
    try {
      await api('/api/main-line', { branch: name || null });
      onChanged?.();
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <SettingsSection title="Main line" scope="Saved for this project">
      <div className="setting-row">
        <p className="muted">
          The line finished work goes into and new work starts from; the other lines branch off it. Now: <strong>{defaultBranch}</strong>.
        </p>
        <select className="plain-select" value={chosen} disabled={saving} aria-label="Main line" onChange={(e) => choose(e.target.value)}>
          <option value="">Automatic ({mainLine.automatic})</option>
          {branches.map((b) => b.name).sort().map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
      </div>
      {mainLine.chosen && !chosen && (
        <p className="muted setting-note">The branch chosen before, {mainLine.chosen}, is gone, so Branch Space works it out again.</p>
      )}
      {error && <p className="error">{error}</p>}
    </SettingsSection>
  );
}

/**
 * "App updates": whether a newer version has been found, (for the installed copy) whether to update to every change
 * or to releases only, and one button: "Check for updates" to look right now, or, once a newer version has been
 * found, "Update now" (or "Restart now") to install it without leaving Settings.
 */
export function UpdateSection({ update, checking, updating = false, onCheck, onUpdate = null, blocked = false, onChanged = null }) {
  const found = update.available;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const choose = async (releasesOnly) => {
    setSaving(true);
    setError(null);
    try {
      const res = await api('/api/update/choice', { releasesOnly });
      onChanged?.(res); // (with the update's state for the new choice, shown at once)
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  // Updating from here is possible when the top bar would offer it too: not while trying a branch, nor when the
  // official update clashes with the user's own changes (the top bar explains what to do then).
  const canUpdate = found && onUpdate && !update.trying && !blocked;
  const what = update.releasesOnly && update.release ? `Release ${update.release}` : 'A newer version';
  let status;
  if (update.restarting) status = 'The app is restarting with the new version…';
  else if (update.pending) status = `The app will update ${waitSentence(update)}. You can cancel this at the top of the page.`;
  else if (update.releasesOnly && !update.release) status = 'There are no releases yet, so there is nothing to update to. The app will offer the first one when it’s out.';
  else if (canUpdate) status = update.restartOnly
    ? `${what} is installed. Restart the app to start using it.`
    : `${what} is available.`;
  else if (found) status = update.trying
    ? `${what} is available. Go back to your version (or the official version) first, then update.`
    : `${what} is available, but it clashes with your own changes. See the top of the page for what to do.`;
  else if (update.releasesOnly) status = `You have the latest release${update.release ? ` (${update.release}) or newer` : ''}. The app looks for a new release on GitHub every 15 minutes.`;
  else status = update.from === 'github'
    ? 'The app looks for a newer version on GitHub every 15 minutes and shows “Update app” at the top when it finds one.'
    : `The app shows “Update app” at the top when there is a newer version on ${update.branch}.`;

  let button;
  if (update.restarting || update.pending) {
    // Restarting: locked, with the spinner, until the page reloads on the new version (also while the app is away).
    button = (
      <button disabled>
        {update.restarting && <span className="spinner" />}
        {update.restarting ? 'Restarting…' : update.busy > 0 || !consolesInUse(update.consoles) ? 'Waiting for Claude…' : 'Waiting for the Console…'}
      </button>
    );
  } else if (canUpdate) {
    button = (
      <button className="primary" onClick={onUpdate} disabled={updating}
              title={update.restartOnly
                ? `Restarts the app with the same projects open; ${WAITS_FOR}.`
                : `Installs the newer version, then restarts the app with the same projects open; ${WAITS_FOR}.`}>
        {updating && <span className="spinner" />}
        {updating ? (update.restartOnly ? 'Restarting…' : 'Updating…') : update.restartOnly ? 'Restart now' : 'Update now'}
      </button>
    );
  } else {
    button = (
      <button onClick={onCheck} disabled={checking}
              title={update.from === 'github' ? 'Look on GitHub for a newer version right now.' : `Look right now for a newer version of the app on ${update.branch}.`}>
        {checking && <span className="spinner" />}
        {checking ? 'Checking…' : 'Check for updates'}
      </button>
    );
  }
  return (
    <SettingsSection title="App updates">
      {update.canChooseReleases && (
        <>
          <div className="setting-row">
            <p className="muted">Update to</p>
            <select className="plain-select" value={update.releasesOnly ? 'releases' : 'every'} disabled={saving} aria-label="Update to"
                    onChange={(e) => choose(e.target.value === 'releases')}>
              <option value="releases">Releases only</option>
              <option value="every">Every change</option>
            </select>
          </div>
          <p className="muted setting-note">
            {update.releasesOnly
              ? '“Releases only” is recommended: the app updates only to a new release, a tested version such as v1.4. “Every change” gets every change as soon as it’s made, but may be less tested.'
              : 'You get every change as soon as it’s made; it may be less tested. “Releases only” (recommended) waits for tested versions.'}
          </p>
        </>
      )}
      {error && <p className="error">{error}</p>}
      <div className="setting-row">
        <p className={`update-status${found ? ' new' : ''}`}>{status}</p>
        {button}
      </div>
    </SettingsSection>
  );
}

/**
 * "Claude models": for each kind of Claude's work (building branches, chatting, planning, reviewing, writing PR
 * texts), which model it uses and how hard it thinks (its reasoning level). Kept for the whole app.
 */
export function ModelsSection({ project = null } = {}) {
  const usedUp = useUsedUpModels();
  const [data, setData] = useState(null);
  const [saving, setSaving] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    api('/api/models').then((d) => live && setData(d)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, []);
  const choose = async (use, change) => {
    setSaving(use);
    setError(null);
    try {
      setData(await api('/api/models', { choices: { [use]: change } }));
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(null);
    }
  };
  const savePlanModels = async (change) => {
    setSaving('planModels');
    setError(null);
    try {
      setData(await api('/api/models', { planModels: change }));
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(null);
    }
  };
  return (
    <SettingsSection title="Claude models" scope="Saved for all projects">
      <p className="muted">
        Which Claude does each kind of work, and how hard it thinks. A smaller model is quicker and uses less of your
        Claude usage limit; a higher reasoning level thinks longer before answering. “Default” leaves it to Claude Code, and
        says what that is where its settings tell.
      </p>
      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <div className="model-list">
          {data.uses.map((u) => {
            const c = data.choices[u.id] ?? { model: '', effort: '' };
            return (
              <div key={u.id} className="setting-row model-row">
                <span className="setting-text">
                  <strong>{u.name}</strong>
                  <span className="muted">{u.hint}</span>
                </span>
                <span className="model-picks" title={!c.model || !c.effort ? defaultsTitle(data) : undefined}>
                  <select className="plain-select" value={c.model} disabled={saving === u.id} aria-label={`Model for ${u.name}`}
                          onChange={(e) => choose(u.id, { model: e.target.value })}>
                    {data.models.map((m) => <option key={m.id} value={m.id}>{m.id ? m.name : defaultModelOption(data)}{usedUpNote(m.id, usedUp)}</option>)}
                  </select>
                  <select className="plain-select" value={c.effort} disabled={saving === u.id} aria-label={`Reasoning level for ${u.name}`}
                          onChange={(e) => choose(u.id, { effort: e.target.value })}>
                    {data.efforts.map((r) => <option key={r.id} value={r.id}>{r.id ? `${r.name} reasoning` : defaultEffortOption(data)}</option>)}
                  </select>
                </span>
              </div>
            );
          })}
        </div>
      )}
      <p className="muted setting-note">A change is used from the next time Claude starts on that kind of work; work already going on carries on as it is.</p>
      {Object.keys(usedUp).length > 0 && (
        <p className="muted setting-note">
          A model marked “used up” has reached its own usage limit, as Claude last reported it; other models can still
          work. Work set to it stops until the limit starts over.
        </p>
      )}
      {data?.planModels && <PlanModels data={data} saving={saving === 'planModels'} onSave={savePlanModels} usedUp={usedUp} />}
      {/* How this project's model picks held up, with its own two switches (saved for this project only). */}
      {project?.repo?.path && <OutcomesCard />}
      {error && <p className="error">{error}</p>}
    </SettingsSection>
  );
}

/**
 * Below the Claude models: "Let Claude choose a model for each task" (planning suggests a model and reasoning level
 * for each waiting task) and "Models Claude may use" for those suggestions, greyed out while the switch is off. The
 * last ticked model cannot be unticked. Neither changes a model the person picked for a task, nor Settings' own choices.
 * A model whose own usage limit is used up (`usedUp`, see useUsedUpModels) is marked: Claude skips it until it starts over.
 */
function PlanModels({ data, saving, onSave, usedUp = {} }) {
  const { suggest, allowed } = data.planModels;
  const models = data.models.filter((m) => m.id);
  const toggle = (id) => {
    const next = allowed.includes(id) ? allowed.filter((m) => m !== id) : [...allowed, id];
    if (next.length) onSave({ allowed: next });
  };
  return (
    <div className="plan-models">
      <SettingSwitch checked={suggest} disabled={saving} onChange={(on) => onSave({ suggest: on })}
                     title="Let Claude choose a model for each task"
                     hint="When Claude plans the tasks (✦ Plan tasks, or autopilot), it also suggests a model and reasoning level for each waiting task. Off: tasks use the model for building branches above. A model you pick for a task yourself is always kept." />
      <fieldset className={`setting-row plan-models-allowed${suggest ? '' : ' off'}`} disabled={!suggest || saving}>
        <span className="setting-text">
          <strong>Models Claude may use</strong>
          <span className="muted">
            {suggest
              ? 'Claude only suggests the ticked models. Untick the ones that use up your allowance too fast. You can still pick any model for a task yourself.'
              : 'Has no effect while Claude doesn\'t choose models for tasks.'}
          </span>
        </span>
        <span className="plan-models-ticks">
          {models.map((m) => {
            const on = allowed.includes(m.id);
            const last = on && allowed.length === 1;
            return (
              <label key={m.id} title={last ? 'At least one model must stay ticked' : undefined}>
                <input type="checkbox" checked={on} disabled={last} onChange={() => toggle(m.id)} /> {m.name}
                {usedUp[m.id] && <span className="muted small" title="Claude won't suggest it until its limit starts over"> ({usedUp[m.id].text})</span>}
              </label>
            );
          })}
        </span>
      </fieldset>
    </div>
  );
}

/**
 * "Chats and Console": how many closed chats are kept and listed in the chat's "Earlier chats" (beyond it the oldest are deleted),
 * how many closed Console tabs are kept, how many days unused make a chat old, for its "Close …" and "Delete … older than …" buttons, and
 * the reply-details switch; then "What chat Claude may open", the sites chat Claude may open (see WebSitesField). Kept for the whole app; a number is saved when the person leaves the box or presses Enter.
 */
export function ChatsSection() {
  const [data, setData] = useState(null);
  const [draft, setDraft] = useState({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    api('/api/chat-settings').then((d) => live && setData(d)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, []);
  const save = async (key) => {
    if (!(key in draft)) return;
    const value = Number(draft[key]);
    const { min, max } = data.limits[key];
    if (!Number.isInteger(value) || value < min || value > max) {
      setError(`Choose a whole number from ${min} to ${max}.`);
      return;
    }
    if (value === data.settings[key]) {
      setDraft(({ [key]: _gone, ...rest }) => rest);
      return;
    }
    if (key === 'keepClosed' && value < data.settings.keepClosed
        && !window.confirm(`Keep only the newest ${value} earlier chats? Older ones beyond that are deleted for good in every project.`)) {
      setDraft(({ [key]: _gone, ...rest }) => rest);
      return;
    }
    if (key === 'keepClosedTabs' && value < data.settings.keepClosedTabs
        && !window.confirm(`Keep only the newest ${value} closed Console tabs? Older ones beyond that are removed with their output, in every project.`)) {
      setDraft(({ [key]: _gone, ...rest }) => rest);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      setData(await api('/api/chat-settings', { settings: { [key]: value } }));
      setDraft(({ [key]: _gone, ...rest }) => rest);
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  // (The sites chat Claude may open: text with one per line, or null to put the default list back.)
  const saveSites = async (webSites) => {
    setSaving(true);
    setError(null);
    try {
      setData(await api('/api/chat-settings', { settings: { webSites } }));
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setSaving(false);
    }
  };
  const saveShowReplyDetails = async (on) => {
    setSaving(true);
    setError(null);
    try {
      setData(await api('/api/chat-settings', { settings: { showReplyDetails: on } }));
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  const field = (key, label, hint, unit) => (
    <label className="setting-row">
      <span className="setting-text">
        <strong>{label}</strong>
        <span className="muted">{hint}</span>
      </span>
      <span className="setting-number">
        <input type="number" className="plain" min={data.limits[key].min} max={data.limits[key].max} step={1}
               value={draft[key] ?? data.settings[key]} disabled={saving} aria-label={label}
               onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
               onBlur={() => save(key)}
               onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        <span className="muted setting-unit">{unit}</span>
      </span>
    </label>
  );
  return (
    <>
    <SettingsSection title="Chats and Console" scope="Saved for all projects">
      {!data && !error && <p className="muted">Loading…</p>}
      {data && field('keepClosed', 'Earlier chats to keep',
        `How many chats set aside with “New chat” the list of “Earlier chats” keeps (at least ${data.limits.keepClosed.min}). When there are more, the oldest are deleted.`, null)}
      {data && field('keepClosedTabs', 'Closed Console tabs to keep',
        `How many closed tabs the Console keeps to open again (${data.limits.keepClosedTabs.min} to ${data.limits.keepClosedTabs.max}). Older closed tabs are removed with their output.`, null)}
      {data && field('oldDays', 'Offer to close chats unused for',
        'After this long unused, the buttons in “Earlier chats” offer to close a chat, or to delete it once closed.',
        Number(draft.oldDays ?? data.settings.oldDays) === 1 ? 'day' : 'days')}
      {data && (
        <SettingSwitch checked={data.settings.showReplyDetails === true} disabled={saving} onChange={saveShowReplyDetails} inList
                       title="Show reply details (time, tokens)"
                       hint="Adds a “Details” toggle under each of Claude's chat replies with when it started, how long it took, tokens, context, cost and model. Replies keep recording them either way, so turning this on also shows them for older replies. The context size by the message box is always shown." />
      )}
      {error && <p className="error">{error}</p>}
    </SettingsSection>
    <SettingsSection title="What chat Claude may open" scope="Saved for all projects">
      {!data && !error && <p className="muted">Loading…</p>}
      {data && <WebSitesField data={data} saving={saving} onSave={saveSites} />}
    </SettingsSection>
    </>
  );
}

/**
 * "Sites Claude may open": the sites chat Claude may read with WebFetch (each with its subdomains), one per line,
 * saved when the person leaves the box; `*` allows any site. Reading files elsewhere on the computer and opening other
 * sites are refused, so text in an issue or a web page can't have Claude send a file's contents out (see chatGuard.js).
 */
function WebSitesField({ data, saving, onSave }) {
  const saved = data.settings.webSites ?? [];
  const [text, setText] = useState(null);
  const shown = text ?? saved.join('\n');
  const isDefault = saved.join('\n') === (data.defaults.webSites ?? []).join('\n');
  const save = async () => {
    if (text == null || text.trim() === saved.join('\n')) {
      setText(null);
      return;
    }
    if (/(^|\s)\*(\s|$)/.test(text) && !saved.includes('*')
        && !window.confirm('Let Claude open any site from chats? Text in an issue or a web page could then have it send what it reads to a site of someone else\'s.')) return;
    if (await onSave(text)) setText(null);
  };
  return (
    <div className="setting-row web-sites">
      <span className="setting-text">
        <strong>Sites Claude may open</strong>
        <span className="muted">
          The sites chat Claude may read pages from (WebFetch), each with its subdomains, one per line. Searching the web
          works anyway, and Claude reads files only in the project and its copies, so text in an issue or a page can't
          have it send your files somewhere. Empty: no pages; * for any site.
        </span>
      </span>
      <span className="web-sites-edit">
        <textarea rows={6} value={shown} disabled={saving} aria-label="Sites Claude may open" spellCheck={false}
                  onChange={(e) => setText(e.target.value)} onBlur={save} />
        {!isDefault && (
          <button disabled={saving} title={`Put back the default list: ${(data.defaults.webSites ?? []).join(', ')}`}
                  onClick={async () => { if (await onSave(null)) setText(null); }}>Use the default list</button>
        )}
      </span>
    </div>
  );
}

/** One part of the Settings window, set apart as its own card; `scope` says where the choice is kept. */
/**
 * "App updates" in a test copy (started with --home): greyed out, saying why. A test copy shares the installed app
 * with the person's main Branch Space, so updating and switching versions are only there.
 */
function TestCopySection({ testCopy }) {
  return (
    <SettingsSection title="App updates">
      <p className="muted">
        This is a test copy of Branch Space. It keeps everything it saves in <code>{testCopy.home}</code>, apart from your
        main Branch Space. The projects are still the real ones, though: branches Claude makes and merges here are real.
      </p>
      <div className="setting-row test-copy-off">
        <p className="muted">
          Updating the app, running your own version of it, trying a branch in it and going back to the official version
          are only available in your main Branch Space, because this copy runs from the same installed app.
        </p>
        <button disabled title="Only available in your main Branch Space">Check for updates now</button>
      </div>
    </SettingsSection>
  );
}

function SettingsSection({ title, scope = null, children }) {
  return (
    <section className="settings-section">
      <header>
        <h3>{title}</h3>
        {scope && <span className="settings-scope">{scope}</span>}
      </header>
      {children}
    </section>
  );
}

/**
 * An on/off choice: its name and a short explanation on the left, a switch on the right. `inList`: it sits among the
 * number rows (same space above, and a switch slot as wide as theirs so every description wraps at the same edge).
 */
function SettingSwitch({ checked, onChange, title, hint, disabled = false, inList = false }) {
  const box = (
    <input type="checkbox" role="switch" className="switch" checked={checked} disabled={disabled}
           onChange={(e) => onChange(e.target.checked)} />
  );
  return (
    <label className={`setting-row setting-switch${inList ? ' in-list' : ''}`}>
      <span className="setting-text">
        <strong>{title}</strong>
        {hint && <span className="muted">{hint}</span>}
      </span>
      {inList ? <span className="setting-switch-slot">{box}</span> : box}
    </label>
  );
}

// A small sample of two branch lines in the theme's colours and shape.
function ThemePreview({ theme }) {
  const main = [{ x: 10, y: 50 }, { x: 170, y: 50 }];
  const side = [{ x: 30, y: 50 }, { x: 140, y: 18 }];
  const lines = [
    { points: main, c: 'var(--c-default)' },
    { points: side, c: 'var(--c-clean)' },
  ];
  return (
    <svg className="theme-preview" data-theme={theme.id} viewBox="0 0 180 70" aria-hidden="true">
      <rect className="preview-bg" width="180" height="70" rx="8" />
      {lines.map((l, i) => {
        const d = flowPath(l.points, theme.shape);
        return (
          <g key={i} className="line" style={{ '--c': l.c }}>
            <path className="glow" d={d} />
            <path className="core" d={d} />
          </g>
        );
      })}
      <path className="merge-strand" d={mergePath({ x: 140, y: 18 }, { x: 160, y: 50 }, theme.shape)} style={{ stroke: 'var(--c-clean)' }} />
      {[40, 100].map((x) => <circle key={x} className="commit" cx={x} cy={50} r={4} style={{ '--c': 'var(--c-default)' }} />)}
      <circle className="commit" cx={110} cy={18} r={4} style={{ '--c': 'var(--c-clean)' }} />
    </svg>
  );
}
