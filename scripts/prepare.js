// Builds the web page. npm runs this after `npm install` here, and when installing from git
// (npm install -g github:aikkala/branch-space). In that second case npm doesn't reliably install the build tools
// into the fresh clone first (it passes the -g on), so install them here when they're missing.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
if (!fs.existsSync(path.join('node_modules', 'vite'))) {
  // Drop the outer install's -g / --prefix / --omit so the tools land in this folder.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_config_(global|prefix|omit|location)$/i.test(k)));
  execFileSync(npm, ['install', '--no-save', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', process.cwd()], {
    stdio: 'inherit',
    env,
  });
}
execFileSync(process.execPath, [path.join('node_modules', 'vite', 'bin', 'vite.js'), 'build', '--logLevel', 'warn'], { stdio: 'inherit' });
