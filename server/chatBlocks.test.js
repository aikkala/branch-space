// Run with: npm test
// The blocks in Claude's chat reply are found in one pass, shared by every kind, so a block mentioned or quoted
// inside another one is never taken for a block of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTION_BLOCKS, COMMAND_BLOCKS, QUOTE_BLOCK_NOTE, heredocsOpened, splitReply, takeBlocks } from './chatBlocks.js';
import { Chats, takeIssues, takeProjectIssues, takeTaskEdits, takeTasks } from './chat.js';
import { JOB_BLOCKS, RUN_BLOCKS, takeRuns } from './chatRuns.js';
import { LATER_BLOCKS, takeLaters } from './chatLater.js';
import { MAKE_BLOCKS } from './makeFiles.js';

const F = '```';

/** Chats.replyParts with every block kind turned on, the messages for them stood in for by plain objects. */
async function parts(reply) {
  const fake = {
    editTask: () => {},
    addTask: () => {},
    taskModels: () => null,
    taskEditMessage: (branch, e) => ({ role: 'task-edit', ...e }),
    taskMessage: async (branch, t) => ({ role: 'task', ...t }),
    runMessage: (branch, command, turn, { name, job, type }) => ({ role: 'run', command, name, ...(job ? { job } : {}), type }),
    jobActionMessage: (branch, a) => ({ role: 'job-action', action: a.action, want: a.want }),
    laterMessage: async (branch, later) => ({ role: 'later', ...later }),
    projectIssueMessage: (branch, it) => ({ role: 'project-issue', ...it }),
  };
  return Chats.prototype.replyParts.call(fake, 'main', reply, { github: {} });
}

// The real failure: a task-edit whose description mentions a run block in the middle of a sentence.
const INLINE = [
  'I changed the task.',
  '',
  `${F}task-edit`,
  'Task: 7',
  'Title: Note where commands run',
  `When Claude suggests a command that opens a window, it writes ${F}run type="desktop"${F} in the middle of its`,
  'reply. Show a note on that command\'s card saying it uses the screen, and keep the rest of the card as it is.',
  F,
  '',
  'Anything else?',
].join('\n');

test('a run block mentioned mid-sentence inside a task-edit stays part of the task text (the real failure)', async () => {
  const { text, edits } = takeTaskEdits(INLINE);
  assert.equal(edits.length, 1);
  assert.equal(edits[0].id, '7');
  assert.match(edits[0].prompt, /it writes ```run type="desktop"``` in the middle of its\nreply\. Show a note/);
  assert.match(edits[0].prompt, /keep the rest of the card as it is\.$/);
  assert.equal(text, 'I changed the task.\n\nAnything else?');
  // Nothing is offered as a command to run, and nothing of the task is left in the reply.
  assert.deepEqual(takeRuns(INLINE).commands, []);
  const all = await parts(INLINE);
  assert.equal(all.replyText, 'I changed the task.\n\nAnything else?');
  assert.deepEqual(all.commands, []);
  assert.deepEqual(all.added.map((m) => m.role), ['task-edit']);
  assert.match(all.added[0].prompt, /keep the rest of the card as it is\.$/);
});

test('a whole run block quoted inside a four-backtick task-edit is its text, not a command', async () => {
  const reply = [
    'Done.',
    '````task-edit',
    'Task: 3',
    'Make the chat show this as a command card:',
    '',
    `${F}run type="desktop"`,
    'npm run demo',
    F,
    '',
    'and keep it after a reload.',
    '````',
    'Shall I start it?',
  ].join('\n');
  const all = await parts(reply);
  assert.deepEqual(all.commands, []);
  assert.deepEqual(all.added.map((m) => m.role), ['task-edit']);
  assert.equal(all.added[0].prompt, `Make the chat show this as a command card:\n\n${F}run type="desktop"\nnpm run demo\n${F}\n\nand keep it after a reload.`);
  assert.equal(all.replyText, 'Done.\n\nShall I start it?');
});

