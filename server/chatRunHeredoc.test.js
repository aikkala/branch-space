import test from 'node:test';
import assert from 'node:assert/strict';
import { runBlock } from './chatRuns.js';

test('a here-document body keeps its indentation and blank lines', () => {
  const body = "  cat > a.yaml <<'EOF'\nroot:\n  key: 1\n\n  other: 2\nEOF\n\n  echo done  \n";
  assert.equal(runBlock({ info: '', body }).command, "cat > a.yaml <<'EOF'\nroot:\n  key: 1\n\n  other: 2\nEOF\necho done");
});

test('the tabs before a <<- end word are kept', () => {
  const body = 'cat <<-END\n\tx\n\n\tEND\n  ls';
  assert.equal(runBlock({ info: '', body }).command, 'cat <<-END\n\tx\n\n\tEND\nls');
});

test('two here-documents on one line, and plain commands are still tidied', () => {
  assert.equal(runBlock({ info: '', body: 'cat <<A <<B\n a\nA\n  b\nB\n' }).command, 'cat <<A <<B\n a\nA\n  b\nB');
  assert.equal(runBlock({ info: '', body: '$ npm test\n\n  ls  \n' }).command, 'npm test\nls');
  assert.equal(runBlock({ info: '', body: "echo '<<EOF'\n  ls" }).command, "echo '<<EOF'\nls");
});
