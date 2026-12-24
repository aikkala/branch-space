// "How the code runs…" in the project menu: which Python environment tool or environment the project uses, so
// Claude's tasks run things the project's own way (see server/projectEnv.js). The pure parts of the window are here.

/** The choices, in the order shown. `field`: what else to type for it. */
export const ENV_CHOICES = [
  { kind: 'uv', label: 'uv', hint: 'Claude runs things with “uv run”; each task builds its own environment from the branch’s uv.lock.' },
  { kind: 'pixi', label: 'pixi', hint: 'Claude runs things with “pixi run”; each task builds its own environment from the branch’s pixi.lock.' },
  { kind: 'poetry', label: 'Poetry', hint: 'Claude runs things with “poetry run”; each task builds its own environment from the branch’s poetry.lock.' },
  { kind: 'conda', label: 'conda', field: 'name', hint: 'An environment you already made with conda. Claude runs things in it. When a task needs a new package, it adds a small extra layer in its own folder instead of changing yours.' },
  { kind: 'venv', label: 'venv', field: 'folder', hint: 'A virtual environment folder you already made. Claude runs things with its Python. When a task needs a new package, it adds a small extra layer in its own folder instead of changing yours.' },
  { kind: 'none', label: 'None, or I don’t know', hint: 'Claude gets no instructions about it and works it out itself.' },
];

/** True when the project is known not to be a Python project and nothing is saved for it: the window then has nothing to ask. */
export function notPythonProject(state) {
  return state?.python === false && (!state.saved || state.saved.kind === 'none') && (!state.guess || state.guess.kind === 'none');
}

/** What the window starts with: the saved setting, else the guess from the project's files. */
export function envFormFrom(state) {
  const from = state?.saved ?? state?.guess ?? { kind: 'none' };
  return { kind: from.kind ?? 'none', name: from.name ?? '', folder: from.folder ?? '' };
}

/** What to send to the server for `form`, or { error } when something is missing. */
export function envBody(form) {
  const kind = form?.kind;
  if (!ENV_CHOICES.some((c) => c.kind === kind)) return { error: 'Pick how the code runs' };
  if (kind === 'conda') {
    const name = String(form.name ?? '').trim();
    return name ? { body: { kind, name } } : { error: 'Type the name of the conda environment' };
  }
  if (kind === 'venv') {
    const folder = String(form.folder ?? '').trim();
    return folder ? { body: { kind, folder } } : { error: 'Type the folder of the virtual environment' };
  }
  return { body: { kind } };
}

/** Short words for a setting: "uv", "the conda environment ml", …, "none". */
export function envWords(env) {
  if (!env || env.kind === 'none') return 'nothing set';
  if (env.kind === 'conda') return `the conda environment “${env.name}”`;
  if (env.kind === 'venv') return `the virtual environment “${env.folder}”`;
  return env.kind === 'poetry' ? 'Poetry' : env.kind;
}

/**
 * A line about what Claude goes by now (`effective` from the server): which setting, whether it is only a guess, and
 * whether a conda environment or venv was found on this computer. Null when there is nothing to say. `guessSaid`: the
 * window says already (beside the choice and Save) that the guess isn't saved, so that part is left out.
 */
export function envNote(state, { guessSaid = false } = {}) {
  const eff = state?.effective;
  if (!eff) return state?.saved?.kind === 'none' ? null : 'Nothing set yet, and nothing in the project’s files gives it away.';
  const parts = [];
  if (eff.guessed && !guessSaid) parts.push(`Not saved yet: Claude goes by a guess from the project’s ${eff.why} (${envWords(eff)}) until you save.`);
  if (eff.kind === 'conda' || eff.kind === 'venv') {
    parts.push(eff.found ? `Found on this computer at ${eff.prefix}.` : `${eff.kind === 'conda' ? 'No conda environment with that name' : 'No Python in that folder'} was found on this computer.`);
  }
  return parts.length ? parts.join(' ') : null;
}

/**
 * The project's other toolchains Branch Space found in its files (`state.tools` from GET /api/environment), in words:
 * "Node (npm), Rust (Cargo) in native/", or '' when none was found.
 */
