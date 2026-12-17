// Run with: npm test — the pure parts of the project menu's "How the code runs…" window (web/src/environment.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ENV_CHOICES, envBody, envFormFrom, envNote, envWords, linkedEnvWords, notPythonProject } from '../web/src/environment.js';

test('the window offers uv, pixi, Poetry, a conda environment, a venv folder and "none / don\'t know"', () => {
  assert.deepEqual(ENV_CHOICES.map((c) => c.kind), ['uv', 'pixi', 'poetry', 'conda', 'venv', 'none']);
  assert.equal(ENV_CHOICES.find((c) => c.kind === 'conda').field, 'name');
  assert.equal(ENV_CHOICES.find((c) => c.kind === 'venv').field, 'folder');
});

test('it starts with what is saved, else the guess from the project\'s files', () => {
  assert.deepEqual(envFormFrom({ saved: null, guess: { kind: 'conda', name: 'ml', why: 'environment.yml' } }), { kind: 'conda', name: 'ml', folder: '' });
  assert.deepEqual(envFormFrom({ saved: { kind: 'venv', folder: '.venv' }, guess: { kind: 'uv' } }), { kind: 'venv', name: '', folder: '.venv' });
  assert.deepEqual(envFormFrom(null), { kind: 'none', name: '', folder: '' });
});

test('what is sent: a name for conda, a folder for a venv, plain words when one is missing', () => {
  assert.deepEqual(envBody({ kind: 'uv', name: 'x' }), { body: { kind: 'uv' } });
  assert.deepEqual(envBody({ kind: 'conda', name: ' ml ' }), { body: { kind: 'conda', name: 'ml' } });
  assert.deepEqual(envBody({ kind: 'conda', name: '' }), { error: 'Type the name of the conda environment' });
  assert.deepEqual(envBody({ kind: 'venv', folder: '' }), { error: 'Type the folder of the virtual environment' });
  assert.deepEqual(envBody({ kind: 'nix' }), { error: 'Pick how the code runs' });
});

test('the notes: a guess not saved yet, whether the environment was found, and the used projects\' own', () => {
  assert.match(envNote({ effective: { kind: 'uv', guessed: true, why: 'uv.lock' } }), /Not saved yet: Claude goes by a guess from the project’s uv\.lock \(uv\)/);
  assert.equal(envNote({ effective: { kind: 'conda', name: 'ml', found: true, prefix: '/c/envs/ml' } }), 'Found on this computer at /c/envs/ml.');
  assert.match(envNote({ effective: { kind: 'conda', name: 'ml', found: false } }), /No conda environment with that name was found/);
  assert.equal(envNote({ saved: { kind: 'none' }, effective: null }), null);
  assert.match(envNote({ saved: null, effective: null }), /nothing in the project’s files gives it away/);
  assert.equal(envWords({ kind: 'poetry' }), 'Poetry');
  assert.deepEqual(linkedEnvWords([{ name: 'lib', effective: { kind: 'uv', guessed: true } }, { name: 'b', effective: null }]), ['lib: uv (a guess from its files)', 'b: nothing set']);
});

test('the one-line summary: what is in use, a guess, "Not set", and a warning when it is not found', async () => {
  const { envSummary } = await import('../web/src/environment.js');
  assert.deepEqual(envSummary({ effective: null }), { text: 'Not set', warn: false });
  assert.deepEqual(envSummary({ effective: { kind: 'uv' } }), { text: 'uv', warn: false });
  assert.deepEqual(envSummary({ effective: { kind: 'conda', name: 'sam', found: true, prefix: '/c/envs/sam' } }), { text: 'conda environment “sam” (/c/envs/sam)', warn: false });
  assert.deepEqual(envSummary({ effective: { kind: 'conda', name: 'x', guessed: true, why: 'environment.yml', found: false } }), { text: 'a guess: conda environment “x”, from environment.yml', warn: true });
  assert.deepEqual(envSummary({ effective: { kind: 'conda', name: 'gone', found: false } }), { text: 'conda environment “gone”, not found on this computer', warn: true });
});

test('the tool names are the labels, and a project that is not Python has nothing to pick', async () => {
  assert.deepEqual(ENV_CHOICES.map((c) => c.label).slice(0, 5), ['uv', 'pixi', 'Poetry', 'conda', 'venv']);
  assert.equal(notPythonProject({ python: false, saved: null, guess: { kind: 'none' } }), true);
  assert.equal(notPythonProject({ python: false, saved: { kind: 'none' }, guess: null }), true);
  assert.equal(notPythonProject({ python: true, saved: null, guess: { kind: 'none' } }), false, 'Python files: ask');
  assert.equal(notPythonProject({ python: false, saved: { kind: 'uv' }, guess: null }), false, 'something is saved: keep it editable');
  assert.equal(notPythonProject({ python: false, saved: null, guess: { kind: 'uv' } }), false);
  assert.equal(notPythonProject(null), false, 'still loading');
  const { envSummary } = await import('../web/src/environment.js');
  assert.deepEqual(envSummary({ effective: null, python: false, saved: null, guess: { kind: 'none' } }), { text: 'Not set', warn: false, notPython: true });
});