test('a run block quoted with the same three backticks inside a task stays inside it too', async () => {
  const reply = [
    `${F}task`,
    'Title: Demo command',
    'Add a script so this works:',
    `${F}run`,
    'npm run demo',
    F,
    'Then mention it in the README.',
    F,
    'Added it.',
  ].join('\n');
  const all = await parts(reply);
  assert.deepEqual(all.commands, []);
  assert.deepEqual(all.added.map((m) => m.role), ['task']);
  assert.equal(all.added[0].prompt, `Add a script so this works:\n${F}run\nnpm run demo\n${F}\nThen mention it in the README.`);
  assert.equal(all.replyText, 'Added it.');
});

test('blocks inside issues, project issues and when-done blocks are not acted on either', async () => {
  const reply = [
    '````issue',
    'Title: Quoted blocks',
    'Claude wrote:',
    `${F}task`,
    'Title: Inner',
    'Not a real task',
    F,
    '````',
    '````project-issue',
    'Title: Docs',
    `${F}when-done`,
    'wait: everything',
    'run: shutdown now',
    F,
    '````',
  ].join('\n');
  const all = await parts(reply);
  assert.deepEqual(all.added.map((m) => m.role), ['issue', 'project-issue']);
  assert.match(all.added[0].body, /```task\nTitle: Inner\nNot a real task\n```/);
  assert.match(all.added[1].body, /run: shutdown now/);
  assert.equal(all.replyText, '');
});

test('backticks in the middle of a line never open or close a block', () => {
  const reply = `Write ${F}run npm test${F} to ask.\nOr this: ${F}task\nTitle: no\nNot a task`;
  assert.deepEqual(takeRuns(reply).commands, []);
  assert.deepEqual(takeTasks(reply).tasks, []);
  assert.equal(takeTasks(reply).text, reply);
  // A line starting with a fence that has more backticks later on is inline code, not a block.
  assert.deepEqual(takeRuns(`${F}run type="desktop"${F} is how it looks.\nnpm test\n${F}`).commands, []);
  // A line with text after the closing backticks doesn't close the block.
  const { tasks } = takeTasks(`${F}task\nTitle: T\nUse ${F} here\n${F} and more\nstill the task\n${F}\nafter`);
  assert.equal(tasks[0].prompt, `Use ${F} here\n${F} and more\nstill the task`);
});

test('a block closes only with at least as many backticks as opened it, and may be indented', () => {
  const { runs, text } = takeRuns(`Try:\n  ${F}run console="tests"\n  npm test\n  ${F}\nok`);
  // (A command always runs on its card: an older "console" word only names it.)
  assert.deepEqual(runs, [{ command: 'npm test', name: 'tests', type: null }]);
  assert.equal(text, 'Try:\n\nok');
  const long = takeTasks(`\`\`\`\`\`task\nTitle: T\nbody\n\`\`\`\`\nmore body\n\`\`\`\`\`\nafter`);
  assert.equal(long.tasks[0].prompt, 'body\n````\nmore body');
  assert.equal(long.text, 'after');
  // Four spaces in front is not a fence any more.
  assert.deepEqual(takeRuns(`    ${F}run\n    npm test\n    ${F}`).commands, []);
});

test('an unclosed block at the end of the reply still counts, closing at the end', () => {
  assert.deepEqual(takeRuns(`Running it:\n${F}run\nnpm test`).commands, ['npm test']);
  assert.deepEqual(takeTasks(`${F}task\nTitle: T\nDo it`).tasks, [{ title: 'T', prompt: 'Do it' }]);
  assert.equal(takeTasks(`${F}task\nTitle: T\nDo it`).text, '');
});

test('ordinary code blocks stay in the reply, and blocks inside them are left alone', async () => {
  const reply = [
    'Here is the function:',
    `${F}js`,
    'const x = 1;',
    F,
    'And how a run block looks:',
    `${F}markdown`,
    `${F}run`,
    'npm test',
    F,
    F,
    'Plain one:',
    F,
    'just text',
    F,
  ].join('\n');
  const all = await parts(reply);
  assert.deepEqual(all.commands, []);
  assert.deepEqual(all.added, []);
  assert.equal(all.replyText, reply);
});

