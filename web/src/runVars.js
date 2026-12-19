// The person's own settings for a project's commands (environment variables, see server/projectVars.js): the pure
// parts of the list in the "How the code runs" window, of "for this job only" on cards and in the Console, and of the
// "Runs in: … · 3 variables" line on each command and job.

/** Whether a variable called `name` should be secret unless the person says otherwise (as looksSecret on the server). */
export function looksSecret(name) {
  const parts = String(name ?? '').toUpperCase().split(/_+/).filter(Boolean);
  return parts.some((p) => /(KEY|KEYS|TOKEN|TOKENS|SECRET|SECRETS|PASSWORD|PASSWD|PASSPHRASE|CREDENTIALS?)$/.test(p) || ['PASS', 'PWD', 'AUTH', 'PAT', 'DSN', 'COOKIE'].includes(p));
}

let nextKey = 0;
const key = () => `v${++nextKey}`;

/**
 * Rows for the form from a list as the page gets it ([{ name, value, secret, hasValue }]): a secret whose value wasn't
 * sent is `hidden` (shown as dots; "Show" asks for it, or typing a new one replaces it).
 */
export function rowsFrom(list) {
  return (list ?? []).map((v) => ({ key: key(), name: v.name, value: v.secret ? '' : v.value ?? '', secret: !!v.secret, hidden: !!v.secret && v.hasValue !== false, was: v.name, show: false, auto: false }));
}

/** A new empty row. */
export const emptyRow = () => ({ key: key(), name: '', value: '', secret: false, hidden: false, was: null, show: false, auto: true });

/**
 * A row with `patch` applied: a new name that looks like a key, token or password makes it secret, unless the person
 * set that themselves (`auto` false once they did); typing a value into a hidden secret replaces it.
 */
export function changeRow(row, patch) {
  const next = { ...row, ...patch };
  if ('secret' in patch) next.auto = false;
  else if ('name' in patch && row.auto) next.secret = looksSecret(next.name);
  if ('value' in patch) next.hidden = false;
  return next;
}

/**
 * What to send for `rows` ({ vars: [...] }), or { error } in plain words: a name that can't be one, or used twice. A
 * hidden secret is sent as `keep` (the server keeps its value). Empty rows are left out.
 */
export function rowsBody(rows) {
  const out = [];
  const seen = new Set();
  for (const r of rows ?? []) {
    const name = String(r.name ?? '').trim();
    if (!name && !r.value && !r.hidden) continue;
    if (!name) return { error: 'Give each setting a name' };
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return { error: `“${name}” can't be a name: use letters, digits and _ only, not starting with a digit` };
    if (seen.has(name)) return { error: `${name} is there twice` };
    seen.add(name);
    out.push(r.hidden ? { name, was: r.was ?? name, keep: true, secret: true } : { name, value: String(r.value ?? ''), secret: !!r.secret });
  }
  return { vars: out };
}

/** How many rows have a name (for "Variables for this job only (2)"). */
export const namedRows = (rows) => (rows ?? []).filter((r) => String(r.name ?? '').trim()).length;

/** Short words for how the project's code runs (`effective` from GET /api/environment), as the server's envName. */
export function envName(eff) {
  if (!eff || eff.kind === 'none') return null;
  if (eff.kind === 'conda') return `conda environment “${eff.name}”`;
  if (eff.kind === 'venv') return `virtual environment “${eff.folder}”`;
  return eff.kind === 'poetry' ? 'Poetry' : eff.kind;
}

/**
 * What a command will run with, before it runs (the approval card, the Console's form): `env` (GET /api/environment),
 * `vars` (GET /api/variables) and `own` (rows for this job only, see rowsFrom). As the server's ranWith: { env, vars }.
 */
export function previewRanWith(env, vars, own = []) {
  const list = new Map();
  if (vars?.useDotEnv) for (const n of vars.dotEnv?.names ?? []) list.set(n, { name: n, secret: looksSecret(n), from: '.env' });
  for (const v of vars?.vars ?? []) {
    list.delete(v.name);
    list.set(v.name, v.secret ? { name: v.name, secret: true, from: 'project' } : { name: v.name, value: v.value, from: 'project' });
  }
  for (const r of own ?? []) {
    const name = String(r.name ?? '').trim();
    if (!name) continue;
    const was = list.get(name);
    list.delete(name);
    // (What it overrides, for the Console's "From the project": the project's value, or only that it was secret.)
    const over = was && was.from !== 'job' ? { replaced: was.from, ...(was.secret ? { replacedSecret: true } : was.value !== undefined ? { replacedValue: was.value } : {}) } : {};
    list.set(name, r.secret || was?.secret ? { name, secret: true, from: 'job', ...over } : { name, value: String(r.value ?? ''), from: 'job', ...over });
  }
  return { env: envName(env?.effective), vars: [...list.values()] };
}

