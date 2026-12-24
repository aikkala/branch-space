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
  const note = envNote(state);
  const others = linkedEnvWords(state?.linked);
  const guess = state?.guess?.kind && state.guess.kind !== 'none' ? state.guess : null;
  const noChoice = notPythonProject(state); // not a Python project: nothing to pick
  const tools = toolsWords(state); // its other toolchains (npm, Cargo, Go, CMake), found from its files
  const toolsTitle = 'Claude is told the commands to build, test and run with, how a new package goes into the branch’s own dependency list, and never to install anything globally.';

  return (
    <Modal onCancel={busy ? () => {} : onClose} name="environment">
      <h2>How {project}’s code runs</h2>
      {noChoice ? (
        <p className="muted">
          {project} doesn’t look like a Python project (no Python files, <code>pyproject.toml</code> or requirements file), so there is
          no Python environment to pick.{' '}
          {tools ? (
            <span title={toolsTitle}>Branch Space found {tools} in its files and tells Claude how to run and add packages with them in each task.</span>
          ) : (
            <span title={`Branch Space recognises ${KNOWN_TOOLS} from their files.`}>None of the other toolchains Branch Space knows was found, so Claude works out from the project’s files how to run things.</span>
          )}{' '}
          If {project} does use Python, add its files and open this window again.
        </p>
      ) : (
        <>
          <p>Pick the tool this project’s Python uses. If you’re unsure, keep the recommended one, which Branch Space found in the project’s files.</p>
          <p className="muted small">
            Claude then runs {project}’s code that way in every task. It never installs anything into your own environments: when
            a task needs a new package, it adds it to the project’s list of packages on the branch, and its summary tells you
            which ones to add to your own environment after merging. Your choice is kept when you press Save.
          </p>
        </>
      )}
      {!form && !error && <p className="muted">Loading…</p>}
      {form && !noChoice && (
        <div className="env-choices" role="radiogroup" aria-label="How the code runs">
          {ENV_CHOICES.map((c) => (
            <div key={c.kind} className="env-choice">
              <label className="check">
                <input type="radio" name="env-kind" checked={form.kind === c.kind} disabled={busy} onChange={() => set({ kind: c.kind })} />
                <span>
                  <strong>{c.label}</strong>
                  {guess?.kind === c.kind && <span className="env-guess"> · recommended <span className="env-why">(found {guess.why})</span></span>}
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
      <h3 className="env-vars-head">Variables for {project}’s commands</h3>
      <p className="muted small">
        Settings your code reads from its environment, such as <code>CUDA_VISIBLE_DEVICES = 1</code> or an API key. Everything
        Branch Space runs for {project} gets them: Claude’s tasks, the chat’s commands, jobs in the Console and the files Claude
        makes. They are kept in Branch Space’s own folder, never in the project’s files. Your values win over the
        environment’s own; for <code>PATH</code> and <code>PYTHONPATH</code>, the folders you give are added in front of the
        usual ones but after the environment’s own, so the project’s environment (a conda environment or venv, say) keeps working.
        Every other variable, folder lists such as <code>NODE_PATH</code> or <code>LD_LIBRARY_PATH</code> too, is set to exactly
        what you type (<code>$NAME</code> isn’t filled in).
      </p>
      {!rows && !error && <p className="muted small">Loading…</p>}
      {rows && <VarRows rows={rows} onChange={setRows} disabled={busy} reveal={reveal} />}
      {(dotEnv || useDotEnv) && (
        <label className="check env-dotenv small" title={dotEnv ? `The .env file in the project folder sets: ${dotEnv.names.join(', ') || 'nothing'}` : 'The project folder has no .env file now'}>
          <input type="checkbox" checked={useDotEnv} disabled={busy} onChange={(e) => setUseDotEnv(e.target.checked)} />
          <span>
            Also use the .env file{dotEnv ? ` (${dotEnv.names.length} ${dotEnv.names.length === 1 ? 'variable' : 'variables'})` : ' (not there now)'}
            <span className="env-hint">Read from the project folder each time something starts; the variables above win over it.</span>
          </span>
        </label>
      )}
      <p className="check-note env-secret-note small">
        A variable marked <strong>Secret</strong> (names with KEY, TOKEN, SECRET or PASSWORD are, to start with) shows as dots
        here and on cards, and Claude is only told that it is set, never its value. Branch Space also hides a secret’s value
        when the output of a command or job shows it. But a script that prints its settings can still show a secret in its
        output while Claude runs it during a task, and Claude would then see it there.
      </p>
      {error && <p className="problem">{error}</p>}
      <div className="actions">
        <button onClick={onClose} disabled={busy}>Cancel</button>
        <button className="primary" onClick={save} disabled={busy || !form}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </Modal>
  );
}
