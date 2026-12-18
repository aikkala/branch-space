// Run with: npm test
// Errors that used to say "run gh auth login in a terminal" now point at the app's "Sign in to GitHub" panel, and the
// page recognises them (web/src/githubSignInHint.js) to offer it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { explainRemoteRefusal } from './cleanup.js';
import { explainTagRefusal } from './releases.js';
import { explainRefusal } from './publish.js';
import { needsGithubSignIn } from '../web/src/githubSignInHint.js';

const AUTH = "fatal: could not read Username for 'https://github.com': terminal prompts disabled";

test('refusals for want of a sign-in offer the sign-in panel, not a terminal', () => {
  const texts = [
    explainRemoteRefusal(AUTH, { name: 'origin/x' }),
    explainTagRefusal(AUTH, { name: 'v1' }),
    explainRefusal(AUTH, { branch: 'main', remote: 'origin', label: 'GitHub' }),
  ];
  for (const t of texts) {
    assert.match(t, /Sign in to GitHub/);
    assert.doesNotMatch(t, /terminal|gh auth/);
    assert.ok(needsGithubSignIn(t), t);
  }
});

test('no server message still sends people to a terminal for gh auth login', () => {
  for (const f of ['cleanup.js', 'publish.js', 'releases.js', 'prs.js', 'github.js']) {
    assert.doesNotMatch(readFileSync(new URL(`./${f}`, import.meta.url), 'utf8'), /gh auth login/, f);
  }
});

test('other errors do not offer a sign-in', () => {
  assert.equal(needsGithubSignIn('You don’t have permission to change x'), false);
  assert.equal(needsGithubSignIn(undefined), false);
});
