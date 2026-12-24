import { useEffect, useState } from 'react';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';
import { ENV_CHOICES, KNOWN_TOOLS, codeRunsSummary, envBody, envFormFrom, envNote, linkedEnvWords, notPythonProject, toolsWords } from './environment.js';
import { VarRows, varsChanged } from './RunVars.jsx';
import { rowsBody, rowsFrom } from './runVars.js';

// "How the code runs…", opened from Settings (and the Console's "Runs in" line): which Python environment tool or environment this project uses, so
// Claude's tasks run things that way and never change your own environments (see server/projectEnv.js).

/** What the project's code runs in (or with) now, for Settings: codeRunsSummary (null while loading); asked again when `again` changes. */
export function useEnvSummary(again = 0) {
  const [summary, setSummary] = useState(null);
  useEffect(() => {
    let live = true;
    api('/api/environment').then((res) => live && setSummary(codeRunsSummary(res))).catch(() => live && setSummary(null));
    return () => {
      live = false;
    };
  }, [again]);
  return summary;
}

// The variables' fine print, in hover text (see server/projectVars.js).
const VARS_DETAIL = 'Your values win over the environment’s own. For PATH and PYTHONPATH, the folders you give are added in front of the usual ones but after the environment’s own, so the project’s environment (a conda environment or venv, say) keeps working. Every other variable, folder lists such as NODE_PATH or LD_LIBRARY_PATH too, is set to exactly what you type ($NAME isn’t filled in). The files Claude makes get them too.';
const SECRET_DETAIL = 'Secrets show as dots here and on cards. Branch Space also hides a secret’s value when the output of a command or job shows it. But a script that prints its settings can still show a secret in its output while Claude runs it during a task, and Claude would then see it there.';