export function toolsWords(state) {
  return (state?.tools ?? []).map((t) => t.label).filter(Boolean).join(', ');
}

/** What Branch Space recognises besides Python, for the window when it found none of them. */
export const KNOWN_TOOLS = 'Node (npm, pnpm, Yarn, Bun), Rust (Cargo), Go and C/C++ (CMake)';

/** For each project this one uses: "bike-fit: uv (a guess)". */
export function linkedEnvWords(linked) {
  return (linked ?? []).map((l) => `${l.name}: ${envWords(l.effective)}${l.effective?.guessed ? ' (a guess from its files)' : ''}`);
}

/**
 * One line about what the project's code runs in now (`state` from GET /api/environment), for Settings and the
 * Console: { text, warn }. `warn` is true when a conda environment or venv is set but not found on this computer.
 */
export function envSummary(state) {
  const eff = state?.effective;
  if (!eff) return notPythonProject(state) ? { text: 'Not set', warn: false, notPython: true } : { text: 'Not set', warn: false };
  let what;
  if (eff.kind === 'conda') what = `conda environment “${eff.name}”`;
  else if (eff.kind === 'venv') what = `virtual environment “${eff.folder}”`;
  else what = eff.kind === 'poetry' ? 'Poetry' : eff.kind;
  const found = (eff.kind === 'conda' || eff.kind === 'venv') && eff.found && eff.prefix ? ` (${eff.prefix})` : '';
  const warn = (eff.kind === 'conda' || eff.kind === 'venv') && !eff.found;
  if (eff.guessed) return { text: `a guess: ${what}${eff.why ? `, from ${eff.why}` : ''}${found}`, warn };
  return { text: warn ? `${what}, not found on this computer` : `${what}${found}`, warn };
}

/**
 * Settings → Project → "How the code runs" (`state` from GET /api/environment): { label, text, warn, note }, saying what
 * the window behind Change… says. A Python project: "Runs in: uv" (and its other toolchains: "uv · also Node (npm) in
 * web/"). Not a Python project: the toolchains Branch Space found in its files, "Runs with: Node (npm)", which Claude is
 * told how to use, never "Not set" with nothing to pick; or that none it knows was found. (The variables are listed
 * under it by Settings, see varsWords.)
 */
export function codeRunsSummary(state) {
  const tools = toolsWords(state);
  if (!state?.effective && notPythonProject(state)) {
    if (tools) {
      const many = (state?.tools ?? []).length > 1;
      return { label: 'Runs with', text: tools, warn: false, notPython: true, note: `Branch Space found ${many ? 'these' : 'this'} in the project’s files and tells Claude how to build, test and add packages with ${many ? 'them' : 'it'} in each task. Not a Python project, so there is no Python environment to pick.` };
    }
    return { label: 'Runs with', text: 'nothing Branch Space recognises', warn: false, notPython: true, note: `None of the toolchains Branch Space knows (${KNOWN_TOOLS}) is in the project’s files, and it doesn’t look like a Python project, so Claude works out from them how to run things.` };
  }
  const env = envSummary(state);
  return {
    label: 'Runs in',
    text: tools ? `${env.text} · also ${tools}` : env.text,
    warn: env.warn,
    note: 'The Python tool this project’s commands run with (uv, pixi, Poetry, conda, venv). If you leave it, Branch Space goes by what it finds in the project’s files.',
  };
}

/**
 * What the jobs run in, in full (`summary` from envSummary), for the tooltip of the Console's status line (ConsoleStatus.jsx):
 * "none picked (the computer's usual Python)" rather than a bare "Not set", else the summary's own words.
 */
export function runsInWords(summary) {
  if (summary?.notPython) return 'none: this doesn’t look like a Python project, so there is no Python environment to pick (other languages have no setting here; Claude uses the project’s own tools)';
  return summary?.text === 'Not set' ? 'none picked (the computer’s usual Python)' : summary?.text ?? '';
}

/**
 * The hover text of the Console status line's "Change" (it opens the "How the code runs" window): for a project that
 * isn't Python the window only has the variables, so it says that rather than offering Python environments.
 */
