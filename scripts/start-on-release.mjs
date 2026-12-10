// Run by scripts/install.sh before it installs: a copy of Branch Space just downloaded moves to its newest release,
// so a fresh install gets only released versions (see startOnNewestRelease in server/selfupdate.js).
// Exits with 10 when it moved (install.sh then runs the release's own install script), else 0.
// Uses only Node's own modules, as nothing is installed yet.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startOnNewestRelease } from '../server/selfupdate.js';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let result = {};
try {
  result = startOnNewestRelease(appDir);
} catch (err) {
  // Not worth stopping the install for: it installs the version that was downloaded.
  console.error(`Couldn't look for the latest release (${err.message}); installing the version downloaded.`);
}
if (result.moved) {
  console.log(`Starting from the latest release of Branch Space, ${result.moved}.`);
  console.log('(To get every change as soon as it is made, choose "Every change" in Settings → App updates.)');
  process.exit(10);
}
