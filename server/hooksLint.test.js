// The page's code must pass React's rules of hooks (eslint.config.js), and the check must really catch a broken hook.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ESLint } from 'eslint';

test('web/src follows the rules of hooks', async () => {
  const eslint = new ESLint();
  const results = await eslint.lintFiles(['web/src/**/*.{js,jsx}']);
  const errors = results.flatMap((r) => r.messages.map((m) => `${r.filePath}:${m.line} ${m.message}`));
  assert.deepEqual(errors, []);
});

test('a hook after an early return is reported', async () => {
  const eslint = new ESLint();
  const code = "import { useState } from 'react';\nexport function Bad({ a }) {\n  if (!a) return null;\n  const [x] = useState(0);\n  return <p>{x}</p>;\n}\n";
  const [r] = await eslint.lintText(code, { filePath: 'web/src/Bad.jsx' });
  assert.ok(r.messages.some((m) => m.ruleId === 'react-hooks/rules-of-hooks'));
});
