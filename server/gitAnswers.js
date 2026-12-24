import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Where a project's kept git answers go, in its data folder.
export const ANSWERS_FILE = 'git-answers.json';
// Bumped when what is kept changes meaning: a file of another version is ignored (and replaced on the next save).
const VERSION = 1;
// How long after a picture the answers are written, so a burst of refreshes writes the file once.
const SAVE_DELAY_MS = 3000;

/**
 * Keeps the branch picture's git answers that never change (merge checks, which commits are in which history, commit
 * counts, which branches hold each branch; see Repo.answersToKeep) in the project's data folder, so the first picture
 * after a restart needn't ask git about every branch again (with thousands of branches, seconds instead of instant).
 * Read once when the project opens; written a few seconds after a picture that learnt something new, when the project
 * closes and when the app is stopped. A missing, broken or older file just means asking git, as without it.
 */
export class GitAnswers {
  constructor(repo, dataDir, { delayMs = SAVE_DELAY_MS } = {}) {
    this.repo = repo;
    this.file = path.join(dataDir, ANSWERS_FILE);
    this.delayMs = delayMs;
    this.timer = null;
    this.savedStamp = null;
  }

  /** Reads the kept answers into the repo; answers whether there were any to read. */
  load() {
    let kept;
    try {
      kept = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return false;
    }
    if (!kept || kept.version !== VERSION) return false;
    this.repo.takeAnswers(kept);
    this.savedStamp = stampOf(this.repo.answersToKeep());
    return true;
  }

  /** Writes the answers a little later (once for many calls). */
  saveSoon() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.save();
    }, this.delayMs);
    this.timer.unref?.();
  }

  /**
   * Writes the answers now, when they changed since last written (to a file beside it first, then moved into place,
   * so a crash half way never leaves a broken file). Answers whether it wrote; a failure to write is not an error.
   */
  save() {
    const answers = this.repo.answersToKeep();
    const stamp = stampOf(answers);
    if (stamp === this.savedStamp) return false;
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify({ version: VERSION, ...answers }));
      fs.renameSync(tmp, this.file);
      this.savedStamp = stamp;
      return true;
    } catch {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        /* nothing to tidy */
      }
      return false;
    }
  }

  /** The project is closing: no more later writes, and what is new is written now. */
  stop() {
    clearTimeout(this.timer);
    this.timer = null;
    return this.save();
  }
}

/**
 * A short stamp of what would be written, to skip writing when nothing changed: each cache's size and newest key
 * (caches only grow at their end, forgetting from their start), the tips holdersOf last worked from, and where the
 * main line was (see Repo.carryMergeChecks).
 */
function stampOf(answers) {
  const hash = crypto.createHash('sha1');
  for (const [name, list] of Object.entries(answers)) {
    if (!Array.isArray(list)) continue;
    hash.update(`${name}:${list.length}:${list.length ? list[list.length - 1][0] : ''}\n`);
  }
  for (const [name, sha] of answers.holders?.tips ?? []) hash.update(`${name}:${sha}\n`);
  hash.update(`mainLine:${answers.mainLine ?? ''}\n`);
  return hash.digest('hex');
}