export function EnvironmentDialog({ project, onClose }) {
  const [state, setState] = useState(null); // { saved, guess, effective, linked } from the server
  const [form, setForm] = useState(null);
  // The person's own variables (see server/projectVars.js): rows, whether to use the .env file, and whether it has one.
  const [rows, setRows] = useState(null);
  const [useDotEnv, setUseDotEnv] = useState(false);
  const [dotEnv, setDotEnv] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api('/api/environment')
      .then((res) => {
        setState(res);
        setForm(envFormFrom(res));
      })
      .catch((err) => setError(err.message));
    api('/api/variables')
      .then((res) => {
        setRows(rowsFrom(res.vars));
        setUseDotEnv(!!res.useDotEnv);
        setDotEnv(res.dotEnv ?? null);
      })
      .catch((err) => setError(err.message));
  }, []);

  const save = async () => {
    const { body, error: missing } = noChoice ? {} : envBody(form);
    if (missing) return setError(missing);
    const vars = rowsBody(rows ?? []);
    if (vars.error) return setError(vars.error);
    setBusy(true);
    setError(null);
    try {
      if (rows) await api('/api/variables', { vars: vars.vars, useDotEnv });
      if (body) await api('/api/environment', body);
      varsChanged();
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  // A saved secret's value, shown only when the person asks ("Show").
  const reveal = async (row) => (await api('/api/variables/reveal', { name: row.was ?? row.name })).value;

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const note = envNote(state, { guessSaid: true });
  const others = linkedEnvWords(state?.linked);
  const guess = state?.guess?.kind && state.guess.kind !== 'none' ? state.guess : null;
  const noChoice = notPythonProject(state); // not a Python project: nothing to pick
  const tools = toolsWords(state); // its other toolchains (npm, Cargo, Go, CMake), found from its files
  const toolsTitle = 'Claude is told the commands to build, test and run with, how a new package goes into the branch’s own dependency list, and never to install anything globally.';

  const saved = state?.saved && state.saved.kind ? state.saved : null;
  // Whether what the window shows is what is saved: nothing saved yet (the choice is only the guess from the files), or
  // a different choice picked here. Said beside Save, which stays in sight at the bottom of the window.
  const pending = form && !noChoice && (!saved || form.kind !== saved.kind || (form.kind === 'conda' && form.name.trim() !== (saved.name ?? ''))
    || (form.kind === 'venv' && form.folder.trim() !== (saved.folder ?? '')));
  const varsList = (
    <>
      <h3 className="env-vars-head">Variables for {project}’s commands</h3>
      <p className="muted small" title={VARS_DETAIL}>
        Environment variables everything Branch Space runs for {project} gets (Claude’s tasks, the chat’s commands, Console
        jobs), such as <code>CUDA_VISIBLE_DEVICES = 1</code> or an API key. Kept in Branch Space’s own folder, never in the project’s files.
      </p>
      {!rows && !error && <p className="muted small">Loading…</p>}
      {rows && rows.length === 0 && <p className="muted small env-vars-none">Variables now: none yet.</p>}
      {rows && <VarRows rows={rows} onChange={setRows} disabled={busy} reveal={reveal} />}
      <p className="check-note env-secret-note small" title={SECRET_DETAIL}>
        A variable marked <strong>Secret</strong> (names with KEY, TOKEN, SECRET or PASSWORD are, to start with) shows as
        dots, and Claude is only told that it is set, never its value; a script that prints it can still show it.
      </p>
      {(dotEnv || useDotEnv) && (
        <label className="check env-dotenv small" title={dotEnv ? `The .env file in the project folder sets: ${dotEnv.names.join(', ') || 'nothing'}` : 'The project folder has no .env file now'}>
          <input type="checkbox" checked={useDotEnv} disabled={busy} onChange={(e) => setUseDotEnv(e.target.checked)} />
          <span>
            Also use the .env file{dotEnv ? ` (${dotEnv.names.length} ${dotEnv.names.length === 1 ? 'variable' : 'variables'})` : ' (not there now)'}
            <span className="env-hint">Read from the project folder each time something starts; the variables above win over it.</span>
          </span>
        </label>
      )}
    </>
  );

  return (
    <Modal onCancel={busy ? () => {} : onClose} name="environment" className="environment-window">
      <h2>How {project}’s code runs</h2>
      {noChoice ? (
        <>
          {tools ? (
            <p className="env-tools-lead" title={toolsTitle}>
              <span className="muted">Runs with:</span> <strong>{tools}</strong>
              <span className="muted small"> · found in its files; Claude is told how to build, test and add packages with {state?.tools?.length > 1 ? 'them' : 'it'} in each task.</span>
            </p>
          ) : (
            <p className="env-tools-lead" title={`Branch Space recognises ${KNOWN_TOOLS} from their files.`}>
              <span className="muted">Runs with:</span> <strong>nothing Branch Space recognises</strong>
              <span className="muted small"> · Claude works out from the project’s files how to run things.</span>
            </p>
          )}
          {varsList}
          <p className="muted small env-no-python">
            No Python environment to pick: {project} doesn’t look like a Python project (no Python files,{' '}
            <code>pyproject.toml</code> or requirements file). If it does use Python, add its files and open this window again.
          </p>
        </>
      ) : (
        <>
          <p>Pick the tool this project’s Python uses. If you’re unsure, keep the recommended one, which Branch Space found in the project’s files.</p>
          <p className="muted small">
            Claude then runs {project}’s code that way in every task. It never installs anything into your own environments: when
            a task needs a new package, it adds it to the project’s list of packages on the branch, and its summary tells you
            which ones to add to your own environment after merging.
          </p>
        </>
      )}
      {!form && !error && <p className="muted">Loading…</p>}
      {form && !noChoice && (
        <div className="env-choices" role="radiogroup" aria-label="How the code runs">
          {ENV_CHOICES.map((c) => (
            <div key={c.kind} className={`env-choice${form.kind === c.kind ? ' on' : ''}`}>
              <label className="check">
                <input type="radio" name="env-kind" checked={form.kind === c.kind} disabled={busy} onChange={() => set({ kind: c.kind })} />
                <span>
                  <strong>{c.label}</strong>
                  {saved?.kind === c.kind && <span className="env-saved"> · saved</span>}
                  {guess?.kind === c.kind && <span className="env-guess"> · recommended <span className="env-why">(found {guess.why})</span></span>}
                  {form.kind === c.kind && pending && <span className="env-pending"> · picked, not saved yet</span>}
                  <span className="env-hint">{c.hint}</span>
                </span>
              </label>
              {form.kind === c.kind && c.field === 'name' && (
                <input
                  className="env-field"
                  value={form.name}
                  disabled={busy}
                  placeholder="Its name, as in “conda activate <name>”"
                  aria-label="Name of the conda environment"
                  onChange={(e) => set({ name: e.target.value })}
                />
              )}
              {form.kind === c.kind && c.field === 'folder' && (
                <input
                  className="env-field"
                  value={form.folder}
                  disabled={busy}
                  placeholder="Its folder, for example .venv (inside the project) or a full path"
                  aria-label="Folder of the virtual environment"
                  onChange={(e) => set({ folder: e.target.value })}
                />
              )}
            </div>
          ))}
        </div>
      )}
      {note && !noChoice && <p className="check-note">{note}</p>}
      {tools && !noChoice && <p className="check-note" title={toolsTitle}>Also found in its files: {tools}. Claude is told how to run and add packages with them too.</p>}
      {others.length > 0 && (
        <div className="check-note">
          Projects {project} uses (when a task uses one, Claude is told how to run its tests too; change it in that
          project’s own menu):
          <ul className="env-linked">
            {others.map((w) => <li key={w}>{w}</li>)}
          </ul>
        </div>
      )}
      {!noChoice && varsList}
      {error && <p className="problem">{error}</p>}
      <div className="actions keep-in-reach">
        {pending && <span className="env-unsaved small" role="status">{saved ? 'Changed, not saved yet' : 'Not saved yet: Claude goes by the guess until you save'}</span>}
        <button onClick={onClose} disabled={busy}>Cancel</button>
        <button className="primary" onClick={save} disabled={busy || !form}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </Modal>
  );
}