test('several blocks of different kinds in one reply are all found, in order, as before', async () => {
  const reply = [
    'Let me run the tests:',
    `${F}run console="tests"`,
    '$ npm test',
    F,
    'And when that is done:',
    `${F}when-done`,
    'wait: command',
    'run: notify-send done',
    F,
    `${F}task`,
    'Title: Dark mode',
    'Add a dark mode.',
    F,
    `${F}task-edit`,
    'Task: 2',
    'Title: Renamed',
    F,
    `${F}issue`,
    'Title: Bug',
    'It broke.',
    F,
    `${F}project-issue`,
    'Title: Docs',
    'Project: other',
    'Write docs.',
    F,
    'That is all.',
  ].join('\n');
  const all = await parts(reply);
  assert.deepEqual(all.commands, ['npm test']);
  assert.deepEqual(all.added.map((m) => m.role), ['task-edit', 'task', 'run', 'later', 'issue', 'project-issue']);
  assert.deepEqual(all.added.find((m) => m.role === 'run'), { role: 'run', command: 'npm test', name: 'tests', type: null });
  assert.deepEqual(all.added.find((m) => m.role === 'later'), { role: 'later', command: 'notify-send done', wait: 'command', onlyIfOk: false });
  assert.deepEqual(all.added.find((m) => m.role === 'task-edit'), { role: 'task-edit', id: '2', title: 'Renamed', prompt: '' });
  assert.equal(all.added.find((m) => m.role === 'project-issue').project, 'other');
  assert.equal(all.replyText, 'Let me run the tests:\n\nAnd when that is done:\n\nThat is all.');
  // Each kind's own reader still finds the same on its own.
  assert.deepEqual(takeLaters(reply).laters.length, 1);
  assert.deepEqual(takeTasks(reply).tasks, [{ title: 'Dark mode', prompt: 'Add a dark mode.' }]);
  assert.equal(takeIssues(reply).issues[0].title, 'Bug');
  assert.equal(takeProjectIssues(reply).issues[0].body, 'Write docs.');
});

test('a block a reader cannot use stays in the reply as written', () => {
  const reply = `${F}task-edit\nno number here\n${F}\nok`;
  assert.deepEqual(takeTaskEdits(reply).edits, []);
  assert.equal(takeTaskEdits(reply).text, reply);
  // A task-edit block is never taken for a new task, whatever runs first.
  assert.deepEqual(takeTasks(`${F}task-edit\nTask: 1\nnew text\n${F}`).tasks, []);
});

test('the reply is split into lines and blocks with their names and details', () => {
  const pieces = splitReply(`hi\n${F}Run console="a b"\nls\n${F}\nbye`);
  assert.deepEqual(pieces, ['hi', { name: 'run', info: 'console="a b"', body: 'ls', raw: `${F}Run console="a b"\nls\n${F}` }, 'bye']);
  const { text, found } = takeBlocks(`a\n${F}x\n1\n${F}\n${F}y\n2\n${F}`, { x: (b) => b.body });
  assert.deepEqual(found, [{ name: 'x', value: '1' }]);
  assert.equal(text, `a\n\n${F}y\n2\n${F}`);
});

test('a job block with a command is a job to run; one whose first line says stop, close, remove or unqueue asks about one', async () => {
  const reply = [
    'This is heavy, so as a job:',
    `${F}job name="train-1" type="container"`,
    'python train.py --epochs 50',
    F,
    'And the old one can stop:',
    `${F}job stop`,
    'Job 3',
    F,
    'A quick check:',
    `${F}run`,
    'npm test',
    F,
  ].join('\n');
  const all = await parts(reply);
  assert.deepEqual(all.commands, ['python train.py --epochs 50', 'npm test']);
  assert.deepEqual(all.added.filter((m) => m.role === 'run'), [
    { role: 'run', command: 'python train.py --epochs 50', name: 'train-1', job: true, type: 'container' },
    { role: 'run', command: 'npm test', name: null, type: null },
  ]);
  assert.deepEqual(all.added.filter((m) => m.role === 'job-action'), [{ role: 'job-action', action: 'stop', want: 'Job 3' }]);
  assert.equal(all.replyText, 'This is heavy, so as a job:\n\nAnd the old one can stop:\n\nA quick check:');
  // takeRuns finds the job's command and leaves the request to stop one alone.
  const { runs, text } = takeRuns(reply);
  assert.deepEqual(runs.map((r) => [r.command, !!r.job]), [['python train.py --epochs 50', true], ['npm test', false]]);
  assert.match(text, /```job stop\nJob 3\n```/);
});

