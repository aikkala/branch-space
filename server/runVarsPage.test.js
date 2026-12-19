// Run with: npm test
// The page's side of the person's own environment variables (web/src/runVars.js): the rows, what is sent, and the
// "Runs in: … · 3 variables" line on cards and Console jobs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changeRow, emptyRow, looksSecret, namedRows, previewRanWith, ranWithList, ranWithWords, rowsBody, rowsFrom } from '../web/src/runVars.js';
import { looksSecret as serverLooksSecret } from './projectVars.js';

test('the page marks the same names secret as the server does', () => {
  for (const n of ['WANDB_API_KEY', 'GITHUB_TOKEN', 'DB_PASSWORD', 'DB_PASS', 'CUDA_VISIBLE_DEVICES', 'DATA_DIR', 'KEYBOARD', 'HF_TOKEN', 'AUTH', 'MY_PAT']) {
    assert.equal(looksSecret(n), serverLooksSecret(n), n);
  }
});

test('a saved secret comes as hidden and goes back as "keep", so its value never passes through the page', () => {
  const rows = rowsFrom([{ name: 'WANDB_API_KEY', value: '', secret: true, hasValue: true }, { name: 'MODE', value: 'fast', secret: false }]);
  assert.equal(rows[0].hidden, true);
  assert.deepEqual(rowsBody(rows), { vars: [{ name: 'WANDB_API_KEY', was: 'WANDB_API_KEY', keep: true, secret: true }, { name: 'MODE', value: 'fast', secret: false }] });
  // Typing a new value replaces it; renaming keeps the old name to find it by.
  const typed = changeRow(rows[0], { value: 'new' });
  assert.equal(typed.hidden, false);
  assert.deepEqual(rowsBody([typed]).vars, [{ name: 'WANDB_API_KEY', value: 'new', secret: true }]);
  assert.deepEqual(rowsBody([changeRow(rows[0], { name: 'WANDB_KEY' })]).vars, [{ name: 'WANDB_KEY', was: 'WANDB_API_KEY', keep: true, secret: true }]);
});

test('a new row turns secret by its name until the person decides', () => {
  let r = changeRow(emptyRow(), { name: 'OPENAI_API_KEY' });
  assert.equal(r.secret, true);
  r = changeRow(r, { secret: false });
  assert.equal(changeRow(r, { name: 'OPENAI_API_TOKEN' }).secret, false, 'the person\'s choice stays');
  assert.equal(changeRow(emptyRow(), { name: 'SEED' }).secret, false);
});

test('bad or repeated names are refused in plain words; empty rows are left out', () => {
  assert.match(rowsBody([{ name: '9X', value: '1' }]).error, /letters, digits and _/);
  assert.match(rowsBody([{ name: 'A', value: '1' }, { name: 'A', value: '2' }]).error, /A is there twice/);
  assert.match(rowsBody([{ name: '', value: '1' }]).error, /Give each setting a name/);
  assert.deepEqual(rowsBody([emptyRow(), { name: 'A', value: '' }]), { vars: [{ name: 'A', value: '', secret: false }] });
  assert.equal(namedRows([emptyRow(), { name: 'A' }]), 1);
});

test('before it runs: the project\'s variables, the .env file\'s when ticked, and the job\'s own on top', () => {
  const env = { effective: { kind: 'conda', name: 'fit' } };
  const vars = { vars: [{ name: 'CUDA_VISIBLE_DEVICES', value: '0', secret: false }, { name: 'WANDB_API_KEY', value: '', secret: true, hasValue: true }], useDotEnv: true, dotEnv: { names: ['DATA_DIR', 'CUDA_VISIBLE_DEVICES'] } };
  const ran = previewRanWith(env, vars, [{ name: 'CUDA_VISIBLE_DEVICES', value: '1', secret: false }]);
  assert.equal(ran.env, 'conda environment “fit”');
  assert.deepEqual(ran.vars, [
    { name: 'DATA_DIR', secret: false, from: '.env' },
    { name: 'WANDB_API_KEY', secret: true, from: 'project' },
    { name: 'CUDA_VISIBLE_DEVICES', value: '1', from: 'job', replaced: 'project', replacedValue: '0' },
  ]);
  // A secret of the project's the job overrides: only that it was secret, never a value.
  assert.deepEqual(previewRanWith(env, vars, [{ name: 'WANDB_API_KEY', value: 'mine' }]).vars.at(-1), { name: 'WANDB_API_KEY', secret: true, from: 'job', replaced: 'project', replacedSecret: true });
  assert.equal(ranWithWords(ran, { will: true }), 'Runs in: conda environment “fit” · 3 variables');
  assert.deepEqual(previewRanWith(env, { ...vars, useDotEnv: false }, []).vars.map((v) => v.name), ['CUDA_VISIBLE_DEVICES', 'WANDB_API_KEY']);
});

test('the line on a card: what it ran in and with, a secret as dots', () => {
  assert.equal(ranWithWords({ env: 'conda environment “fit”', vars: [], overlay: ['rich'] }), 'Ran in: conda environment “fit” + this branch’s own packages');
  assert.equal(ranWithWords({ env: 'conda environment “fit”', vars: [{ name: 'A', value: '1' }], overlay: true }, { will: true }), 'Runs in: conda environment “fit” + this branch’s own packages · 1 variable');
  assert.equal(ranWithWords(null), null);
  assert.equal(ranWithWords({ env: null, vars: [] }), null);
  assert.equal(ranWithWords({ env: 'uv', vars: [] }), 'Ran in: uv');
  assert.equal(ranWithWords({ env: null, vars: [{ name: 'A', value: '1' }] }), 'Ran with 1 variable');
  const list = ranWithList({ env: 'uv', vars: [{ name: 'A', value: '1', from: 'job' }, { name: 'HF_TOKEN', secret: true, from: '.env' }] });
  assert.deepEqual(list, [
    { name: 'A', value: '1', secret: false, note: 'for this one only' },
    { name: 'HF_TOKEN', value: '••••••', secret: true, note: 'from the .env file, secret' },
  ]);
});