/**
 * The one line about what a command or job ran with (`ran`: its ranWith), or will run with (`will`): "Runs in: conda
 * environment “fit” · 3 variables" (or "Ran in: …"; "Variables: 2" with no environment). Null when there is nothing.
 * `fromProject`: the run's own variables are left out of `ran` (they show on their own "Variables" line), so the count
 * says "3 variables from the project".
 */
export function ranWithWords(ran, { will = false, fromProject = false } = {}) {
  const n = ran?.vars?.length ?? 0;
  if (!ran?.env && !n) return null;
  const count = n ? `${n} ${n === 1 ? 'variable' : 'variables'}${fromProject ? ' from the project' : ''}` : '';
  if (!ran.env) return `${will ? 'Runs with' : 'Ran with'} ${count}`;
  return `${will ? 'Runs in' : 'Ran in'}: ${ran.env}${ran.overlay ? ' + this branch’s own packages' : ''}${count ? ` · ${count}` : ''}`;
}

const FROM = { project: '', job: 'for this one only', '.env': 'from the .env file' };

/** "instead of the project's value" for a run's own variable that took the place of one of that name (`replaced`), or ''. */
export function replacedWords(replaced) {
  if (replaced === 'project') return 'instead of the project’s value';
  if (replaced === '.env') return 'instead of the .env file’s value';
  return '';
}

const DOTS = '••••••';

/**
 * Each variable in `ran`, for the list under that line: { name, value (dots for a secret; null when not known here, as
 * for the .env file's before it runs), note }. One the run set itself in place of this value (`overriddenBy`, see
 * fromProject) also has `overridden`: { by (the value the run used instead, dots for a secret) }, and its note says so.
 */
export function ranWithList(ran) {
  return (ran?.vars ?? []).map((v) => {
    const over = v.overriddenBy ? { by: v.overriddenBy.secret ? DOTS : String(v.overriddenBy.value ?? '') } : null;
    const note = [FROM[v.from] ?? '', over ? '' : replacedWords(v.replaced), v.secret ? 'secret' : '', over ? 'overridden by this job' : ''].filter(Boolean).join(', ');
    return { name: v.name, value: v.secret ? DOTS : v.value == null ? null : String(v.value), secret: !!v.secret, note, ...(over ? { overridden: over } : {}) };
  });
}

/**
 * The variables set for one run only (those `ran` has `from: 'job'`, see ranWith and previewRanWith), for its
 * "Environment" line, apart from the command: [{ name, text ("NAME=value", dots for a secret), empty (its value is
 * empty, which still sets it), note (whose value it replaces, see replacedWords) }]. [] when it has none.
 */
export function ownEnvList(ran) {
  return (ran?.vars ?? []).filter((v) => v.from === 'job').map((v) => {
    const value = v.secret ? DOTS : String(v.value ?? '');
    return { name: v.name, text: `${v.name}=${value}`, empty: !v.secret && value === '', secret: !!v.secret, note: replacedWords(v.replaced) };
  });
}

/** The same in words, for a tooltip or to compare runs: "CUDA_VISIBLE_DEVICES= (empty), WANDB_MODE=offline"; '' for none. */
export function ownEnvWords(ran) {
  return ownEnvList(ran).map((v) => `${v.text}${v.empty ? ' (empty)' : ''}${v.note ? ` (${v.note})` : ''}`).join(', ');
}

/**
 * `ran` without the variables set for this run only (those on its "Variables" line, see ownEnvList), so the "Ran in: … ·
 * 2 variables from the project" line under it doesn't show them a second time.
 */
export function withoutOwn(ran) {
  if (!ran) return ran;
  return { ...ran, vars: (ran.vars ?? []).filter((v) => v.from !== 'job') };
}

/**
 * What the run got from the project, for the Console's "From the project" fold: `ran` without its own variables (as
 * withoutOwn), except that one set in place of the project's (or the .env file's) value of that name stays, with the
 * value it overrode (`replacedValue`, null when not recorded, as for runs from before it was, or a secret) and
 * `overriddenBy` (the run's own value, or that it is secret), so the project's value is never left out without a trace.
 */
export function fromProject(ran) {
  if (!ran) return ran;
  const vars = [];
  for (const v of ran.vars ?? []) {
    if (v.from !== 'job') vars.push(v);
    else if (v.replaced) {
      const secret = !!v.replacedSecret;
      vars.push({ name: v.name, ...(secret ? { secret: true } : { value: v.replacedValue ?? null }), from: v.replaced, overriddenBy: v.secret ? { secret: true } : { value: v.value } });
    }
  }
  return { ...ran, vars };
}

/** How many of `ran`'s variables (see fromProject) the run overrode with its own. */
export const overriddenCount = (ran) => (ran?.vars ?? []).filter((v) => v.overriddenBy).length;