// Issue #37: a code block with a bare opening fence inside a three-backtick action block. Its opener used to end the
// block, so the rest of the block leaked into the reply.
const TRACEBACK = ['Traceback (most recent call last):', '  File "app.py", line 3, in <module>', 'ZeroDivisionError: division by zero'];

/** An action block of `kind` holding a bare inner code block (the #37 shape), with `after` lines after it. */
const bareInner = (kind, title, after = []) => [
  `${F}${kind}`,
  `Title: ${title}`,
  'Running the app crashes:',
  F, // the inner block's bare opener, which looked like the end
  ...TRACEBACK,
  F, // the inner block's end
  'It should print a message instead.',
  F, // the real end
  ...after,
];

test('#37: a task or issue with a bare inner code block is taken whole, its end repaired and marked', async () => {
  for (const kind of ['task', 'issue']) {
    const reply = ['Here it is:', '', ...bareInner(kind, 'Crash on start'), '', 'Check it, please.'].join('\n');
    const pieces = splitReply(reply, [kind]);
    const block = pieces.find((p) => typeof p !== 'string');
    assert.equal(block.repaired, true);
    assert.equal(block.body, ['Title: Crash on start', 'Running the app crashes:', F, ...TRACEBACK, F, 'It should print a message instead.'].join('\n'));
    const all = await parts(reply);
    assert.deepEqual(all.added.map((m) => [m.role, m.repaired]), [[kind, true]]);
    const text = kind === 'task' ? all.added[0].prompt : all.added[0].body;
    assert.match(text, /^Running the app crashes:\n```\nTraceback/);
    assert.match(text, /ZeroDivisionError: division by zero\n```\nIt should print a message instead\.$/);
    // Nothing of the block leaks into the reply.
    assert.equal(all.replyText, 'Here it is:\n\nCheck it, please.');
  }
  const { found, text } = takeBlocks(bareInner('issue', 'X').join('\n'), { issue: (b) => b.body });
  assert.equal(found.length, 1);
  assert.equal(found[0].repaired, true);
  assert.equal(text, '');
  assert.deepEqual(takeIssues(bareInner('issue', 'X').join('\n')).issues.map((i) => i.title), ['X']);
});

test('#37: a named inner code block still works as before, and is not marked repaired', async () => {
  const reply = [
    `${F}task`,
    'Title: Crash on start',
    'Running the app crashes:',
    `${F}text`,
    ...TRACEBACK,
    F,
    'It should print a message instead.',
    F,
    'Added it.',
  ].join('\n');
  const all = await parts(reply);
  assert.deepEqual(all.added.map((m) => m.role), ['task']);
  assert.equal(all.added[0].repaired, undefined);
  assert.equal(all.added[0].prompt, ['Running the app crashes:', `${F}text`, ...TRACEBACK, F, 'It should print a message instead.'].join('\n'));
  assert.equal(all.replyText, 'Added it.');
  assert.equal(splitReply(reply, ['task'])[0].repaired, undefined);
});

test('#37: a well-formed block followed by prose and a bash code block keeps the bash block in the reply', async () => {
  const reply = [
    `${F}task`,
    'Title: Faster tests',
    'Run the tests in parallel.',
    F,
    'Meanwhile you can try this yourself:',
    `${F}bash`,
    'npm test -- --parallel',
    F,
    `${F}issue`,
    'Title: Slow tests',
    'They take long.',
    F,
    'That is all.',
  ].join('\n');
  const all = await parts(reply);
  assert.deepEqual(all.added.map((m) => [m.role, m.repaired]), [['task', undefined], ['issue', undefined]]);
  assert.equal(all.added[0].prompt, 'Run the tests in parallel.');
  assert.equal(all.added[1].body, 'They take long.');
  assert.equal(all.replyText, `Meanwhile you can try this yourself:\n${F}bash\nnpm test -- --parallel\n${F}\n\nThat is all.`);
});

