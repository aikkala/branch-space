import fs from 'node:fs';
import path from 'node:path';

/**
 * The person's own settings for a project's commands (environment variables such as CUDA_VISIBLE_DEVICES=1 or
 * WANDB_API_KEY=…), set in the "How the code runs" window and kept in Branch Space's own data folder for the project
 * (<dataDir>/variables.json), never in the project's files:
 *   { vars: [{ name, value, secret }], useDotEnv }
 * `useDotEnv`: also use the project folder's .env file (off unless the person ticks it).
 *
 * Everything Branch Space starts for the project gets them (tasks, the chat's commands, Console jobs, files Claude makes,
 * evidence checks), added after the project environment's own settings (see envProcess in projectEnv.js), so the
 * person's values win. PATH and PYTHONPATH are lists of folders: the person's go in front of the usual ones but after
 * what the chosen environment (and Branch Space) put first, so the environment keeps working. A job may have values
 * of its own on top (`jobVars`, kept with the job, see chatJobs.js).
 *
 * A secret (marked so, or with a name like a key, token or password) is never sent to the page unless the person asks
 * to see it, never written into anything Claude is told (only that it is set), and taken out of the output of the
 * commands Branch Space runs itself (see scrubStream in chatJobs.js) and of those Claude runs in a task or while
 * making files (see hideOutput.js).
 */

export const VARS_FILE = 'variables.json';
/** At most this many variables in one list, and this long each value. */
export const MAX_VARS = 200;
export const MAX_VALUE = 32 * 1024;
/** Values shorter than this aren't taken out of a command's output (a "1" would take every 1 with it). */
export const MIN_SCRUB = 6;
/** Lists of folders: the person's go in front of the usual ones, after what the environment put first. */
export const LIST_VARS = new Set(['PATH', 'PYTHONPATH']);
/** What Claude itself reads (its account, its own settings): these reach the person's commands, but never Claude. */
export const CLAUDE_OWN = /^(ANTHROPIC_|CLAUDE_|CLAUDECODE$)/;

/** Whether a variable called `name` should be a secret unless the person says otherwise (a key, a token, a password…). */
export function looksSecret(name) {
  const parts = String(name ?? '').toUpperCase().split(/_+/).filter(Boolean);
  return parts.some((p) => /(KEY|KEYS|TOKEN|TOKENS|SECRET|SECRETS|PASSWORD|PASSWD|PASSPHRASE|CREDENTIALS?)$/.test(p) || ['PASS', 'PWD', 'AUTH', 'PAT', 'DSN', 'COOKIE'].includes(p));
}

/** Why `name` can't be used, in plain words, or null when it can. */
export function nameProblem(name) {
  if (!name) return 'Give each setting a name';
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return `“${name}” can't be a name: use letters, digits and _ only, not starting with a digit`;
  if (name.startsWith('BRANCH_SPACE_')) return `${name} is one of Branch Space's own settings`;
  if (name === 'HOME' || name === 'PWD') return `${name} is set by the computer itself and can't be changed here`;
  return null;
}

/**
 * A clean list from what was sent (`raw`: [{ name, value, secret, keep, was }]); a row with `keep` (a secret not shown
 * again in the page) takes its value from `old` (the list saved before, or a job's earlier list), found by `was` (its
 * name before an edit) or its name. Throws in plain words for a bad or repeated name. Empty rows are left out.
 */
export function cleanVars(raw, old = []) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new Error('The settings should be a list');
  const before = new Map((old ?? []).map((v) => [v.name, v]));
  const out = [];
  const seen = new Set();
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const name = typeof r.name === 'string' ? r.name.trim() : '';
    const keep = !!r.keep;
    const value = keep ? before.get(typeof r.was === 'string' && r.was ? r.was : name)?.value : r.value;
    if (!name && (value == null || value === '')) continue;
    const problem = nameProblem(name);
    if (problem) throw new Error(problem);
    if (seen.has(name)) throw new Error(`${name} is there twice`);
    if (keep && value == null) throw new Error(`Type the value of ${name} again`);
    const text = value == null ? '' : String(value);
    if (text.includes('\0')) throw new Error(`The value of ${name} has a character that can't be used`);
    if (text.length > MAX_VALUE) throw new Error(`The value of ${name} is too long`);
    seen.add(name);
    out.push({ name, value: text, secret: r.secret == null ? looksSecret(name) : !!r.secret });
  }
  if (out.length > MAX_VARS) throw new Error(`At most ${MAX_VARS} settings`);
  return out;
}

