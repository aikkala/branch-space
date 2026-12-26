// Run by scripts/install.sh before it installs: a copy of Branch Space just downloaded moves to its newest release,
// so a fresh install gets only released versions (see startOnNewestRelease in server/selfupdate.js).
// With --every-change (install.sh --every-change) it stays on the version downloaded (the newest change) and saves
// "Every change" as the person's choice, so later updates follow every change too.
// Exits with 10 when it moved (install.sh then runs the release's own install script), else 0.
// Uses only Node's own modules, as nothing is installed yet.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startOnNewestRelease } from '../server/selfupdate.js';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const everyChange = process.argv.includes('--every-change');
let result = {};
try {
  result = startOnNewestRelease(appDir, { everyChange });
} catch (err) {
  // Not worth stopping the install for: it installs the version that was downloaded.
  console.error(everyChange
    ? `Couldn't save "Every change" as how Branch Space updates (${err.message}); choose it later in Settings → App updates, or with: branch-space --update --every-change`
    : `Couldn't look for the latest release (${err.message}); installing the version downloaded.`);
}
if (everyChange && result.skipped) {
  console.log('Installing the version downloaded (the newest change, not the latest release): updates will follow every change.');
  console.log('(To go back to releases only, run branch-space --update --releases-only, or use Settings → App updates.)');
}
if (result.moved) {
  console.log(`Starting from the latest release of Branch Space, ${result.moved}.`);
  console.log('(To get every change as soon as it is made, install with scripts/install.sh --every-change, or later run');
  console.log('branch-space --update --every-change, or choose "Every change" in Settings → App updates.)');
  process.exit(10);
}
