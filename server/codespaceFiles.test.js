// This project's own Code Space descriptions (.branch-space/) must stay readable: a file that isn't valid YAML
// is skipped by Branch Space without a word, so its descriptions silently vanish from Code Space and `map status`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDescriptions, parseSystem } from './codespace.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const codeDir = path.join(root, '.branch-space', 'code');

function yamlFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...yamlFiles(full));
    else if (entry.name.endsWith('.yaml')) out.push(full);
  }
  return out;
}

test('every .branch-space/code/**/*.yaml file is valid YAML that Branch Space can read', () => {
  const files = yamlFiles(codeDir);
  assert.ok(files.length > 0, 'no description files found');
  const bad = [];
  for (const file of files) {
    const { error } = parseDescriptions(fs.readFileSync(file, 'utf8'));
    if (error) bad.push(`${path.relative(root, file)}: ${error}`);
  }
  assert.deepEqual(bad, [], `Code Space description files Branch Space can't read:\n${bad.join('\n')}`);
});

test('.branch-space/system.yaml is valid YAML that Branch Space can read', () => {
  const { error } = parseSystem(fs.readFileSync(path.join(root, '.branch-space', 'system.yaml'), 'utf8'));
  assert.equal(error, null);
});
