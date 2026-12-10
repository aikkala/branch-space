// The first-download instructions must use the HTTPS clone address: the SSH form only works for people with a GitHub key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLONE = /git clone (\S+) ~\/\.branch-space\/app/g;

for (const file of ['README.md', 'scripts/install.sh']) {
  test(`${file} clones Branch Space over HTTPS`, () => {
    const text = readFileSync(path.join(root, file), 'utf8');
    const urls = [...text.matchAll(CLONE)].map((m) => m[1]);
    assert.ok(urls.length > 0, 'expected a git clone line');
    for (const url of urls) assert.equal(url, 'https://github.com/aikkala/branch-space.git');
  });
}