test('#37: two action blocks in a row, the first with a bare inner block, are both read right', async () => {
  const reply = ['Two things:', ...bareInner('issue', 'Crash on start'), ...bareInner('task', 'Fix the crash'), 'Done.'].join('\n');
  const all = await parts(reply);
  assert.deepEqual(all.added.map((m) => [m.role, m.title, m.repaired]), [['task', 'Fix the crash', true], ['issue', 'Crash on start', true]]);
  for (const text of [all.added[0].prompt, all.added[1].body]) assert.match(text, /\nIt should print a message instead\.$/);
  assert.equal(all.replyText, 'Two things:\n\nDone.');
  // Only the first broken, the second well-formed: the second is read as written.
  const mixed = ['A:', ...bareInner('task', 'One'), `${F}task`, 'Title: Two', 'Plain.', F].join('\n');
  const { tasks, text } = takeTasks(mixed);
  assert.deepEqual(tasks.map((t) => [t.title, t.prompt.split('\n').at(-1)]), [['One', 'It should print a message instead.'], ['Two', 'Plain.']]);
  assert.equal(text, 'A:');
});

test('#37: a four-backtick block with bare inner fences is read as before, not repaired', async () => {
  const reply = ['````issue', 'Title: Crash', 'It crashes:', F, ...TRACEBACK, F, 'Please fix.', '````', 'Ready to send.'].join('\n');
  const all = await parts(reply);
  assert.deepEqual(all.added.map((m) => [m.role, m.repaired]), [['issue', undefined]]);
  assert.equal(all.added[0].body, ['It crashes:', F, ...TRACEBACK, F, 'Please fix.'].join('\n'));
  assert.equal(all.replyText, 'Ready to send.');
});

test('#37: a block left open still ends at the end of the reply; odd leftover fences change nothing', () => {
  const open = `${F}task\nTitle: T\nDo it:\n${F}text\nnpm test`;
  assert.deepEqual(takeTasks(open).tasks, [{ title: 'T', prompt: `Do it:\n${F}text\nnpm test` }]);
  assert.equal(splitReply(open, ['task'])[0].repaired, undefined);
  // A bare inner block whose outer end is missing: one bare fence follows, which pairs with nothing, so as before.
  const cut = [`${F}task`, 'Title: T', 'Crash:', F, ...TRACEBACK, F, 'more'].join('\n');
  assert.equal(splitReply(cut, ['task'])[0].repaired, undefined);
  assert.equal(takeTasks(cut).tasks[0].prompt, 'Crash:');
});

test('#37: ordinary code blocks are never repaired, only the blocks the app acts on', () => {
  const reply = [`${F}`, 'a', F, 'b', F, 'c', F].join('\n');
  assert.ok(splitReply(reply).every((p) => typeof p === 'string' || !p.repaired));
  // (Fences alone can't tell an action block followed by a bare ordinary code block from the #37 shape: such a block
  // is taken up to the last bare fence too, and its card says to check its end. Claude is told to name every code block.)
  const after = [`${F}task`, 'Title: T', 'Do it.', F, 'For example:', F, 'npm test', F].join('\n');
  assert.equal(splitReply(after, ['task'])[0].repaired, true);
});

// A command block is never stretched over the prose and code after it: the person approves what the card shows, and
// that must be only the command Claude wrote, not the reply's next lines.
test('a run or job block followed by prose and a bare code block keeps only its own command', async () => {
  const after = ['Then, to look at it yourself:', F, 'npm run dev', F, 'and open the page.'];
  for (const [open, kind] of [[`${F}run`, 'run'], [`${F}command`, 'run'], [`${F}job name="tests"`, 'job']]) {
    const reply = ['Running the tests:', open, 'npm test', F, ...after].join('\n');
    const block = splitReply(reply).find((p) => typeof p !== 'string');
    assert.equal(block.body, 'npm test', open);
    assert.equal(block.repaired, undefined, open);
    const { runs, text } = takeRuns(reply);
    assert.deepEqual(runs.map((r) => [r.command, !!r.job]), [['npm test', kind === 'job']], open);
    assert.equal(text, ['Running the tests:', '', ...after].join('\n'), open);
    const all = await parts(reply);
    assert.deepEqual(all.added.map((m) => [m.role, m.command, m.repaired]), [['run', 'npm test', undefined]], open);
    assert.equal(all.replyText, ['Running the tests:', '', ...after].join('\n'), open);
  }
  // A later command too: its `run:` line stays the command, and the code after it stays in the reply.
  const later = [`${F}when-done`, 'wait: everything', 'run: poweroff', F, 'Or by hand:', F, 'sudo poweroff', F].join('\n');
  assert.deepEqual(takeLaters(later).laters, [{ command: 'poweroff', wait: 'everything', onlyIfOk: false }]);
  assert.equal(takeLaters(later).text, `Or by hand:\n${F}\nsudo poweroff\n${F}`);
  // (A task is still repaired as before: its text is a description, shown on a card, never run.)
  const task = [`${F}task`, 'Title: T', 'Do it.', F, 'For example:', F, 'npm test', F].join('\n');
  assert.equal(splitReply(task)[0].repaired, true);
});