/** What is saved for the project whose data folder is `dataDir`: { vars, useDotEnv }. */
export function readVars(dataDir) {
  const none = { vars: [], useDotEnv: false };
  if (!dataDir) return none;
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, VARS_FILE), 'utf8'));
    return { vars: cleanVars(saved?.vars ?? []), useDotEnv: !!saved?.useDotEnv };
  } catch {
    return none;
  }
}

/**
 * Save the project's settings from the window (`body`: { vars, useDotEnv }, see cleanVars). Only the person can read
 * the file. Returns what was saved.
 */
export function saveVars(dataDir, body) {
  const old = readVars(dataDir);
  const saved = { vars: cleanVars(body?.vars ?? [], old.vars), useDotEnv: !!body?.useDotEnv };
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, VARS_FILE);
  fs.writeFileSync(file, JSON.stringify(saved, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* (Windows) */
  }
  return saved;
}

/** A list as the page may see it: secret values left out (`hasValue` says one is set). */
export function publicVars(list) {
  return (list ?? []).map((v) => (v.secret ? { name: v.name, value: '', secret: true, hasValue: v.value !== '' } : { name: v.name, value: v.value, secret: false }));
}

/**
 * The settings in a .env file's `text`: NAME=value lines (also `export NAME=value`), with '#' comments and quotes;
 * other lines are skipped. A secret by name, as for the person's own (see looksSecret).
 */
export function parseDotEnv(text) {
  const out = new Map();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2].trim();
    const q = value[0];
    if ((q === '"' || q === "'") && value.lastIndexOf(q) > 0) {
      value = value.slice(1, value.lastIndexOf(q));
      if (q === '"') value = value.replace(/\\n/g, '\n').replace(/\\"/g, '"');
    } else {
      value = value.replace(/\s+#.*$/, '');
    }
    if (nameProblem(m[1])) continue;
    out.set(m[1], value);
  }
  return [...out].map(([name, value]) => ({ name, value, secret: looksSecret(name) }));
}

/** The .env file of the project in `projectPath`: its settings, or null when it has none. */
export function readDotEnv(projectPath) {
  if (!projectPath) return null;
  let text;
  try {
    text = fs.readFileSync(path.join(projectPath, '.env'), 'utf8');
  } catch {
    return null;
  }
  return parseDotEnv(text);
}

/**
 * Everything a command of the project gets, in order (later ones win): the .env file's settings (when ticked), then
 * the person's own, then `jobVars` (for one job only). Each { name, value, secret, from: '.env' | 'project' | 'job' }.
 */
export function varsFor({ dataDir, projectPath }, jobVars = []) {
  const { vars, useDotEnv } = readVars(dataDir);
  return mergeVars([...(useDotEnv ? (readDotEnv(projectPath) ?? []).map((v) => ({ ...v, from: '.env' })) : []), ...vars.map((v) => ({ ...v, from: 'project' }))], jobVars);
}

/**
 * `list` with `jobVars` on top: one entry per name, a job's own value (and its being secret) winning. A job's own that
 * takes the place of one in `list` says where that came from (`replaced`: 'project' or '.env') and what it was
 * (`wasValue`, `wasSecret`), so the Console can show the value it overrode; a job gets only `value` (see withVars).
 */
export function mergeVars(list, jobVars = []) {
  const out = new Map();
  for (const v of list ?? []) out.set(v.name, { ...v, from: v.from ?? 'project' });
  for (const v of jobVars ?? []) {
    const was = out.get(v.name);
    out.delete(v.name);
    out.set(v.name, { name: v.name, value: v.value, secret: !!v.secret || !!was?.secret, from: 'job', ...(was ? { replaced: was.from ?? 'project', wasValue: was.value, wasSecret: !!was.secret } : {}) });
  }
  return [...out.values()];
}

/** `add` (folders, as the person wrote them; a "$PATH" in it is the usual list, already there) put into the list `now`. */
function intoList(now, add, base) {
  const folders = String(add ?? '').split(path.delimiter).map((f) => f.trim()).filter((f) => f && !/^\$\{?\w+\}?$/.test(f));
  if (!folders.length) return now;
  const current = now ?? base ?? '';
  if (!current) return folders.join(path.delimiter);
  // (What the environment put first stays first; the person's folders come next, then the usual ones.)
  if (base && current !== base && current.endsWith(`${path.delimiter}${base}`)) {
    const first = current.slice(0, current.length - base.length);
    return `${first}${folders.join(path.delimiter)}${path.delimiter}${base}`;
  }
  if (base && current === base) return [...folders, base].join(path.delimiter);
  return [current, ...folders].join(path.delimiter);
}