export function changeEnvTitle(state) {
  if (notPythonProject(state)) {
    return 'Set the variables this project\'s jobs, terminals and Claude\'s commands get (there is no Python environment to pick: this doesn\'t look like a Python project)';
  }
  return 'Pick which Python environment (conda, a virtual environment, uv, Poetry…) this project\'s jobs, terminals and Claude\'s commands run in, and the variables they get';
}

/** The project's other toolchains in as few words as fit: "Node (npm), Rust (Cargo)", with ` in web/` unless `short` (a phone). */
function toolsBrief(state, short) {
  const labels = (state?.tools ?? []).map((t) => t.label).filter(Boolean).map((l) => (short ? l.replace(/ in \S+\/$/, '') : l));
  return [...new Set(labels)].join(', ');
}

/** The Python part alone, for a project with Python: "uv", "conda environment “fit”", "none picked", … with `warn`. */
function pythonBrief(state, short) {
  const eff = state?.effective;
  if (!eff) return { text: 'none picked', warn: false };
  let what;
  if (eff.kind === 'conda') what = short ? `conda “${eff.name}”` : `conda environment “${eff.name}”`;
  else if (eff.kind === 'venv') what = short ? `venv “${eff.folder}”` : `virtual environment “${eff.folder}”`;
  else what = eff.kind === 'poetry' ? 'Poetry' : eff.kind;
  const warn = (eff.kind === 'conda' || eff.kind === 'venv') && !eff.found;
  return { text: `${what}${warn ? ', not found' : ''}${eff.guessed ? ' (a guess)' : ''}`, warn };
}

/**
 * What the jobs run with, in as few words as can say it, for the Console's status line (`state` from GET
 * /api/environment): { label, text, warn }, or null when there is nothing worth a line.
 * - A Python project (an environment set or guessed, or Python files): "Python for jobs: conda environment “fit”"
 *   ("Python: conda “fit”" when `short`, on a phone), "uv", "none picked", with ", not found" when the one set isn't on
 *   this computer (`warn`) and " (a guess)" when the project's files only suggest it.
 * - Not Python (see notPythonProject): its other toolchains, "Runs with: Node (npm)", never "Python: none"; null when
 *   none was found either.
 * - Python plus another toolchain (a `web/` frontend, say): both, "Runs with: Python (uv), Node (npm) in web/".
 * The full words (with the environment's folder) are runsInWords and runsTitle.
 */
export function runsInBrief(state, { short = false } = {}) {
  const tools = toolsBrief(state, short);
  const isPython = !!state?.effective || !notPythonProject(state);
  if (!isPython) return tools ? { label: short ? 'Runs:' : 'Runs with:', text: tools, warn: false } : null;
  const py = pythonBrief(state, short);
  if (!tools) return { label: short ? 'Python:' : 'Python for jobs:', ...py };
  return { label: short ? 'Runs:' : 'Runs with:', text: `Python (${py.text}), ${tools}`, warn: py.warn };
}

/** The hover text of the Console status line's environment part (see runsInBrief). */
export function runsTitle(state) {
  const tools = toolsWords(state);
  if (state?.effective || !notPythonProject(state)) {
    const py = `The Python environment this project's jobs, terminals and Claude's commands run in: ${runsInWords(envSummary(state))}`;
    return tools ? `${py}. Its other tools: ${tools}` : py;
  }
  return `This project isn't Python. Its jobs, terminals and Claude's commands run with: ${tools}`;
}

/**
 * The project's own variables (`vars` from GET /api/variables) in a few words for Settings: "none yet", or their names
 * ("CUDA_VISIBLE_DEVICES, API_KEY (secret)"), the first `max` of them and how many more.
 */
export function varsWords(vars, max = 4) {
  const list = (vars ?? []).filter((v) => v?.name);
  if (!list.length) return 'none yet';
  const names = list.slice(0, max).map((v) => `${v.name}${v.secret ? ' (secret)' : ''}`);
  return list.length > max ? `${names.join(', ')} and ${list.length - max} more` : names.join(', ');
}