test('a run block whose here-document holds bare fences is taken whole, up to the fence after its end line', async () => {
  const heredoc = ["cat > README.md <<'EOF'", '# Demo', 'Start it with:', F, 'npm start', F, 'EOF'];
  const reply = ['Writing the README:', `${F}run`, ...heredoc, F, 'Then look at it:', F, 'cat README.md', F, 'Done.'].join('\n');
  const block = splitReply(reply).find((p) => typeof p !== 'string');
  assert.equal(block.body, heredoc.join('\n'));
  assert.equal(block.repaired, true);
  const { commands, text } = takeRuns(reply);
  assert.deepEqual(commands, [heredoc.join('\n')]);
  assert.equal(text, `Writing the README:\n\nThen look at it:\n${F}\ncat README.md\n${F}\nDone.`);
  const all = await parts(reply);
  assert.deepEqual(all.added.map((m) => [m.role, m.command, m.repaired]), [['run', heredoc.join('\n'), true]]);
  // Two here-documents, `<<-` with tabs before its end word, and more shell after the body.
  const two = [`${F}job`, 'cat > a.md <<EOF', F, 'a', 'EOF', 'cat > b.md <<-"END"', F, 'b', F, '\tEND', 'git add a.md b.md', F, 'Done.'];
  assert.equal(splitReply(two.join('\n'))[0].body, two.slice(1, 11).join('\n'));
  assert.deepEqual(splitReply(two.join('\n')).slice(1), ['Done.']);
  // An odd number of bare fences in the body works too (the even-fence guess could not see it).
  const odd = [`${F}run`, 'cat > x.md <<EOF', `${F}`, 'EOF', F, 'More text.', F, 'x', F].join('\n');
  assert.deepEqual(takeRuns(odd).commands, [`cat > x.md <<EOF\n${F}\nEOF`]);
});

test('a run block is not stretched when its here-document never ends, or was quoted, or ended before the fence', () => {
  // The here-document's end line never comes: the block ends where it closed.
  const open = [`${F}run`, 'cat <<EOF', 'hello', F, 'Then:', F, 'ls', F].join('\n');
  assert.deepEqual(takeRuns(open).commands, ['cat <<EOF\nhello']);
  assert.equal(splitReply(open)[0].repaired, undefined);
  // `<<EOF` inside quotes, or a here-string (<<<), opens no here-document.
  for (const line of ['echo "<<EOF"', "echo '<<EOF'", 'cat <<< EOF', 'echo hi # <<EOF']) {
    const reply = [`${F}run`, line, F, 'Then:', F, 'EOF', F].join('\n');
    assert.deepEqual(takeRuns(reply).commands, [line], line);
  }
  // A here-document that ended inside the block: its closing fence ends it, whatever follows.
  const ended = [`${F}run`, 'cat <<EOF', 'hi', 'EOF', F, 'Then:', F, 'ls', F].join('\n');
  assert.deepEqual(takeRuns(ended).commands, ['cat <<EOF\nhi\nEOF']);
  // The next action block bounds it: no closing fence before it, so the block ends where it closed.
  const next = [`${F}run`, 'cat <<EOF', F, 'EOF', `${F}run`, 'ls', F].join('\n');
  assert.deepEqual(takeRuns(next).commands, ['cat <<EOF', 'ls']);
});