/**
 * The extra environment `env` (as made for a process, see envProcess) with the settings in `list` added: each value
 * replaces what was there, except PATH and PYTHONPATH (see LIST_VARS). `base`: the environment it is added to, where
 * the usual PATH comes from; `claude`: it is Claude's own process, which doesn't get what Claude itself reads (see CLAUDE_OWN).
 */
export function withVars(env, list, { base = process.env, claude = false } = {}) {
  if (!list?.length) return env;
  const out = { ...env };
  for (const v of list) {
    if (claude && CLAUDE_OWN.test(v.name)) continue;
    if (LIST_VARS.has(v.name)) out[v.name] = intoList(out[v.name], v.value, base?.[v.name] ?? (v.name === 'PATH' ? base?.Path : undefined));
    else out[v.name] = v.value;
  }
  return out;
}

/** The values to take out of a command's output: the secrets long enough to be told apart from ordinary text. */
export function secretValues(list) {
  return [...new Set((list ?? []).filter((v) => v.secret && String(v.value ?? '').length >= MIN_SCRUB).map((v) => String(v.value)))];
}

/** Short words for how the project's code runs (`env` from effectiveEnv()), or null. */
export function envName(env) {
  if (!env || env.kind === 'none') return null;
  if (env.kind === 'conda') return `conda environment “${env.name}”`;
  if (env.kind === 'venv') return `virtual environment “${env.folder}”`;
  return env.kind === 'poetry' ? 'Poetry' : env.kind;
}

/**
 * What a job or command ran (or will run) with, safe to keep with it, show on its card and tell Claude: the
 * environment's name and the settings' names, where each came from and, for those that aren't secret, the value; a job's
 * own that took the place of the project's (or the .env file's) value of that name says so (`replaced`), with the value
 * it overrode (`replacedValue`), or `replacedSecret` instead when that one was secret.
 */
export function ranWith(env, list) {
  return {
    env: envName(env),
    vars: (list ?? []).map((v) => ({
      ...(v.secret ? { name: v.name, secret: true } : { name: v.name, value: v.value }),
      from: v.from ?? 'project',
      ...(v.replaced ? { replaced: v.replaced, ...(v.wasSecret ? { replacedSecret: true } : v.wasValue !== undefined ? { replacedValue: v.wasValue } : {}) } : {}),
    })),
  };
}

/**
 * For Claude: the variables a job was given for itself only (`ran`: its ranWith), as "CUDA_VISIBLE_DEVICES=1,
 * WANDB_API_KEY (secret, value not shown)"; '' when it had none.
 */
export function ownVarsWords(ran) {
  const own = (ran?.vars ?? []).filter((v) => v.from === 'job');
  const over = (v) => (v.replaced ? `, instead of the ${v.replaced === '.env' ? '.env file\'s' : 'project\'s'} value` : '');
  return own.map((v) => (v.secret ? `${v.name} (secret, value not shown${over(v)})` : `${v.name}=${String(v.value ?? '').slice(0, 200)}${v.replaced ? ` (${over(v).slice(2)})` : ''}`)).join(', ');
}

/** A job's own settings as the page sees them (see publicVars), and as kept with it otherwise. */
export const publicJobVars = (list) => (list?.length ? publicVars(list) : undefined);

/**
 * What Claude is told about the settings in `list` (`where`: where they are set, in words): the names and the values
 * of those that aren't secret; of a secret only that it is set. `hidden`: Claude's own commands show secret values as
 * "[hidden: NAME]" (see hideOutput.js), which it is told. '' when there are none.
 */
export function varsNote(list, { where = 'where the project\'s commands run', hidden = false } = {}) {
  if (!list?.length) return '';
  const clip = (s) => (s.length > 200 ? `${s.slice(0, 200)}…` : s);
  const plain = list.filter((v) => !v.secret).map((v) => `\`${v.name}=${clip(String(v.value)).replace(/`/g, "'")}\``);
  const secret = list.filter((v) => v.secret).map((v) => `\`${v.name}\``);
  const parts = [];
  if (plain.length) parts.push(plain.join(', '));
  if (secret.length) {
    parts.push(
      `${secret.join(', ')} (secret: ${secret.length === 1 ? 'it is set, but its value is' : 'they are set, but their values are'} never shown to you; ` +
        'never print, log or write a secret into a file, a commit or your replies, and never ask the person for it)',
    );
  }
  const marks = hidden && secret.length ? ' Where a secret\'s value comes up in what your commands print, you see `[hidden: NAME]` in its place: the value is set all the same.' : '';
  return `The person set these environment variables for this project, and they are already set ${where}: ${parts.join('; ')}. Use them as they are; don't set them again in commands.${marks}`;
}
