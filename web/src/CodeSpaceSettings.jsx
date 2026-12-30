import { useEffect, useState } from 'react';
import { api } from './api.js';
import { clashWords, NO_MAP_TITLE } from './codeSpaceSettings.js';
import { SettingsSection, SettingRow, SettingSwitch } from './SettingsLayout.jsx';

// Settings → Project → "Code Space": whether jobs keep the project's .branch-space/ descriptions up to date (saved for
// the project in Branch Space's own storage, never in the repo; off, jobs get no Code Space part in their setup and no
// check at their end, while Code Space itself and its "Describe…" buttons keep working), and "Remove Code Space from
// this project…", which, after asking, makes a branch from the main line that removes the folder, to merge like any
// other (see server/project.js, /codespace/settings and /codespace/remove). Both are disabled until the main line has
// descriptions. `onBranchMade(name)`: shows the new branch in the picture.
export function CodeSpaceSection({ onBranchMade = null }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [asking, setAsking] = useState(null); // the removal's preview: { base, branch, touching }
  const [removing, setRemoving] = useState(false);
  useEffect(() => {
    let live = true;
    api('/api/codespace/settings').then((d) => live && setData(d)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, []);
  const setUpkeep = async (on) => {
    setSaving(true);
    setError(null);
    try {
      setData(await api('/api/codespace/settings', { upkeep: on }));
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  const ask = async () => {
    setError(null);
    try {
      setAsking(await api('/api/codespace/remove'));
    } catch (e) {
      setError(e.message);
    }
  };
  const remove = async () => {
    setRemoving(true);
    setError(null);
    try {
      const { branch } = await api('/api/codespace/remove', {});
      setAsking(null);
      onBranchMade?.(branch);
    } catch (e) {
      setError(e.message);
    } finally {
      setRemoving(false);
    }
  };
  const hasMap = !!data?.hasMap;
  const clash = clashWords(asking?.touching);
  return (
    <SettingsSection title="Code Space" scope="Saved for this project">
      {!data && !error && <p className="muted">Loading…</p>}
      {data && (<>
        <SettingSwitch checked={data.upkeep} disabled={!hasMap || saving} onChange={setUpkeep}
                       rowTitle={hasMap
                         ? 'Off: jobs no longer get the Code Space part of their instructions, and are not resumed at the end to fix out-of-date descriptions. Nothing in .branch-space/ is deleted or committed; Code Space, its out-of-date markers and its “Describe…” buttons keep working. Switch it on again to carry on.'
                         : NO_MAP_TITLE}
                       title="Keep code descriptions up to date in jobs"
                       hint={hasMap
                         ? (data.upkeep ? 'Claude updates .branch-space/ as it changes the code.' : 'Paused: jobs leave .branch-space/ as it is.')
                         : 'No Code Space descriptions in this project yet.'} />
        <SettingRow name="Remove Code Space" hint={hasMap ? `Removes .branch-space/ on a new branch from ${data.base}, to merge.` : 'Nothing to remove.'}>
          <button onClick={ask} disabled={!hasMap || !!asking || removing}
                  title={hasMap
                    ? `Makes a branch from ${data.base} with one commit that removes the .branch-space/ folder (no Claude). Merge it to remove the descriptions; not merging it changes nothing. Asks first.`
                    : NO_MAP_TITLE}>Remove Code Space from this project…</button>
        </SettingRow>
      </>)}
      {asking && (
        <div className="code-space-confirm" role="alertdialog" aria-label="Remove Code Space?">
          <p><strong>Remove Code Space from this project?</strong></p>
          <p className="muted small">
            The descriptions in .branch-space/ will be removed on a new branch, <b>{asking.branch}</b>, made
            from {asking.base}. Nothing changes until you merge it, like any other branch.
            {clash ? ` ${clash}` : ' No other open branch has changes under .branch-space/.'}
          </p>
          <div className="code-space-confirm-actions">
            <button onClick={() => setAsking(null)} disabled={removing}>Cancel</button>
            <button className="primary" onClick={remove} disabled={removing}>
              {removing ? <><span className="spinner" />Making the branch…</> : 'Make the branch'}
            </button>
          </div>
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </SettingsSection>
  );
}