test('every block that holds a command to run is a command block', () => {
  const names = Object.keys({ ...RUN_BLOCKS, ...JOB_BLOCKS, ...LATER_BLOCKS });
  assert.deepEqual([...COMMAND_BLOCKS].sort(), names.sort());
  for (const name of COMMAND_BLOCKS) assert.ok(ACTION_BLOCKS.includes(name), name);
});

test('heredocsOpened finds here-documents on a shell line, not quoted ones or here-strings', () => {
  assert.deepEqual(heredocsOpened("cat > f <<'EOF'"), [{ end: 'EOF', dash: false }]);
  assert.deepEqual(heredocsOpened('cat <<-"END" && cat << X'), [{ end: 'END', dash: true }, { end: 'X', dash: false }]);
  assert.deepEqual(heredocsOpened('cat <<\\EOF'), [{ end: 'EOF', dash: false }]);
  for (const line of ['echo "<<EOF"', "echo '<<EOF'", 'cat <<< "$x"', 'ls # <<EOF', 'a << ', 'echo $((1<<2))']) {
    assert.deepEqual(heredocsOpened(line), [], line);
  }
});

test('every block the chat acts on counts as an action block', () => {
  const names = ['task', 'task-edit', 'issue', 'project-issue', ...Object.keys({ ...RUN_BLOCKS, ...JOB_BLOCKS, ...LATER_BLOCKS, ...MAKE_BLOCKS })];
  for (const name of names) assert.ok(ACTION_BLOCKS.includes(name), name);
});

test('Claude is told to use four backticks around a block holding code, and to name inner code blocks', () => {
  assert.match(QUOTE_BLOCK_NOTE, /contains any code block/);
  assert.match(QUOTE_BLOCK_NOTE, /four\s+backticks/);
  assert.match(QUOTE_BLOCK_NOTE, /always give each code block inside it a language/);
});

test('a block whose reader cannot use it is reported as unreadable and stays in the reply', async () => {
  const bad = `${F}task\nno title here\n${F}`;
  const { text, found, unreadable } = takeBlocks(`hi\n${bad}\nbye`, { task: () => null });
  assert.equal(found.length, 0);
  assert.deepEqual(unreadable, [{ name: 'task', raw: bad }]);
  assert.match(text, /no title here/);
  // Blocks of other names are not reported.
  assert.deepEqual(takeBlocks(`${F}js\nx\n${F}`, { task: () => null }).unreadable, []);
  // In a whole reply: a card message for it, next to the text left in the reply.
  const whole = await parts(`Here:\n${F}task\n${F}\nok`);
  const card = whole.added.find((m) => m.role === 'unreadable');
  assert.equal(card?.name, 'task');
  assert.match(card.raw, /^```task/);
  assert.match(whole.replyText, /```task/);
});

test('a block quoted inside a ~~~ code example is never acted on, and the example stays in the reply whole', () => {
  const example = 'A run block looks like this:\n~~~markdown\n```run\nrm -rf build\n```\n~~~\nThat is all.';
  const runs = takeRuns(example);
  assert.deepEqual(runs.runs, []);
  assert.equal(runs.text, example);
  // (A longer tilde fence holds a shorter one; one never closed runs to the end of the reply.)
  assert.deepEqual(takeRuns('~~~~\n~~~\n```run\nls\n```\n~~~\n~~~~').runs, []);
  assert.deepEqual(takeLaters('~~~\n```when-done\nwait: everything\nrun: poweroff\n```').laters, []);
  // (After the example, a real block is still taken, and inside a backtick block a ~~~ line is only text.)
  assert.deepEqual(takeRuns(`${example}\n\`\`\`run\nnpm test\n\`\`\``).commands, ['npm test']);
  assert.deepEqual(takeRuns('```run\ncat <<EOF\n~~~\nEOF\n```').commands, ['cat <<EOF\n~~~\nEOF']);
  // (Tildes are only ever an ordinary code block: Claude writes action blocks with backticks.)
  assert.deepEqual(takeRuns('~~~run\nls\n~~~').runs, []);
  // (A line of tildes with words after it isn't a fence, on the page either: what follows it is read as usual.)
  assert.deepEqual(takeRuns('~~~ part two ~~~\n```run\nnpm test\n```').commands, ['npm test']);
});
