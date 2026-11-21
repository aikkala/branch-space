// Builds the web page. npm runs this after `npm install` here, and when installing from git
// (npm install -g github:aikkala/branch-space). In that second case npm doesn't reliably install the build tools
// into the fresh clone first (it passes the -g on), so install them here when they're missing.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
if (!fs.existsSync(path.join('node_modules', 'vite'))) {
  execFileSync(npm, ['install', '--no-save', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund'], {
    stdio: 'inherit',
    env: { ...process.env, npm_config_global: 'false', npm_config_omit: '' },
  });
}
execFileSync(process.execPath, [path.join('node_modules', 'vite', 'bin', 'vite.js'), 'build', '--logLevel', 'warn'], { stdio: 'inherit' });
