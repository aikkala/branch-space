// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { git } from './git.js';

test("git's messages stay in English whatever the person's language, as the server reads them", async () => {
  const saved = { LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, LC_MESSAGES: process.env.LC_MESSAGES, LANGUAGE: process.env.LANGUAGE };
  Object.assign(process.env, { LANG: 'de_DE.UTF-8', LC_ALL: 'de_DE.UTF-8', LC_MESSAGES: 'de_DE.UTF-8', LANGUAGE: 'de' });
  try {
    // (The server matches git's errors, such as "refusing to merge unrelated histories" or "could not read
    // Username", which a German git would write in German. An alias shows the environment git itself runs in.)
    const { stdout } = await git(['-c', 'alias.showenv=!env', 'showenv']);
    const env = Object.fromEntries(stdout.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    assert.equal(env.LC_ALL, 'C');
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
