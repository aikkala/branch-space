import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import { cleanupDetail, cleanupSentence, formatBytes, otherLine, sharePercent } from './diskUse.js';
import { SettingsSection, SettingRow } from './SettingsLayout.jsx';

// Settings → Project → "Disk use": how much room this project's Branch Space data takes on this computer, in a few
// plain groups, and "Clean up", which removes Claude's work logs and the evidence kept for branches that are finished
// or removed, and the untracked files from Claude's copy of a removed branch, after showing what it frees and asking first (see
// server/diskUse.js). Measured when Settings opens.
// Why there is nothing to clean up, in full (hover text; the line itself stays short).
const NOTHING_DETAIL = "All logs, evidence and untracked files from Claude's copies belong to work still in progress or to the main line, no Console tab was closed long ago, no test copy folders are left over, and no copies or setups of other projects are idle.";

export function DiskUseSection() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [asking, setAsking] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [freed, setFreed] = useState(null);
  const [showWhich, setShowWhich] = useState(false);
  const measure = useCallback(() => {
    let live = true;
    setError(null);
    api('/api/disk-use').then((d) => live && setData(d)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, []);
  useEffect(measure, [measure]);
  const clean = async () => {
    setCleaning(true);
    setError(null);
    try {
      const d = await api('/api/disk-use/clean', {});
      setData(d);
      setFreed(d.freed);
      setAsking(false);
      setShowWhich(false);
    } catch (e) {
      setError(e.message);
    } finally {
      setCleaning(false);
    }
  };
  const plan = data?.cleanup ?? null;
  const sentence = cleanupSentence(plan);
  const records = plan?.recordBranches ?? plan?.branches?.length ?? 0;
  return (
    <SettingsSection title="Disk use" scope="On this computer"
                     note={"Branch Space keeps its own records for this project outside the project folder: what Claude did on each branch, "
                       + "the evidence from its checks, untracked files from Claude's copies, files Claude made for you, and the working copies where Claude builds."}>
      {!data && !error && <p className="muted"><span className="spinner" />Measuring…</p>}
      {data && (
        <div className="disk-use">
          <div className="disk-use-total"><strong>{formatBytes(data.total)}</strong> <span className="muted">in all</span></div>
          <ul className="disk-use-groups">
            {data.groups.map((g) => (
              <li key={g.id} title={g.about}>
                <span className="disk-use-label">{g.label}</span>
                <span className="disk-use-bar" aria-hidden="true"><span style={{ width: `${sharePercent(g.bytes, data.total)}%` }} /></span>
                <span className="disk-use-size">{formatBytes(g.bytes)}</span>
              </li>
            ))}
          </ul>
          {otherLine(data) && <p className="muted small disk-use-other">{otherLine(data)}</p>}
        </div>
      )}
      {freed != null && <p className="disk-use-done">Cleaned up: {formatBytes(freed)} freed. The sizes above are the new ones.</p>}
      {data && (
        <SettingRow className="disk-use-clean" name={sentence ? 'Can be cleaned up' : 'Nothing to clean up'}
                    title={sentence ? undefined : NOTHING_DETAIL}
                    hint={sentence
                      ? <>{sentence}{cleanupDetail(plan) ? ` (${cleanupDetail(plan)})` : ''}.</>
                      : 'It all belongs to work still going on.'}>
          <button onClick={() => setAsking(true)} disabled={!sentence || asking || cleaning}
                  title={sentence
                    ? "Removes Claude's work logs, the evidence of finished or removed branches, the untracked files from Claude's copies of removed branches and the output of long-closed Console tabs, after asking"
                    : `Nothing to clean up yet. ${NOTHING_DETAIL}`}>Clean up…</button>
        </SettingRow>
      )}
      {asking && sentence && (
        <div className="disk-use-confirm" role="alertdialog" aria-label="Clean up?">
          <p><strong>{sentence}?</strong></p>
          <p className="muted small">
            {records > 0 && <>This removes what Claude did step by step on {records === 1 ? 'that branch' : 'those branches'} and
            the pictures and files kept as evidence of {records === 1 ? 'its' : 'their'} checks. The work itself, the
            summaries and the main line are not touched, and nothing of a branch still in progress or one Claude is working
            on is removed. </>}
            {plan.results?.branches > 0 && <>It also deletes the files kept in Branch Space&apos;s own folder from the runs of
            {plan.results.branches === 1 ? ' a removed branch' : ` ${plan.results.branches} removed branches`} ({formatBytes(plan.results.bytes)}): what
            their commands and Claude left in their folders. They are deleted, not moved to the computer&apos;s bin. </>}
            {plan.jobOutputs?.tabs > 0 && <>It also removes those Console tabs from the list of closed tabs, with everything the
            jobs in them printed (tabs closed more than two weeks ago; open tabs and running jobs are kept). </>}
            {plan.testCopies?.count > 0 && <>It also removes the folders old test copies left in Branch Space's own folder (~/.branch-space/test-copies), shared by all your projects. </>}
            {plan.checkCopies?.count > 0 && <>It also removes the copies of the old and new code that evidence checks left in this project's data folder (evidence-checks); they are made again when a check runs. </>}
            {(plan.deps?.copies > 0 || plan.deps?.setups > 0) && <>It also removes the copies and setups of other projects' branches that no command or Claude runs with right now; they are made again when a command needs them. </>}
            This can't be undone.
          </p>
          <button className="link small" aria-expanded={showWhich} onClick={() => setShowWhich((v) => !v)}>
            {showWhich ? 'Hide which branches' : 'Show which branches'}
          </button>
          {showWhich && (
            <ul className="disk-use-which small">
              {plan.branches.map((b) => (
                <li key={b.name}>{b.name} <span className="muted">({b.why === 'finished' ? 'in the main line' : 'removed'}, {formatBytes(b.bytes)}{b.results != null ? `, of which ${formatBytes(b.results)} untracked files from Claude's copy` : ''})</span></li>
              ))}
            </ul>
          )}
          <div className="disk-use-actions">
            <button onClick={() => setAsking(false)} disabled={cleaning}>Cancel</button>
            <button className="primary" onClick={clean} disabled={cleaning}>
              {cleaning ? <><span className="spinner" />Cleaning up…</> : `Clean up and free ${formatBytes(plan.bytes)}`}
            </button>
          </div>
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </SettingsSection>
  );
}
