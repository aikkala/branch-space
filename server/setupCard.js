import fs from 'node:fs';
import path from 'node:path';

// The "Set up this project" card on a project's page: shown once, the first time a project is opened in Branch
// Space, until the person dismisses it ("Looks good", ×, or "Open Settings"). Kept per project in its data folder
// (setup.json), next to its other settings, so it doesn't come back on another device or after a restart.
//
// A project that was already in use before the card existed (it has tasks, jobs (Claude's, or commands run from a chat
// or the Console), or Branch Space branches in its main line) counts as set up: the first time it is asked about, that is written down, so the answer stays
// the same afterwards. A new project's "not set up yet" is written down too, so adding a first task before answering
// the card doesn't make it vanish.

export const SETUP_FILE = 'setup.json';

/** What setup.json says: { done: bool, why: 'dismissed' | 'history' | null, at } or null when it isn't there yet. */
export function readSetup(dataDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, SETUP_FILE), 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    return { done: raw.done === true, why: typeof raw.why === 'string' ? raw.why : null, at: Number(raw.at) || null };
  } catch {
    return null;
  }
}

function writeSetup(dataDir, setup) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, SETUP_FILE), JSON.stringify(setup, null, 2));
  return setup;
}

/**
 * Whether the project already has a history in Branch Space, from what the project keeps: tasks on its list,
 * jobs (`jobs`: how many; Claude's and the Console's), branches squashed in by Branch Space (`squashes`), or a commit in the main line
 * that Branch Space's work leaves behind (`mergedWork`).
 */
export function hasHistory({ tasks = 0, jobs = 0, squashes = 0, mergedWork = false } = {}) {
  return tasks > 0 || jobs > 0 || squashes > 0 || !!mergedWork;
}

/**
 * Whether the project's main line (`main`, else HEAD) has a commit made by a Branch Space job: one with a
 * "Release-note:" or "Branch-Space-Tags:" line, which jobs write in their commits and merges carry along.
 */
export async function mainLineHasBranchSpaceWork(repo, main) {
  const { stdout } = await repo.run(['log', '-n', '1', '--format=%H', '-E', '--grep=^(Release-note|Branch-Space-Tags):', main || 'HEAD', '--'], { allowFail: true });
  return !!stdout.trim();
}

/**
 * The card's state for one project. `history()` (async) says whether the project was in use before (see
 * hasHistory); it is only asked the first time, and its answer is kept.
 */
export class SetupCard {
  constructor(dataDir, { history = async () => false, now = () => Date.now() } = {}) {
    this.dataDir = dataDir;
    this.history = history;
    this.now = now;
    this.asking = null;
  }

  /** Whether the card shows: true until it is dismissed; false for a project in use before the card existed. */
  async show() {
    const kept = readSetup(this.dataDir);
    if (kept) return !kept.done;
    // (Two requests at once ask the project's history once.)
    this.asking ??= (async () => {
      let used = false;
      try {
        used = await this.history();
      } catch {
        used = false;
      }
      // Written only if nothing was written meanwhile (a dismissal wins).
      const now = readSetup(this.dataDir);
      if (now) return now;
      return writeSetup(this.dataDir, used ? { done: true, why: 'history', at: this.now() } : { done: false, why: null, at: this.now() });
    })().finally(() => { this.asking = null; });
    const setup = await this.asking;
    return !setup.done;
  }

  /** The person answered the card ("Looks good", × or "Open Settings"): it doesn't come back for this project. */
  dismiss() {
    writeSetup(this.dataDir, { done: true, why: 'dismissed', at: this.now() });
    return false;
  }
}
